// Prepares the research chat's web search engine on this computer, when the
// user installs it: uv (the same verified download as the local upscaler),
// a private Python 3.12, the SearXNG source pinned by SHA-256 and the
// hash-locked packages of runtime/searxng.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as tar from "tar";
import type { Repository } from "../db/repository";
import type { Models } from "../ai/models";
import type { Upscaler } from "../ai/upscaler";
import { ensureDiskSpace } from "../storage/disk";
import { UPSCALE_RUNTIME_ID } from "../../shared/upscale";
import {
  WEBSEARCH_DISK_BYTES,
  WEBSEARCH_DOWNLOAD_BYTES,
  WEBSEARCH_ENV_ID,
  WEBSEARCH_ENV_VERSION,
  WEBSEARCH_INSTALL_LABEL,
  type WebSearchRuntime,
  type WebSearchStatus,
} from "../../shared/websearch";
import { WEB_USER_AGENT } from "./scholarly";

type Manifest = {
  upstreamCommit: string;
  upstreamDate: string;
  upstreamUrl: string;
  upstreamSha256: string;
  python: string;
};

// Upstream compares file lists built with the system's separators with URL
// paths, which only matters on Windows. A patch that no longer applies stops
// the installation: it would be another program than the one tested.
const WINDOWS_PATCHES: [string, string, string][] = [
  [
    "searx/webutils.py",
    "file_list.append(str(f.relative_to(static_path)))",
    "file_list.append(f.relative_to(static_path).as_posix())",
  ],
  [
    "searx/webutils.py",
    "f = os.path.join(directory[templates_path_length:], filename)\n",
    "f = os.path.join(directory[templates_path_length:], filename).replace(os.sep, '/')\n",
  ],
];

export class WebSearchSetup {
  constructor(
    private repo: Repository,
    private models: Models,
    private upscaler: Upscaler,
    /** runtime/searxng, beside the app's other Python scripts. */
    private source: string,
  ) {}

  directory() {
    return path.join(
      this.repo.root,
      "models",
      WEBSEARCH_ENV_ID,
      WEBSEARCH_ENV_VERSION,
    );
  }
  runtime(): WebSearchRuntime | null {
    const root = this.directory();
    const python =
      process.platform === "win32"
        ? path.join(root, "venv", "Scripts", "python.exe")
        : path.join(root, "venv", "bin", "python");
    try {
      const info = JSON.parse(
        fs.readFileSync(path.join(root, "environment.json"), "utf8"),
      );
      if (info.version !== WEBSEARCH_ENV_VERSION || !fs.existsSync(python))
        return null;
    } catch {
      return null;
    }
    return { python, serve: path.join(root, "searxng", "serve.py"), root };
  }
  private available() {
    return this.models.available(UPSCALE_RUNTIME_ID);
  }
  private job() {
    return this.repo.db
      .prepare(
        "SELECT id,state,done,total,message FROM jobs WHERE kind='prepare' AND state IN ('queued','running','paused','failed') AND json_extract(payload_json,'$.websearch')=1 ORDER BY created_at DESC LIMIT 1",
      )
      .get() as
      | {
          id: string;
          state: string;
          done: number;
          total: number;
          message: string | null;
        }
      | undefined;
  }
  private async bytes(dir: string): Promise<number> {
    let total = 0;
    for (const entry of await fsp
      .readdir(dir, { withFileTypes: true })
      .catch(() => [])) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) total += await this.bytes(p);
      else if (entry.isFile())
        total += (await fsp.lstat(p).catch(() => ({ size: 0 }))).size;
    }
    return total;
  }

  async status(): Promise<WebSearchStatus> {
    const ready = !!this.runtime();
    const job = this.job();
    return {
      available: this.available(),
      ready,
      installing: !ready && job ? job : null,
      usedBytes: await this.bytes(
        path.join(this.repo.root, "models", WEBSEARCH_ENV_ID),
      ),
      downloadBytes: WEBSEARCH_DOWNLOAD_BYTES,
      diskBytes: WEBSEARCH_DISK_BYTES,
    };
  }

  /** Queues uv, if it is not here yet, and the environment. */
  async install(): Promise<string> {
    if (!this.available())
      throw new Error("El buscador web no está disponible para este sistema.");
    if (this.runtime()) throw new Error("El buscador web ya está instalado.");
    const job = this.job();
    if (job && job.state !== "failed") {
      this.repo.db
        .prepare("UPDATE jobs SET state='queued' WHERE id=? AND state='paused'")
        .run(job.id);
      return job.id;
    }
    await ensureDiskSpace(this.repo.root, WEBSEARCH_DISK_BYTES * 2);
    const steps: { id: string; fileIndex: number | null }[] = [];
    if (
      !this.models.list().find((m) => m.id === UPSCALE_RUNTIME_ID)?.verified
    ) {
      this.models
        .get(UPSCALE_RUNTIME_ID)
        .files.forEach((_, fileIndex) =>
          steps.push({ id: UPSCALE_RUNTIME_ID, fileIndex }),
        );
      steps.push({ id: UPSCALE_RUNTIME_ID, fileIndex: null });
    }
    steps.push({ id: WEBSEARCH_ENV_ID, fileIndex: null });
    return this.repo.newJob(
      "prepare",
      { label: WEBSEARCH_INSTALL_LABEL, steps, websearch: 1 },
      steps.length,
    );
  }

  async uninstall() {
    await fsp.rm(path.join(this.repo.root, "models", WEBSEARCH_ENV_ID), {
      recursive: true,
      force: true,
    });
  }

  /** The «prepare» step: everything but uv, which an earlier step verified. */
  async prepare(signal: AbortSignal, message: (text: string) => void) {
    const uv = path.join(
      this.models.directory(UPSCALE_RUNTIME_ID),
      "bin",
      process.platform === "win32" ? "uv.exe" : "uv",
    );
    if (!fs.existsSync(uv)) await this.upscaler.unpackRuntime();
    const manifest = JSON.parse(
      await fsp.readFile(path.join(this.source, "manifest.json"), "utf8"),
    ) as Manifest;
    // Built in place (a venv keeps absolute paths): it only counts as ready
    // once environment.json is written, last.
    const stage = this.directory();
    await fsp.rm(stage, { recursive: true, force: true });
    await fsp.mkdir(stage, { recursive: true });
    try {
      // 1. SearXNG's source, as pinned.
      message("Descargando SearXNG");
      const archive = path.join(stage, "searxng.tar.gz");
      await download(
        manifest.upstreamUrl,
        archive,
        manifest.upstreamSha256,
        signal,
        (done) =>
          message(`Descargando SearXNG · ${(done / 1e6).toFixed(1)} MB`),
      );
      const upstream = path.join(stage, "upstream");
      await fsp.mkdir(upstream);
      await tar.x({
        file: archive,
        cwd: upstream,
        strict: true,
        strip: 1,
        filter: (p, entry) =>
          !path.isAbsolute(p) &&
          !p.split(/[\\/]/).includes("..") &&
          !("type" in entry && ["SymbolicLink", "Link"].includes(entry.type)),
      });
      const target = path.join(stage, "searxng");
      await fsp.mkdir(target);
      await fsp.cp(path.join(upstream, "searx"), path.join(target, "searx"), {
        recursive: true,
      });
      if (process.platform === "win32")
        for (const [file, before, after] of WINDOWS_PATCHES) {
          const where = path.join(target, file);
          const text = await fsp.readFile(where, "utf8");
          if (!text.includes(before))
            throw new Error(
              `SearXNG ha cambiado: ${file} no admite el ajuste para Windows.`,
            );
          await fsp.writeFile(where, text.replace(before, after));
        }
      const version = `${manifest.upstreamDate.replaceAll("-0", "-").replaceAll("-", ".")}+${manifest.upstreamCommit.slice(0, 9)}`;
      await fsp.writeFile(
        path.join(target, "searx", "version_frozen.py"),
        [
          "# SPDX-License-Identifier: AGPL-3.0-or-later",
          "# Generated by Nodus Imago from the pinned upstream archive; no git checkout exists at run time.",
          `VERSION_STRING = "${version}"`,
          `VERSION_TAG = "${version}"`,
          `DOCKER_TAG = "${version.replace("+", "-")}"`,
          'GIT_URL = "https://github.com/searxng/searxng"',
          'GIT_BRANCH = "master"',
          "",
        ].join("\n"),
      );
      // AGPL-3.0 section 5(a): the modified work carries a notice of the changes.
      await fsp.writeFile(
        path.join(target, "searx", "IMAGO_MODIFICATIONS.txt"),
        [
          `This copy of SearXNG (${manifest.upstreamUrl}) was prepared by Nodus Imago.`,
          "- searx/version_frozen.py: generated version metadata for a source archive without git.",
          "- searx/webutils.py (Windows only): static and template file lists use «/» separators.",
          "The unmodified archive is pinned by SHA-256 in runtime/searxng/manifest.json of the Nodus Imago source.",
          "",
        ].join("\n"),
      );
      for (const file of ["serve.py", "settings.yml"])
        await fsp.copyFile(
          path.join(this.source, file),
          path.join(target, file),
        );
      await fsp.cp(
        path.join(this.source, "shims"),
        path.join(target, "shims"),
        { recursive: true },
      );
      const legal = path.join(target, "legal");
      await fsp.mkdir(legal);
      for (const [from, to] of [
        ["LICENSE", "SEARXNG_LICENSE.txt"],
        ["AUTHORS.rst", "SEARXNG_AUTHORS.rst"],
      ])
        await fsp
          .copyFile(path.join(upstream, from), path.join(legal, to))
          .catch(() => {});
      await fsp.rm(upstream, { recursive: true, force: true });
      await fsp.rm(archive, { force: true });

      // 2. Python and the packages, each checked against its hash.
      const env = {
        ...process.env,
        UV_PYTHON_INSTALL_DIR: path.join(stage, "python"),
        UV_CACHE_DIR: path.join(stage, "cache"),
        UV_NO_CONFIG: "1",
        UV_LINK_MODE: "copy",
        UV_PYTHON_PREFERENCE: "only-managed",
        VIRTUAL_ENV: "",
        PYTHONHOME: "",
        PYTHONPATH: "",
      };
      const venv = path.join(stage, "venv");
      const python =
        process.platform === "win32"
          ? path.join(venv, "Scripts", "python.exe")
          : path.join(venv, "bin", "python");
      await runUv(
        uv,
        ["venv", "--python", manifest.python, venv],
        env,
        signal,
        message,
        "Preparando Python",
      );
      await runUv(
        uv,
        [
          "pip",
          "install",
          "--python",
          python,
          "--require-hashes",
          "--only-binary",
          ":all:",
          "-r",
          path.join(this.source, "requirements.lock"),
        ],
        env,
        signal,
        message,
        "Instalando las dependencias",
      );
      await fsp.rm(path.join(stage, "cache"), { recursive: true, force: true });
      await fsp.writeFile(
        path.join(stage, "environment.json"),
        JSON.stringify(
          {
            version: WEBSEARCH_ENV_VERSION,
            searxng: version,
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
      );
      message("Listo para usar");
    } catch (error) {
      await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
}

async function download(
  url: string,
  file: string,
  sha256: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const response = await fetch(url, {
    headers: { "User-Agent": WEB_USER_AGENT },
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error(`No se pudo descargar SearXNG (${response.status}).`);
  const hash = createHash("sha256");
  const out = fs.createWriteStream(file);
  let bytes = 0,
    last = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      bytes += chunk.length;
      if (!out.write(chunk))
        await new Promise<void>((resolve) =>
          out.once("drain", () => resolve()),
        );
      if (Date.now() - last > 500) {
        last = Date.now();
        progress(bytes);
      }
    }
  } finally {
    await new Promise<void>((resolve) => out.end(() => resolve()));
  }
  if (hash.digest("hex") !== sha256)
    throw new Error(
      "La descarga de SearXNG no coincide con su huella SHA-256.",
    );
}

function runUv(
  uv: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  message: (text: string) => void,
  label: string,
) {
  return new Promise<void>((resolve, reject) => {
    message(label);
    const child = spawn(uv, args, { env, shell: false, windowsHide: true });
    let tail = "";
    const read = (data: Buffer) => {
      tail = (tail + data.toString()).slice(-4000);
      const line = data
        .toString()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      if (line && /Downloading|Downloaded|Installed|Prepared|Using/.test(line))
        message(`${label} · ${line.replace(/\s+/g, " ").slice(0, 100)}`);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    const abort = () => child.kill();
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", reject);
    child.on("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(new Error("Instalación pausada."));
      else if (code === 0) resolve();
      else
        reject(
          new Error(
            `${label}: ${tail.trim().split(/\r?\n/).slice(-3).join(" ")}`,
          ),
        );
    });
  });
}
