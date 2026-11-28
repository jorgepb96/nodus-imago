// «Antes y ahora» on the service side: the store, and the renderer thread
// that draws previews, exports and refines alignment points.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Repository } from "../db/repository";
import { normaliseComposition, type PointPair, type ThenNowComposition } from "../../shared/thenNow";
import { ThenNowStore } from "./store";
import type { ThenNowJob } from "./renderWorker";

export class ThenNow {
  store: ThenNowStore;
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private next = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private repo: Repository,
    private workerFile: string,
  ) {
    this.store = new ThenNowStore(repo);
  }
  private get staging() {
    return path.join(this.repo.root, "staging", "then-now");
  }

  private run<T>(job: ThenNowJob): Promise<T> {
    clearTimeout(this.idle);
    if (!this.worker) {
      const worker = new Worker(this.workerFile);
      this.worker = worker;
      worker.on("message", (m: { id: number; ok: boolean; result?: unknown; error?: string }) => {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.ok) p?.resolve(m.result);
        else p?.reject(new Error(m.error));
      });
      const fail = (error: Error) => {
        if (this.worker !== worker) return;
        this.worker = null;
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
      };
      worker.on("error", fail);
      worker.on("exit", () => fail(new Error("El procesador de imágenes se ha detenido.")));
    }
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, job });
    }).finally(() => {
      // Decoded photographs take memory: let them go after a while without work.
      if (this.worker && !this.pending.size) this.idle = setTimeout(() => this.close(), 180_000);
    });
  }
  close() {
    clearTimeout(this.idle);
    const w = this.worker;
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new Error("El procesador de imágenes se ha detenido."));
    this.pending.clear();
    void w?.terminate();
  }

  private sources(c: ThenNowComposition) {
    if (c.layers.length < 2) throw new Error("Hacen falta al menos dos imágenes.");
    return c.layers.map((l) => this.store.source(l.source));
  }
  /** A small render of the design, served as imago://thennow/preview/<name>. */
  async preview(input: { session: string; composition: ThenNowComposition; maxSide?: number }) {
    const c = normaliseComposition(input.composition);
    await fsp.mkdir(this.staging, { recursive: true });
    const name = `${input.session.replace(/[^a-z0-9-]/gi, "").slice(0, 40)}-${Date.now().toString(36)}.png`;
    const output = path.join(this.staging, name);
    const started = Date.now();
    const r = await this.run<{ width: number; height: number }>({
      type: "render",
      sources: this.sources(c),
      composition: c,
      longSide: input.maxSide ?? 1200,
      output,
      format: "png",
      draft: true,
    });
    // The previous previews of this session are no longer shown.
    const prefix = name.slice(0, name.lastIndexOf("-") + 1);
    for (const f of await fsp.readdir(this.staging).catch(() => [] as string[]))
      if (f.startsWith(prefix) && f !== name) void fsp.rm(path.join(this.staging, f), { force: true });
    return { name, width: r.width, height: r.height, ms: Date.now() - started };
  }
  previewFile(name: string) {
    if (!/^[a-z0-9-]{1,80}\.png$/i.test(name)) throw new Error("Vista previa no válida.");
    const file = path.join(this.staging, name);
    if (!fs.existsSync(file)) throw new Error("Vista previa no encontrada.");
    return file;
  }
  async export(input: { composition: ThenNowComposition; target: string; format: "png" | "jpeg" | "webp" | "gif"; animation?: "sweep" | "fade" | null }) {
    const c = normaliseComposition(input.composition);
    const animated = !!input.animation;
    return this.run<{ width: number; height: number; frames?: number }>({
      type: "render",
      sources: this.sources(c),
      composition: c,
      // Animations are kept to a size that shares well.
      longSide: animated ? Math.min(1200, c.design.size) : c.design.size,
      output: input.target,
      format: animated ? (input.format === "webp" ? "webp" : "gif") : input.format,
      animation: input.animation ?? null,
    });
  }
  async refine(input: { composition: ThenNowComposition; layer: number }) {
    const c = normaliseComposition(input.composition);
    if (input.layer < 1 || input.layer >= c.layers.length) throw new Error("Imagen no válida.");
    if (c.layers[input.layer].points.length < 2) throw new Error("Marca al menos dos parejas de puntos antes de afinarlas.");
    return this.run<{ points: PointPair[]; moved: (number | null)[] }>({ type: "refine", sources: this.sources(c), composition: c, layer: input.layer });
  }
}
