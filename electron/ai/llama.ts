import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { Models } from "./models";
import type { Repository } from "../db/repository";
import { StringDecoder } from "node:string_decoder";
import { HERITAGE_SUGGEST_SCHEMA } from "../../shared/heritage";

/** A UTF-8 locale every platform has (macOS lacks C.UTF-8 in older releases). */
const UTF8_LOCALE = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

// llama.cpp has no JSON-line server mode. Its multimodal CLI does have a
// persistent chat mode, which keeps the GGUF and projector loaded between
// cells. We speak its documented stdin protocol (/clear, /image, prompt) and
// parse the prompt echo instead of starting a model per cell. No HTTP listener
// is opened and no arbitrary remote code is executed.
const MAX_OUTPUT = 2 * 1024 * 1024;

export function cleanChatOutput(value: string) {
  return value
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\x08/g, "")
    .replace(/\r/g, "");
}

/**
 * The CLI echoes the prompt before the answer. Keeping everything after the
 * last occurrence of the exact prompt avoids returning the echo as a cell
 * value. Chat mode can emit a reasoning block; the strict vision parser strips
 * it later, but this function never accepts an empty answer.
 */
export function extractChatAnswer(raw: string, prompt: string) {
  let text = cleanChatOutput(raw);
  // The line editor can wrap a long prompt, so the exact echoed prompt is not
  // always contiguous. The CLI always puts a blank line between echo and
  // generation, which is the stable boundary.
  const boundary = text.indexOf("\n\n");
  if (boundary >= 0) text = text.slice(boundary + 2);
  else {
    const cleanedPrompt = cleanChatOutput(prompt).trim();
    const at = cleanedPrompt ? text.lastIndexOf(cleanedPrompt) : -1;
    if (at >= 0) text = text.slice(at + cleanedPrompt.length);
  }
  text = text.replace(/^[\s>]+/, "").trim();
  if (!text) throw new Error("El motor de visión no devolvió texto.");
  return text;
}

export class LlamaSession {
  child: ChildProcessWithoutNullStreams;
  buffer = "";
  errors = "";
  alive = true;
  ready: Promise<unknown>;
  pending:
    | {
        resolve: (value: string) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
        abort?: () => void;
        signal?: AbortSignal;
      }
    | null = null;

  constructor(
    executable: string,
    args: string[],
  ) {
    this.child = spawn(executable, args, {
      shell: false,
      cwd: path.dirname(executable),
      stdio: ["pipe", "pipe", "pipe"],
      // An app opened from the Finder has no locale: the engine then reads the
      // prompt byte by byte and every accented letter reaches the model broken
      // ("religiÃ³n"), which it copies into its answers. Force UTF-8.
      env: {
        ...process.env,
        LANG: UTF8_LOCALE,
        LC_ALL: UTF8_LOCALE,
        LC_CTYPE: UTF8_LOCALE,
      },
    });
    // Decode across chunks: a letter split between two reads stays whole.
    const decoder = new StringDecoder("utf8");
    this.child.stdout.on("data", (chunk) => this.onData(decoder.write(chunk)));
    this.child.stderr.on("data", (chunk) => {
      this.errors = (this.errors + chunk.toString()).slice(-3000);
    });
    this.child.on("error", (error) => {
      this.alive = false;
      this.fail(
        new Error("El motor de visión no pudo arrancar: " + error.message),
      );
    });
    this.child.on("close", (code) => {
      this.alive = false;
      const detail = (this.errors || this.buffer).slice(-1200);
      this.fail(
        new Error(
          "El motor de visión se cerró" +
            (code == null ? "" : ` (código ${code})`) +
            (detail ? ": " + detail : "."),
        ),
      );
    });
    this.ready = this.waitForPrompt(180_000);
    this.ready.catch(() => this.close());
  }

  /** Receives the output so far while an answer is being generated. */
  onPartial: ((output: string) => void) | null = null;

  private onData(chunk: string) {
    if (!this.alive) return;
    this.buffer += chunk;
    this.onPartial?.(this.buffer);
    if (this.buffer.length > MAX_OUTPUT) {
      this.fail(new Error("La salida del motor de visión es demasiado grande."));
      return;
    }
    this.checkPrompt();
  }

  private checkPrompt() {
    if (!this.pending) return;
    const marker = this.buffer.lastIndexOf("\n> ");
    if (marker < 0) return;
    const output = this.buffer.slice(0, marker);
    this.buffer = this.buffer.slice(marker + 3);
    this.settle(null, output);
  }

  private settle(error: Error | null, output = "") {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (pending.abort)
      pending.signal?.removeEventListener("abort", pending.abort);
    if (error) pending.reject(error);
    else pending.resolve(output);
  }

  private fail(error: Error) {
    if (this.pending) this.settle(error);
    this.close();
  }

  private waitForPrompt(timeoutMs: number, signal?: AbortSignal) {
    if (!this.alive) return Promise.reject(new Error("Motor de visión cerrado."));
    if (this.pending) return Promise.reject(new Error("Inferencia ya en curso."));
    return new Promise<string>((resolve, reject) => {
      const abort = () => {
        this.settle(new Error("Análisis cancelado."));
        this.close();
      };
      const timer = setTimeout(() => {
        this.settle(
          new Error("El motor de visión agotó el tiempo de espera."),
        );
        this.close();
      }, timeoutMs);
      this.pending = { resolve, reject, timer, abort, signal };
      signal?.addEventListener("abort", abort, { once: true });
      this.checkPrompt();
      if (signal?.aborted) abort();
    });
  }

  private command(line: string, signal: AbortSignal) {
    this.buffer = "";
    const prompt = this.waitForPrompt(10 * 60_000, signal);
    try {
      this.child.stdin.write(line + "\n");
    } catch (error) {
      this.fail(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    return prompt;
  }

  async run(
    image: string,
    prompt: string,
    signal: AbortSignal,
    onPartial?: (output: string) => void,
  ) {
    await this.ready;
    if (!this.alive) throw new Error("Motor de visión cerrado.");
    if (signal.aborted) throw new Error("Análisis cancelado.");
    let line = prompt.replace(/\r?\n/g, " ").replace(/\0/g, "").trim();
    if (!line) throw new Error("El prompt de visión está vacío.");
    if (line.startsWith("/")) line = " " + line;
    if (line.length > 100_000)
      throw new Error("El prompt de visión supera el límite local.");
    await this.command("/clear", signal);
    await this.command("/image " + image, signal);
    // The engine first echoes the prompt (with its example answers and the
    // list of allowed tags), then a blank line, then the answer: only what
    // follows that boundary is shown while it is written.
    this.onPartial = onPartial
      ? (output) => {
          const boundary = output.indexOf("\n\n");
          if (boundary >= 0) onPartial(output.slice(boundary + 2));
        }
      : null;
    try {
      const raw = await this.command(line, signal);
      return extractChatAnswer(raw, line);
    } finally {
      this.onPartial = null;
    }
  }

  close() {
    this.alive = false;
    if (this.pending)
      this.settle(new Error("El motor de visión se ha detenido."));
    this.child.kill();
  }
}

/** Structured modes constrain the output to the shape needed by the caller. */
export type LlamaMode = "text" | "json" | "value" | "regions" | "heritage";

type Slot = {
  key: string;
  modelId: string;
  mode: LlamaMode;
  session: LlamaSession | null;
  busy: boolean;
  idle?: ReturnType<typeof setTimeout>;
};

type Waiter = {
  assigned?: Slot;
  key: string;
  modelId: string;
  mode: LlamaMode;
  resolve: (slot: Slot) => void;
  reject: (error: Error) => void;
};

/**
 * Keeps one chat process per concurrent slot instead of reloading the model for
 * every cell. Slots are keyed by model/profile/task format, so text descriptions
 * and JSON-constrained classifications can use separate processes up to the
 * profile's memory/job limit. Sessions are closed after a minute of inactivity.
 */
export class LlamaPool {
  slots: Slot[] = [];
  waiting: Waiter[] = [];
  closed = false;

  constructor(
    public repo: Repository,
    public models: Models,
  ) {}

  private settings() {
    return this.repo.getSettings();
  }

  private maxSessions() {
    const settings = this.settings(),
      cap =
        settings.profile === "light"
          ? 1
          : settings.profile === "balanced"
            ? 2
            : 4;
    return Math.max(1, Math.min(cap, settings.parallelJobs, 4));
  }

  private keyFor(modelId: string, mode: LlamaMode) {
    const settings = this.settings();
    return JSON.stringify({
      modelId,
      revision: this.models.get(modelId).revision,
      profile: settings.profile,
      device: settings.device,
      mode,
    });
  }

  private retire(slot: Slot, refill = true) {
    const index = this.slots.indexOf(slot);
    if (index >= 0) this.slots.splice(index, 1);
    if (slot.idle) clearTimeout(slot.idle);
    slot.session?.close();
    slot.session = null;
    if (refill) this.fill();
  }

  private armIdle(slot: Slot) {
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = setTimeout(() => {
      if (!this.closed && !slot.busy) this.retire(slot);
    }, 60_000);
    slot.idle.unref?.();
  }

  private async create(slot: Slot) {
    if (this.closed) throw new Error("El motor de visión está cerrado.");
    const executable = await this.models.runtimeExecutable(),
      directory = this.models.directory(slot.modelId),
      model = this.models.get(slot.modelId),
      settings = this.settings();
    if (this.closed || !this.slots.includes(slot))
      throw new Error("Análisis cancelado antes de iniciar el motor.");
    const weights = model.files.find(
        (file) =>
          file.path.endsWith(".gguf") && !file.path.startsWith("mmproj"),
      ),
      projector = model.files.find((file) => file.path.startsWith("mmproj"));
    if (!weights || !projector)
      throw new Error("Modelo de visión incompleto.");
    const threads =
      settings.profile === "light"
        ? "1"
        : settings.profile === "balanced"
          ? "2"
          : "4";
    const args = [
      "-m",
      path.join(directory, weights.path),
      "--mmproj",
      path.join(directory, projector.path),
      "--image-max-tokens",
      "280",
      // Room enough that an answer is never cut: a long description or
      // transcription ends on its own well before this (the old 512 cut them).
      "-n",
      slot.mode === "json" ? "512" : "4096",
      "--temp",
      slot.mode === "regions" ? "0.2" : "0",
      "-c",
      slot.mode === "json" ? "4096" : "8192",
      "-t",
      threads,
      "--log-verbosity",
      "0",
      "-ngl",
      settings.device === "cpu" ? "0" : "99",
    ];
    if (slot.mode === "json")
      args.push(
        "--json-schema",
        JSON.stringify({ type: "array", items: { type: "string" } }),
      );
    else if (slot.mode === "value")
      args.push(
        "--json-schema",
        JSON.stringify({
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        }),
      );
    else if (slot.mode === "heritage")
      args.push("--json-schema", JSON.stringify(HERITAGE_SUGGEST_SCHEMA));
    else if (slot.mode === "regions")
      args.push(
        "--json-schema",
        JSON.stringify({
          type: "object",
          properties: {
            regions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  box: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 },
                  tags: { type: "array", items: { type: "integer" }, minItems: 1 },
                },
                required: ["box", "tags"],
              },
            },
          },
          required: ["regions"],
        }),
      );
    const session = new LlamaSession(executable, args);
    slot.session = session;
    try {
      await session.ready;
      if (this.closed || !this.slots.includes(slot)) {
        session.close();
        throw new Error("El motor de visión está cerrado.");
      }
      slot.session = session;
    } catch (error) {
      session.close();
      throw error;
    }
  }

  private fill() {
    if (this.closed) return;
    while (this.waiting.length) {
      const waiter = this.waiting[0],
        free = this.slots.find(
          (slot) => !slot.busy && slot.key === waiter.key,
        );
      if (free) {
        free.busy = true;
        if (free.idle) clearTimeout(free.idle);
        free.idle = undefined;
        this.waiting.shift()!;
        waiter.resolve(free);
        continue;
      }
      if (this.slots.length < this.maxSessions()) {
        const slot: Slot = {
          key: waiter.key,
          modelId: waiter.modelId,
          mode: waiter.mode,
          session: null,
          busy: true,
        };
        this.slots.push(slot);
        waiter.assigned = slot;
        this.waiting.shift()!;
        void this.create(slot).then(
          () => waiter.resolve(slot),
          (error) => {
            const index = this.slots.indexOf(slot);
            if (index >= 0) this.slots.splice(index, 1);
            waiter.reject(
              error instanceof Error ? error : new Error(String(error)),
            );
            this.fill();
          },
        );
        continue;
      }
      // Capacity is full. Evict an idle session for another key rather than
      // blocking the new task forever after a model/task change.
      const idle = this.slots.find((slot) => !slot.busy);
      if (idle) {
        this.retire(idle, false);
        continue;
      }
      return;
    }
  }

  private acquire(waiter: Waiter, signal?: AbortSignal): Promise<Slot> {
    if (this.closed)
      return Promise.reject(new Error("El motor de visión está cerrado."));
    return new Promise((resolve, reject) => {
      let settled=false;
      const cleanup=()=>signal?.removeEventListener("abort",abort);
      const entry:Waiter={...waiter,resolve:slot=>{if(settled){this.retire(slot);return;}settled=true;cleanup();resolve(slot)},reject:error=>{if(settled)return;settled=true;cleanup();reject(error)}};
      const abort=()=>{if(settled)return;settled=true;cleanup();const index=this.waiting.indexOf(entry);if(index>=0)this.waiting.splice(index,1);if(entry.assigned)this.retire(entry.assigned);reject(new Error("Análisis cancelado."));this.fill();};
      signal?.addEventListener("abort",abort,{once:true});
      if(signal?.aborted){abort();return;}
      this.waiting.push(entry);
      this.fill();
    });
  }

  private release(slot: Slot) {
    if (!this.slots.includes(slot)) return;
    slot.busy = false;
    this.armIdle(slot);
    this.fill();
  }

  async describe(
    modelId: string,
    image: string,
    prompt: string,
    signal: AbortSignal,
    mode: LlamaMode = "text",
    onPartial?: (output: string) => void,
  ) {
    if (signal.aborted) throw new Error("Análisis cancelado.");
    const slot = await this.acquire({
      key: this.keyFor(modelId, mode),
      modelId,
      mode,
      resolve: () => {},
      reject: () => {},
    },signal);
    try {
      if (!slot.session)
        throw new Error("No se pudo iniciar el motor de visión.");
      const answer = await slot.session.run(image, prompt, signal, onPartial);
      // A JSON-constrained session keeps its grammar finished after the first
      // answer, and every later answer comes back empty: start a fresh one.
      if (mode !== "text") this.retire(slot);
      return answer;
    } catch (error) {
      this.retire(slot, false);
      throw error;
    } finally {
      this.release(slot);
    }
  }

  close() {
    this.closed = true;
    for (const waiter of this.waiting.splice(0))
      waiter.reject(new Error("El motor de visión está cerrado."));
    for (const slot of this.slots) {
      if (slot.idle) clearTimeout(slot.idle);
      slot.session?.close();
    }
    this.slots = [];
  }
}
