// «Antes y ahora»: two or more photographs of one place, aligned on the first
// (the reference) and compared or composed into a finished image. Everything
// here is plain arithmetic, shared by the page (which draws the comparison
// with CSS) and the service (which renders the finished image), so what is
// previewed is what is exported.

/** A point on an image, as fractions of its width and height. */
export type Pt = [number, number];
/** A 3×3 matrix, row by row. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Size = { w: number; h: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type LayerSource =
  | { kind: "asset"; assetId: string }
  | { kind: "file"; hash: string };
/** A pair of points that show the same thing: on the reference and on this image. */
export type PointPair = { ref: Pt; img: Pt };
export type ThenNowLayer = {
  id: string;
  source: LayerSource;
  width: number;
  height: number;
  /** The year or date shown with the image («1932»). */
  label: string;
  /** What the image is (the record's title, the file's name). */
  caption: string;
  /** Who made it and where it comes from. */
  credit: string;
  /** Alignment on the reference (none for the reference itself). */
  points: PointPair[];
};

export type CompareMode = "divider" | "opacity" | "lens" | "blink" | "side" | "sequence";
export type CompareSettings = {
  mode: CompareMode;
  /** The two layers compared (indices). */
  a: number;
  b: number;
  /** Where the divider is, 0-1 across the image. */
  split: number;
  /** The divider's angle in degrees (0: vertical). */
  angle: number;
  /** Soft edge of the divider, 0-1 of the image. */
  feather: number;
  line: boolean;
  opacity: number;
  /** Radius of the magnifier, fraction of the image width. */
  lens: number;
  /** Sequence position: 0 is the first image, n-1 the last. */
  time: number;
  /** Only the area both images cover. */
  crop: boolean;
};

export type DesignTemplate = "divider" | "diptych" | "window" | "fade" | "grid" | "strip" | "cutout";
/**
 * A part of one image laid over another (people of the past walking in
 * today's street): a rectangle, an oval or a shape drawn by hand, in
 * fractions of the picture, shown with some transparency and a soft edge.
 */
export type Cutout = {
  shape: "rect" | "ellipse" | "lasso";
  /** The rectangle or the oval's box. */
  box: Rect;
  /** The outline drawn by hand. */
  points: Pt[];
  /** 0-1: how much of the overlaid image shows. */
  opacity: number;
  /** Soft edge, as a fraction of the picture's shorter side. */
  feather: number;
  /** A thin light line around it. */
  outline: boolean;
};
export type FrameStyle = "none" | "line" | "mat" | "polaroid" | "archive" | "dark";
export type FontStyle = "serif" | "sans" | "mono";
export type DesignSettings = {
  template: DesignTemplate;
  frame: FrameStyle;
  font: FontStyle;
  title: string;
  subtitle: string;
  labels: boolean;
  credits: boolean;
  /** Long side of the exported image, in pixels. */
  size: number;
  split: number;
  angle: number;
  line: boolean;
  /** Diptych: side by side, one above the other, or chosen by the shape. */
  orientation: "auto" | "row" | "column";
  /** The window onto the past, as fractions of the image. */
  window: Rect;
  /** Which layers the two-image templates use. In a cutout, «a» is laid over «b». */
  a: number;
  b: number;
  cutout: Cutout;
};

export type ThenNowComposition = {
  id: string;
  name: string;
  layers: ThenNowLayer[];
  compare: CompareSettings;
  design: DesignSettings;
  createdAt: string;
  updatedAt: string;
};
export type ThenNowSummary = { id: string; name: string; layers: number; cover: LayerSource | null; updatedAt: string };

/** A file added to «Antes y ahora» (dropped, chosen or downloaded), kept under its hash. */
export type ThenNowFile = {
  hash: string;
  name: string;
  width: number;
  height: number;
  /** A date read from the file (EXIF) or given by its source. */
  date: string | null;
  credit: string | null;
  /** Where it came from, to cite it: a Wikimedia Commons page, say. */
  page: string | null;
};
/** An image as the page needs it: what to show and what to say about it. */
export type ThenNowImage = {
  source: LayerSource;
  url: string;
  width: number;
  height: number;
  label: string;
  caption: string;
  credit: string;
  /** For records: where it is, to look for photographs taken nearby. */
  place?: { latitude: number; longitude: number; name: string } | null;
};

export const MAX_LAYERS = 6;

export const DEFAULT_COMPARE: CompareSettings = {
  mode: "divider",
  a: 0,
  b: 1,
  split: 0.5,
  angle: 0,
  feather: 0,
  line: true,
  opacity: 0.5,
  lens: 0.16,
  time: 0,
  crop: true,
};
export const DEFAULT_DESIGN: DesignSettings = {
  template: "divider",
  frame: "mat",
  font: "serif",
  title: "",
  subtitle: "",
  labels: true,
  credits: true,
  size: 2400,
  split: 0.5,
  angle: 0,
  line: true,
  orientation: "auto",
  window: { x: 0.3, y: 0.25, w: 0.4, h: 0.45 },
  a: 0,
  b: 1,
  cutout: { shape: "rect", box: { x: 0.12, y: 0.5, w: 0.45, h: 0.4 }, points: [], opacity: 1, feather: 0.04, outline: false },
};
export const OUTPUT_SIZES = [1600, 2400, 3600] as const;

// ---------------------------------------------------------------- matrices

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export function mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}
export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}
export function apply(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}
export const translate = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1];
export const scale = (sx: number, sy = sx): Mat3 => [sx, 0, 0, 0, sy, 0, 0, 0, 1];
/** The CSS matrix3d() that draws a picture, from its top-left corner, through m. */
export function matrix3d(m: Mat3): string {
  const n = m[8] || 1;
  const v = m.map((x) => x / n);
  const f = (x: number) => (Math.abs(x) < 1e-12 ? "0" : String(Number(x.toPrecision(10))));
  return `matrix3d(${[v[0], v[3], 0, v[6], v[1], v[4], 0, v[7], 0, 0, 1, 0, v[2], v[5], 0, v[8]].map(f).join(",")})`;
}

/** Solves A·x = b by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
/** Least squares: the x that makes the rows of A·x closest to b. */
function leastSquares(rows: number[][], b: number[]): number[] | null {
  const n = rows[0].length;
  const AtA = Array.from({ length: n }, () => new Array(n).fill(0));
  const Atb = new Array(n).fill(0);
  rows.forEach((r, k) => {
    for (let i = 0; i < n; i++) {
      Atb[i] += r[i] * b[k];
      for (let j = 0; j < n; j++) AtA[i][j] += r[i] * r[j];
    }
  });
  return solve(AtA, Atb);
}
/** Moves points to their centroid and scales them to an average distance of √2 (Hartley), for stable solutions. */
function normaliser(points: [number, number][]): Mat3 {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length,
    cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  const d = points.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / points.length || 1;
  const k = Math.SQRT2 / d;
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

export type AlignKind = "none" | "move" | "similarity" | "affine" | "perspective";
/** What the number of point pairs allows. */
export function alignKind(pairs: number): AlignKind {
  return pairs <= 0 ? "none" : pairs === 1 ? "move" : pairs === 2 ? "similarity" : pairs === 3 ? "affine" : "perspective";
}

/** Without points: the image covers the reference's frame, centred. */
export function coverTransform(img: Size, ref: Size): Mat3 {
  const k = Math.max(ref.w / img.w, ref.h / img.h);
  return mul(translate((ref.w - img.w * k) / 2, (ref.h - img.h * k) / 2), scale(k));
}

/** A quadrilateral that is convex and keeps its orientation: a sane perspective. */
function sane(m: Mat3, img: Size): boolean {
  const c = [apply(m, 0, 0), apply(m, img.w, 0), apply(m, img.w, img.h), apply(m, 0, img.h)];
  if (c.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return false;
  // Every corner on the far side of the horizon (w > 0).
  for (const [x, y] of [[0, 0], [img.w, 0], [img.w, img.h], [0, img.h]]) if (m[6] * x + m[7] * y + m[8] <= 0) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, d] = [c[i], c[(i + 1) % 4], c[(i + 2) % 4]];
    const cross = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
    if (Math.abs(cross) < 1e-9) return false;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return sign > 0;
}

/**
 * The transform that lays an image on the reference, in pixels of each:
 * img (x, y) → ref (x, y). One pair moves the covering image; two also scale
 * and turn it; three also stretch it; four or more correct the perspective.
 * A set of points that cannot make a sane perspective falls back to fewer
 * degrees of freedom instead of folding the image.
 */
export function fitTransform(pairs: PointPair[], img: Size, ref: Size): Mat3 {
  const P = pairs.map((p) => ({ s: [p.img[0] * img.w, p.img[1] * img.h] as [number, number], d: [p.ref[0] * ref.w, p.ref[1] * ref.h] as [number, number] }));
  const cover = coverTransform(img, ref);
  if (!P.length) return cover;
  if (P.length === 1) {
    const [x, y] = apply(cover, ...P[0].s);
    return mul(translate(P[0].d[0] - x, P[0].d[1] - y), cover);
  }
  if (P.length >= 4) {
    const m = homography(P);
    if (m && sane(m, img)) return m;
  }
  if (P.length >= 3) {
    const m = affine(P);
    if (m && sane(m, img)) return m;
  }
  return similarity(P) ?? cover;
}
type Pairs = { s: [number, number]; d: [number, number] }[];
function similarity(P: Pairs): Mat3 | null {
  // x' = a·x − b·y + tx ; y' = b·x + a·y + ty
  const rows: number[][] = [],
    b: number[] = [];
  for (const { s, d } of P) {
    rows.push([s[0], -s[1], 1, 0]);
    b.push(d[0]);
    rows.push([s[1], s[0], 0, 1]);
    b.push(d[1]);
  }
  const x = leastSquares(rows, b);
  if (!x || Math.hypot(x[0], x[1]) < 1e-9) return null;
  return [x[0], -x[1], x[2], x[1], x[0], x[3], 0, 0, 1];
}
function affine(P: Pairs): Mat3 | null {
  const rows: number[][] = [],
    b: number[] = [];
  for (const { s, d } of P) {
    rows.push([s[0], s[1], 1, 0, 0, 0]);
    b.push(d[0]);
    rows.push([0, 0, 0, s[0], s[1], 1]);
    b.push(d[1]);
  }
  const x = leastSquares(rows, b);
  return x ? [x[0], x[1], x[2], x[3], x[4], x[5], 0, 0, 1] : null;
}
function homography(P: Pairs): Mat3 | null {
  const Ts = normaliser(P.map((p) => p.s)),
    Td = normaliser(P.map((p) => p.d));
  const rows: number[][] = [],
    b: number[] = [];
  for (const { s, d } of P) {
    const [x, y] = apply(Ts, ...s),
      [u, v] = apply(Td, ...d);
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = P.length === 4 ? solve(rows, b) : leastSquares(rows, b);
  if (!h) return null;
  const Hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const TdInv = invert(Td);
  if (!TdInv) return null;
  const m = mul(mul(TdInv, Hn), Ts);
  return m.map((v) => v / m[8]) as Mat3;
}

/** How far, in reference pixels, each pair is from where the transform puts it. */
export function residuals(m: Mat3, pairs: PointPair[], img: Size, ref: Size): number[] {
  return pairs.map((p) => {
    const [x, y] = apply(m, p.img[0] * img.w, p.img[1] * img.h);
    return Math.hypot(x - p.ref[0] * ref.w, y - p.ref[1] * ref.h);
  });
}

/** Each layer's transform onto the reference (the reference's own is the identity). */
export function layerTransforms(layers: ThenNowLayer[]): Mat3[] {
  const ref = layers[0];
  if (!ref) return [];
  return layers.map((l, i) => (i === 0 ? IDENTITY : fitTransform(l.points, { w: l.width, h: l.height }, { w: ref.width, h: ref.height })));
}

/**
 * The part of the reference every chosen layer covers, as fractions of it:
 * the rectangle inside all of their outlines (an approximation for strong
 * perspectives, exact for moves and scales). The whole frame if they leave
 * too little.
 */
export function commonArea(layers: ThenNowLayer[], transforms: Mat3[], which?: number[]): Rect {
  const ref = layers[0];
  if (!ref) return { x: 0, y: 0, w: 1, h: 1 };
  let x0 = 0,
    y0 = 0,
    x1 = ref.width,
    y1 = ref.height;
  (which ?? layers.map((_, i) => i)).forEach((i) => {
    const l = layers[i];
    if (!l || i === 0) return;
    const m = transforms[i];
    const [tl, tr, br, bl] = [apply(m, 0, 0), apply(m, l.width, 0), apply(m, l.width, l.height), apply(m, 0, l.height)];
    x0 = Math.max(x0, tl[0], bl[0]);
    x1 = Math.min(x1, tr[0], br[0]);
    y0 = Math.max(y0, tl[1], tr[1]);
    y1 = Math.min(y1, bl[1], br[1]);
  });
  if (!(x1 - x0 > ref.width * 0.15 && y1 - y0 > ref.height * 0.15)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: x0 / ref.width, y: y0 / ref.height, w: (x1 - x0) / ref.width, h: (y1 - y0) / ref.height };
}

/** The images a design uses: every one for the grid and the strip, two for the rest. */
export function designLayers(c: Pick<ThenNowComposition, "layers" | "design">): number[] | undefined {
  return c.design.template === "grid" || c.design.template === "strip" ? undefined : [c.design.a, c.design.b];
}
/** The area a design shows: what its images have in common, or the whole reference. */
export function designArea(c: Pick<ThenNowComposition, "layers" | "design" | "compare">, transforms = layerTransforms(c.layers)): Rect {
  return c.compare.crop ? commonArea(c.layers, transforms, designLayers(c)) : { x: 0, y: 0, w: 1, h: 1 };
}

// ---------------------------------------------------------------- divider

/**
 * The divider as a CSS gradient and as a weight: positions along the normal
 * of the line, from the corner that projects least (0) to the one that
 * projects most (1) — exactly the line a CSS linear-gradient runs along, so
 * the page's mask and the exported image agree.
 */
export function dividerWeight(box: Size, angle: number, split: number, feather: number) {
  const r = (angle * Math.PI) / 180;
  const nx = Math.cos(r),
    ny = Math.sin(r);
  const proj = [0, box.w * nx, box.h * ny, box.w * nx + box.h * ny];
  const lo = Math.min(...proj),
    hi = Math.max(...proj),
    span = hi - lo || 1;
  const f = Math.max(0, feather) / 2;
  /** 0: the first image, 1: the second; in between on the soft edge. */
  return (x: number, y: number) => {
    const t = (x * nx + y * ny - lo) / span;
    if (f <= 0) return t >= split ? 1 : 0;
    const u = (t - (split - f)) / (2 * f);
    return u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
  };
}
/** The CSS mask that shows the second image past the divider. */
export function dividerMask(angle: number, split: number, feather: number): string {
  const f = Math.max(0, feather) * 50;
  const s = split * 100;
  return `linear-gradient(${90 + angle}deg, transparent ${(s - f).toFixed(3)}%, black ${(s + f).toFixed(3)}%)`;
}
/** Where the divider crosses a box: its two ends, or null if it misses. */
export function dividerSegment(box: Rect, angle: number, split: number): [[number, number], [number, number]] | null {
  const r = (angle * Math.PI) / 180;
  const nx = Math.cos(r),
    ny = Math.sin(r);
  const proj = [0, box.w * nx, box.h * ny, box.w * nx + box.h * ny];
  const lo = Math.min(...proj),
    hi = Math.max(...proj);
  const d = lo + split * (hi - lo);
  // Points p (relative to the box) with p·n = d, along the direction (−ny, nx).
  const ends: [number, number][] = [];
  const add = (x: number, y: number) => {
    if (x >= -1e-6 && x <= box.w + 1e-6 && y >= -1e-6 && y <= box.h + 1e-6 && !ends.some((e) => Math.hypot(e[0] - x, e[1] - y) < 1e-6)) ends.push([x, y]);
  };
  if (Math.abs(nx) > 1e-9) {
    add(d / nx, 0);
    add((d - box.h * ny) / nx, box.h);
  }
  if (Math.abs(ny) > 1e-9) {
    add(0, d / ny);
    add(box.w, (d - box.w * nx) / ny);
  }
  if (ends.length < 2) return null;
  return [
    [box.x + ends[0][0], box.y + ends[0][1]],
    [box.x + ends[1][0], box.y + ends[1][1]],
  ];
}

// ---------------------------------------------------------------- texts

/** A year to show with an image: the first year in its date, else the date itself. */
export function yearLabel(date: string | null | undefined, year?: number | null): string {
  if (typeof year === "number" && Number.isFinite(year)) return String(Math.round(year));
  const text = (date ?? "").trim();
  const y = /\b(1[0-9]{3}|20[0-9]{2})\b/.exec(text);
  return y ? y[1] : text.slice(0, 24);
}
/** The subtitle a composition starts with: «1932 · 2024», or the years of every layer. */
/** The first year written in a label, if any. */
export function labelYear(label: string): number | null {
  const y = /-?\b(\d{3,4})\b/.exec(label);
  return y ? Number(y[1]) : null;
}
/**
 * The order of the layers in time: by the year in their labels, when every
 * one has a year; otherwise the order the researcher gave them, which is
 * never second-guessed. Ties keep their order.
 */
export function chronology(layers: ThenNowLayer[]): number[] {
  const years = layers.map((l) => labelYear(l.label));
  const order = layers.map((_, i) => i);
  if (years.some((y) => y === null)) return order;
  return order.sort((a, b) => years[a]! - years[b]! || a - b);
}
/** The years of the layers, in time: «1932 · 1965 · 2024». */
export function yearsLine(layers: ThenNowLayer[]): string {
  return chronology(layers)
    .map((i) => layers[i].label.trim())
    .filter(Boolean)
    .join(" · ");
}
/** Credits, one line per distinct source. */
export function creditsLine(layers: ThenNowLayer[]): string {
  return [...new Set(layers.map((l) => l.credit.trim()).filter(Boolean))].join(" · ");
}

// ---------------------------------------------------------------- design

export type PanelView =
  | { kind: "layer"; layer: number }
  | { kind: "divider"; a: number; b: number; split: number; angle: number; feather: number }
  | { kind: "window"; base: number; inset: number; window: Rect; border: number; shadow: number }
  | { kind: "cutout"; base: number; overlay: number; cutout: Cutout };
export type LayoutItem =
  | { kind: "rect"; box: Rect; fill: string; stroke?: string; strokeWidth?: number; radius?: number }
  | { kind: "circle"; cx: number; cy: number; r: number; fill: string }
  /** An outline, in the image's pixels (SVG path data). */
  | { kind: "path"; d: string; color: string; width: number }
  /** A dark gradient at the foot of a picture, so text over it reads on any photograph. */
  | { kind: "scrim"; box: Rect }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; color: string; width: number; shadow?: boolean }
  | { kind: "panel"; box: Rect; view: PanelView }
  | {
      kind: "text";
      x: number;
      y: number;
      text: string;
      size: number;
      color: string;
      anchor: "start" | "middle" | "end";
      weight?: number;
      italic?: boolean;
      /** Letter spacing in ems. */
      spacing?: number;
      /** A rounded box behind the text (labels on the image). */
      pill?: { fill: string; color: string };
      shadow?: boolean;
      maxWidth?: number;
    };
export type Layout = { width: number; height: number; background: string; items: LayoutItem[]; font: FontStyle };

export const FONT_FAMILIES: Record<FontStyle, string> = {
  serif: "Georgia, 'Times New Roman', Times, serif",
  sans: "'Helvetica Neue', Helvetica, Arial, sans-serif",
  mono: "'Courier New', Courier, monospace",
};
type FrameSpec = { bg: string; ink: string; muted: string; side: number; top: number; bottom: number; rule?: string; textOnImage: boolean };
/** Margins as fractions of the content's width. */
function frameSpec(frame: FrameStyle): FrameSpec {
  switch (frame) {
    case "line":
      return { bg: "#1b1b1b", ink: "#f2f2f2", muted: "#bdbdbd", side: 0.008, top: 0.008, bottom: 0.008, textOnImage: true };
    case "mat":
      return { bg: "#f5f1e8", ink: "#2b2620", muted: "#6f665a", side: 0.07, top: 0.07, bottom: 0.07, rule: "#cfc6b4", textOnImage: false };
    case "polaroid":
      return { bg: "#fbfaf6", ink: "#2a2a2a", muted: "#6b6b6b", side: 0.045, top: 0.045, bottom: 0.2, textOnImage: false };
    case "archive":
      return { bg: "#eadfc8", ink: "#3a2f22", muted: "#6e5f49", side: 0.06, top: 0.08, bottom: 0.06, rule: "#b5483b", textOnImage: false };
    case "dark":
      return { bg: "#141414", ink: "#f0ede6", muted: "#a5a097", side: 0.06, top: 0.06, bottom: 0.06, rule: "#3a3a3a", textOnImage: false };
    default:
      return { bg: "#000000", ink: "#f2f2f2", muted: "#bdbdbd", side: 0, top: 0, bottom: 0, textOnImage: true };
  }
}
/** The templates that need three images or more, and those that compare two. */
export const TEMPLATE_MIN: Record<DesignTemplate, number> = { divider: 2, diptych: 2, window: 2, fade: 2, grid: 2, strip: 2, cutout: 2 };

/** The cutout's outline as SVG path data, in a box of this size (from its top-left corner). */
export function cutoutPath(c: Cutout, w: number, h: number, x0 = 0, y0 = 0): string {
  const f = (v: number) => v.toFixed(1);
  if (c.shape === "lasso" && c.points.length >= 3)
    return c.points.map(([x, y], i) => `${i ? "L" : "M"}${f(x0 + x * w)} ${f(y0 + y * h)}`).join(" ") + " Z";
  const b = c.box;
  const x = x0 + b.x * w,
    y = y0 + b.y * h,
    bw = b.w * w,
    bh = b.h * h;
  if (c.shape === "ellipse") {
    const rx = bw / 2,
      ry = bh / 2;
    return `M${f(x)} ${f(y + ry)} A${f(rx)} ${f(ry)} 0 1 0 ${f(x + bw)} ${f(y + ry)} A${f(rx)} ${f(ry)} 0 1 0 ${f(x)} ${f(y + ry)} Z`;
  }
  return `M${f(x)} ${f(y)} H${f(x + bw)} V${f(y + bh)} H${f(x)} Z`;
}
/** The box around the cutout, in fractions. */
export function cutoutBounds(c: Cutout): Rect {
  if (c.shape !== "lasso" || c.points.length < 3) return c.box;
  const xs = c.points.map((p) => p[0]),
    ys = c.points.map((p) => p[1]);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
/**
 * Whether a point (fractions of the picture) is inside the cutout's own
 * shape — not just its box. A hand-drawn shape with no outline yet has no
 * inside, so pressing anywhere draws a new one.
 */
export function insideCutout(c: Cutout, u: number, v: number): boolean {
  if (c.shape === "lasso") {
    const p = c.points;
    if (p.length < 3) return false;
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (p[i][1] > v !== p[j][1] > v && u < ((p[j][0] - p[i][0]) * (v - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
    return inside;
  }
  const b = c.box;
  if (c.shape === "ellipse") {
    const dx = (u - (b.x + b.w / 2)) / (b.w / 2 || 1e-9),
      dy = (v - (b.y + b.h / 2)) / (b.h / 2 || 1e-9);
    return dx * dx + dy * dy <= 1;
  }
  return u >= b.x && u <= b.x + b.w && v >= b.y && v <= b.y + b.h;
}
/**
 * The cutout as a mask: white where the overlaid image shows, black
 * elsewhere, blurred at the edge. The page uses it as a CSS mask and the
 * export renders it with librsvg, so both show the same edge.
 */
export function cutoutMaskSvg(c: Cutout, w: number, h: number): string {
  const sigma = Math.max(0, c.feather) * Math.min(w, h) * 0.5;
  const filter = sigma > 0.3 ? `<filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><feGaussianBlur stdDeviation="${sigma.toFixed(2)}"/></filter>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${filter}</defs><rect width="${w}" height="${h}" fill="#000"/><path d="${cutoutPath(c, w, h)}" fill="#fff"${filter ? ' filter="url(#f)"' : ""}/></svg>`;
}
/** Simplifies a hand-drawn outline (Ramer–Douglas–Peucker), keeping its shape within `tolerance`. */
export function simplifyOutline(points: Pt[], tolerance = 0.002, max = 300): Pt[] {
  if (points.length <= 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a],
      [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay);
    let far = -1,
      dist = 0;
    for (let i = a + 1; i < b; i++) {
      // A closed outline ends where it began: then the distance is to that point, not to a line.
      const d =
        len < 1e-9
          ? Math.hypot(points[i][0] - ax, points[i][1] - ay)
          : Math.abs((bx - ax) * (ay - points[i][1]) - (ax - points[i][0]) * (by - ay)) / len;
      if (d > dist) (dist = d), (far = i);
    }
    if (far >= 0 && dist > tolerance) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out = points.filter((_, i) => keep[i]);
  // Still too many: a coarser tolerance.
  return out.length > max ? simplifyOutline(out, tolerance * 2, max) : out;
}

/**
 * Lays out the finished image: where each panel, label and line goes, at the
 * size asked for. `aspect` is the width/height of the area compared (the
 * reference, or the area common to the images).
 */
export function designLayout(layers: ThenNowLayer[], d: DesignSettings, aspect: number, longSide = d.size): Layout {
  const n = layers.length;
  const a = Math.min(n - 1, Math.max(0, d.a)),
    b = Math.min(n - 1, Math.max(0, d.b === d.a ? (d.a === 0 ? 1 : 0) : d.b));
  const spec = frameSpec(d.frame);
  const A = aspect > 0 && Number.isFinite(aspect) ? aspect : 4 / 3;
  // Content in units where the content is 1000 wide.
  const W = 1000;
  const gap = d.frame === "none" ? 6 : d.frame === "line" ? 8 : 24;
  /** Where a label goes: a corner, under the picture (time line), or at a point (fractions of the picture). */
  type Cell = { box: Rect; view: PanelView; labels: { text: string; at: "tl" | "tr" | "bl" | "br" | "under" | { x: number; y: number } }[] };
  const cells: Cell[] = [];
  const label = (i: number) => layers[i]?.label.trim() ?? "";
  const template = n < 2 ? "divider" : d.template;
  let H: number;
  if (template === "diptych") {
    const row = d.orientation === "row" || (d.orientation === "auto" && A < 1.25);
    if (row) {
      const w = (W - gap) / 2;
      H = w / A;
      cells.push({ box: { x: 0, y: 0, w, h: H }, view: { kind: "layer", layer: a }, labels: [{ text: label(a), at: "bl" }] });
      cells.push({ box: { x: w + gap, y: 0, w, h: H }, view: { kind: "layer", layer: b }, labels: [{ text: label(b), at: "bl" }] });
    } else {
      const h = W / A;
      H = h * 2 + gap;
      cells.push({ box: { x: 0, y: 0, w: W, h }, view: { kind: "layer", layer: a }, labels: [{ text: label(a), at: "bl" }] });
      cells.push({ box: { x: 0, y: h + gap, w: W, h }, view: { kind: "layer", layer: b }, labels: [{ text: label(b), at: "bl" }] });
    }
  } else if (template === "grid") {
    const cols = n <= 2 ? n : n <= 4 ? 2 : 3;
    const rows = Math.ceil(n / cols);
    const w = (W - gap * (cols - 1)) / cols,
      h = w / A;
    H = rows * h + (rows - 1) * gap;
    chronology(layers).forEach((i, k) => {
      const r = Math.floor(k / cols),
        c = k % cols;
      // The last row, if shorter, is centred.
      const inRow = r === rows - 1 ? n - r * cols : cols;
      const offset = ((cols - inRow) * (w + gap)) / 2;
      cells.push({ box: { x: offset + c * (w + gap), y: r * (h + gap), w, h }, view: { kind: "layer", layer: i }, labels: [{ text: label(i), at: "bl" }] });
    });
  } else if (template === "strip") {
    const w = (W - gap * (n - 1)) / n,
      h = w / A;
    // Room under the images for the time line.
    H = h + 90;
    chronology(layers).forEach((i, k) => cells.push({ box: { x: k * (w + gap), y: 0, w, h }, view: { kind: "layer", layer: i }, labels: [{ text: label(i), at: "under" }] }));
  } else if (template === "cutout") {
    H = W / A;
    const bounds = cutoutBounds(d.cutout);
    cells.push({
      box: { x: 0, y: 0, w: W, h: H },
      view: { kind: "cutout", base: b, overlay: a, cutout: d.cutout },
      // The background's year top right: the credits run along the foot.
      labels: [
        { text: label(b), at: "tr" },
        { text: label(a), at: { x: bounds.x, y: bounds.y } },
      ],
    });
  } else if (template === "window") {
    H = W / A;
    cells.push({
      box: { x: 0, y: 0, w: W, h: H },
      view: { kind: "window", base: b, inset: a, window: d.window, border: 10, shadow: 26 },
      labels: [{ text: label(b), at: "tr" }],
    });
  } else {
    H = W / A;
    const fade = template === "fade";
    cells.push({
      box: { x: 0, y: 0, w: W, h: H },
      view: { kind: "divider", a, b, split: d.split, angle: d.angle, feather: fade ? 0.55 : 0 },
      labels: [
        { text: label(a), at: "tl" },
        { text: label(b), at: "tr" },
      ],
    });
  }
  // Texts around the content, or over it: only a single picture has room for them.
  const overlay = spec.textOnImage && (template === "divider" || template === "fade" || template === "window" || template === "cutout");
  const title = d.title.trim(),
    subtitle = d.subtitle.trim(),
    credits = d.credits ? creditsLine(layers) : "";
  // Type a little larger on small, square layouts and smaller on long ones; the bands follow it.
  const fontScale = Math.max(0.75, Math.min(1.25, Math.sqrt(1000 / Math.max(W, H)) * 1.1));
  const titleSize = 40,
    subSize = 24,
    creditSize = 15;
  const header = !overlay && d.frame !== "polaroid" && d.frame !== "archive" && (title || subtitle) ? ((title ? titleSize * 1.5 : 0) + (subtitle ? subSize * 1.6 : 0)) * fontScale + 18 + (spec.top ? 0 : 24) : 0;
  const footer = !overlay && credits ? creditSize * 2.4 * fontScale : 0;
  const archiveBar = d.frame === "archive" ? 130 + (credits ? creditSize * 1.6 : 0) : 0;
  const side = spec.side * W,
    top = spec.top * W + header,
    bottom = d.frame === "polaroid" ? spec.bottom * W + (credits ? creditSize * 1.4 : 0) : spec.bottom * W + footer + archiveBar;
  const totalW = W + side * 2,
    totalH = H + top + bottom;
  const k = longSide / Math.max(totalW, totalH);
  const S = (v: number) => v * k;
  const items: LayoutItem[] = [];
  const ox = side,
    oy = top;
  const fs = (v: number) => S(v * fontScale);
  if (d.frame === "mat" || d.frame === "dark") {
    const inset = 10;
    items.push({ kind: "rect", box: { x: S(ox - inset), y: S(oy - inset), w: S(W + inset * 2), h: S(H + inset * 2) }, fill: "none", stroke: spec.rule, strokeWidth: S(1.5) });
  }
  if (d.frame === "archive") {
    // A punched hole and a ruled label at the foot, like a catalogue card.
    items.push({ kind: "circle", cx: S(totalW / 2), cy: S(spec.top * W * 0.45), r: S(12), fill: "#cbbd9f" });
  }
  for (const c of cells) {
    const box = { x: S(ox + c.box.x), y: S(oy + c.box.y), w: S(c.box.w), h: S(c.box.h) };
    const view = c.view.kind === "window" ? { ...c.view, border: S(c.view.border), shadow: S(c.view.shadow) } : c.view;
    items.push({ kind: "panel", box, view });
    if (c.view.kind === "divider" && d.line && template === "divider") {
      const seg = dividerSegment(box, c.view.angle, c.view.split);
      if (seg) items.push({ kind: "line", x1: seg[0][0], y1: seg[0][1], x2: seg[1][0], y2: seg[1][1], color: "#ffffff", width: Math.max(2, S(3)), shadow: true });
    }
    if (c.view.kind === "cutout" && c.view.cutout.outline)
      items.push({ kind: "path", d: cutoutPath(c.view.cutout, box.w, box.h, box.x, box.y), color: "rgba(255,255,255,0.85)", width: Math.max(1.5, S(2)) });
    if (!d.labels) continue;
    for (const l of c.labels) {
      if (!l.text) continue;
      const pad = S(18),
        size = fs(24);
      if (l.at === "under") {
        const cx = box.x + box.w / 2,
          lineY = S(oy + H - 90 + 34);
        items.push({ kind: "circle", cx, cy: lineY, r: S(7), fill: spec.ink });
        items.push({ kind: "text", x: cx, y: lineY + S(44), text: l.text, size: fs(26), color: spec.ink, anchor: "middle", weight: 600 });
        continue;
      }
      if (typeof l.at === "object") {
        // At a point of the picture (the corner of a cutout), kept inside it.
        const x = Math.min(box.x + box.w - pad * 4, Math.max(box.x + pad, box.x + l.at.x * box.w + pad * 0.6)),
          y = Math.min(box.y + box.h - pad, Math.max(box.y + pad + size, box.y + l.at.y * box.h + pad * 0.6 + size));
        items.push({ kind: "text", x, y, text: l.text, size, color: "#ffffff", anchor: "start", weight: 600, pill: { fill: "rgba(0,0,0,0.55)", color: "#ffffff" } });
        continue;
      }
      const right = l.at === "tr" || l.at === "br",
        bottomSide = l.at === "bl" || l.at === "br";
      items.push({
        kind: "text",
        x: right ? box.x + box.w - pad : box.x + pad,
        y: bottomSide ? box.y + box.h - pad : box.y + pad + size,
        text: l.text,
        size,
        color: "#ffffff",
        anchor: right ? "end" : "start",
        weight: 600,
        pill: { fill: "rgba(0,0,0,0.55)", color: "#ffffff" },
      });
    }
  }
  if (template === "strip" && n > 1) {
    const first = cells[0].box,
      last = cells[cells.length - 1].box;
    const y = S(oy + H - 90 + 34);
    items.splice(
      items.findIndex((i) => i.kind === "circle" && i.cy === y),
      0,
      { kind: "line", x1: S(ox + first.x + first.w / 2), y1: y, x2: S(ox + last.x + last.w / 2), y2: y, color: spec.ink, width: S(2) },
    );
  }
  // Title, subtitle and credits.
  const textW = S(W);
  if (overlay) {
    // Over the image: the title at the foot (above the labels), the credits along the bottom edge.
    const room = credits ? fs(creditSize) * 2.2 : 0;
    const foot = S(oy + H);
    if (title || subtitle || credits) {
      const reach = (title ? fs(titleSize) * 1.6 : 0) + (subtitle ? fs(subSize) * 1.6 : 0) + room + S(60);
      // First of what goes over the picture: labels and lines stay on top of it.
      items.unshift({ kind: "scrim", box: { x: S(ox), y: Math.max(S(oy), foot - reach), w: S(W), h: Math.min(reach, foot - S(oy)) } });
    }
    if (title || subtitle) {
      const base = foot - S(28) - room;
      if (subtitle) items.push({ kind: "text", x: S(ox + 30), y: base, text: subtitle, size: fs(subSize), color: "#ffffff", anchor: "start", shadow: true, maxWidth: textW * 0.9 });
      if (title) items.push({ kind: "text", x: S(ox + 30), y: base - (subtitle ? fs(subSize) * 1.5 : 0), text: title, size: fs(titleSize), color: "#ffffff", anchor: "start", weight: 600, shadow: true, maxWidth: textW * 0.9 });
    }
    if (credits) items.push({ kind: "text", x: S(ox + W - 16), y: foot - S(12), text: credits, size: fs(creditSize), color: "#ffffff", anchor: "end", shadow: true, maxWidth: textW * 0.95 });
  } else if (d.frame === "polaroid") {
    const y0 = S(oy + H);
    const room = S(spec.bottom * W);
    if (title) items.push({ kind: "text", x: S(totalW / 2), y: y0 + room * (subtitle ? 0.45 : 0.58), text: title, size: fs(44), color: spec.ink, anchor: "middle", italic: true, maxWidth: textW });
    if (subtitle) items.push({ kind: "text", x: S(totalW / 2), y: y0 + room * (title ? 0.75 : 0.58), text: subtitle, size: fs(24), color: spec.muted, anchor: "middle", italic: true, maxWidth: textW });
    if (credits) items.push({ kind: "text", x: S(totalW / 2), y: S(totalH) - S(16), text: credits, size: fs(creditSize), color: spec.muted, anchor: "middle", maxWidth: textW });
  } else if (d.frame === "archive") {
    const y0 = S(oy + H + 24);
    items.push({ kind: "line", x1: S(ox), y1: y0, x2: S(ox + W), y2: y0, color: spec.rule!, width: S(2.5) });
    for (let r = 1; r <= 2; r++) items.push({ kind: "line", x1: S(ox), y1: y0 + S(r * 44), x2: S(ox + W), y2: y0 + S(r * 44), color: "#c9bb9c", width: S(1.2) });
    if (title) items.push({ kind: "text", x: S(ox + 4), y: y0 + S(34), text: title.toUpperCase(), size: fs(26), color: spec.ink, anchor: "start", spacing: 0.06, maxWidth: textW * 0.7 });
    if (subtitle) items.push({ kind: "text", x: S(ox + W - 4), y: y0 + S(34), text: subtitle, size: fs(26), color: spec.ink, anchor: "end", maxWidth: textW * 0.3 });
    if (credits) items.push({ kind: "text", x: S(ox + 4), y: y0 + S(78), text: credits, size: fs(creditSize), color: spec.muted, anchor: "start", maxWidth: textW });
  } else {
    // A band above (title) and below (credits), in the frame's colours; a frameless image gets a margin for it.
    let y = S(spec.top * W + (spec.top ? 0 : 12));
    // Text never touches the edge of a frameless image.
    const tx = S(ox + (spec.side < 0.02 ? 14 : 0));
    if (title) {
      y += fs(titleSize);
      items.push({ kind: "text", x: tx, y, text: title, size: fs(titleSize), color: spec.ink, anchor: "start", weight: 600, maxWidth: textW });
      y += fs(titleSize) * 0.3;
    }
    if (subtitle) {
      y += fs(subSize) * 1.3;
      items.push({ kind: "text", x: tx, y, text: subtitle, size: fs(subSize), color: spec.muted, anchor: "start", maxWidth: textW });
    }
    if (credits) items.push({ kind: "text", x: tx, y: S(oy + H) + fs(creditSize) * 1.7, text: credits, size: fs(creditSize), color: spec.muted, anchor: "start", maxWidth: textW });
  }
  return { width: Math.round(S(totalW)), height: Math.round(S(totalH)), background: spec.bg, items, font: d.font };
}

/** Escapes text for an SVG document. */
export const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/**
 * The layout's drawing, panels excepted, as SVG: `under` draws what goes
 * beneath the panels (frame, rules), `over` what goes on top (lines, labels,
 * texts). Text too long for its room is shrunk to fit.
 */
export function layoutSvg(layout: Layout, part: "under" | "over"): string {
  const family = FONT_FAMILIES[layout.font];
  const body: string[] = [];
  const defs = `<defs><filter id="s" x="-20%" y="-50%" width="140%" height="200%"><feDropShadow dx="0" dy="1" stdDeviation="2" flood-color="#000" flood-opacity="0.65"/></filter><linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.62"/></linearGradient></defs>`;
  if (part === "under") body.push(`<rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="${layout.background}"/>`);
  for (const it of layout.items) {
    if (part === "under" && it.kind === "rect") {
      body.push(
        `<rect x="${it.box.x.toFixed(1)}" y="${it.box.y.toFixed(1)}" width="${it.box.w.toFixed(1)}" height="${it.box.h.toFixed(1)}" rx="${(it.radius ?? 0).toFixed(1)}" fill="${it.fill}"${it.stroke ? ` stroke="${it.stroke}" stroke-width="${(it.strokeWidth ?? 1).toFixed(2)}"` : ""}/>`,
      );
    }
    if (part !== "over") continue;
    if (it.kind === "scrim")
      body.push(
        `<rect x="${it.box.x.toFixed(1)}" y="${it.box.y.toFixed(1)}" width="${it.box.w.toFixed(1)}" height="${it.box.h.toFixed(1)}" fill="url(#scrim)"/>`,
      );
    if (it.kind === "path")
      body.push(`<path d="${it.d}" fill="none" stroke="${it.color}" stroke-width="${it.width.toFixed(2)}" stroke-linejoin="round"/>`);
    if (it.kind === "circle") body.push(`<circle cx="${it.cx.toFixed(1)}" cy="${it.cy.toFixed(1)}" r="${it.r.toFixed(1)}" fill="${it.fill}"/>`);
    if (it.kind === "line") {
      const at = `x1="${it.x1.toFixed(1)}" y1="${it.y1.toFixed(1)}" x2="${it.x2.toFixed(1)}" y2="${it.y2.toFixed(1)}" stroke-linecap="round"`;
      // The shadow is a wider dark line beneath: a filter would erase a perfectly
      // vertical or horizontal line (its bounding box has no width or height).
      if (it.shadow) body.push(`<line ${at} stroke="#000" stroke-opacity="0.45" stroke-width="${(it.width + Math.max(2, it.width)).toFixed(2)}"/>`);
      body.push(`<line ${at} stroke="${it.color}" stroke-width="${it.width.toFixed(2)}"/>`);
    }
    if (it.kind === "text") {
      // Shrinks text that would run past its room (a rough measure: 0.56 em a letter).
      const estimate = it.text.length * it.size * (layout.font === "mono" ? 0.62 : 0.53) * (1 + (it.spacing ?? 0));
      const size = it.maxWidth && estimate > it.maxWidth ? Math.max(it.size * 0.55, (it.size * it.maxWidth) / estimate) : it.size;
      const attrs = `font-family="${xml(family)}" font-size="${size.toFixed(1)}"${it.weight ? ` font-weight="${it.weight}"` : ""}${it.italic ? ' font-style="italic"' : ""}${it.spacing ? ` letter-spacing="${(it.spacing * size).toFixed(2)}"` : ""} text-anchor="${it.anchor}"`;
      if (it.pill) {
        const w = Math.min(it.text.length * size * 0.6 + size * 0.9, 2000),
          h = size * 1.45;
        const x = it.anchor === "end" ? it.x - w + size * 0.45 : it.anchor === "middle" ? it.x - w / 2 : it.x - size * 0.45;
        body.push(`<rect x="${x.toFixed(1)}" y="${(it.y - size * 1.05).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}" fill="${it.pill.fill}"/>`);
      }
      body.push(`<text x="${it.x.toFixed(1)}" y="${it.y.toFixed(1)}" fill="${it.pill?.color ?? it.color}" ${attrs}${it.shadow ? ' filter="url(#s)"' : ""}>${xml(it.text)}</text>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">${defs}${body.join("")}</svg>`;
}

/** A composition as stored, repaired: values in range, layers that exist. */
export function normaliseComposition(c: ThenNowComposition): ThenNowComposition {
  const n = c.layers.length;
  const idx = (v: number, fallback: number) => (Number.isInteger(v) && v >= 0 && v < n ? v : Math.min(fallback, Math.max(0, n - 1)));
  const clamp01 = (v: number, f: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : f);
  const compare = { ...DEFAULT_COMPARE, ...c.compare };
  const design = { ...DEFAULT_DESIGN, ...c.design };
  compare.a = idx(compare.a, 0);
  compare.b = idx(compare.b, 1);
  compare.split = clamp01(compare.split, 0.5);
  compare.opacity = clamp01(compare.opacity, 0.5);
  compare.time = Math.min(Math.max(0, n - 1), Math.max(0, Number.isFinite(compare.time) ? compare.time : 0));
  design.a = idx(design.a, 0);
  design.b = idx(design.b, 1);
  design.split = clamp01(design.split, 0.5);
  design.size = (OUTPUT_SIZES as readonly number[]).includes(design.size) ? design.size : 2400;
  const w = design.window;
  design.window = { x: clamp01(w.x, 0.3), y: clamp01(w.y, 0.25), w: Math.max(0.08, clamp01(w.w, 0.4)), h: Math.max(0.08, clamp01(w.h, 0.45)) };
  design.window.x = Math.min(design.window.x, 1 - design.window.w);
  const cut = { ...DEFAULT_DESIGN.cutout, ...design.cutout };
  design.cutout = {
    ...cut,
    box: { x: clamp01(cut.box.x, 0.12), y: clamp01(cut.box.y, 0.5), w: Math.max(0.02, clamp01(cut.box.w, 0.45)), h: Math.max(0.02, clamp01(cut.box.h, 0.4)) },
    points: (cut.points ?? []).filter((p) => p.every(Number.isFinite)).map(([x, y]) => [clamp01(x, 0), clamp01(y, 0)] as Pt),
    opacity: Math.max(0.05, clamp01(cut.opacity, 1)),
    feather: Math.min(0.5, Math.max(0, Number.isFinite(cut.feather) ? cut.feather : 0.04)),
  };
  design.window.y = Math.min(design.window.y, 1 - design.window.h);
  return { ...c, compare, design };
}
