// «Antes y ahora»: alignment from point pairs recovers a known warp, the
// divider is the same line in the page and in the export, every template and
// frame lays out inside its image, the renderer lays a warped photograph back
// on its reference, refinement moves rough points onto the right place, and
// compositions keep their files, travel through validation and export.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { Repository } from "../electron/db/repository";
import { ThenNowStore } from "../electron/thenNow/store";
import { animationFrames, cutoutMask, layoutFor, refinePoints, renderLayout, renderPanel, scene, type Img } from "../electron/thenNow/render";
import { schemas } from "../shared/validation";
import {
  DEFAULT_COMPARE,
  DEFAULT_DESIGN,
  IDENTITY,
  alignKind,
  apply,
  chronology,
  commonArea,
  coverTransform,
  creditsLine,
  cutoutBounds,
  cutoutPath,
  insideCutout,
  simplifyOutline,
  designArea,
  designLayout,
  dividerMask,
  dividerSegment,
  dividerWeight,
  fitTransform,
  invert,
  layoutSvg,
  matrix3d,
  mul,
  normaliseComposition,
  residuals,
  yearLabel,
  yearsLine,
  type DesignTemplate,
  type FrameStyle,
  type Mat3,
  type PointPair,
  type ThenNowComposition,
  type ThenNowLayer,
} from "../shared/thenNow";

const close = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≉ ${b} (±${eps})`);
/** A perspective that maps the image (img px) onto the reference (ref px). */
const TRUE_H: Mat3 = [0.82, 0.07, 41, -0.05, 0.9, 23, 0.00012, -0.00009, 1];
const ref = { w: 800, h: 600 },
  img = { w: 1000, h: 700 };
/** Pairs made with a known transform: points on the image, where they land on the reference. */
function pairsFrom(m: Mat3, pts: [number, number][]): PointPair[] {
  return pts.map(([x, y]) => {
    const [rx, ry] = apply(m, x * img.w, y * img.h);
    return { img: [x, y], ref: [rx / ref.w, ry / ref.h] };
  });
}
const layer = (id: string, size: { w: number; h: number }, points: PointPair[] = [], extra: Partial<ThenNowLayer> = {}): ThenNowLayer => ({
  id,
  source: { kind: "file", hash: id.padEnd(64, "0") },
  width: size.w,
  height: size.h,
  label: "",
  caption: id,
  credit: "",
  points,
  ...extra,
});
const composition = (layers: ThenNowLayer[], patch: Partial<ThenNowComposition> = {}): ThenNowComposition => ({
  id: "c1",
  name: "Plaza",
  layers,
  compare: { ...DEFAULT_COMPARE },
  design: { ...DEFAULT_DESIGN },
  createdAt: "",
  updatedAt: "",
  ...patch,
});

// ------------------------------------------------------------ alignment

test("four or more pairs recover a perspective exactly; fewer give the transforms they allow", () => {
  const corners: [number, number][] = [
    [0.1, 0.1],
    [0.9, 0.15],
    [0.85, 0.9],
    [0.12, 0.8],
  ];
  const four = fitTransform(pairsFrom(TRUE_H, corners), img, ref);
  for (const [x, y] of [[0, 0], [500, 350], [1000, 700], [250, 600]]) {
    const [a, b] = apply(four, x, y),
      [c, d] = apply(TRUE_H, x, y);
    close(a, c, 1e-6, "x");
    close(b, d, 1e-6, "y");
  }
  // More pairs, with a little noise: least squares stays within a pixel.
  const many = pairsFrom(TRUE_H, [...corners, [0.5, 0.5], [0.3, 0.6], [0.7, 0.3], [0.45, 0.2]]).map((p, i) => ({
    ...p,
    ref: [p.ref[0] + ((i % 3) - 1) * 0.0004, p.ref[1] + ((i % 2) - 0.5) * 0.0006] as [number, number],
  }));
  const fitted = fitTransform(many, img, ref);
  assert.ok(Math.max(...residuals(fitted, many, img, ref)) < 1, "residuals under a pixel");
  // A similarity (move, scale, turn) from two pairs.
  const sim: Mat3 = [0.6 * Math.cos(0.2), -0.6 * Math.sin(0.2), 30, 0.6 * Math.sin(0.2), 0.6 * Math.cos(0.2), -12, 0, 0, 1];
  const two = fitTransform(pairsFrom(sim, [[0.2, 0.3], [0.8, 0.7]]), img, ref);
  assert.ok(two.every((v, i) => Math.abs(v - sim[i]) < 1e-9));
  // An affine stretch from three.
  const aff: Mat3 = [0.7, 0.1, 15, 0.05, 0.85, 9, 0, 0, 1];
  const three = fitTransform(pairsFrom(aff, [[0.1, 0.1], [0.9, 0.2], [0.4, 0.9]]), img, ref);
  assert.ok(three.every((v, i) => Math.abs(v - aff[i]) < 1e-9));
  assert.deepEqual([0, 1, 2, 3, 6].map(alignKind), ["none", "move", "similarity", "affine", "perspective"]);
});

test("points that cannot make a sane perspective fall back instead of folding the image", () => {
  // Four points on one line, and a crossed set: neither may give NaN or a fold.
  const line = pairsFrom(TRUE_H, [[0.1, 0.1], [0.3, 0.3], [0.6, 0.6], [0.9, 0.9]]);
  const crossed: PointPair[] = [
    { img: [0.1, 0.1], ref: [0.9, 0.9] },
    { img: [0.9, 0.1], ref: [0.1, 0.9] },
    { img: [0.9, 0.9], ref: [0.9, 0.1] },
    { img: [0.1, 0.9], ref: [0.1, 0.1] },
  ];
  for (const pairs of [line, crossed]) {
    const m = fitTransform(pairs, img, ref);
    assert.ok(m.every(Number.isFinite));
    assert.ok(invert(m), "invertible");
  }
  // Without points, the image covers the reference, centred.
  const cover = fitTransform([], img, ref);
  assert.deepEqual(cover, coverTransform(img, ref));
  const [x0, y0] = apply(cover, 0, 0),
    [x1, y1] = apply(cover, img.w, img.h);
  assert.ok(x0 <= 0 && y0 <= 0 && x1 >= ref.w && y1 >= ref.h);
  // One pair moves the covering image so the point lands where it should.
  const one = fitTransform([{ img: [0.5, 0.5], ref: [0.3, 0.4] }], img, ref);
  const [px, py] = apply(one, img.w / 2, img.h / 2);
  close(px, 0.3 * ref.w, 1e-9);
  close(py, 0.4 * ref.h, 1e-9);
});

test("matrices invert, and matrix3d is the CSS form of the same transform", () => {
  const inv = invert(TRUE_H)!;
  const back = mul(inv, TRUE_H);
  back.forEach((v, i) => close(v / back[8], IDENTITY[i], 1e-9));
  assert.equal(matrix3d(IDENTITY), "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)");
  // Column-major, with the projective row in the fourth column.
  const css = matrix3d([2, 0, 5, 0, 3, 7, 0.001, 0, 1]);
  assert.equal(css, "matrix3d(2,0,0,0.001,0,3,0,0,0,0,1,0,5,7,0,1)");
});

test("the common area is what every image covers", () => {
  const layers = [layer("ref", ref), layer("b", { w: 800, h: 600 })];
  // The second image moved 80 px right and 30 px down.
  const shift: Mat3 = [1, 0, 80, 0, 1, 30, 0, 0, 1];
  const area = commonArea(layers, [IDENTITY, shift]);
  close(area.x, 80 / 800, 1e-9);
  close(area.y, 30 / 600, 1e-9);
  close(area.w, 720 / 800, 1e-9);
  close(area.h, 570 / 600, 1e-9);
  // Too little in common: the whole frame.
  assert.deepEqual(commonArea(layers, [IDENTITY, [1, 0, 790, 0, 1, 0, 0, 0, 1]]), { x: 0, y: 0, w: 1, h: 1 });
});

// ------------------------------------------------------------ divider

test("the divider is the same line as a mask, as weights and as a segment", () => {
  const box = { w: 400, h: 300 };
  // Vertical at 30 %: left of x = 120 is the first image.
  const w = dividerWeight(box, 0, 0.3, 0);
  assert.equal(w(119, 150), 0);
  assert.equal(w(121, 150), 1);
  assert.deepEqual(dividerSegment({ x: 0, y: 0, ...box }, 0, 0.3), [
    [120, 0],
    [120, 300],
  ]);
  assert.equal(dividerMask(0, 0.3, 0), "linear-gradient(90deg, transparent 30.000%, black 30.000%)");
  // Horizontal: by height.
  const h = dividerWeight(box, 90, 0.5, 0);
  assert.equal(h(10, 149), 0);
  assert.equal(h(10, 151), 1);
  // Diagonal at 45°: the corners are 0 and 1, the centre is on the line.
  const d = dividerWeight(box, 45, 0.5, 0.2);
  assert.equal(d(0, 0), 0);
  assert.equal(d(400, 300), 1);
  close(d(200, 150), 0.5, 1e-9);
  const seg = dividerSegment({ x: 10, y: 20, ...box }, 45, 0.5)!;
  // Both ends on the box's edges, the middle at its centre.
  close((seg[0][0] + seg[1][0]) / 2, 210, 1e-6);
  close((seg[0][1] + seg[1][1]) / 2, 170, 1e-6);
});

// ------------------------------------------------------------ texts and design

test("the divider line is drawn in the exported image, even exactly vertical", async () => {
  const layers = [layer("a", { w: 400, h: 300 }), layer("b", { w: 400, h: 300 })];
  const l = designLayout(layers, { ...DEFAULT_DESIGN, frame: "none", title: "", subtitle: "", labels: false, credits: false, split: 0.5, angle: 0 }, 4 / 3, 400);
  const { data, info } = await sharp(Buffer.from(layoutSvg(l, "over"))).raw().toBuffer({ resolveWithObject: true });
  // A white pixel in the middle column, half way down.
  const at = (Math.round(info.height / 2) * info.width + Math.round(info.width / 2)) * info.channels;
  assert.ok(data[at] > 240 && data[at + 3] > 240, `line pixel ${[...data.subarray(at, at + 4)]}`);
});

test("labels, years and credits come from the layers", () => {
  assert.equal(yearLabel("hacia 1932-1935"), "1932");
  assert.equal(yearLabel("2024-05-02"), "2024");
  assert.equal(yearLabel(null, 1931.6), "1932");
  assert.equal(yearLabel("sin fecha"), "sin fecha");
  const layers = [
    layer("a", ref, [], { label: "1932", credit: "Archivo · Plaza" }),
    layer("b", ref, [], { label: "2024", credit: "Ana · CC BY-SA 4.0 · Wikimedia Commons" }),
    layer("c", ref, [], { label: "", credit: "Archivo · Plaza" }),
  ];
  assert.equal(yearsLine(layers), "1932 · 2024");
  assert.equal(creditsLine(layers), "Archivo · Plaza · Ana · CC BY-SA 4.0 · Wikimedia Commons");
});

test("strips, grids and sequences go through time when every image has a year", () => {
  const dated = [layer("a", ref, [], { label: "1955" }), layer("b", ref, [], { label: "2014" }), layer("c", ref, [], { label: "hacia 1965" })];
  assert.deepEqual(chronology(dated), [0, 2, 1]);
  assert.equal(yearsLine(dated), "1955 · hacia 1965 · 2014");
  // The strip lays them left to right in that order.
  const strip = designLayout(dated, { ...DEFAULT_DESIGN, template: "strip" }, 4 / 3, 1200);
  const panels = strip.items.flatMap((i) => (i.kind === "panel" && i.view.kind === "layer" ? [{ x: i.box.x, layer: i.view.layer }] : []));
  assert.deepEqual(panels.sort((p, q) => p.x - q.x).map((p) => p.layer), [0, 2, 1]);
  // One image without a year: the order given is kept.
  const undated = [...dated.slice(0, 2), layer("c", ref, [], { label: "" })];
  assert.deepEqual(chronology(undated), [0, 1, 2]);
});

test("every template and frame lays out inside an image of the size asked for", () => {
  const layers = [0, 1, 2, 3, 4].map((i) => layer(`l${i}`, ref, [], { label: String(1900 + i * 30), credit: `Fuente ${i}` }));
  const templates: DesignTemplate[] = ["divider", "diptych", "window", "fade", "grid", "strip", "cutout"];
  const frames: FrameStyle[] = ["none", "line", "mat", "polaroid", "archive", "dark"];
  for (const template of templates)
    for (const frame of frames)
      for (const aspect of [4 / 3, 0.7, 2.2]) {
        const d = { ...DEFAULT_DESIGN, template, frame, title: "La plaza mayor & <el> mercado", subtitle: "1900 · 2020" };
        const l = designLayout(layers, d, aspect, 1600);
        assert.equal(Math.max(l.width, l.height), 1600, `${template}/${frame}`);
        const panels = l.items.filter((i) => i.kind === "panel");
        assert.equal(panels.length, template === "grid" || template === "strip" ? 5 : template === "diptych" ? 2 : 1, `${template} panels`);
        for (const it of l.items) {
          const box = it.kind === "panel" || it.kind === "rect" ? it.box : it.kind === "text" ? { x: it.x, y: it.y, w: 0, h: 0 } : null;
          if (!box) continue;
          assert.ok([box.x, box.y, box.w, box.h].every(Number.isFinite), `${template}/${frame} finite`);
          assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.w <= l.width + 1 && box.y + box.h <= l.height + 1, `${template}/${frame}/${it.kind} inside`);
        }
        // Panels keep the shape of the area compared.
        for (const p of panels) if (p.kind === "panel") close(p.box.w / p.box.h, aspect, 0.02, `${template} aspect`);
        const svg = layoutSvg(l, "over");
        assert.ok(svg.includes("&amp; &lt;el&gt;") || !svg.includes("plaza"), "text escaped");
        assert.ok(!svg.includes("<el>"));
      }
});

test("stored compositions are repaired: indices, ranges and sizes", () => {
  const c = normaliseComposition(
    composition([layer("a", ref), layer("b", ref)], {
      compare: { ...DEFAULT_COMPARE, a: 5, b: -1, split: 4, time: 9 },
      design: { ...DEFAULT_DESIGN, size: 999, window: { x: 0.9, y: 0.95, w: 0.5, h: 0.5 } },
    }),
  );
  assert.equal(c.compare.a, 0);
  assert.equal(c.compare.b, 1);
  assert.equal(c.compare.split, 1);
  assert.equal(c.compare.time, 1);
  assert.equal(c.design.size, 2400);
  assert.ok(c.design.window.x + c.design.window.w <= 1 && c.design.window.y + c.design.window.h <= 1);
});

test("a composition as the page sends it passes validation; a tampered one does not", () => {
  const c = composition([layer("a", ref), layer("b", img, pairsFrom(TRUE_H, [[0.1, 0.1], [0.9, 0.2]]))]);
  assert.ok(schemas.thenNowPreview.safeParse({ session: "s1", composition: c, maxSide: 1200 }).success);
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = c;
  void _id, void _c, void _u;
  assert.ok(schemas.thenNowSave.safeParse({ ...rest, id: null }).success);
  assert.ok(!schemas.thenNowSave.safeParse({ ...rest, layers: [{ ...c.layers[0], source: { kind: "file", hash: "../../etc" } }] }).success);
  assert.ok(!schemas.thenNowExport.safeParse({ composition: c, format: "tiff" }).success);
  assert.ok(!schemas.thenNowImages.safeParse({ sources: [{ kind: "path", path: "/etc/passwd" }] }).success);
});

// ------------------------------------------------------------ rendering

/** A test picture: façades with windows (corners) over a few blobs and a stripe, like a street. */
function picture(w: number, h: number, seed = 1): Img {
  const data = new Uint8ClampedArray(w * h * 3);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const blobs = Array.from({ length: 40 }, () => ({ x: rnd() * w, y: rnd() * h, r: 8 + rnd() * 40, c: [rnd() * 255, rnd() * 255, rnd() * 255] }));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      let r = 60 + (x / w) * 120,
        g = 70 + (y / h) * 100,
        b = 90;
      for (const bl of blobs) {
        if (Math.hypot(x - bl.x, y - bl.y) < bl.r) [r, g, b] = bl.c;
      }
      if (Math.floor(x / 37) % 5 === 0) r = g = b = 230;
      // Windows: dark rectangles in rows, of slightly different sizes.
      const col = Math.floor(x / 53),
        row = Math.floor(y / 47);
      const wx = x - col * 53,
        wy = y - row * 47;
      if ((col + row) % 3 !== 0 && wx > 9 + (col % 4) && wx < 30 + ((row * 7) % 11) && wy > 8 && wy < 28 + (col % 5)) [r, g, b] = [30 + ((col * 13) % 50), 35, 40 + ((row * 17) % 60)];
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
    }
  return { w, h, data };
}
/** The image the warp would photograph: each of its pixels taken from the reference through the warp. */
function warpedFrom(refImg: Img, m: Mat3, size: { w: number; h: number }): Img {
  const data = new Uint8ClampedArray(size.w * size.h * 3);
  for (let y = 0; y < size.h; y++)
    for (let x = 0; x < size.w; x++) {
      const [rx, ry] = apply(m, x + 0.5, y + 0.5);
      const sx = Math.min(refImg.w - 1, Math.max(0, Math.round(rx - 0.5))),
        sy = Math.min(refImg.h - 1, Math.max(0, Math.round(ry - 0.5)));
      const i = (sy * refImg.w + sx) * 3,
        o = (y * size.w + x) * 3;
      data[o] = refImg.data[i];
      data[o + 1] = refImg.data[i + 1];
      data[o + 2] = refImg.data[i + 2];
    }
  return { w: size.w, h: size.h, data };
}
const meanDiff = (a: Img, b: Img, region = { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 }) => {
  let sum = 0,
    n = 0;
  for (let y = Math.floor(a.h * region.y0); y < a.h * region.y1; y++)
    for (let x = Math.floor(a.w * region.x0); x < a.w * region.x1; x++)
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(a.data[(y * a.w + x) * 3 + c] - b.data[(y * b.w + x) * 3 + c]);
        n++;
      }
  return sum / n;
};

test("an aligned photograph is laid back exactly on its reference", () => {
  const R = picture(ref.w, ref.h);
  const I = warpedFrom(R, TRUE_H, img);
  const pairs = pairsFrom(TRUE_H, [
    [0.1, 0.1],
    [0.9, 0.15],
    [0.85, 0.9],
    [0.12, 0.8],
  ]);
  const c = composition([layer("ref", ref), layer("img", img, pairs)], { compare: { ...DEFAULT_COMPARE, crop: false } });
  const s = scene(c, [R, I]);
  const laid = renderPanel(s, { kind: "layer", layer: 1 }, ref.w, ref.h);
  assert.ok(meanDiff(laid, R) < 8, `aligned: ${meanDiff(laid, R)}`);
  // Unaligned, the same picture is far off.
  const raw = renderPanel(scene(composition([layer("ref", ref), layer("img", img)], { compare: { ...DEFAULT_COMPARE, crop: false } }), [R, I]), { kind: "layer", layer: 1 }, ref.w, ref.h);
  assert.ok(meanDiff(raw, R) > 25, `unaligned: ${meanDiff(raw, R)}`);
  // The divider shows the reference on one side and the other image on the other.
  const half = renderPanel(s, { kind: "divider", a: 0, b: 1, split: 0.5, angle: 0, feather: 0 }, ref.w, ref.h);
  assert.ok(meanDiff(half, R, { x0: 0.1, y0: 0.2, x1: 0.45, y1: 0.8 }) < 1);
});

test("refinement moves rough points onto the place they mark", () => {
  const R = picture(ref.w, ref.h, 7);
  const I = warpedFrom(R, TRUE_H, img);
  const exact = pairsFrom(TRUE_H, [
    [0.2, 0.25],
    [0.75, 0.3],
    [0.7, 0.75],
    [0.25, 0.7],
    [0.5, 0.5],
  ]);
  // Each point of the image a few pixels off (as a hand would put it).
  const offs = [
    [6, -4],
    [-5, 5],
    [4, 6],
    [-6, -3],
    [5, -5],
  ];
  const rough = exact.map((p, i) => ({ ref: p.ref, img: [p.img[0] + offs[i][0] / img.w, p.img[1] + offs[i][1] / img.h] as [number, number] }));
  const before = rough.map((p, i) => Math.hypot((p.img[0] - exact[i].img[0]) * img.w, (p.img[1] - exact[i].img[1]) * img.h));
  const r = refinePoints(R, layer("ref", ref), I, layer("img", img, rough));
  const after = r.points.map((p, i) => Math.hypot((p.img[0] - exact[i].img[0]) * img.w, (p.img[1] - exact[i].img[1]) * img.h));
  const report = `before ${before.map((v) => v.toFixed(1))} px, after ${after.map((v) => v.toFixed(1))} px`;
  // No point gets worse; most are refined, and those end close to where they belong.
  after.forEach((a, i) => assert.ok(a <= before[i] + 0.5, report));
  const refined = r.moved.map((m, i) => (m === null ? -1 : i)).filter((i) => i >= 0);
  assert.ok(refined.length >= 3, report);
  for (const i of refined) assert.ok(after[i] < 2, report);
  // Exact points stay put.
  const still = refinePoints(R, layer("ref", ref), I, layer("img", img, exact));
  still.points.forEach((p, i) => assert.ok(Math.hypot((p.img[0] - exact[i].img[0]) * img.w, (p.img[1] - exact[i].img[1]) * img.h) < 0.75));
  // With fewer than two pairs nothing is done.
  const lone = refinePoints(R, layer("ref", ref), I, layer("img", img, rough.slice(0, 1)));
  assert.deepEqual(lone.points, rough.slice(0, 1));
});

test("every template renders to an image of the layout's size, and animations have frames", async () => {
  const R = picture(400, 300, 3),
    B = picture(400, 300, 5);
  const layers = [layer("a", { w: 400, h: 300 }, [], { label: "1930", credit: "Archivo" }), layer("b", { w: 400, h: 300 }, [], { label: "2024", credit: "Wikimedia" }), layer("c", { w: 400, h: 300 }, [], { label: "1970" })];
  for (const template of ["divider", "diptych", "window", "fade", "grid", "strip", "cutout"] as DesignTemplate[]) {
    const c = composition(layers, { design: { ...DEFAULT_DESIGN, template, frame: template === "grid" ? "none" : "archive", title: "Plaza", subtitle: "1930 · 2024" } });
    const s = scene(c, [R, B, R]);
    const layout = layoutFor(c, s, 600);
    const { data, info } = await (await renderLayout(s, layout)).raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, layout.width);
    assert.equal(info.height, layout.height);
    assert.ok(data.length > 0);
  }
  const c = composition(layers.slice(0, 2));
  const s = scene(c, [R, B]);
  const sweep = await animationFrames(c, s, "sweep", 240);
  assert.ok(sweep.frames.length > 20 && sweep.frames.length === sweep.delay.length);
  const fade = await animationFrames(composition(layers), scene(composition(layers), [R, B, R]), "fade", 240);
  assert.equal(fade.frames.length, 3 * 10);
  const gif = await sharp(sweep.frames, { join: { animated: true } }).gif({ loop: 0, delay: sweep.delay }).toBuffer();
  const meta = await sharp(gif, { animated: true }).metadata();
  // The encoder may merge frames that came out identical.
  assert.ok(meta.pages! > 20 && meta.pages! <= sweep.frames.length);
});

// ------------------------------------------------------------ cutouts

const solid = (w: number, h: number, rgb: [number, number, number]): Img => {
  const data = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) data.set(rgb, i * 3);
  return { w, h, data };
};
const px = (img: Img, x: number, y: number) => [...img.data.subarray((y * img.w + x) * 3, (y * img.w + x) * 3 + 3)];

test("a cutout lays only its part of one image over the other, with its transparency", async () => {
  const size = { w: 200, h: 100 };
  const layers = [layer("old", size), layer("new", size)];
  const s = scene(composition(layers, { compare: { ...DEFAULT_COMPARE, crop: false } }), [solid(200, 100, [200, 40, 40]), solid(200, 100, [20, 60, 220])]);
  // The old image (0) over the new one (1), in a rectangle, half transparent, with a hard edge.
  const cut = { ...DEFAULT_DESIGN.cutout, shape: "rect" as const, box: { x: 0.25, y: 0.2, w: 0.5, h: 0.6 }, opacity: 0.5, feather: 0 };
  const view = { kind: "cutout" as const, base: 1, overlay: 0, cutout: cut };
  const out = renderPanel(s, view, 200, 100, await cutoutMask(cut, 200, 100));
  assert.deepEqual(px(out, 10, 10), [20, 60, 220], "outside: the background only");
  const inside = px(out, 100, 50);
  assert.ok(Math.abs(inside[0] - 110) <= 2 && Math.abs(inside[2] - 130) <= 2, `inside: half and half ${inside}`);
  // Opaque, the old image alone inside.
  const full = renderPanel(s, { ...view, cutout: { ...cut, opacity: 1 } }, 200, 100, await cutoutMask(cut, 200, 100));
  assert.deepEqual(px(full, 100, 50), [200, 40, 40]);
  // A soft edge blends across the border instead of cutting.
  const soft = { ...cut, opacity: 1, feather: 0.2 };
  const edge = px(renderPanel(s, { ...view, cutout: soft }, 200, 100, await cutoutMask(soft, 200, 100)), 50, 50);
  assert.ok(edge[0] > 30 && edge[0] < 190, `soft edge ${edge}`);
  // An oval leaves its box's corners out; a hand-drawn triangle shows only inside it.
  const oval = { ...cut, shape: "ellipse" as const, opacity: 1 };
  const ovalOut = renderPanel(s, { ...view, cutout: oval }, 200, 100, await cutoutMask(oval, 200, 100));
  assert.deepEqual(px(ovalOut, 52, 22), [20, 60, 220], "corner of the oval's box");
  assert.deepEqual(px(ovalOut, 100, 50), [200, 40, 40], "centre of the oval");
  const tri = { ...cut, shape: "lasso" as const, opacity: 1, points: [[0.1, 0.9], [0.5, 0.1], [0.9, 0.9]] as [number, number][] };
  const triOut = renderPanel(s, { ...view, cutout: tri }, 200, 100, await cutoutMask(tri, 200, 100));
  assert.deepEqual(px(triOut, 100, 70), [200, 40, 40], "inside the triangle");
  assert.deepEqual(px(triOut, 20, 15), [20, 60, 220], "outside the triangle");
  assert.deepEqual(cutoutBounds(tri), { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  // Pressing inside the shape moves it; inside its box but outside the shape draws anew.
  assert.ok(insideCutout(tri, 0.5, 0.7));
  assert.ok(!insideCutout(tri, 0.15, 0.15));
  assert.ok(insideCutout(oval, 0.5, 0.5) && !insideCutout(oval, 0.26, 0.21));
  assert.ok(!insideCutout({ ...tri, points: [] }, 0.5, 0.5), "no outline yet: always draws");
  assert.match(cutoutPath(tri, 100, 100), /^M10\.0 90\.0 L50\.0 10\.0 L90\.0 90\.0 Z$/);
});

test("a hand-drawn outline is simplified without losing its shape", () => {
  // A circle drawn with 2000 points, with a little hand tremble.
  const pts: [number, number][] = Array.from({ length: 2000 }, (_, i) => {
    const a = (i / 2000) * Math.PI * 2;
    return [0.5 + 0.3 * Math.cos(a) + ((i % 7) - 3) * 0.0002, 0.5 + 0.3 * Math.sin(a)];
  });
  const simple = simplifyOutline(pts);
  assert.ok(simple.length >= 20 && simple.length <= 300, `${simple.length} points`);
  // Every kept point is still on the circle.
  for (const [x, y] of simple) assert.ok(Math.abs(Math.hypot(x - 0.5, y - 0.5) - 0.3) < 0.005);
  // Drawn back to where it started (a closed loop), it keeps its shape too.
  const closed = simplifyOutline([...pts, pts[0]]);
  assert.ok(closed.length >= 20, `closed loop kept ${closed.length} points`);
});

test("a cutout design validates, older compositions without one still load, and its animation fades it in and out", async () => {
  const c = composition([layer("a", ref), layer("b", ref)], {
    design: { ...DEFAULT_DESIGN, template: "cutout", cutout: { ...DEFAULT_DESIGN.cutout, shape: "lasso", points: [[0.1, 0.1], [0.4, 0.1], [0.3, 0.5]] } },
  });
  assert.ok(schemas.thenNowPreview.safeParse({ session: "s", composition: c }).success);
  const { cutout: _cut, ...older } = c.design;
  void _cut;
  const old = { ...c, design: older };
  assert.ok(schemas.thenNowPreview.safeParse({ session: "s", composition: old }).success);
  assert.deepEqual(normaliseComposition(old as ThenNowComposition).design.cutout, DEFAULT_DESIGN.cutout);
  const R = picture(160, 120, 2),
    B = picture(160, 120, 9);
  const small = composition([layer("a", { w: 160, h: 120 }, [], { label: "1950" }), layer("b", { w: 160, h: 120 }, [], { label: "2020" })], { design: { ...DEFAULT_DESIGN, template: "cutout" } });
  const sc = scene(small, [R, B]);
  const still = await (await renderLayout(sc, layoutFor(small, sc, 320))).raw().toBuffer({ resolveWithObject: true });
  assert.ok(still.info.width > 0);
  const ghost = await animationFrames(small, sc, "fade", 200);
  assert.equal(ghost.frames.length, 20);
  assert.equal(ghost.delay[0], 1200);
});

// ------------------------------------------------------------ the store

test("compositions are kept, listed and deleted; files are kept once under their hash and pruned when unused", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-thennow-")),
    repo = new Repository(root);
  try {
    const store = new ThenNowStore(repo);
    // A JPEG turned by its EXIF orientation is kept upright; a PNG as it is.
    const turned = path.join(root, "turned.jpg");
    await sharp({ create: { width: 60, height: 40, channels: 3, background: "#884422" } }).jpeg().withMetadata({ orientation: 6 }).toFile(turned);
    const plain = path.join(root, "plain.png");
    await sharp({ create: { width: 50, height: 30, channels: 3, background: "#224488" } }).png().toFile(plain);
    const a = await store.importFile({ path: turned });
    const b = await store.importFile({ path: plain, credit: "Ana · CC BY 4.0 · Wikimedia Commons", date: "2021-04-02", page: "https://commons.wikimedia.org/wiki/File:X.jpg" });
    assert.deepEqual([a.width, a.height], [40, 60]);
    assert.deepEqual([b.width, b.height], [50, 30]);
    assert.equal((await store.importFile({ path: plain })).hash, b.hash, "the same file is kept once");
    const [ia, ib] = store.images([
      { kind: "file", hash: a.hash },
      { kind: "file", hash: b.hash },
    ]);
    assert.equal(ib!.label, "2021");
    assert.equal(ib!.credit, "Ana · CC BY 4.0 · Wikimedia Commons");
    assert.match(ia!.url, /^imago:\/\/thennow\/file\/[a-f0-9]{64}$/);
    const meta = await sharp(store.filePath(a.hash)).metadata();
    assert.deepEqual([meta.width, meta.height], [40, 60]);
    // A composition with both.
    const c = composition([
      layer("x", { w: 40, h: 60 }, [], { source: { kind: "file", hash: a.hash } }),
      layer("y", { w: 50, h: 30 }, [], { source: { kind: "file", hash: b.hash } }),
    ]);
    const { createdAt: _c, updatedAt: _u, ...body } = c;
    void _c, void _u;
    const saved = store.save({ ...body, id: null });
    assert.notEqual(saved.id, "c1");
    assert.equal(store.list()[0].layers, 2);
    const renamed = store.save({ ...body, id: saved.id, name: "  Otra plaza " });
    assert.equal(renamed.id, saved.id);
    assert.equal(store.get(saved.id).name, "Otra plaza");
    assert.equal(store.list().length, 1);
    // Deleting it removes the files no other composition uses.
    const kept = store.filePath(a.hash);
    store.delete(saved.id);
    assert.equal(store.list().length, 0);
    await assert.rejects(fs.access(kept));
    assert.throws(() => store.filePath(a.hash));
    // A design area for a composition without crop is the whole frame.
    assert.deepEqual(designArea({ ...c, compare: { ...c.compare, crop: false } }), { x: 0, y: 0, w: 1, h: 1 });
  } finally {
    repo.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
