// Draws a resolved chart as a self-contained SVG: no styles or fonts outside
// it, so the preview, the image files and the copy in the clipboard are the
// same drawing. One unit is one typographic point, so a 10 pt label measures
// 10 pt on the page.
import { chartTicks, chartValue, type ResolvedChart } from "./chartExport";

export type Measure = (text: string, size: number, bold?: boolean) => number;
/** Close enough for the usual sans and serif fonts, where no canvas can measure. */
export const roughMeasure: Measure = (text, size, bold) => text.length * size * (bold ? 0.56 : 0.52);

const CM = 72 / 2.54,
  INK = "#1f2328",
  MUTED = "#57606a",
  GRID = "#e3e6ea",
  BASE = "#9aa2ab",
  TRACK = "#eef0f3";

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
    // Characters XML cannot hold would make the whole file unreadable.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const n = (v: number) => String(Math.round(v * 100) / 100);
const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
/** Black or white text, whichever reads better on a fill. */
export const inkOn = (hex: string) => (luminance(hex) > 0.3 ? INK : "#ffffff");

export type ChartDrawing = {
  svg: string;
  /** Points. */
  width: number;
  height: number;
  /** The height chosen is too small for the labels. */
  crowded: boolean;
};

export function drawChart(chart: ResolvedChart, locale: string, measure: Measure = roughMeasure): ChartDrawing {
  const fs = chart.fontSize,
    small = fs * 0.88,
    W = chart.width * CM,
    pad = fs * 0.8,
    line = 1.25,
    family = `${chart.font.replace(/["<>&]/g, "")}, ${/times|georgia|garamond|cambria|palatino|serif$/i.test(chart.font) ? "serif" : "Arial, Helvetica, sans-serif"}`,
    out: string[] = [];
  let crowded = false;
  const value = (v: number | null) => chartValue(chart, v, locale);

  const clip = (text: string, room: number, size: number, bold = false) => {
    if (measure(text, size, bold) <= room) return text;
    let end = text.length;
    while (end > 1 && measure(text.slice(0, end).trimEnd() + "…", size, bold) > room) end--;
    return text.slice(0, end).trimEnd() + "…";
  };
  const wrap = (text: string, room: number, size: number, max = 20, bold = false) => {
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
      let current = "";
      for (const word of paragraph.split(/\s+/)) {
        const next = current ? `${current} ${word}` : word;
        if (current && measure(next, size, bold) > room) {
          lines.push(current);
          current = word;
        } else current = next;
      }
      lines.push(current);
    }
    if (lines.length > max) lines.splice(max - 1, lines.length, lines.slice(max - 1).join(" "));
    return lines.map((l) => clip(l, room, size, bold));
  };
  const text = (
    s: string,
    x: number,
    y: number,
    { size = fs, anchor = "start", fill = INK, bold = false, rotate = 0 }: { size?: number; anchor?: "start" | "middle" | "end"; fill?: string; bold?: boolean; rotate?: number } = {},
  ) =>
    out.push(
      `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" fill="${fill}"${anchor === "start" ? "" : ` text-anchor="${anchor}"`}${bold ? ' font-weight="700"' : ""}${rotate ? ` transform="rotate(${rotate} ${n(x)} ${n(y)})"` : ""}>${esc(s)}</text>`,
    );
  /** Text centred on a height: the baseline sits a third of the size below. */
  const middle = (s: string, x: number, y: number, o: Parameters<typeof text>[3] = {}) => text(s, x, y + (o.size ?? fs) * 0.35, o);
  const lines = (all: string[], x: number, y: number, o: Parameters<typeof text>[3] = {}) => {
    const size = o.size ?? fs;
    all.forEach((l, i) => middle(l, x, y + (i - (all.length - 1) / 2) * size * line * 0.92, o));
  };
  const rect = (x: number, y: number, w: number, h: number, fill: string, extra = "") =>
    w > 0 && h > 0 && out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${extra}/>`);
  const stroke = (x1: number, y1: number, x2: number, y2: number, color: string, width = 0.6) =>
    out.push(`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${color}" stroke-width="${width}"/>`);
  /** A bar with its free end rounded, square at the baseline. */
  const bar = (x: number, y: number, w: number, h: number, fill: string, vertical: boolean) => {
    if (w <= 0 || h <= 0) return;
    const r = Math.min(2, w / 2, h / 2);
    out.push(
      vertical
        ? `<path fill="${fill}" d="M${n(x)},${n(y + h)}V${n(y + r)}Q${n(x)},${n(y)} ${n(x + r)},${n(y)}H${n(x + w - r)}Q${n(x + w)},${n(y)} ${n(x + w)},${n(y + r)}V${n(y + h)}Z"/>`
        : `<path fill="${fill}" d="M${n(x)},${n(y)}H${n(x + w - r)}Q${n(x + w)},${n(y)} ${n(x + w)},${n(y + r)}V${n(y + h - r)}Q${n(x + w)},${n(y + h)} ${n(x + w - r)},${n(y + h)}H${n(x)}Z"/>`,
    );
  };

  // ── Title, legend and note: what they take is out of the plot ───────────
  let top = pad;
  const header = (s: string, size: number, o: Parameters<typeof text>[3]) => {
    for (const l of wrap(s, W - pad * 2, size, 4, o?.bold)) {
      text(l, pad, top + size * 0.85, { ...o, size });
      top += size * line;
    }
  };
  if (chart.title) header(chart.title, fs * 1.3, { bold: true });
  if (chart.subtitle) header(chart.subtitle, fs, { fill: MUTED });
  if (chart.title || chart.subtitle) top += fs * 0.5;

  const slices = chart.type === "pie" || chart.type === "donut";
  const whole = slices ? totalOf(chart.series[0]?.values ?? []) : 0,
    // Thin slices have no room for their figure: the legend says them all.
    inLegend = chart.labels && !!chart.series[0]?.values.some((v) => (v ?? 0) > 0 && v! / whole < 0.05);
  const keys = slices
    ? chart.items.map((e, i) => ({
        label: inLegend ? `${e.label} (${value(chart.series[0].values[i])})` : e.label,
        color: chart.itemColors![i],
      }))
    : chart.series.map((s) => ({ label: s.label, color: s.color }));
  const box = fs * 0.75;
  /** Legend entries in rows, as many as fit in each. */
  const flow = () => {
    const rows: { x: number; label: string; color: string }[][] = [[]];
    let x = pad;
    for (const k of keys) {
      const label = clip(k.label, W - pad * 2 - box * 1.6, small),
        w = box * 1.6 + measure(label, small) + fs * 1.4;
      if (rows[rows.length - 1].length && x + w - fs * 1.4 > W - pad) {
        rows.push([]);
        x = pad;
      }
      rows[rows.length - 1].push({ x, label, color: k.color });
      x += w;
    }
    return rows;
  };
  const rowH = fs * 1.5;
  const drawFlow = (rows: ReturnType<typeof flow>, y: number) =>
    rows.forEach((row, i) =>
      row.forEach((k) => {
        const cy = y + rowH * (i + 0.5);
        rect(k.x, cy - box / 2, box, box, k.color, ' rx="1.5"');
        middle(k.label, k.x + box * 1.6, cy, { size: small });
      }),
    );
  if (chart.legend === "top") {
    const rows = flow();
    drawFlow(rows, top);
    top += rows.length * rowH + fs * 0.4;
  }
  const note = chart.note ? wrap(chart.note, W - pad * 2, fs * 0.82, 12) : [],
    noteH = note.length ? note.length * fs * 0.82 * line + fs * 0.6 : 0,
    bottomKeys = chart.legend === "bottom" ? flow() : [],
    bottomH = noteH + (bottomKeys.length ? bottomKeys.length * rowH + fs * 0.4 : 0) + pad;
  const sideKeys =
    chart.legend === "right"
      ? keys.map((k) => ({ ...k, lines: wrap(k.label, W * (slices ? 0.42 : 0.26) - box * 1.6, small, 2) }))
      : [];
  const sideW = sideKeys.length ? Math.max(...sideKeys.flatMap((k) => k.lines.map((l) => measure(l, small)))) + box * 1.6 + fs : 0,
    sideH = sideKeys.reduce((a, k) => a + k.lines.length * small * 1.2 + fs * 0.45, 0);

  const x0 = pad,
    x1 = W - pad - sideW,
    items = chart.items,
    count = items.length,
    groups = chart.series.length;
  const horizontal = ["bar", "bar-stacked", "bar-full", "dot"].includes(chart.type),
    stacked = chart.type.endsWith("-stacked") || chart.type.endsWith("-full"),
    full = chart.type.endsWith("-full");
  // A full-height chart divides each item by the sum of its own parts.
  const totals = items.map((_, i) => chart.series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const plotted = (s: number, i: number) => {
    const v = chart.series[s].values[i];
    return v === null ? null : full ? (totals[i] ? v / totals[i] : 0) : v;
  };
  const axisValue = (v: number) => (full ? chartValue({ unit: "percent", decimals: 0 }, v, locale) : value(v));
  const stackArea = chart.type === "area" && groups > 1;
  const peak = full ? 1 : stacked || stackArea ? Math.max(0, ...totals) : Math.max(0, ...chart.series.flatMap((s) => s.values.map((v) => v ?? 0)));

  let H: number;
  const begin = (content: number) => {
    const auto = top + Math.max(content, sideH) + bottomH;
    H = chart.height ? chart.height * CM : auto;
    return H - bottomH;
  };
  let end = 0;

  if (!count || !groups) {
    end = begin(fs * 8);
  } else if (horizontal) {
    // ── Horizontal bars and dots ─────────────────────────────────────────
    const bars = stacked || chart.type === "dot" ? 1 : groups,
      labelRoom = (x1 - x0) * 0.36,
      names = items.map((e) => wrap(e.label, labelRoom, fs, 2)),
      labelW = Math.max(0, ...names.flat().map((l) => measure(l, fs))),
      natural = Math.max(fs * 2.1, bars * fs * 1.3 + fs * 0.8, ...names.map((l) => l.length * fs * 1.15 + fs * 0.7)),
      titleW = chart.itemsTitle ? fs * 1.5 : 0,
      below = (chart.grid ? small * 1.7 : 0) + (chart.valuesTitle ? fs * 1.5 : 0);
    end = begin(natural * count + below);
    const left = x0 + titleW + labelW + fs * 0.7,
      ticks = chartTicks(peak, Math.max(2, Math.min(6, Math.floor((x1 - left) / (fs * 5))))),
      tail = chart.labels && !stacked ? Math.max(...chart.series.flatMap((s) => s.values.map((v) => measure(value(v), small)))) + fs * 0.9 : fs,
      right = Math.max(left + 20, x1 - tail),
      // Without a scale the longest bar takes the whole width.
      max = full ? 1 : chart.grid ? ticks[ticks.length - 1] : peak || 1,
      bottom = end - below,
      step = (bottom - top) / count,
      x = (v: number) => left + ((right - left) * v) / max;
    crowded = step < fs * 1.05 || (!stacked && chart.type !== "dot" && chart.labels && step / groups < small * 0.95);
    if (chart.grid)
      for (const v of ticks.filter((v) => v <= max * 1.0001)) {
        stroke(x(v), top, x(v), bottom, GRID);
        text(axisValue(v), x(v), bottom + small * 1.25, { size: small, anchor: "middle", fill: MUTED });
      }
    items.forEach((_, i) => {
      const cy = top + step * (i + 0.5);
      lines(step < names[i].length * fs * 1.15 ? [clip(items[i].label, labelRoom, fs)] : names[i], left - fs * 0.7, cy, { anchor: "end" });
      if (chart.type === "dot") {
        const known = chart.series.map((_, s) => plotted(s, i)).filter((v): v is number => v !== null);
        if (known.length) stroke(x(groups > 1 ? Math.min(...known) : 0), cy, x(Math.max(...known)), cy, groups > 1 ? BASE : "#cfd4da", 1);
        const r = Math.min(fs * 0.42, step * 0.3),
          last = known.indexOf(Math.max(...known));
        chart.series.forEach((s, k) => {
          const v = plotted(k, i);
          if (v === null) return;
          out.push(`<circle cx="${n(x(v))}" cy="${n(cy)}" r="${n(r)}" fill="${chart.itemColors?.[i] ?? s.color}" stroke="#ffffff" stroke-width="0.8"/>`);
          if (chart.labels && (groups === 1 || (groups === 2 && known.length === 2)))
            if (groups === 1 || k === last) middle(value(s.values[i]), x(v) + r + fs * 0.35, cy, { size: small });
            else if (x(v) - left > measure(value(s.values[i]), small) + r + fs * 0.5)
              middle(value(s.values[i]), x(v) - r - fs * 0.35, cy, { size: small, anchor: "end" });
        });
        return;
      }
      if (stacked) {
        const h = Math.min(step * 0.68, fs * 1.9);
        let at = 0;
        chart.series.forEach((s, k) => {
          const v = plotted(k, i) ?? 0;
          if (v > 0) {
            const a = x(at),
              w = x(at + v) - a,
              shown = full ? axisValue(v) : value(s.values[i]);
            rect(a, cy - h / 2, Math.max(0.4, w - (w > 3 ? 1 : 0)), h, s.color);
            if (chart.labels && measure(shown, small) < w - 4 && h > small) middle(shown, a + w / 2, cy, { size: small, anchor: "middle", fill: inkOn(s.color) });
          }
          at += v;
        });
        return;
      }
      const room = step * (groups > 1 ? 0.8 : 0.68),
        h = Math.min(room / groups, fs * 1.5),
        first = cy - (h * groups) / 2;
      chart.series.forEach((s, k) => {
        const y = first + h * k,
          v = plotted(k, i);
        if (v === null) {
          if (chart.labels) middle("—", left + fs * 0.4, y + h / 2, { size: small, fill: MUTED });
          return;
        }
        bar(left, y + 0.5, Math.max(v > 0 ? 0.8 : 0, x(v) - left), h - 1, chart.itemColors?.[i] ?? s.color, false);
        if (chart.labels) middle(value(v), Math.max(x(v), left) + fs * 0.4, y + h / 2, { size: Math.min(small, Math.max(h * 1.05, small * 0.8)) });
      });
    });
    stroke(left, top, left, bottom, BASE, 0.8);
    if (chart.valuesTitle) text(clip(chart.valuesTitle, right - left, fs), (left + right) / 2, end - fs * 0.35, { anchor: "middle", fill: MUTED });
    if (chart.itemsTitle) text(clip(chart.itemsTitle, bottom - top, fs), x0 + fs * 0.85, (top + bottom) / 2, { anchor: "middle", fill: MUTED, rotate: -90 });
  } else if (slices) {
    // ── Pie and ring ─────────────────────────────────────────────────────
    end = begin(Math.min(x1 - x0, 9 * CM));
    const r = Math.max(10, Math.min(x1 - x0, end - top) / 2 - 2),
      cx = x0 + (x1 - x0) / 2,
      cy = top + (end - top) / 2,
      inner = chart.type === "donut" ? r * 0.58 : 0;
    let at = -Math.PI / 2;
    const p = (a: number, radius: number) => `${n(cx + radius * Math.cos(a))},${n(cy + radius * Math.sin(a))}`;
    chart.series[0].values.forEach((v, i) => {
      const sweep = whole ? ((v ?? 0) / whole) * Math.PI * 2 : 0;
      if (sweep <= 0) return;
      const to = at + sweep,
        color = chart.itemColors![i],
        big = sweep > Math.PI ? 1 : 0;
      if (sweep > Math.PI * 2 - 1e-6)
        out.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="${n((r + inner) / 2)}" fill="none" stroke="${color}" stroke-width="${n(r - inner)}"/>`);
      else
        out.push(
          `<path fill="${color}" stroke="${chart.transparent ? "none" : "#ffffff"}" stroke-width="1.2" stroke-linejoin="round" d="${inner ? `M${p(at, inner)}` : `M${n(cx)},${n(cy)}`}L${p(at, r)}A${n(r)},${n(r)} 0 ${big} 1 ${p(to, r)}${inner ? `L${p(to, inner)}A${n(inner)},${n(inner)} 0 ${big} 0 ${p(at, inner)}` : ""}Z"/>`,
        );
      const mid = (at + to) / 2,
        radius = inner ? (r + inner) / 2 : r * 0.68,
        shown = value(v),
        room = Math.min(sweep * radius, inner ? r - inner : r);
      // Where it does not fit, the legend has it.
      if (chart.labels && !(inLegend && (v ?? 0) / whole < 0.05) && measure(shown, small) < room - 2 && sweep * radius > small * 1.2)
        middle(shown, cx + radius * Math.cos(mid), cy + radius * Math.sin(mid), { size: small, anchor: "middle", fill: inkOn(color) });
      else if (chart.labels && chart.legend === "none" && sweep > 0.02) crowded = true;
      at = to;
    });
  } else if (chart.type === "treemap") {
    end = begin((x1 - x0) * 0.6);
    const s = chart.series[0],
      cells = squarify(
        s.values.map((v, i) => ({ i, v: Math.max(0, v ?? 0) })).filter((c) => c.v > 0),
        { x: x0, y: top, w: x1 - x0, h: end - top },
      );
    for (const { i, x, y, w, h } of cells) {
      const color = chart.itemColors?.[i] ?? s.color,
        ink = inkOn(color);
      rect(x + 0.6, y + 0.6, w - 1.2, h - 1.2, color, ' rx="1.5"');
      const room = w - fs,
        name = room > fs * 1.5 ? wrap(items[i].label, room, small, Math.max(1, Math.floor((h - fs * 0.8) / (small * line)) - (chart.labels ? 1 : 0))) : [],
        shown = chart.labels ? value(s.values[i]) : "";
      if (h < small * line + fs * 0.4 || !name.length || (name[0].endsWith("…") && name[0].length < 4)) {
        crowded = true;
        continue;
      }
      name.forEach((l, k) => text(l, x + fs * 0.5, y + fs * 0.35 + small * (0.9 + k * line), { size: small, fill: ink, bold: true }));
      if (shown && h > (name.length + 1) * small * line + fs * 0.4 && measure(shown, small) < room)
        text(shown, x + fs * 0.5, y + fs * 0.35 + small * (0.9 + name.length * line), { size: small, fill: ink });
    }
  } else if (chart.type === "heatmap") {
    // ── Heatmap: items down, series across ───────────────────────────────
    const labelRoom = (x1 - x0) * 0.3,
      names = items.map((e) => wrap(e.label, labelRoom, fs, 2)),
      labelW = Math.max(0, ...names.flat().map((l) => measure(l, fs))),
      left = x0 + (chart.itemsTitle ? fs * 1.5 : 0) + labelW + fs * 0.6,
      cell = (x1 - left) / groups,
      figures = chart.series.flatMap((s) => s.values).filter((v): v is number => v !== null),
      max = Math.max(1e-9, ...figures.map(Math.abs)),
      widest = Math.max(0, ...chart.series.map((s) => measure(s.label, small))),
      heads = chart.series.map((s) => wrap(s.label, cell - 3, small, 3)),
      // Headings stand upright when their words do not fit in a cell.
      turned = cell < fs * 3 || heads.some((h) => h.some((l) => l.endsWith("…"))),
      headH = turned ? Math.min(widest, fs * 11) + fs * 0.6 : Math.max(...heads.map((h) => h.length)) * small * line + fs * 0.4;
    end = begin(headH + count * Math.max(fs * 2, ...names.map((l) => l.length * fs * 1.15 + fs * 0.5)));
    const y0 = top + headH,
      step = (end - y0) / count;
    crowded = step < fs * 1.05 || cell < small * 1.3;
    chart.series.forEach((s, k) => {
      const cx = left + cell * (k + 0.5);
      if (turned) text(clip(s.label, headH - fs * 0.5, small), cx + small * 0.35, y0 - fs * 0.4, { size: small, rotate: -90 });
      else lines(heads[k], cx, y0 - fs * 0.2 - (heads[k].length * small * line) / 2, { size: small, anchor: "middle" });
    });
    items.forEach((_, i) => {
      const y = y0 + step * i;
      lines(names[i], left - fs * 0.6, y + step / 2, { anchor: "end" });
      chart.series.forEach((s, k) => {
        const v = s.values[i],
          x = left + cell * k;
        // ±1.96 is the 5 % threshold of a residual; ±3.29, the 0.1 % one.
        const color =
          v === null || (!chart.diverging && v <= 0)
            ? TRACK
            : chart.diverging
              ? chart.ramp[3 + Math.sign(v) * (Math.abs(v) < 1 ? 0 : Math.abs(v) < 1.96 ? 1 : Math.abs(v) < 3.29 ? 2 : 3)]
              : chart.ramp[Math.min(6, Math.floor((v / max) * 6.999))];
        rect(x + 0.5, y + 0.5, cell - 1, step - 1, color);
        if (!chart.labels) return;
        const shown = v === null ? "—" : value(v),
          size = Math.min(small, (small * (cell - 3)) / Math.max(1, measure(shown, small)));
        if (size < small * 0.6) crowded = true;
        else middle(shown, x + cell / 2, y + step / 2, { size, anchor: "middle", fill: v === null ? MUTED : inkOn(color) });
      });
    });
    if (chart.itemsTitle) text(clip(chart.itemsTitle, end - y0, fs), x0 + fs * 0.85, (y0 + end) / 2, { anchor: "middle", fill: MUTED, rotate: -90 });
  } else {
    // ── Columns, lines and areas ─────────────────────────────────────────
    const column = chart.type.startsWith("column"),
      titleW = chart.valuesTitle ? fs * 1.5 : 0,
      ticks = full ? [0, 0.25, 0.5, 0.75, 1] : chartTicks(peak),
      max = ticks[ticks.length - 1],
      axisW = chart.grid ? Math.max(...ticks.map((v) => measure(axisValue(v), small))) + fs * 0.6 : 0,
      right = x1 - (column ? 0 : fs * 0.8),
      spread = (from: number) => (column ? (right - from) / count : count > 1 ? (right - from) / (count - 1) : right - from),
      headsIn = (room: number) => items.map((e) => wrap(e.label, room - small * 0.4, small, 3)),
      origin = x0 + titleW + axisW,
      fits = headsIn(spread(origin)).every((h) => h.every((l) => !l.endsWith("…"))),
      // A slanted first label reaches to the left of its own column.
      half = column ? 1 / (2 * count) : 0,
      reach = chart.ordinal || fits ? 0 : Math.min(measure(items[0].label, small), fs * 13) * 0.71 + 0.5,
      left = Math.max(origin, reach ? Math.min((pad + reach - right * half) / (1 - half), x0 + (x1 - x0) * 0.25) : 0),
      slot = spread(left),
      heads = headsIn(slot),
      widest = Math.max(...items.map((e) => measure(e.label, small))),
      // Periods and intervals skip labels; categories are all written, slanted.
      thin = chart.ordinal && !fits,
      every = thin ? Math.max(1, Math.ceil((widest + fs * 0.8) / slot)) : 1,
      slant = !chart.ordinal && !fits,
      slantW = Math.min(widest, fs * 13),
      labelH = slant ? slantW * 0.71 + small * 1.1 : (thin ? 1 : Math.max(...heads.map((h) => h.length))) * small * line + fs * 0.3,
      below = labelH + (chart.itemsTitle ? fs * 1.5 : 0);
    end = begin((x1 - x0) * 0.46 + below);
    const bottom = end - below,
      ceiling = top + (chart.labels && !stacked ? small * 1.3 : 2),
      y = (v: number) => bottom - ((bottom - ceiling) * v) / (max || 1),
      x = (i: number) => (column ? left + slot * (i + 0.5) : count > 1 ? left + slot * i : (left + right) / 2);
    crowded = bottom - ceiling < fs * 5 || (slant && slot < small * 1.1);
    if (chart.grid)
      for (const v of ticks) {
        stroke(left, y(v), right, y(v), GRID);
        middle(axisValue(v), left - fs * 0.5, y(v), { size: small, anchor: "end", fill: MUTED });
      }
    if (column) {
      const room = slot * 0.76,
        w = Math.min(stacked ? room : room / groups, fs * 4.5),
        // Every figure in one size, or none: a number wider than its column
        // would run into the next one.
        figure = Math.min(
          small,
          ...chart.series.flatMap((s) =>
            s.values.map((v) => (v === null ? small : (small * (groups > 1 ? w : slot) * 1.02) / Math.max(1, measure(value(v), small)))),
          ),
        ),
        figures = chart.labels && figure >= small * 0.6;
      if (chart.labels && !figures && !stacked && !chart.ordinal) crowded = true;
      items.forEach((_, i) => {
        let at = 0;
        chart.series.forEach((s, k) => {
          const v = plotted(k, i);
          if (v === null) return;
          if (stacked) {
            const a = y(at + v),
              h = y(at) - a,
              shown = full ? axisValue(v) : value(s.values[i]);
            if (v > 0) rect(x(i) - w / 2, a + (h > 3 ? 1 : 0), w, Math.max(0.4, h - (h > 3 ? 1 : 0)), s.color);
            if (chart.labels && h > small * 1.25 && measure(shown, small) < w - 2) middle(shown, x(i), a + h / 2, { size: small, anchor: "middle", fill: inkOn(s.color) });
            at += v;
            return;
          }
          const bx = x(i) - (w * groups) / 2 + w * k,
            gap = Math.min(1, w * 0.12);
          bar(bx + gap / 2, y(v), w - gap, Math.max(v > 0 ? 0.8 : 0, bottom - y(v)), chart.itemColors?.[i] ?? s.color, true);
          if (figures) text(value(v), bx + w / 2, y(v) - figure * 0.35, { size: figure, anchor: "middle" });
        });
      });
    } else {
      const base = items.map(() => 0);
      const runs = (values: (number | null)[]) => {
        const found: number[][] = [];
        values.forEach((v, i) => {
          if (v === null) return;
          const last = found[found.length - 1];
          if (last && last[last.length - 1] === i - 1) last.push(i);
          else found.push([i]);
        });
        return found;
      };
      chart.series.forEach((s) => {
        const tops = s.values.map((v, i) => (v === null ? null : stackArea ? base[i] + v : v));
        for (const run of runs(tops)) {
          const edge = run.map((i) => `${n(x(i))},${n(y(tops[i]!))}`);
          if (chart.type === "area")
            out.push(
              `<polygon fill="${s.color}"${stackArea ? "" : ' fill-opacity="0.35"'} points="${[...edge, ...[...run].reverse().map((i) => `${n(x(i))},${n(y(stackArea ? base[i] : 0))}`)].join(" ")}"/>`,
            );
          if (run.length === 1) out.push(`<circle cx="${n(x(run[0]))}" cy="${n(y(tops[run[0]]!))}" r="2" fill="${s.color}"/>`);
          else
            out.push(
              `<polyline fill="none" stroke="${stackArea ? "#ffffff" : s.color}" stroke-width="${stackArea ? 0.8 : 1.6}" stroke-linejoin="round" stroke-linecap="round" points="${edge.join(" ")}"/>`,
            );
        }
        if (chart.labels && !stackArea) {
          const gap = Math.max(1, Math.ceil((Math.max(...s.values.map((v) => measure(value(v), small))) + 2) / slot));
          s.values.forEach((v, i) => {
            if (v === null || i % gap) return;
            out.push(`<circle cx="${n(x(i))}" cy="${n(y(v))}" r="1.8" fill="${s.color}"/>`);
            text(value(v), x(i), y(v) - small * 0.55, { size: small, anchor: "middle" });
          });
        }
        if (stackArea) tops.forEach((v, i) => v !== null && (base[i] = v));
      });
    }
    stroke(left, bottom, right, bottom, BASE, 0.8);
    items.forEach((e, i) => {
      if (slant) text(clip(e.label, Math.min(slantW, (x(i) - pad) * 1.41), small), x(i) + small * 0.35, bottom + small * 1.05, { size: small, anchor: "end", rotate: -45 });
      else if (thin) {
        if (i % every === 0) text(e.label, x(i), bottom + small * 1.35, { size: small, anchor: "middle" });
      } else lines(heads[i], x(i), bottom + fs * 0.2 + (heads[i].length * small * line) / 2, { size: small, anchor: "middle" });
    });
    if (chart.itemsTitle) text(clip(chart.itemsTitle, right - left, fs), (left + right) / 2, end - fs * 0.35, { anchor: "middle", fill: MUTED });
    if (chart.valuesTitle) text(clip(chart.valuesTitle, bottom - top, fs), x0 + fs * 0.85, (top + bottom) / 2, { anchor: "middle", fill: MUTED, rotate: -90 });
  }

  if (sideKeys.length) {
    let y = top + Math.max(0, (end - top - sideH) / 2);
    if (sideH > end - top + 1) crowded = true;
    for (const k of sideKeys) {
      const h = k.lines.length * small * 1.2;
      rect(x1 + fs, y + small * 0.6 - box / 2, box, box, k.color, ' rx="1.5"');
      k.lines.forEach((l, i) => middle(l, x1 + fs + box * 1.6, y + small * (0.6 + i * 1.2), { size: small }));
      y += h + fs * 0.45;
    }
  }
  let y = end;
  if (bottomKeys.length) {
    drawFlow(bottomKeys, y + fs * 0.4);
    y += bottomKeys.length * rowH + fs * 0.4;
  }
  note.forEach((l, i) => text(l, pad, y + fs * 0.6 + fs * 0.82 * (0.85 + i * line), { size: fs * 0.82, fill: MUTED }));

  const height = H!,
    cm = (points: number) => n(points / CM);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cm(W)}cm" height="${cm(height)}cm" viewBox="0 0 ${n(W)} ${n(height)}" font-family="${esc(family)}" role="img">${chart.title ? `<title>${esc(chart.title)}</title>` : ""}${chart.transparent ? "" : `<rect width="${n(W)}" height="${n(height)}" fill="#ffffff"/>`}${out.join("")}</svg>`;
  return { svg, width: W, height, crowded: crowded || (end - top < fs * 4 && count > 0) };
}

const totalOf = (values: (number | null)[]) => values.reduce<number>((a, v) => a + Math.max(0, v ?? 0), 0);

type Box = { x: number; y: number; w: number; h: number };
/** Rectangles as square as they can be, the largest first (Bruls et al., 2000). */
function squarify(cells: { i: number; v: number }[], box: Box): (Box & { i: number })[] {
  const sorted = [...cells].sort((a, b) => b.v - a.v),
    total = sorted.reduce((a, c) => a + c.v, 0),
    out: (Box & { i: number })[] = [];
  if (!total) return out;
  const scale = (box.w * box.h) / total;
  let { x, y, w, h } = box,
    row: { i: number; area: number }[] = [];
  const worst = (areas: number[], side: number) => {
    const s = areas.reduce((a, b) => a + b, 0);
    return Math.max((side * side * Math.max(...areas)) / (s * s), (s * s) / (side * side * Math.min(...areas)));
  };
  const place = () => {
    const s = row.reduce((a, c) => a + c.area, 0),
      across = w >= h,
      side = across ? h : w,
      depth = side ? s / side : 0;
    let at = across ? y : x;
    for (const c of row) {
      const length = depth ? c.area / depth : 0;
      out.push(across ? { i: c.i, x, y: at, w: depth, h: length } : { i: c.i, x: at, y, w: length, h: depth });
      at += length;
    }
    if (across) {
      x += depth;
      w -= depth;
    } else {
      y += depth;
      h -= depth;
    }
    row = [];
  };
  for (const c of sorted) {
    const area = c.v * scale,
      side = Math.min(w, h),
      areas = row.map((r) => r.area);
    if (areas.length && worst([...areas, area], side) > worst(areas, side)) place();
    row.push({ i: c.i, area });
  }
  if (row.length) place();
  return out;
}
