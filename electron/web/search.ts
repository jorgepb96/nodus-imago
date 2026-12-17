// Searching the open web for the research chat, with the SearXNG the user
// installed in Settings. It starts the first time the agent searches, answers
// only on 127.0.0.1 and only with this launch's token, stops after ten idle
// minutes and when the app quits (it also exits when its stdin closes).
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import type { WebSearchRuntime } from "../../shared/websearch";

export type WebResult = {
  url: string;
  title: string;
  snippet: string;
  date: string | null;
  engines: string[];
};

type Running = {
  child: ChildProcess;
  base: string;
  token: string;
  session: string;
  idle?: NodeJS.Timeout;
};
const IDLE_STOP_MS = 10 * 60_000;
const READY_TIMEOUT_MS = 45_000;
let running: Running | null = null;
let starting: Promise<Running> | null = null;
let failures = 0;
let locate: (() => Promise<WebSearchRuntime | null>) | null = null;

/** Told once by the main process where the installed engine is asked for. */
export function configureWebSearch(
  find: () => Promise<WebSearchRuntime | null>,
) {
  locate = find;
}

export async function webSearchAvailable(): Promise<boolean> {
  return !!(locate && (await locate().catch(() => null)));
}

function start(runtime: WebSearchRuntime): Promise<Running> {
  const session = fs.mkdtempSync(path.join(os.tmpdir(), "imago-searxng-"));
  const token = randomBytes(32).toString("hex");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    HOME: session,
    USERPROFILE: session,
    TMPDIR: session,
    TEMP: session,
    TMP: session,
    XDG_CACHE_HOME: session,
    XDG_CONFIG_HOME: session,
    IMAGO_SEARXNG_TOKEN: token,
    LANG: "C.UTF-8",
    PYTHONIOENCODING: "utf-8",
    ...(process.platform === "win32"
      ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR }
      : {}),
  };
  const child = spawn(runtime.python, ["-I", "-B", runtime.serve], {
    cwd: session,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  return new Promise<Running>((resolve, reject) => {
    let stdout = "",
      stderr = "";
    const fail = (error: Error) => {
      clearTimeout(timer);
      if (child.exitCode == null) child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new Error("the search engine did not start in time.")),
      READY_TIMEOUT_MS,
    );
    child.stderr!.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-4000)),
    );
    child.stdout!.on("data", (chunk) => {
      stdout += chunk;
      const line = stdout
        .split("\n")
        .find((entry) => entry.includes('"ready"'));
      if (!line) return;
      clearTimeout(timer);
      try {
        const { port } = JSON.parse(line) as { port: number };
        if (!Number.isInteger(port) || port <= 0)
          throw new Error("invalid port");
        resolve({ child, base: `http://127.0.0.1:${port}`, token, session });
      } catch {
        fail(new Error("the search engine did not start."));
      }
    });
    child.once("error", (error) => fail(error));
    child.once("exit", (code) => {
      if (running?.child === child) running = null;
      void fsp.rm(session, { recursive: true, force: true });
      fail(
        new Error(
          `the search engine stopped (${code})${stderr ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`,
        ),
      );
    });
  });
}

async function ensure(): Promise<Running> {
  if (running && running.child.exitCode == null) {
    touch(running);
    return running;
  }
  if (failures >= 3)
    throw new Error(
      "the search engine failed to start three times; restart the app to try again.",
    );
  const runtime = locate ? await locate() : null;
  if (!runtime) throw new Error("The web search engine is not installed.");
  starting ??= start(runtime)
    .then((value) => {
      running = value;
      failures = 0;
      touch(value);
      return value;
    })
    .catch((error) => {
      failures++;
      throw error;
    })
    .finally(() => (starting = null));
  return starting;
}

function touch(value: Running) {
  if (value.idle) clearTimeout(value.idle);
  value.idle = setTimeout(() => stopWebSearch(), IDLE_STOP_MS);
  value.idle.unref?.();
}

/** Query syntax (!bang, :lang) could send a query elsewhere; the agent's are plain words. */
function plainQuery(query: string): string {
  return query
    .replace(/[\u0000-\u001f]/g, " ")
    .split(/\s+/)
    .filter((token) => token && !/^[!:<>]/.test(token))
    .join(" ")
    .slice(0, 300);
}
const text = (value: unknown, limit: number) =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, limit)
    : "";

export async function webSearch(
  query: string,
  options: { site?: string; page: number; scholarly: boolean },
  signal?: AbortSignal,
): Promise<WebResult[]> {
  const site = options.site
    ?.trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  const q = plainQuery(`${query}${site ? ` site:${site}` : ""}`);
  if (!q) return [];
  const { base, token } = await ensure();
  const url = new URL("search", `${base}/`);
  url.searchParams.set("q", q);
  url.searchParams.set("format", "json");
  url.searchParams.set("categories", options.scholarly ? "science" : "general");
  url.searchParams.set("language", "auto");
  url.searchParams.set("safesearch", "0");
  if (options.page > 1) url.searchParams.set("pageno", String(options.page));
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, {
    headers: { "X-Imago-Token": token, Accept: "application/json" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok)
    throw new Error(`the search engine answered ${response.status}.`);
  const body = (await response.json()) as {
    results?: Record<string, unknown>[];
  };
  if (running) touch(running);
  const results: WebResult[] = [];
  for (const item of (body.results ?? []).slice(0, 40)) {
    const link = text(item.url, 2000);
    if (!/^https?:\/\//i.test(link)) continue;
    // Not every engine keeps to a site: the results are checked here.
    if (site) {
      const host = new URL(link).hostname.toLowerCase();
      if (host !== site && !host.endsWith(`.${site}`)) continue;
    }
    results.push({
      url: link,
      title: text(item.title, 300),
      snippet: text(item.content, 600),
      date: text(item.publishedDate, 40) || null,
      engines: Array.isArray(item.engines)
        ? item.engines
            .filter((e): e is string => typeof e === "string")
            .slice(0, 6)
        : [],
    });
  }
  return results;
}

/** Stops the engine; the next search starts it again. */
export function stopWebSearch() {
  const current = running;
  running = null;
  if (!current) return;
  if (current.idle) clearTimeout(current.idle);
  // Closing stdin is the orderly stop serve.py watches for; a kill follows.
  current.child.stdin?.end();
  const kill = setTimeout(() => {
    if (current.child.exitCode == null) current.child.kill("SIGKILL");
  }, 3000);
  kill.unref?.();
}
