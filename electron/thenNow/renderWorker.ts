// The renderer of «Antes y ahora», in a thread of its own: laying large
// photographs on each other pixel by pixel takes a moment and must not hold
// up the collection's queries. Decoded images are kept for the next preview.
import { parentPort } from "node:worker_threads";
import fs from "node:fs/promises";
import sharp from "sharp";
import { orientedImage } from "../import/images";
import type { ImageView } from "../../shared/imageRotation";
import type { ThenNowComposition } from "../../shared/thenNow";
import { animationFrames, layoutFor, refinePoints, renderLayout, scene, toImg, type Img } from "./render";

export type RenderSource = { kind: "asset"; path: string; view: ImageView } | { kind: "file"; path: string };
export type ThenNowJob =
  | {
      type: "render";
      sources: RenderSource[];
      composition: ThenNowComposition;
      longSide: number;
      output: string;
      format: "png" | "jpeg" | "webp" | "gif";
      animation?: "sweep" | "fade" | null;
      /** Faster, larger files: previews. */
      draft?: boolean;
    }
  | { type: "refine"; sources: RenderSource[]; composition: ThenNowComposition; layer: number };

const cache = new Map<string, Img>();
async function load(src: RenderSource, maxSide: number): Promise<Img> {
  const { mtimeMs, size } = await fs.stat(src.path);
  // Sizes are rounded up to steps, so a preview and the next share the decode.
  const step = maxSide <= 1400 ? 1400 : maxSide <= 2600 ? 2600 : 4200;
  const key = JSON.stringify([src, mtimeMs, size, step]);
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const pipeline = src.kind === "asset" ? await orientedImage(src.path, src.view) : sharp(src.path).rotate();
  const img = await toImg(pipeline.resize(step, step, { fit: "inside", withoutEnlargement: true, kernel: "lanczos3" }));
  cache.set(key, img);
  // A few large images at most.
  while (cache.size > 8) cache.delete(cache.keys().next().value!);
  return img;
}

async function run(job: ThenNowJob) {
  const c = job.composition;
  if (job.type === "refine") {
    const [refImg, img] = await Promise.all([load(job.sources[0], 900), load(job.sources[job.layer], 1400)]);
    // The reference at a fixed analysis size (about 900 px): patches and windows are measured on it.
    const analysis = await toImg(
      sharp(Buffer.from(refImg.data.buffer, refImg.data.byteOffset, refImg.data.byteLength), { raw: { width: refImg.w, height: refImg.h, channels: 3 } }).resize(900, 900, {
        fit: "inside",
        withoutEnlargement: true,
      }),
    );
    return refinePoints(analysis, c.layers[0], img, c.layers[job.layer]);
  }
  // Detail enough for the panels: the area compared may be a part of the reference.
  const decodeSide = Math.min(4200, Math.ceil(job.longSide * 1.15));
  const images = await Promise.all(job.sources.map((s) => load(s, decodeSide)));
  const sc = scene(c, images);
  if (job.animation) {
    // A fade changes every pixel of every frame, which GIF stores badly: a
    // GIF fade is made smaller and with fewer steps (WebP keeps them all).
    const gifFade = job.format !== "webp" && job.animation === "fade";
    const { frames, delay } = await animationFrames(c, sc, job.animation, gifFade ? Math.min(800, job.longSide) : job.longSide, gifFade ? 6 : 10);
    const joined = sharp(frames, { join: { animated: true } });
    const out =
      job.format === "webp"
        ? joined.webp({ quality: 82, loop: 0, delay })
        : joined.gif({ loop: 0, delay, effort: job.draft ? 1 : 3, dither: 0.3, interFrameMaxError: 6, interPaletteMaxError: 8 });
    const info = await out.toFile(job.output);
    return { width: info.width, height: frames.length ? info.height : 0, frames: frames.length };
  }
  const layout = layoutFor(c, sc, job.longSide);
  const image = await renderLayout(sc, layout);
  const encoded =
    job.format === "jpeg"
      ? image.jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
      : job.format === "webp"
        ? image.webp({ quality: 90 })
        : image.png({ compressionLevel: job.draft ? 1 : 6 });
  await encoded.toFile(job.output);
  return { width: layout.width, height: layout.height };
}

parentPort?.on("message", async ({ id, job }: { id: number; job: ThenNowJob }) => {
  try {
    parentPort!.postMessage({ id, ok: true, result: await run(job) });
  } catch (error) {
    parentPort!.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
