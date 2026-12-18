// The chart a statistic leaves Imago as: which figures it offers, what is
// shown of them, the corrections made by hand, and the drawing. Synthetic data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cooccurrence, crosstab, frequency, numeric, trend, type StatResult, type StatSpec } from "../shared/statistics";
import {
  applyEdits,
  canFold,
  canFoldSeries,
  canShowEmpty,
  CHART_TYPES,
  chartRows,
  chartTable,
  chartTicks,
  chartTypes,
  chartValue,
  editKey,
  DIVERGING,
  EMPTY,
  HIGH,
  LOW,
  MEASURE_PREFIX,
  orderedItems,
  OTHER,
  PALETTES,
  resolveChart,
  selectedMeasures,
  SERIES_PREFIX,
  type ChartOptions,
  type ChartTable,
} from "../shared/chartExport";
import { drawChart, inkOn } from "../shared/chartSvg";

const times = <T,>(n: number, value: T) => Array.from({ length: n }, () => value);
const t = (text: string) => text;
const NAMES: Record<string, string> = { theme: "Tema", support: "Soporte", year: "Año", height: "Alto" };
const SPECS: Record<StatResult["kind"], StatSpec> = {
  frequency: { kind: "frequency", columnId: "theme" },
  crosstab: { kind: "crosstab", rowColumnId: "theme", colColumnId: "support" },
  cooccurrence: { kind: "cooccurrence", columnId: "theme" },
  trend: { kind: "trend", yearColumnId: "year", seriesColumnId: "support" },
  numeric: { kind: "numeric", columnId: "height" },
};
const tableOf = (result: StatResult, more: { matrix?: boolean; swap?: boolean; multiSeries?: boolean } = {}) =>
  chartTable(result, { t, name: (id) => NAMES[id ?? ""] ?? "", spec: SPECS[result.kind], number: String, ...more });
const options = (change: Partial<ChartOptions> = {}): ChartOptions => ({
  type: "bar",
  measures: ["count"],
  limit: 20,
  seriesLimit: 20,
  order: "value",
  manual: [],
  hidden: [],
  names: {},
  colors: {},
  from: null,
  to: null,
  other: false,
  empty: false,
  swap: false,
  title: "",
  subtitle: "",
  note: "",
  itemsTitle: null,
  valuesTitle: null,
  legend: "auto",
  labels: true,
  grid: false,
  decimals: 1,
  palette: "color",
  font: "Arial",
  fontSize: 10,
  width: 16,
  height: null,
  transparent: false,
  ...change,
});
const resolve = (table: ChartTable, change: Partial<ChartOptions> = {}, edits = {}) => resolveChart(table, options(change), edits, t);
const labels = (chart: { items: { label: string }[] }) => chart.items.map((i) => i.label);
const near = (actual: number | null | undefined, expected: number, what = "") =>
  assert.ok(actual != null && Math.abs(actual - expected) < 2e-4, `${what} ${actual} ≈ ${expected}`);

// 12 records: 5 A, 3 B, 1 C, 1 D and 2 without a value.
const THEMES = [...times(5, ["A"]), ...times(3, ["B"]), ["C"], ["D"], [], []];

test("frequency: «Otros» and the empty records complete the total, whatever the calculation left out", () => {
  for (const limit of [20, 2]) {
    const table = tableOf(frequency(THEMES, limit)),
      chart = resolve(table, { type: "pie", limit: 2, other: true, empty: true });
    assert.deepEqual(chart.items.map((i) => i.key), ["A", "B", OTHER, EMPTY]);
    assert.deepEqual(chart.series[0].values, [5, 3, 2, 2]);
    const share = resolve(table, { type: "pie", measures: ["share"], limit: 2, other: true, empty: true }).series[0].values;
    near(share.reduce<number>((a, v) => a + (v ?? 0), 0), 1, "shares");
  }
  // With every value in the chart there is nothing to fold.
  assert.deepEqual(labels(resolve(tableOf(frequency(THEMES)), { other: true })), ["A", "B", "C", "D"]);
});

test("frequency: records with several values are not parts of a whole", () => {
  const table = tableOf(frequency([["A", "B"], ["A"], ["B"]]));
  assert.equal(table.parts, false);
  assert.deepEqual(chartTypes(table, table.measures[0]), ["bar", "column", "dot"]);
  assert.equal(canFold(table, options()), false);
  assert.equal(canShowEmpty(table, options()), false);
});

test("frequency by group: both units share the chart; what cannot be added up is not", () => {
  // A: 3 X, 1 Y. B: 1 Y, 1 empty.
  const table = tableOf(frequency([["X"], ["X"], ["X"], ["Y"], ["Y"], []], 20, [["A"], ["A"], ["A"], ["A"], ["B"], ["B"]]));
  assert.deepEqual(table.measures.map((m) => m.key), ["count", "share", "groupMean", "groupShare", "groupCount"]);
  const both = resolve(table, { measures: ["share", "groupMean"], empty: true });
  assert.deepEqual(both.series.map((s) => s.key), ["share", "groupMean"]);
  assert.deepEqual(labels(both), ["X", "Y", "Sin valor"]);
  // X: (3/4 + 0) / 2. Y: (1/4 + 1/2) / 2. Empty: (0 + 1/2) / 2.
  [0.375, 0.375, 0.25].forEach((v, i) => near(both.series[1].values[i], v, "group mean"));
  const spread = resolve(table, { measures: ["share", "groupShare"], limit: 1, other: true });
  assert.equal(spread.items[1].key, OTHER);
  near(spread.series[0].values[1], 1 / 3);
  assert.equal(spread.series[1].values[1], null, "the groups of «Otros» are unknown");
  // Values the calculation left out have no known mean by group: not a zero.
  const cut = tableOf(frequency([["X"], ["X"], ["Y"], []], 1, [["A"], ["B"], ["B"], ["B"]])),
    partial = resolve(cut, { measures: ["share", "groupMean"], other: true });
  assert.deepEqual([partial.items[1].key, partial.series[1].values[1]], [OTHER, null]);
  assert.equal(cut.empty!.groupMean, undefined);
  // Counts and percentages never share an axis.
  assert.deepEqual(selectedMeasures(table, options({ measures: ["count", "share"] })).map((m) => m.key), ["count"]);
  assert.deepEqual(selectedMeasures(table, options({ measures: ["share", "groupMean"], type: "pie" })).map((m) => m.key), ["share"]);
  // The mean by group keeps its colour on its own.
  assert.equal(resolve(table, { measures: ["groupMean"] }).series[0].color, both.series[1].color);
});

test("items: order, number, hidden ones and names", () => {
  const table = tableOf(frequency([["Serie 10"], ["Serie 2"], ["Serie 2"], ["Álbum"], ["Álbum"], ["Álbum"]]));
  assert.deepEqual(labels(resolve(table)), ["Álbum", "Serie 2", "Serie 10"]);
  assert.deepEqual(labels(resolve(table, { order: "alpha" })), ["Álbum", "Serie 2", "Serie 10"]);
  assert.deepEqual(labels(resolve(table, { order: "manual", manual: ["Serie 10", "Álbum", "Serie 2"] })), ["Serie 10", "Álbum", "Serie 2"]);
  // A hidden one leaves its place to the next.
  assert.deepEqual(labels(resolve(table, { limit: 2, hidden: ["Álbum"] })), ["Serie 2", "Serie 10"]);
  assert.deepEqual(labels(resolve(table, { names: { "Serie 2": "Segunda", Álbum: "  " } })), ["Álbum", "Segunda", "Serie 10"]);
});

test("slices stop where the colours of the palette end", () => {
  const table = tableOf(frequency(Array.from({ length: 12 }, (_, i) => [`v${i}`])));
  const shown = (palette: ChartOptions["palette"], type: ChartOptions["type"]) =>
    orderedItems(table, options({ palette, type })).filter((i) => i.shown).length;
  assert.equal(shown("color", "pie"), 8);
  assert.equal(shown("safe", "donut"), 6);
  assert.equal(shown("safe", "bar"), 12);
  const colors = resolve(table, { type: "pie", other: true }).itemColors!;
  assert.equal(new Set(colors).size, colors.length, "no colour repeats");
});

// a·x 3, a·y 1, b·x 1, b·y 2, b·z 1
const CROSS = [
  [["a"], ["a"], ["a"], ["a"], ["b"], ["b"], ["b"], ["b"]],
  [["x"], ["x"], ["x"], ["y"], ["x"], ["y"], ["y"], ["z"]],
] as const;
const cross = () => crosstab(CROSS[0].map((v) => [...v]), CROSS[1].map((v) => [...v]));

test("crosstab: types, swapped sides and what is left out of a 100 % chart", () => {
  const table = tableOf(cross());
  assert.deepEqual([table.itemsName, table.seriesName], ["Tema", "Soporte"]);
  assert.deepEqual(chartTypes(table, table.measures[0]), ["bar", "column", "bar-stacked", "column-stacked", "bar-full", "column-full", "dot", "heatmap"]);
  assert.deepEqual(chartTypes(table, table.measures.find((m) => m.key === "residual")), ["heatmap"]);
  const value = (c: ReturnType<typeof resolve>, item: string, series: string) =>
    c.series.find((s) => s.label === series)!.values[c.items.findIndex((i) => i.label === item)];
  assert.equal(value(resolve(table, { type: "bar-stacked" }), "a", "x"), 3);
  const swapped = tableOf(cross(), { swap: true });
  assert.equal(swapped.itemsName, "Soporte");
  assert.equal(value(resolve(swapped, { type: "bar-stacked" }), "x", "a"), 3);
  // Shares are always within the item, so they change with the side.
  near(value(resolve(table, { measures: ["share"] }), "a", "x"), 3 / 4);
  near(value(resolve(swapped, { measures: ["share"] }), "x", "a"), 3 / 4);
  near(value(resolve(swapped, { measures: ["share"] }), "y", "a"), 1 / 3);
  // One series of three: a 100 % chart always says what is missing.
  const hidden = [SERIES_PREFIX + "y", SERIES_PREFIX + "z"];
  assert.deepEqual(resolve(table, { type: "bar-full", hidden }).series.map((s) => [s.key, s.values]), [["x", [3, 1]], [OTHER, [1, 3]]]);
  assert.equal(resolve(table, { type: "bar-stacked", hidden }).series.length, 1);
  assert.equal(resolve(table, { type: "bar-stacked", hidden, other: true }).series.length, 2);
  assert.equal(canFoldSeries(table, options({ type: "heatmap" })), false);
  const multi = crosstab([["a", "b"], ["a"]], [["x"], ["y"]]);
  assert.equal(chartTypes(tableOf(multi), tableOf(multi).measures[0]).some((x) => /stacked|full/.test(x)), false);
});

test("hiding a series, or an item called the same, does not repaint or hide the others", () => {
  const table = tableOf(cross()),
    all = resolve(table, { type: "column" }),
    some = resolve(table, { type: "column", hidden: [SERIES_PREFIX + all.series[0].key] });
  assert.deepEqual(some.series.map((s) => [s.key, s.color]), all.series.slice(1).map((s) => [s.key, s.color]));
  const same = tableOf(crosstab([["a"], ["b"]], [["a"], ["b"]]));
  const chart = resolve(same, { hidden: ["a"], names: { [SERIES_PREFIX + "a"]: "Columna a" } });
  assert.deepEqual(labels(chart), ["b"]);
  assert.deepEqual(chart.series.map((s) => s.label).sort(), ["Columna a", "b"]);
});

test("colours chosen by hand: a series, a slice, one bar that stands out and the ends of a heat map", () => {
  const red = "#aa0011",
    table = tableOf(frequency(THEMES, 20, THEMES.map(() => ["A"])));
  assert.equal(resolve(table, { colors: { [MEASURE_PREFIX + "count"]: red } }).series[0].color, red);
  const pie = resolve(table, { type: "pie", colors: { B: red } });
  assert.deepEqual(pie.itemColors!.map((c) => c === red), [false, true, false, false]);
  // One bar: the rest keep the colour of the series, and so does the legend.
  for (const type of ["bar", "column", "dot", "treemap"] as const) {
    assert.equal(resolve(table, { type }).itemColors, null);
    const chart = resolve(table, { type, colors: { B: red } }),
      base = chart.series[0].color;
    assert.deepEqual(chart.itemColors, [base, red, base, base], type);
    assert.equal(drawChart(chart, "es").svg.split(`"${red}"`).length - 1, 1, type);
  }
  // With two measures a colour tells the measure, not the item.
  assert.equal(resolve(table, { measures: ["share", "groupMean"], colors: { B: red } }).itemColors, null);
  const two = tableOf(cross());
  assert.equal(resolve(two, { type: "column", colors: { [SERIES_PREFIX + "y"]: red } }).series.find((s) => s.key === "y")!.color, red);
  const heat = resolve(two, { type: "heatmap", colors: { [HIGH]: red } }).ramp;
  assert.equal(heat.length, 7);
  assert.equal(heat[6], red);
  const light = heat.map((c) => parseInt(c.slice(3, 5), 16));
  assert.deepEqual(light, [...light].sort((a, b) => b - a), "from light to the colour chosen");
  assert.deepEqual(resolve(two, { type: "heatmap" }).ramp, [...PALETTES.color.ramp]);
  const residual = { type: "heatmap" as const, measures: ["residual"] };
  assert.deepEqual(resolve(two, residual).ramp, DIVERGING);
  const ends = resolve(two, { ...residual, colors: { [LOW]: "#005500", [HIGH]: red } }).ramp;
  assert.deepEqual([ends[0], ends[3], ends[6]], ["#005500", DIVERGING[3], red]);
  assert.deepEqual(resolve(two, { ...residual, colors: { [HIGH]: red } }).ramp.slice(0, 4), DIVERGING.slice(0, 4));
});

test("trend: its periods keep their order, a period without records has no share", () => {
  const result = trend([1920, 1920, 1920, 1922, 1923], [["p"], ["p"], ["q"], ["q"], []], "year"),
    table = tableOf(result);
  assert.deepEqual(table.items.map((i) => i.label), ["1920", "1921", "1922", "1923"]);
  assert.ok(chartTypes(table, table.measures[0]).includes("area"));
  assert.equal(chartTypes(tableOf(result, { multiSeries: true }), table.measures[0]).includes("area"), false);
  const share = resolve(table, { type: "line", measures: ["share"], other: true });
  const p = share.series.find((s) => s.key === "p")!.values;
  near(p[0], 2 / 3);
  assert.equal(p[1], null);
  // 1923 has a record with no support: it is the rest.
  assert.deepEqual(share.series.find((s) => s.key === OTHER)!.values, [0, null, 0, 1]);
  assert.deepEqual(labels(resolve(table, { type: "line", order: "alpha", from: "1921", to: "1922" })), ["1921", "1922"]);
  // A stored period that no longer exists is not a limit.
  assert.equal(resolve(table, { type: "line", from: "1800", to: "1801" }).items.length, 4);
  assert.deepEqual(tableOf(trend([1925, 1931], null, "decade")).items.map((i) => i.label), ["1920s", "1930s"]);
});

test("numeric and co-occurrence", () => {
  const histogram = tableOf(numeric([1, 2, 2, 3, 4, null], 3));
  assert.equal(histogram.ordinal, true);
  assert.equal(histogram.values.count[0].reduce<number>((a, v) => a + (v ?? 0), 0), 5);
  near(histogram.values.share[0].reduce<number>((a, v) => a + (v ?? 0), 0), 1);
  const pairs = cooccurrence([["a", "b"], ["a", "b", "c"], ["c"]]);
  assert.ok(chartTypes(tableOf(pairs), tableOf(pairs).measures[0], true).includes("heatmap"));
  assert.equal(resolve(tableOf(pairs)).items[0].label, "a + b");
  const matrix = resolve(tableOf(pairs, { matrix: true }), { type: "heatmap", limit: 1, seriesLimit: 1 });
  assert.deepEqual([matrix.items.length, matrix.series.length], [3, 3], "a matrix is never cut on one side");
  matrix.series.forEach((s, i) => assert.equal(s.values[i], null, "a label with itself"));
  const less = resolve(tableOf(pairs, { matrix: true }), { type: "heatmap", hidden: ["a"], names: { b: "Be" } });
  assert.deepEqual([labels(less), less.series.map((s) => s.label)], [["Be", "c"], ["Be", "c"]]);
});

test("a figure corrected by hand: the percentages follow and still add up, and the table stays as it was", () => {
  const table = tableOf(frequency(THEMES, 20, THEMES.map(() => ["A"]))),
    before = JSON.stringify(table),
    count = editKey("count", "", "A"),
    edited = applyEdits(table, { [count]: 6 });
  assert.equal(edited.values.count[0][0], 6);
  // One more A is one more record: 13, with the 2 that have no value.
  [6, 3, 1, 1].forEach((n, i) => near(edited.values.share[0][i], n / 13));
  assert.deepEqual(edited.values.count[0].slice(1), table.values.count[0].slice(1));
  for (const limit of [1, 3]) {
    const whole = resolve(tableOf(frequency(THEMES, limit)), { type: "pie", measures: ["share"], limit, other: true, empty: true }, { [count]: 30 });
    assert.ok(Math.abs(whole.series[0].values.reduce<number>((a, v) => a + (v ?? 0), 0) - 1) < 5e-4, "parts of 100 %");
  }
  // With several values per record they are not parts: only its own moves.
  const multi = tableOf(frequency([["A", "B"], ["A"], ["B"], []])),
    one = applyEdits(multi, { [count]: 1 });
  assert.deepEqual(one.values.share[0], [0.25, 0.5]);
  // In a period, its series and what is left out share the total; the others stay.
  const years = tableOf(trend([1920, 1920, 1920, 1921], [["p"], ["p"], [], ["p"]], "year")),
    later = applyEdits(years, { [editKey("count", "p", "1920")]: 4 });
  near(later.values.share[0][0], 4 / 5);
  near(later.seriesRest!.share[0], 1 / 5);
  assert.equal(later.values.share[0][1], 1);
  assert.deepEqual(edited.values.groupMean, table.values.groupMean);
  assert.equal(JSON.stringify(table), before);
  assert.equal(applyEdits(table, {}), table);
  // A share written by hand wins over the one that follows its count.
  assert.equal(applyEdits(table, { [count]: 6, [editKey("share", "", "A")]: 0.9 }).values.share[0][0], 0.9);
  // In a crosstab the whole is the item: its other shares follow too.
  const two = tableOf(cross()),
    x = two.series!.findIndex((s) => s.key === "x"),
    y = two.series!.findIndex((s) => s.key === "y"),
    a = two.items.findIndex((i) => i.key === "a"),
    moved = applyEdits(two, { [editKey("count", "x", "a")]: 4 });
  near(moved.values.share[x][a], 4 / 5);
  near(moved.values.share[y][a], 1 / 5);
  assert.deepEqual(moved.values.share.map((s) => s[1 - a]), two.values.share.map((s) => s[1 - a]));
  // The order by value is that of the corrected figures.
  assert.deepEqual(labels(resolve(table, {}, { [editKey("count", "", "D")]: 50 })), ["D", "A", "B", "C"]);
});

test("texts: titles suggested, written or removed, and the legend", () => {
  const table = tableOf(frequency(THEMES, 20, THEMES.map(() => ["A"])));
  assert.equal(resolve(table).valuesTitle, "Registros");
  assert.equal(resolve(table, { valuesTitle: "" }).valuesTitle, "");
  assert.equal(resolve(table, { valuesTitle: "Fotografías" }).valuesTitle, "Fotografías");
  assert.equal(resolve(table, { title: "  Temas  " }).title, "Temas");
  assert.equal(resolve(table).legend, "none");
  assert.equal(resolve(table, { measures: ["share", "groupMean"] }).legend, "top");
  assert.equal(resolve(table, { measures: ["share", "groupMean"], names: { [MEASURE_PREFIX + "share"]: "Parte" } }).series[0].label, "Parte");
  assert.equal(resolve(table, { type: "donut" }).legend, "right");
  assert.equal(resolve(table, { type: "donut", legend: "bottom" }).legend, "bottom");
  assert.deepEqual(chartRows(resolve(table, { limit: 1 })), { head: ["Tema", "Registros"], rows: [["A", 5]] });
});

test("figures and ticks", () => {
  const percent = { unit: "percent" as const, decimals: 1 };
  assert.equal(chartValue(percent, null, "es"), "—");
  assert.equal(chartValue(percent, 0.5162, "en"), "51.6%");
  assert.equal(chartValue(percent, -0.00001, "en"), "0%");
  assert.equal(chartValue({ unit: "number", decimals: 0 }, -0.01, "en"), "0");
  assert.equal(chartValue({ unit: "count", decimals: 1 }, 1234, "en"), "1,234");
  assert.deepEqual(chartTicks(23), [0, 5, 10, 15, 20, 25]);
  assert.deepEqual(chartTicks(0), [0, 1]);
  for (const max of [0.07, 0.398, 1, 7, 99, 1234]) {
    const ticks = chartTicks(max);
    assert.ok(ticks[ticks.length - 1] >= max * 0.999 && ticks.length <= 8, `${max}: ${ticks}`);
  }
  for (const palette of Object.values(PALETTES))
    for (const color of [...palette.series, ...palette.ramp]) assert.ok(["#1f2328", "#ffffff"].includes(inkOn(color).toLowerCase()));
});

/** Every tag closed in order and nothing left loose. */
function wellFormed(xml: string) {
  const open: string[] = [];
  for (const [, close, name, , self] of xml.matchAll(/<(\/?)([a-zA-Z:]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g)) {
    if (close) assert.equal(open.pop(), name);
    else if (!self) open.push(name);
  }
  assert.deepEqual(open, []);
  const loose = xml.replace(/<(\/?)([a-zA-Z:]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g, "");
  assert.doesNotMatch(loose, /[<>]|&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/);
}

test("drawing: every type, size and awkward name gives a sound SVG of the size asked for", () => {
  const strange = [...times(5, ['Ríos & "mares" <b>']), ...times(3, ["B"]), [], ["Un nombre larguísimo que no cabe de ninguna manera en una sola línea del gráfico"]],
    tables = [
      tableOf(frequency(strange, 20, strange.map((_, i) => [String(i % 3)]))),
      tableOf(cross()),
      tableOf(trend([1920, 1920, 1922, 1931], [["p"], ["q"], ["q"], []], "year")),
      tableOf(trend([1920, 1920, 1922], null, "year")),
      tableOf(numeric([1, 2, 2, 3, 4], 3)),
      tableOf(cooccurrence([["a", "b"], ["a", "b", "c"], ["c"]]), { matrix: true }),
    ];
  const seen = new Set<string>();
  for (const table of tables)
    for (const measure of table.measures)
      for (const type of chartTypes(table, measure, table.matrix))
        for (const look of [{}, { width: 8, fontSize: 7, grid: true, other: true, empty: true }, { width: 25.4, height: 14.3, labels: false, transparent: true }]) {
          seen.add(type);
          const chart = resolve(table, { type, measures: [measure.key], title: 'Temas & «más» <1950>', subtitle: "Sub", note: "Fuente: propia.", ...look }),
            drawing = drawChart(chart, "es");
          wellFormed(drawing.svg);
          assert.doesNotMatch(drawing.svg, /NaN|undefined|Infinity/, `${type} ${measure.key}`);
          assert.ok(Math.abs((drawing.width / 72) * 2.54 - chart.width) < 0.01);
          if (chart.height) assert.ok(Math.abs((drawing.height / 72) * 2.54 - chart.height) < 0.01);
          for (const [, w, h] of drawing.svg.matchAll(/<rect[^>]* width="([^"]+)" height="([^"]+)"/g)) assert.ok(Number(w) >= 0 && Number(h) >= 0, `${type}: a box of ${w} × ${h}`);
        }
  assert.deepEqual([...seen].sort(), [...CHART_TYPES].sort());
});

test("drawing: warns when the labels do not fit, and not when they do", () => {
  const table = tableOf(frequency(Array.from({ length: 40 }, (_, i) => [`Elemento ${i}`]), 200));
  assert.equal(drawChart(resolve(table, { limit: 8 }), "es").crowded, false);
  assert.equal(drawChart(resolve(table, { limit: 40, height: 5 }), "es").crowded, true);
  assert.equal(drawChart(resolve(table, { limit: 40, type: "column", width: 8 }), "es").crowded, true);
});
