// What a statistic looks like once it leaves Imago: the figures a result
// holds as one table (measures × series × items), what the researcher chose
// to show of it, and the chart that comes out. Pure: the drawing is in
// chartSvg.ts and the Word file in electron/export/chartDocx.ts, and both
// start from the same resolved chart.
import type { StatResult, StatSpec } from "./statistics";

export const CHART_TYPES = [
  "bar",
  "column",
  "bar-stacked",
  "column-stacked",
  "bar-full",
  "column-full",
  "dot",
  "line",
  "area",
  "pie",
  "donut",
  "treemap",
  "heatmap",
] as const;
export type ChartType = (typeof CHART_TYPES)[number];
/** Types Word draws by itself, so they stay editable there; the rest go as an image. */
export const NATIVE_TYPES: readonly ChartType[] = [
  "bar",
  "column",
  "bar-stacked",
  "column-stacked",
  "bar-full",
  "column-full",
  "line",
  "area",
  "pie",
  "donut",
];
export type ChartUnit = "count" | "percent" | "number";
export type ChartMeasure = {
  key: string;
  label: string;
  unit: ChartUnit;
  /** Parts add up: it can be stacked, and what is not shown folds into «Otros». */
  additive: boolean;
  diverging?: boolean;
  /** Its colour slot when several measures share the chart: it never changes. */
  slot: number;
};
export type ChartEntry = { key: string; label: string };
/** [series][item]; a null has no figure (a period without records). */
export type Cube = Record<string, (number | null)[][]>;
export type ChartTable = {
  itemsName: string;
  seriesName: string;
  items: ChartEntry[];
  /** Null: one series per measure, so several measures can be shown at once. */
  series: ChartEntry[] | null;
  measures: ChartMeasure[];
  values: Cube;
  /** Items are periods or intervals: they keep their order. */
  ordinal: boolean;
  /** Items are exclusive parts of one whole. */
  parts: boolean;
  /** Items and series are the same labels: what is hidden leaves both sides. */
  matrix?: boolean;
  /** Series are exclusive parts of each item. */
  stackable: boolean;
  /** A share that follows its count when the count is corrected by hand. */
  derived: {
    measure: string;
    from: string;
    base: number[] | "series";
    /** What adds up to the base, so a corrected count moves it: every item, or the series of each one. */
    whole?: "items" | "series";
  }[];
  /** Figures of the values the calculation itself left out. */
  rest?: Record<string, number | null>;
  /** Records without a value. */
  empty?: Record<string, number | null>;
  /** Series left out of each item, by measure. */
  seriesRest?: Record<string, (number | null)[]>;
};

export const OTHER = "\u0000other";
export const EMPTY = "\u0000empty";
/** More colours than these cannot be told apart. */
export const MAX_SERIES = 8;
export const MAX_SLICES = 8;

export const PALETTES = {
  color: {
    series: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
    ramp: ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#184f95", "#0d366b"],
  },
  // Okabe–Ito, in the order that keeps neighbours furthest apart under CVD.
  safe: {
    series: ["#0072b2", "#e69f00", "#cc79a7", "#d55e00", "#56b4e9", "#009e73"],
    ramp: ["#d6e8f3", "#a8cfe5", "#74b2d5", "#3f93c2", "#0072b2", "#005688", "#00395b"],
  },
  gray: {
    series: ["#333333", "#a6a6a6", "#6b6b6b", "#d0d0d0", "#1a1a1a", "#8c8c8c"],
    ramp: ["#ededed", "#d6d6d6", "#b8b8b8", "#949494", "#6e6e6e", "#494949", "#262626"],
  },
} as const;
export type PaletteId = keyof typeof PALETTES;
/** Negative to positive residuals, with a neutral middle. */
export const DIVERGING = ["#b8302f", "#e66767", "#f5bcbb", "#f0efec", "#b7d3f6", "#5598e7", "#1c5cab"];
/** Colours chosen for the ends of a heat map: its highest values and, with residuals, its lowest. */
export const HIGH = "\u0000high";
export const LOW = "\u0000low";
/** From a colour (0) to white (1). */
const tint = (hex: string, white: number) =>
  "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - white) + 255 * white).toString(16).padStart(2, "0")).join("");
function rampOf(options: Pick<ChartOptions, "palette" | "colors">, diverging: boolean): string[] {
  const high = options.colors[HIGH],
    low = options.colors[LOW];
  if (!diverging) return high ? [0.86, 0.72, 0.57, 0.42, 0.28, 0.14, 0].map((w) => tint(high, w)) : [...PALETTES[options.palette].ramp];
  const side = [0, 0.35, 0.7];
  return [
    ...(low ? side.map((w) => tint(low, w)) : DIVERGING.slice(0, 3)),
    DIVERGING[3],
    ...(high ? [...side].reverse().map((w) => tint(high, w)) : DIVERGING.slice(4)),
  ];
}
/** What is left over recedes, whatever the palette. */
const otherColor = (palette: PaletteId) => (palette === "gray" ? "#e6e6e6" : "#9b9b9b"),
  emptyColor = (palette: PaletteId) => (palette === "gray" ? "#f2f2f2" : "#cfcfcf");

export type ChartOptions = {
  type: ChartType;
  measures: string[];
  /** Items shown (the rest can fold into «Otros»). */
  limit: number;
  /** Series shown. */
  seriesLimit: number;
  order: "value" | "alpha" | "original" | "manual";
  manual: string[];
  hidden: string[];
  /** Names written by hand, by key of an item, a series or a measure. */
  names: Record<string, string>;
  colors: Record<string, string>;
  /** First and last period shown. */
  from: string | null;
  to: string | null;
  other: boolean;
  empty: boolean;
  swap: boolean;
  title: string;
  subtitle: string;
  note: string;
  /** Null: the one Imago suggests. */
  itemsTitle: string | null;
  valuesTitle: string | null;
  legend: "auto" | "none" | "top" | "bottom" | "right";
  labels: boolean;
  grid: boolean;
  decimals: number;
  palette: PaletteId;
  font: string;
  fontSize: number;
  /** Centimetres; a null height follows the content. */
  width: number;
  height: number | null;
  transparent: boolean;
};

export type ResolvedSeries = { key: string; label: string; color: string; values: (number | null)[] };
export type ResolvedChart = {
  type: ChartType;
  unit: ChartUnit;
  diverging: boolean;
  ordinal: boolean;
  items: ChartEntry[];
  itemsName: string;
  series: ResolvedSeries[];
  /** One colour per item, where items and not series are told apart or some stand out. */
  itemColors: string[] | null;
  ramp: string[];
  title: string;
  subtitle: string;
  note: string;
  itemsTitle: string;
  valuesTitle: string;
  legend: "none" | "top" | "bottom" | "right";
  labels: boolean;
  grid: boolean;
  decimals: number;
  font: string;
  fontSize: number;
  width: number;
  height: number | null;
  transparent: boolean;
};

type T = (text: string) => string;
const ratio = (a: number, b: number) => (b ? a / b : 0);
const transpose = <V,>(m: V[][], cols: number): V[][] => Array.from({ length: cols }, (_, j) => m.map((r) => r[j]));
const sum = (values: (number | null)[]) => values.reduce<number>((a, v) => a + (v ?? 0), 0);

/** The figures of a result, as the exporter offers them. */
export function chartTable(
  result: StatResult,
  context: {
    t: T;
    /** The name of a property. */
    name: (id: string | null | undefined) => string;
    spec: StatSpec;
    /** A pair list and a matrix are the same co-occurrences. */
    matrix?: boolean;
    swap?: boolean;
    /** A record may have several values of the property that makes the series. */
    multiSeries?: boolean;
    number: (value: number) => string;
  },
): ChartTable {
  const { t, name, spec, number } = context,
    grouped = !!result.grouping;
  const measure = (key: string, label: string, unit: ChartUnit, additive: boolean, slot = 0): ChartMeasure => ({
    key,
    label: t(label),
    unit,
    additive,
    slot,
  });
  switch (result.kind) {
    case "frequency": {
      const items = result.categories,
        appearances = result.visual?.by === "appearances",
        row = (pick: (c: (typeof items)[number]) => number | null | undefined) => [items.map((c) => pick(c) ?? null)];
      const measures = [
        measure("count", appearances ? "Apariciones" : "Registros", "count", true),
        measure("share", appearances ? "% de apariciones" : "% de registros", "percent", true),
      ];
      const values: Cube = { count: row((c) => c.count), share: row((c) => c.share) };
      if (grouped) {
        measures.push(
          measure("groupMean", "Media por grupo", "percent", true, 1),
          measure("groupShare", "% de grupos que lo incluyen", "percent", false, 2),
          measure("groupCount", "Grupos", "count", false, 2),
        );
        values.groupMean = row((c) => c.groupMean);
        values.groupShare = row((c) => c.groupShare);
        values.groupCount = row((c) => c.groupCount);
      }
      const base = appearances ? (result.visual?.total ?? 0) : result.records,
        means = sum(values.groupMean?.[0] ?? []),
        whole = !result.multi && !appearances;
      return {
        itemsName: name(spec.kind === "frequency" ? spec.columnId : null),
        seriesName: "",
        items: items.map((c) => ({ key: c.label, label: c.label })),
        series: null,
        measures,
        values,
        ordinal: false,
        // Regions are always exclusive; records are when each has one value.
        parts: appearances || whole,
        stackable: false,
        derived: [{ measure: "share", from: "count", base: items.map(() => base), ...(appearances || whole ? { whole: "items" as const } : {}) }],
        rest: {
          count: result.other,
          share: ratio(result.other, base),
          // Known only when every value is in the table.
          groupMean: result.other ? null : 0,
        },
        ...(whole
          ? {
              empty: {
                count: result.empty,
                share: ratio(result.empty, result.records),
                // Within each group the shares add up to 1, with the empty ones.
                ...(grouped && !result.other ? { groupMean: Math.max(0, 1 - means) } : {}),
              },
            }
          : {}),
      };
    }
    case "crosstab": {
      const swap = !!context.swap,
        turn = <V,>(m: V[][]) => (swap ? m : transpose(m, result.cols.length)),
        weighted = result.weighted,
        rowsOf = swap ? result.cols : result.rows,
        colsOf = swap ? result.rows : result.cols,
        rowName = name(spec.kind === "crosstab" ? (swap ? spec.colColumnId : spec.rowColumnId) : null),
        counts = turn(result.counts),
        share = (m: number[][]) => {
          const totals = rowsOf.map((_, i) => sum(m.map((s) => s[i])));
          return m.map((s) => s.map((v, i) => ratio(v, totals[i])));
        };
      const measures = [
        measure("count", "Registros", "count", true),
        { ...measure("share", "", "percent", true), label: t("% dentro de «{name}»").replace("{name}", rowName) },
        { ...measure("residual", "Residuo", "number", false), diverging: true },
      ];
      const values: Cube = { count: counts, share: share(counts), residual: turn(result.residuals) };
      if (weighted) {
        measures.push(measure("groupCount", "Grupos", "count", false), {
          ...measure("groupMean", "", "percent", true),
          label: t("% dentro de «{name}», cada grupo pesa igual").replace("{name}", rowName),
        });
        values.groupCount = turn(weighted.groupCounts);
        values.groupMean = share(turn(weighted.counts));
      }
      return {
        itemsName: rowName,
        seriesName: name(spec.kind === "crosstab" ? (swap ? spec.rowColumnId : spec.colColumnId) : null),
        items: rowsOf.map((l) => ({ key: l, label: l })),
        series: colsOf.map((l) => ({ key: l, label: l })),
        measures,
        values,
        ordinal: false,
        parts: false,
        stackable: !result.multi,
        derived: [{ measure: "share", from: "count", base: "series" }],
        // The table is complete: only the columns left out of the chart remain.
        ...(result.multi
          ? {}
          : { seriesRest: Object.fromEntries(measures.filter((m) => m.additive).map((m) => [m.key, rowsOf.map(() => 0)])) }),
      };
    }
    case "cooccurrence": {
      if (context.matrix) {
        const entries = result.labels.map((l) => ({ key: l, label: l })),
          off = (m: number[][]) => m.map((r, i) => r.map((v, j) => (i === j ? null : v)));
        return {
          itemsName: "",
          seriesName: "",
          items: entries,
          series: entries,
          measures: [
            measure("count", "Registros", "count", false),
            ...(result.groupMatrix ? [measure("groupCount", "Grupos", "count", false)] : []),
          ],
          values: { count: off(result.matrix), ...(result.groupMatrix ? { groupCount: off(result.groupMatrix) } : {}) },
          ordinal: false,
          matrix: true,
          parts: false,
          stackable: false,
          derived: [],
        };
      }
      const pairs = result.pairs;
      return {
        itemsName: t("Pares de etiquetas"),
        seriesName: "",
        items: pairs.map((p) => ({ key: `${p.a}\u0000${p.b}`, label: `${p.a} + ${p.b}` })),
        series: null,
        measures: [
          measure("count", "Registros", "count", false),
          ...(grouped ? [measure("groupCount", "Grupos con el par", "count", false, 1)] : []),
          measure("jaccard", "Jaccard", "number", false),
          measure("lift", "Lift", "number", false),
        ],
        values: {
          count: [pairs.map((p) => p.count)],
          ...(grouped ? { groupCount: [pairs.map((p) => p.groups ?? 0)] } : {}),
          jaccard: [pairs.map((p) => p.jaccard)],
          lift: [pairs.map((p) => p.lift)],
        },
        ordinal: false,
        parts: false,
        stackable: false,
        derived: [],
      };
    }
    case "trend": {
      const items = result.buckets.map((b) => {
          const label = result.bucket === "decade" ? `${b}s` : String(b);
          return { key: label, label };
        }),
        itemsName = name(spec.kind === "trend" ? spec.yearColumnId : null);
      if (!result.series.length)
        return {
          itemsName,
          seriesName: "",
          items,
          series: null,
          measures: [
            measure("count", "Registros", "count", true),
            ...(result.groupTotals ? [measure("groupCount", "Grupos", "count", false, 1)] : []),
          ],
          values: { count: [result.totals], ...(result.groupTotals ? { groupCount: [result.groupTotals] } : {}) },
          ordinal: true,
          parts: false,
          stackable: false,
          derived: [],
        };
      const count = result.series.map((s) => s.values),
        share = count.map((s) => s.map((v, i) => (result.totals[i] ? v / result.totals[i] : null))),
        means = result.series.map((s) => s.groupMeans ?? []),
        left = (m: (number | null)[][], whole: (i: number) => number | null) =>
          items.map((_, i) => {
            const all = whole(i);
            return all === null ? null : Math.max(0, all - sum(m.map((s) => s[i])));
          });
      return {
        itemsName,
        seriesName: name(spec.kind === "trend" ? spec.seriesColumnId : null),
        items,
        series: result.series.map((s) => ({ key: s.label, label: s.label })),
        measures: [
          measure("count", "Registros", "count", true),
          measure("share", "% de registros", "percent", true),
          ...(grouped
            ? [
                measure("groupMean", "Media por grupo", "percent", true),
                measure("groupShare", "% de grupos que lo incluyen", "percent", false),
                measure("groupCount", "Grupos", "count", false),
              ]
            : []),
        ],
        values: {
          count,
          share,
          ...(grouped
            ? {
                groupMean: means,
                groupShare: result.series.map((s) => s.groupShares ?? []),
                groupCount: result.series.map((s) => s.groupCounts ?? []),
              }
            : {}),
        },
        ordinal: true,
        parts: false,
        stackable: !context.multiSeries,
        derived: [{ measure: "share", from: "count", base: result.totals, ...(context.multiSeries ? {} : { whole: "series" as const }) }],
        ...(context.multiSeries
          ? {}
          : {
              seriesRest: {
                count: left(count, (i) => result.totals[i]),
                share: left(share, (i) => (result.totals[i] ? 1 : null)),
                ...(grouped ? { groupMean: left(means, (i) => (result.groupTotals?.[i] ? 1 : null)) } : {}),
              },
            }),
      };
    }
    case "numeric":
      return {
        itemsName: name(spec.kind === "numeric" ? spec.columnId : null),
        seriesName: "",
        items: result.histogram.map((h) => {
          const label = `${number(h.from)}–${number(h.to)}`;
          return { key: label, label };
        }),
        series: null,
        measures: [measure("count", "Registros", "count", true), measure("share", "% de registros", "percent", true)],
        values: {
          count: [result.histogram.map((h) => h.count)],
          share: [result.histogram.map((h) => ratio(h.count, result.n))],
        },
        ordinal: true,
        parts: false,
        stackable: false,
        derived: [{ measure: "share", from: "count", base: result.histogram.map(() => result.n), whole: "items" }],
      };
  }
}

/** The chart types that tell the truth about a table and a measure. */
export function chartTypes(table: ChartTable, measure: ChartMeasure | undefined, matrix = false): ChartType[] {
  const several = !!table.series,
    types: ChartType[] = [];
  if (!measure?.diverging) {
    types.push("bar", "column");
    if (several && table.stackable && measure?.additive) types.push("bar-stacked", "column-stacked", "bar-full", "column-full");
    if (!table.ordinal) types.push("dot");
    if (table.ordinal) types.push("line");
    // Filled areas pile up, so several series must add up.
    if (table.ordinal && (!several || (table.stackable && measure?.additive))) types.push("area");
    if (!several && table.parts && measure?.additive) types.push("pie", "donut", "treemap");
  }
  if (several || matrix) types.push("heatmap");
  return types;
}

/** The measures that can share the chart with the first one: one axis, one unit. */
export function selectedMeasures(table: ChartTable, options: Pick<ChartOptions, "measures" | "type">): ChartMeasure[] {
  const chosen = options.measures
    .map((key) => table.measures.find((m) => m.key === key))
    .filter((m): m is ChartMeasure => !!m);
  const first = chosen[0] ?? table.measures[0];
  if (!first) return [];
  if (table.series || singleSeries(options.type)) return [first];
  return table.measures.filter((m) => m.unit === first.unit && (m === first || chosen.includes(m)) && !(m.unit === "number" && m !== first));
}
/** Charts where one item can stand out in a colour of its own. */
export const canHighlight = (table: ChartTable, options: ChartOptions) =>
  ["bar", "column", "dot", "treemap"].includes(options.type) && !table.series && selectedMeasures(table, options).length === 1;
export const singleSeries = (type: ChartType) => ["pie", "donut", "treemap", "area"].includes(type);

/** A figure corrected by hand: `measure|series|item`. Only the export sees it. */
export type ChartEdits = Record<string, number>;
export const editKey = (measure: string, series: string, item: string) => JSON.stringify([measure, series, item]);

export function applyEdits(table: ChartTable, edits: ChartEdits): ChartTable {
  if (!Object.keys(edits).length) return table;
  const series = table.series ?? [{ key: "", label: "" }],
    values: Cube = {};
  for (const m of table.measures)
    values[m.key] = table.values[m.key].map((row, s) =>
      row.map((v, i) => edits[editKey(m.key, series[s].key, table.items[i].key)] ?? v),
    );
  const rest = { ...table.rest },
    empty = { ...table.empty },
    seriesRest = { ...table.seriesRest },
    part = (count: number, whole: number) => (whole ? Math.round((count / whole) * 1e4) / 1e4 : 0);
  for (const { measure, from, base, whole } of table.derived) {
    // Percentages keep adding up to 100: the total follows its corrected parts.
    const moved = table.items.map((_, i) => sum(values[from].map((row, s) => (row[i] ?? 0) - (table.values[from][s][i] ?? 0)))),
      all = sum(moved),
      total = (i: number) => (base === "series" ? sum(values[from].map((r) => r[i])) : base[i] + (whole === "items" ? all : whole === "series" ? moved[i] : 0));
    const touched = (s: number, i: number) =>
      whole === "items"
        ? values[from].some((row, n) => row.some((v, k) => v !== table.values[from][n][k]))
        : values[from].some((row, n) => (base === "series" || whole === "series" || n === s) && row[i] !== table.values[from][n][i]);
    values[measure] = values[measure].map((row, s) =>
      row.map((v, i) => (editKey(measure, series[s].key, table.items[i].key) in edits || !touched(s, i) || !total(i) ? v : part(values[from][s][i] ?? 0, total(i)))),
    );
    if (whole === "items" && all) {
      if (rest[from] != null) rest[measure] = part(rest[from], total(0));
      if (empty[from] != null) empty[measure] = part(empty[from], total(0));
    }
    if (whole === "series" && seriesRest[from] && seriesRest[measure])
      seriesRest[measure] = seriesRest[measure].map((v, i) => (moved[i] ? part(seriesRest[from][i] ?? 0, total(i)) : v));
  }
  return {
    ...table,
    values,
    ...(table.rest ? { rest } : {}),
    ...(table.empty ? { empty } : {}),
    ...(table.seriesRest ? { seriesRest } : {}),
  };
}

const collate = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const named = (options: ChartOptions, e: ChartEntry) => options.names[e.key]?.trim() || e.label;

const maxSlices = (options: ChartOptions) => Math.min(MAX_SLICES, PALETTES[options.palette].series.length);

/** Every item in the order chosen, shown or not, and which ones are shown. */
export function orderedItems(table: ChartTable, options: ChartOptions): { entry: ChartEntry; index: number; shown: boolean }[] {
  const main = selectedMeasures(table, options)[0],
    weight = (i: number) => (main ? sum(table.values[main.key].map((s) => s[i])) : 0);
  let order = table.items.map((entry, index) => ({ entry, index }));
  if (table.ordinal) {
    const start = options.from ? table.items.findIndex((i) => i.key === options.from) : 0,
      end = options.to ? table.items.findIndex((i) => i.key === options.to) : table.items.length - 1;
    const hidden = new Set(options.hidden);
    return order
      .filter(({ index }) => index >= Math.max(0, start) && index <= (end < 0 ? table.items.length - 1 : end))
      .map((o) => ({ ...o, shown: !hidden.has(o.entry.key) }));
  }
  if (options.order === "alpha") order = [...order].sort((a, b) => collate(named(options, a.entry), named(options, b.entry)));
  else if (options.order === "value" && !main?.diverging && !(table.series && !main?.additive))
    order = [...order].sort((a, b) => weight(b.index) - weight(a.index) || a.index - b.index);
  else if (options.order === "manual") {
    const at = new Map(options.manual.map((key, i) => [key, i]));
    order = [...order].sort((a, b) => (at.get(a.entry.key) ?? 1e9) - (at.get(b.entry.key) ?? 1e9) || a.index - b.index);
  }
  const hidden = new Set(options.hidden),
    // Beyond eight slices the colours repeat and the parts cannot be read.
    limit = options.type === "pie" || options.type === "donut" ? Math.min(maxSlices(options), options.limit) : table.matrix ? Infinity : options.limit;
  let room = limit;
  return order.map((o) => ({ ...o, shown: !hidden.has(o.entry.key) && room-- > 0 }));
}

export const canFold = (table: ChartTable, options: ChartOptions) =>
  !table.series && table.parts && selectedMeasures(table, options).some((m) => m.additive);
export const canShowEmpty = (table: ChartTable, options: ChartOptions) =>
  !!table.empty && !table.series && selectedMeasures(table, options).some((m) => table.empty![m.key] != null);

/** The series of a chart with one, in order: shown ones first decide the colours. */
export function shownSeries(table: ChartTable, options: ChartOptions): { entry: ChartEntry; index: number; shown: boolean }[] {
  if (!table.series) return [];
  const hidden = new Set(options.hidden.filter((key) => key.startsWith(SERIES_PREFIX)).map((key) => key.slice(SERIES_PREFIX.length))),
    limit = table.matrix
      ? Infinity
      : options.type === "heatmap"
        ? options.seriesLimit
        : Math.min(MAX_SERIES, PALETTES[options.palette].series.length, options.seriesLimit);
  if (table.matrix) options.hidden.forEach((key) => hidden.add(key));
  let room = limit;
  return table.series.map((entry, index) => ({ entry, index, shown: !hidden.has(entry.key) && room-- > 0 }));
}
export const canFoldSeries = (table: ChartTable, options: ChartOptions) =>
  options.type !== "heatmap" && table.seriesRest?.[selectedMeasures(table, options)[0]?.key] !== undefined;
/** A row and a column can have the same name: series are hidden and renamed apart. */
export const SERIES_PREFIX = "\u0000s:";
export const MEASURE_PREFIX = "\u0000m:";
const seriesName = (options: ChartOptions, e: ChartEntry) => options.names[SERIES_PREFIX + e.key]?.trim() || e.label;
const measureName = (options: ChartOptions, m: ChartMeasure) => options.names[MEASURE_PREFIX + m.key]?.trim() || m.label;

export function resolveChart(source: ChartTable, options: ChartOptions, edits: ChartEdits, t: T): ResolvedChart {
  const table = applyEdits(source, edits),
    palette = PALETTES[options.palette],
    measures = selectedMeasures(table, options),
    main = measures[0],
    order = orderedItems(table, options),
    shown = order.filter((o) => o.shown),
    picked = shown.map((o) => o.index);
  const items: ChartEntry[] = shown.map((o) => ({ key: o.entry.key, label: named(options, o.entry) }));
  const slot = (n: number) => palette.series[n % palette.series.length];
  let series: ResolvedSeries[];
  if (table.series) {
    const all = shownSeries(table, options),
      visible = all.filter((s) => s.shown),
      size = palette.series.length,
      // A series past the palette takes a colour no visible one has.
      free = palette.series.map((_, n) => n).filter((n) => !visible.some((s) => s.index === n));
    series = visible
      .map((s) => ({
        key: s.entry.key,
        label: table.matrix ? named(options, s.entry) : seriesName(options, s.entry),
        // The colour is the series' own: hiding another does not repaint it.
        color: options.colors[SERIES_PREFIX + s.entry.key] ?? slot(s.index < size ? s.index : (free.shift() ?? s.index)),
        values: picked.map((i) => table.values[main.key][s.index][i]),
      }));
    const rest = table.seriesRest?.[main.key];
    // A 100 % chart without what is left out would not be out of the total.
    if (canFoldSeries(table, options) && rest && (options.other || options.type.endsWith("-full"))) {
      const values = picked.map((i) => {
        const base = rest[i];
        return base === null ? null : base + sum(all.filter((s) => !s.shown).map((s) => table.values[main.key][s.index][i]));
      });
      if (values.some((v) => (v ?? 0) > 1e-9))
        series.push({
          key: OTHER,
          label: options.names[SERIES_PREFIX + OTHER]?.trim() || t("Resto"),
          color: options.colors[SERIES_PREFIX + OTHER] ?? otherColor(options.palette),
          values,
        });
    }
  } else {
    const left = order.filter((o) => !o.shown).map((o) => o.index),
      other = options.other && canFold(table, options),
      empty = options.empty && canShowEmpty(table, options);
    if (other) items.push({ key: OTHER, label: options.names[OTHER]?.trim() || t("Otros") });
    if (empty) items.push({ key: EMPTY, label: options.names[EMPTY]?.trim() || t("Sin valor") });
    series = measures.map((m) => {
      const rest = table.rest?.[m.key];
      return {
        key: m.key,
        label: measureName(options, m),
        color: options.colors[MEASURE_PREFIX + m.key] ?? slot(m.slot),
        values: [
          ...picked.map((i) => table.values[m.key][0][i]),
          ...(other ? [m.additive && rest != null ? rest + sum(left.map((i) => table.values[m.key][0][i])) : null] : []),
          ...(empty ? [table.empty?.[m.key] ?? null] : []),
        ],
      };
    });
    if (other && !series.some((s) => (s.values[picked.length] ?? 0) > 1e-9)) {
      // Nothing was left out.
      items.splice(picked.length, 1);
      series.forEach((s) => s.values.splice(picked.length, 1));
    }
  }
  const slices = options.type === "pie" || options.type === "donut";
  const ranks = new Map(order.filter((o) => o.shown).map((o, i) => [o.entry.key, i]));
  const itemColors = slices
    ? items.map(
        (e) =>
          options.colors[e.key] ?? (e.key === OTHER ? otherColor(options.palette) : e.key === EMPTY ? emptyColor(options.palette) : slot(ranks.get(e.key) ?? 0)),
      )
    : canHighlight(table, options) && items.some((e) => options.colors[e.key])
      ? items.map((e) => options.colors[e.key] ?? series[0].color)
      : null;
  const multiple = slices || (options.type !== "heatmap" && options.type !== "treemap" && series.length > 1);
  const valuesTitle = options.valuesTitle ?? (options.type.endsWith("-full") && main ? t("Porcentaje") : multiple && !table.series && !slices ? "" : main ? measureName(options, main) : "");
  return {
    type: options.type,
    unit: main?.unit ?? "count",
    diverging: !!main?.diverging,
    ordinal: table.ordinal,
    items,
    itemsName: table.itemsName,
    series,
    itemColors,
    ramp: rampOf(options, !!main?.diverging),
    title: options.title.trim(),
    subtitle: options.subtitle.trim(),
    note: options.note.trim(),
    itemsTitle: options.itemsTitle ?? (table.ordinal ? table.itemsName : ""),
    valuesTitle,
    legend: !multiple ? "none" : options.legend === "auto" ? (slices ? "right" : "top") : options.legend,
    labels: options.labels,
    grid: options.grid,
    decimals: options.decimals,
    font: options.font,
    fontSize: options.fontSize,
    width: options.width,
    height: options.height,
    transparent: options.transparent,
  };
}

/** A figure as the chart writes it. */
export function chartValue(chart: Pick<ResolvedChart, "unit" | "decimals">, value: number | null, locale: string): string {
  if (value === null) return "—";
  // Never «-0».
  const digits = chart.unit === "percent" ? chart.decimals + 2 : Math.max(1, chart.decimals);
  if (Math.abs(value) < 0.5 / 10 ** digits) value = 0;
  if (chart.unit === "percent")
    return value.toLocaleString(locale, { style: "percent", maximumFractionDigits: chart.decimals });
  return value.toLocaleString(locale, {
    maximumFractionDigits: chart.unit === "number" ? Math.max(1, chart.decimals) : chart.decimals,
  });
}

/** Round "nice" ticks from 0 to at least `max`. */
export function chartTicks(max: number, count = 5): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count,
    power = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999) ?? raw,
    out: number[] = [];
  for (let i = 0; i * step < max * 0.999 + step; i++) out.push(Math.round(i * step * 1e6) / 1e6);
  return out;
}

/** The exported figures as a table, for Excel, CSV and the data inside Word. */
export function chartRows(chart: ResolvedChart): { head: string[]; rows: (string | number | null)[][] } {
  return {
    head: [chart.itemsName || chart.itemsTitle || "", ...chart.series.map((s) => s.label)],
    rows: chart.items.map((item, i) => [item.label, ...chart.series.map((s) => s.values[i])]),
  };
}

export type ChartFormat = "docx" | "svg" | "png" | "jpeg" | "tiff" | "pdf" | "xlsx";
export type ChartExportInput = {
  format: ChartFormat;
  fileName: string;
  svg: string;
  png: Uint8Array | null;
  dpi: number;
  /** Centimetres. */
  width: number;
  height: number;
  /** Word: a chart Word draws, and not an image. */
  native: boolean;
  sheet: string;
  chart: ResolvedChart;
};
