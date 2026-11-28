// The finished images of «Antes y ahora», on raw RGB pixels: each layer is
// laid on the reference through its transform (sampled backwards, bilinear),
// panels are cut from the area compared, and the frame and texts are drawn
// by librsvg from the same layout the page uses.
import sharp, { type Sharp } from "sharp";
import {
  apply,
  chronology,
  cutoutMaskSvg,
  type Cutout,
  designArea,
  designLayout,
  dividerWeight,
  fitTransform,
  invert,
  layerTransforms,
  layoutSvg,
  type DesignSettings,
  type Layout,
  type Mat3,
  type PanelView,
  type PointPair,
  type Rect,
  type ThenNowComposition,
  type ThenNowLayer,
} from "../../shared/thenNow";

export type Img = { w: number; h: number; data: Uint8ClampedArray };
const EMPTY: [number, number, number] = [30, 30, 30];

export async function toImg(pipeline: Sharp): Promise<Img> {
  const { data, info } = await pipeline.removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  if (info.channels === 3) return { w: info.width, h: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
  const out = new Uint8ClampedArray(info.width * info.height * 3);
  for (let i = 0, j = 0; i < info.width * info.height; i++, j += info.channels) out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = data[j];
  return { w: info.width, h: info.height, data: out };
}
export const fromImg = (img: Img) => sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.w, height: img.h, channels: 3 } });

/** Reads a layer's pixel at reference coordinates; false where the layer does not reach. */
type Sampler = (rx: number, ry: number, out: Float32Array, at: number) => boolean;
function sampler(img: Img, layer: ThenNowLayer, toRef: Mat3): Sampler {
  const inv = invert(toRef);
  const sx = img.w / layer.width,
    sy = img.h / layer.height;
  const d = img.data,
    W = img.w,
    H = img.h;
  if (!inv) return () => false;
  const [a, b, c, e, f, g, h, i, j] = inv;
  return (rx, ry, out, at) => {
    const w = h * rx + i * ry + j;
    if (w <= 0) return false;
    const fx = ((a * rx + b * ry + c) / w) * sx - 0.5,
      fy = ((e * rx + f * ry + g) / w) * sy - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > W - 0.5 || fy > H - 0.5) return false;
    const cx = fx < 0 ? 0 : fx > W - 1 ? W - 1 : fx,
      cy = fy < 0 ? 0 : fy > H - 1 ? H - 1 : fy;
    const x0 = Math.floor(cx),
      y0 = Math.floor(cy),
      x1 = x0 + 1 < W ? x0 + 1 : x0,
      y1 = y0 + 1 < H ? y0 + 1 : y0;
    const ax = cx - x0,
      ay = cy - y0;
    const p00 = (y0 * W + x0) * 3,
      p10 = (y0 * W + x1) * 3,
      p01 = (y1 * W + x0) * 3,
      p11 = (y1 * W + x1) * 3;
    for (let k = 0; k < 3; k++)
      out[at + k] = (1 - ay) * ((1 - ax) * d[p00 + k] + ax * d[p10 + k]) + ay * ((1 - ax) * d[p01 + k] + ax * d[p11 + k]);
    return true;
  };
}

export type Scene = {
  layers: ThenNowLayer[];
  images: Img[];
  transforms: Mat3[];
  /** The area compared, as fractions of the reference. */
  crop: Rect;
};
/** The composition ready to draw: what its design shows of the reference. */
export function scene(c: ThenNowComposition, images: Img[]): Scene {
  const transforms = layerTransforms(c.layers);
  return { layers: c.layers, images, transforms, crop: designArea(c, transforms) };
}

/** Draws one panel: the area compared, as the view says, at the panel's size. */
export function renderPanel(
  s: Scene,
  view: PanelView | { kind: "blend"; a: number; b: number; t: number },
  width: number,
  height: number,
  /** For a cutout: its mask at the panel's size (0-255, one byte a pixel). */
  mask?: Uint8Array,
): Img {
  const ref = s.layers[0];
  const out = new Uint8ClampedArray(width * height * 3);
  const samplers = s.layers.map((l, i) => sampler(s.images[i], l, s.transforms[i]));
  const A = new Float32Array(3),
    B = new Float32Array(3);
  const rx0 = s.crop.x * ref.width,
    ry0 = s.crop.y * ref.height,
    kx = (s.crop.w * ref.width) / width,
    ky = (s.crop.h * ref.height) / height;
  const weight = view.kind === "divider" ? dividerWeight({ w: width, h: height }, view.angle, view.split, view.feather) : null;
  const win =
    view.kind === "window"
      ? { x0: view.window.x * width, y0: view.window.y * height, x1: (view.window.x + view.window.w) * width, y1: (view.window.y + view.window.h) * height }
      : null;
  for (let y = 0; y < height; y++) {
    const ry = ry0 + (y + 0.5) * ky;
    for (let x = 0; x < width; x++) {
      const rx = rx0 + (x + 0.5) * kx;
      const o = (y * width + x) * 3;
      let r: number = EMPTY[0],
        g: number = EMPTY[1],
        bl: number = EMPTY[2];
      if (view.kind === "layer") {
        if (samplers[view.layer](rx, ry, A, 0)) (r = A[0]), (g = A[1]), (bl = A[2]);
      } else if (view.kind === "divider" || view.kind === "blend") {
        const t = weight ? weight(x + 0.5, y + 0.5) : (view as { t: number }).t;
        const hasA = samplers[view.a](rx, ry, A, 0);
        const hasB = samplers[view.b](rx, ry, B, 0);
        // Where one image does not reach, the other is shown.
        if (hasA && hasB) (r = A[0] + (B[0] - A[0]) * t), (g = A[1] + (B[1] - A[1]) * t), (bl = A[2] + (B[2] - A[2]) * t);
        else if (hasA) (r = A[0]), (g = A[1]), (bl = A[2]);
        else if (hasB) (r = B[0]), (g = B[1]), (bl = B[2]);
      } else if (view.kind === "cutout") {
        if (samplers[view.base](rx, ry, A, 0)) (r = A[0]), (g = A[1]), (bl = A[2]);
        const m = mask ? (mask[y * width + x] / 255) * view.cutout.opacity : 0;
        if (m > 0.002 && samplers[view.overlay](rx, ry, B, 0)) (r += (B[0] - r) * m), (g += (B[1] - g) * m), (bl += (B[2] - bl) * m);
      } else if (view.kind === "window" && win) {
        const px = x + 0.5,
          py = y + 0.5;
        const inside = px >= win.x0 && px < win.x1 && py >= win.y0 && py < win.y1;
        if (inside) {
          if (samplers[view.inset](rx, ry, A, 0) || samplers[view.base](rx, ry, A, 0)) (r = A[0]), (g = A[1]), (bl = A[2]);
        } else {
          if (samplers[view.base](rx, ry, A, 0)) (r = A[0]), (g = A[1]), (bl = A[2]);
          // Distance to the window, to draw its white edge and the shadow it casts (a little lower).
          const dx = Math.max(win.x0 - px, 0, px - win.x1),
            dy = Math.max(win.y0 - py, 0, py - win.y1);
          const dist = Math.hypot(dx, dy);
          if (dist < view.border) (r = 250), (g = 249), (bl = 245);
          else {
            const sdx = Math.max(win.x0 - px, 0, px - win.x1),
              sdy = Math.max(win.y0 + view.shadow * 0.35 - py, 0, py - (win.y1 + view.shadow * 0.35));
            const sd = Math.hypot(sdx, sdy) - view.border;
            if (sd < view.shadow) {
              const k = 1 - 0.5 * (1 - Math.max(0, sd) / view.shadow) ** 2;
              r *= k;
              g *= k;
              bl *= k;
            }
          }
        }
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = bl;
    }
  }
  return { w: width, h: height, data: out };
}

function paste(canvas: Img, panel: Img, left: number, top: number) {
  for (let y = 0; y < panel.h; y++) {
    const ty = top + y;
    if (ty < 0 || ty >= canvas.h) continue;
    const from = y * panel.w * 3;
    const x0 = Math.max(0, -left),
      x1 = Math.min(panel.w, canvas.w - left);
    if (x1 <= x0) continue;
    canvas.data.set(panel.data.subarray(from + x0 * 3, from + x1 * 3), (ty * canvas.w + left + x0) * 3);
  }
}
/** A cutout's mask, rendered by librsvg from the same SVG the page uses. */
export async function cutoutMask(c: Cutout, w: number, h: number): Promise<Uint8Array> {
  const { data, info } = await sharp(Buffer.from(cutoutMaskSvg(c, w, h))).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  if (info.width === w && info.height === h) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const resized = await sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } }).resize(w, h, { fit: "fill" }).raw().toBuffer();
  return new Uint8Array(resized.buffer, resized.byteOffset, resized.byteLength);
}
/** The aspect (width/height) of the area compared, in reference pixels. */
export const aspectOf = (s: Scene) => (s.crop.w * s.layers[0].width) / (s.crop.h * s.layers[0].height);

/** Renders a layout: the frame (SVG), the panels, then the lines and texts (SVG). */
export async function renderLayout(s: Scene, layout: Layout, override?: (view: PanelView, index: number) => PanelView | { kind: "blend"; a: number; b: number; t: number }): Promise<Sharp> {
  const canvas = await toImg(sharp(Buffer.from(layoutSvg(layout, "under"))));
  let index = 0;
  for (const it of layout.items) {
    if (it.kind !== "panel") continue;
    const left = Math.round(it.box.x),
      top = Math.round(it.box.y),
      w = Math.max(1, Math.round(it.box.x + it.box.w) - left),
      h = Math.max(1, Math.round(it.box.y + it.box.h) - top);
    const view = override ? override(it.view, index) : it.view;
    const mask = view.kind === "cutout" ? await cutoutMask(view.cutout, w, h) : undefined;
    paste(canvas, renderPanel(s, view, w, h, mask), left, top);
    index++;
  }
  return fromImg(canvas).composite([{ input: Buffer.from(layoutSvg(layout, "over")), left: 0, top: 0 }]);
}

export function layoutFor(c: ThenNowComposition, s: Scene, longSide: number, design: DesignSettings = c.design): Layout {
  return designLayout(c.layers, design, aspectOf(s), longSide);
}

/**
 * The frames of an animation: the divider sweeping across and back, or a
 * fade through every image, with a pause on each.
 */
export async function animationFrames(c: ThenNowComposition, s: Scene, kind: "sweep" | "fade", longSide: number, fadeSteps = 10): Promise<{ frames: Buffer[]; delay: number[] }> {
  const frames: Buffer[] = [],
    delay: number[] = [];
  const encode = async (p: Sharp) => p.png({ compressionLevel: 1 }).toBuffer();
  if (kind === "sweep") {
    const steps = 20;
    // Ease in and out, from 8 % to 92 % and back, pausing at each end.
    const at = (k: number) => 0.08 + 0.84 * (0.5 - 0.5 * Math.cos(Math.PI * k));
    const positions = [...Array.from({ length: steps + 1 }, (_, i) => at(i / steps)), ...Array.from({ length: steps - 1 }, (_, i) => at(1 - (i + 1) / steps))];
    for (const [i, split] of positions.entries()) {
      const moved = designLayout(c.layers, { ...c.design, template: "divider", split }, aspectOf(s), longSide);
      frames.push(await encode(await renderLayout(s, moved)));
      delay.push(i === 0 || i === steps ? 700 : 50);
    }
    return { frames, delay };
  }
  // A cutout fades in and out over the other image, like a ghost.
  if (c.design.template === "cutout") {
    const layout = designLayout(c.layers, c.design, aspectOf(s), longSide);
    const steps = Math.max(6, fadeSteps);
    const levels = [...Array.from({ length: steps + 1 }, (_, i) => i / steps), ...Array.from({ length: steps - 1 }, (_, i) => 1 - (i + 1) / steps)];
    for (const [i, k] of levels.entries()) {
      frames.push(
        await encode(
          await renderLayout(s, layout, (view) => (view.kind === "cutout" ? { ...view, cutout: { ...view.cutout, opacity: view.cutout.opacity * (0.5 - 0.5 * Math.cos(Math.PI * k)) } } : view)),
        ),
      );
      delay.push(i === 0 || i === steps ? 1200 : 70);
    }
    return { frames, delay };
  }
  // A fade: each image, then the blend into the next.
  const n = c.layers.length;
  const base = designLayout(c.layers, { ...c.design, template: "divider", labels: false, line: false }, aspectOf(s), longSide);
  const panel = base.items.find((i) => i.kind === "panel")!;
  const withLabel = (text: string): Layout => {
    if (!c.design.labels || !text || panel.kind !== "panel") return base;
    const size = Math.max(14, panel.box.w * 0.028);
    return {
      ...base,
      items: [
        ...base.items,
        { kind: "text", x: panel.box.x + size * 0.8, y: panel.box.y + size * 1.9, text, size, color: "#fff", anchor: "start", weight: 600, pill: { fill: "rgba(0,0,0,0.55)", color: "#fff" } },
      ],
    };
  };
  const steps = fadeSteps;
  // Through time, then back to the start.
  const order = chronology(c.layers);
  for (let k = 0; k < n; k++) {
    const i = order[k],
      next = order[(k + 1) % n];
    frames.push(await encode(await renderLayout(s, withLabel(c.layers[i].label), () => ({ kind: "blend", a: i, b: next, t: 0 }))));
    delay.push(1400);
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      frames.push(await encode(await renderLayout(s, withLabel(t < 0.5 ? c.layers[i].label : c.layers[next].label), () => ({ kind: "blend", a: i, b: next, t }))));
      delay.push(60);
    }
  }
  return { frames, delay };
}

// ------------------------------------------------------------ refinement

function grey(img: Img): Float32Array {
  const g = new Float32Array(img.w * img.h);
  for (let i = 0, j = 0; i < g.length; i++, j += 3) g[i] = 0.299 * img.data[j] + 0.587 * img.data[j + 1] + 0.114 * img.data[j + 2];
  return g;
}
/** Gradient magnitude (Sobel): edges match between an old print and a new photograph better than tones do. */
function gradient(g: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      out[i] = Math.sqrt(gx * gx + gy * gy);
    }
  return out;
}

export type Refined = { points: PointPair[]; moved: (number | null)[] };

/** Normalised cross-correlation of a template with an image around a centre, for every shift in ±search. */
function correlate(T: Float32Array, norm: number, G: Float32Array, W: number, cx: number, cy: number, patch: number, search: number): Float32Array {
  const size = (2 * patch + 1) ** 2,
    side = 2 * search + 1;
  const scores = new Float32Array(side * side);
  for (let oy = -search; oy <= search; oy++)
    for (let ox = -search; ox <= search; ox++) {
      let m = 0;
      for (let dy = -patch; dy <= patch; dy++) {
        const row = (cy + oy + dy) * W + cx + ox;
        for (let dx = -patch; dx <= patch; dx++) m += G[row + dx];
      }
      m /= size;
      let num = 0,
        den = 0;
      for (let dy = -patch, t = 0; dy <= patch; dy++) {
        const row = (cy + oy + dy) * W + cx + ox;
        for (let dx = -patch; dx <= patch; dx++, t++) {
          const v = G[row + dx] - m;
          num += T[t] * v;
          den += v * v;
        }
      }
      scores[(oy + search) * side + ox + search] = den > 0 ? num / Math.sqrt(norm * den) : 0;
    }
  return scores;
}

/**
 * Moves each point of the image (not the reference's) to where the patch
 * around the reference point matches best, within a small window: the image
 * is first laid on the reference with the current points, so the patches are
 * compared at the same scale and angle. Needs two pairs or more.
 *
 * A point is left where it was when the match would be a guess: on a flat
 * patch (sky, a wall), on a straight edge (it could slide along it), when
 * the best match is weak, or when another place a few pixels away matches
 * almost as well.
 */
export function refinePoints(refImg: Img, ref: ThenNowLayer, img: Img, layer: ThenNowLayer, rounds = 2): Refined {
  let points = layer.points.map((p) => ({ ref: [...p.ref] as [number, number], img: [...p.img] as [number, number] }));
  const moved: (number | null)[] = points.map(() => null);
  if (points.length < 2) return { points, moved };
  const W = refImg.w,
    H = refImg.h;
  const k = W / ref.width; // reference pixels → analysis pixels
  const grey0 = grey(refImg);
  const R = gradient(grey0, W, H);
  const base = Math.max(8, Math.round(Math.min(W, H) * 0.022)),
    search = Math.max(10, Math.round(Math.min(W, H) * 0.035));
  /** How corner-like a patch of the reference is: the smaller eigenvalue of its structure tensor, and its ratio to the larger. */
  const corner = (cx: number, cy: number, patch: number) => {
    let a = 0,
      b = 0,
      c = 0;
    for (let y = cy - patch; y <= cy + patch; y++)
      for (let x = cx - patch; x <= cx + patch; x++) {
        const i = y * W + x;
        const gx = grey0[i + 1] - grey0[i - 1],
          gy = grey0[i + W] - grey0[i - W];
        a += gx * gx;
        b += gx * gy;
        c += gy * gy;
      }
    const n = (2 * patch + 1) ** 2;
    (a /= n), (b /= n), (c /= n);
    const tr = a + c,
      det = a * c - b * b,
      disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const max = tr / 2 + disc,
      min = tr / 2 - disc;
    return { min, ratio: max > 0 ? min / max : 0 };
  };
  for (let round = 0; round < rounds; round++) {
    const toRef = fitTransform(points, { w: layer.width, h: layer.height }, { w: ref.width, h: ref.height });
    const inv = invert(toRef);
    if (!inv) break;
    // The image laid on the reference, at the analysis size (black where it does not reach).
    const warped = new Float32Array(W * H);
    const sample = sampler(img, layer, toRef);
    const px = new Float32Array(3);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        warped[y * W + x] = sample((x + 0.5) / k, (y + 0.5) / k, px, 0) ? 0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2] : 0;
    const G = gradient(warped, W, H);
    points = points.map((p, n) => {
      // The reference point, continuous and as the pixel it falls in.
      const fx0 = p.ref[0] * W - 0.5,
        fy0 = p.ref[1] * H - 0.5;
      const cx = Math.round(fx0),
        cy = Math.round(fy0);
      for (const patch of [base, base * 2]) {
        if (cx - patch - search < 2 || cy - patch - search < 2 || cx + patch + search >= W - 2 || cy + patch + search >= H - 2) continue;
        const shape = corner(cx, cy, patch);
        // Flat, or a straight edge only: try a larger patch, then give up.
        if (shape.min < 25 || shape.ratio < 0.12) continue;
        const size = (2 * patch + 1) ** 2;
        const T = new Float32Array(size);
        let mean = 0;
        for (let dy = -patch, t = 0; dy <= patch; dy++) for (let dx = -patch; dx <= patch; dx++, t++) mean += T[t] = R[(cy + dy) * W + cx + dx];
        mean /= size;
        let norm = 0;
        for (let t = 0; t < size; t++) norm += (T[t] -= mean) ** 2;
        if (norm <= 0) continue;
        const scores = correlate(T, norm, G, W, cx, cy, patch, search);
        const side = 2 * search + 1;
        let best = -1,
          bx = 0,
          by = 0;
        for (let oy = -search; oy <= search; oy++)
          for (let ox = -search; ox <= search; ox++) {
            const v = scores[(oy + search) * side + ox + search];
            if (v > best) (best = v), (bx = ox), (by = oy);
          }
        // Another place 3 px or more away that matches almost as well: ambiguous.
        let rival = -1;
        for (let oy = -search; oy <= search; oy++)
          for (let ox = -search; ox <= search; ox++)
            if (Math.max(Math.abs(ox - bx), Math.abs(oy - by)) >= 3) rival = Math.max(rival, scores[(oy + search) * side + ox + search]);
        if (best < 0.5 || best - rival < 0.04 || Math.abs(bx) === search || Math.abs(by) === search) break;
        // Sub-pixel: a parabola through the best score and its neighbours.
        const at = (ox: number, oy: number) => scores[(oy + search) * side + ox + search];
        const sub = (l: number, c: number, r: number) => (l - 2 * c + r < 0 ? (0.5 * (l - r)) / (l - 2 * c + r) : 0);
        const dx = bx + Math.max(-0.5, Math.min(0.5, sub(at(bx - 1, by), best, at(bx + 1, by)))),
          dy = by + Math.max(-0.5, Math.min(0.5, sub(at(bx, by - 1), best, at(bx, by + 1))));
        const [ix, iy] = apply(inv, (fx0 + 0.5 + dx) / k, (fy0 + 0.5 + dy) / k);
        moved[n] = (moved[n] ?? 0) + Math.hypot(dx, dy) / k;
        return { ref: p.ref, img: [Math.min(1, Math.max(0, ix / layer.width)), Math.min(1, Math.max(0, iy / layer.height))] as [number, number] };
      }
      return p;
    });
  }
  return { points, moved };
}
