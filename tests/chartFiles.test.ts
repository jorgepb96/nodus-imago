// The files a chart is exported to, opened again: Word (drawn by Word or as an
// image), Excel and the formats made of pixels; and the choices remembered.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import AdmZip from "adm-zip";
import sharp from "sharp";
import { NATIVE_TYPES, PALETTES, type ChartExportInput, type ChartType, type ResolvedChart } from "../shared/chartExport";
import { drawChart } from "../shared/chartSvg";
import { schemas } from "../shared/validation";
import { chartFile } from "../electron/export/chartFile";
import { forgetChartPrefs, readChartPrefs, writeChartPrefs } from "../src/chartExportPrefs";

const NAME = 'Ríos & "mares" <b>';
const chartOf = (type: ChartType, change: Partial<ResolvedChart> = {}): ResolvedChart => ({
  type,
  unit: "count",
  diverging: false,
  ordinal: type === "line" || type === "area",
  items: [NAME, "Puentes", "Calles"].map((label) => ({ key: label, label })),
  itemsName: "Tema",
  series: [
    { key: "x", label: "Papel", color: "#2a78d6", values: [30, 5, 1] },
    ...(type === "pie" || type === "donut" ? [] : [{ key: "y", label: "O'Placa", color: "#eb6834", values: [10, null, 3] }]),
  ],
  itemColors: type === "pie" || type === "donut" ? ["#2a78d6", "#eb6834", "#1baf7a"] : null,
  ramp: [...PALETTES.color.ramp],
  title: "Temas & soportes",
  subtitle: "",
  note: "Fuente: propia.\nDatos ajustados.",
  itemsTitle: "",
  valuesTitle: "",
  legend: "top",
  labels: true,
  grid: false,
  decimals: 1,
  font: "Arial",
  fontSize: 10,
  width: 16,
  height: null,
  transparent: false,
  ...change,
});
const input = (format: ChartExportInput["format"], chart: ResolvedChart, change: Partial<ChartExportInput> = {}): ChartExportInput => ({
  format,
  fileName: "Temas",
  svg: drawChart(chart, "es").svg,
  png: null,
  dpi: 300,
  width: chart.width,
  height: 9,
  native: true,
  sheet: "Datos",
  chart,
  ...change,
});
const pixels = async () => new Uint8Array(await sharp({ create: { width: 300, height: 150, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
const read = (zip: AdmZip, name: string) => zip.readAsText(name, "utf8");

/** Every relationship leads to a part of the package. */
function links(zip: AdmZip) {
  const names = new Set(zip.getEntries().map((e) => e.entryName));
  for (const rel of [...names].filter((n) => n.endsWith(".rels"))) {
    const base = path.posix.dirname(path.posix.dirname(rel));
    for (const [, target] of read(zip, rel).matchAll(/Target="([^"]+)"/g))
      assert.ok(names.has(path.posix.join(base, target)), `${rel} → ${target}`);
  }
  for (const [, part] of read(zip, "[Content_Types].xml").matchAll(/PartName="\/([^"]+)"/g)) assert.ok(names.has(part), part);
}
/** Names of the direct children of an element, in order. */
function children(xml: string): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const [, close, name, , self] of xml.matchAll(/<(\/?)([a-zA-Z0-9:]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g)) {
    if (close) depth--;
    else {
      if (depth === 1) out.push(name.replace("c:", ""));
      if (!self) depth++;
    }
  }
  assert.equal(depth, 0);
  return out;
}
const inOrder = (found: string[], order: string[], what: string) => {
  const at = found.map((n) => order.indexOf(n));
  assert.ok(at.every((n, i) => n >= 0 && (!i || n >= at[i - 1])), `${what}: ${found}`);
};
// The order ECMA-376 gives these elements: Word refuses a file that breaks it.
const SERIES = ["idx", "order", "tx", "spPr", "invertIfNegative", "marker", "explosion", "dPt", "dLbls", "cat", "val", "smooth"],
  LABELS = ["dLbl", "delete", "numFmt", "spPr", "txPr", "dLblPos", "showLegendKey", "showVal", "showCatName", "showSerName", "showPercent", "showBubbleSize", "separator", "showLeaderLines"],
  AXIS = ["axId", "scaling", "delete", "axPos", "majorGridlines", "minorGridlines", "title", "numFmt", "majorTickMark", "minorTickMark", "tickLblPos", "spPr", "txPr", "crossAx", "crosses", "auto", "lblAlgn", "lblOffset", "noMultiLvlLbl", "crossBetween"];

test("Word: every type it can draw is a chart with its figures in an embedded workbook", async () => {
  for (const type of NATIVE_TYPES) {
    const zip = new AdmZip(await chartFile(input("docx", chartOf(type, { grid: type === "line", itemsTitle: "Tema", valuesTitle: "Registros" }))));
    links(zip);
    const chart = read(zip, "word/charts/chart1.xml"),
      series = [...chart.matchAll(/<c:ser>[^]*?<\/c:ser>/g)].map((m) => m[0]);
    assert.equal(series.length, type === "pie" || type === "donut" ? 1 : 2, type);
    for (const s of series) {
      inOrder(children(s), SERIES, `${type} series`);
      for (const [l] of s.matchAll(/<c:dLbls>[^]*?<\/c:dLbls>/g)) inOrder(children(l), LABELS, `${type} labels`);
    }
    for (const [axis] of chart.matchAll(/<c:(catAx|valAx)>[^]*?<\/c:\1>/g)) inOrder(children(axis), AXIS, `${type} axis`);
    children(chart);
    assert.match(chart, /Ríos &amp; &quot;mares&quot; &lt;b&gt;/);
    // What Word shows before and after «Edit data» is the same.
    const book = new AdmZip(zip.readFile("word/embeddings/Microsoft_Excel_Worksheet.xlsx")!);
    links(book);
    const sheet = read(book, "xl/worksheets/sheet1.xml"),
      cached = [...series[0].matchAll(/<c:val>[^]*<\/c:val>/g)][0][0],
      stored = (cell: string) => Number(new RegExp(`r="${cell}"[^>]*><v>([^<]+)`).exec(sheet)?.[1]);
    const drawn = [...cached.matchAll(/<c:v>([^<]+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(drawn, ["B2", "B3", "B4"].map(stored), type);
    assert.match(cached, /'Datos'!\$B\$2:\$B\$4/);
    if (type.endsWith("-full")) assert.deepEqual(drawn, [0.75, 1, 0.25], "a 100 % chart holds the parts");
    else assert.deepEqual(drawn, [30, 5, 1]);
  }
});

test("Word: a missing figure is a gap, and small parts of a stack carry none", async () => {
  const xml = read(new AdmZip(await chartFile(input("docx", chartOf("column-stacked")))), "word/charts/chart1.xml"),
    [first, second] = [...xml.matchAll(/<c:ser>[^]*?<\/c:ser>/g)].map((m) => m[0]);
  assert.doesNotMatch(second.slice(second.indexOf("<c:val>")), /idx="1"/);
  // 1 of a tallest column of 40.
  assert.match(first, /<c:dLbl><c:idx val="2"\/><c:delete val="1"\/><\/c:dLbl>/);
  assert.doesNotMatch(first, /<c:dLbl><c:idx val="0"\/>/);
});

test("Word: a bar that stands out keeps its colour there", async () => {
  const one = chartOf("bar", { series: [{ key: "x", label: "Papel", color: "#2a78d6", values: [30, 5, 1] }], itemColors: ["#2a78d6", "#aa0011", "#2a78d6"] }),
    xml = read(new AdmZip(await chartFile(input("docx", one))), "word/charts/chart1.xml"),
    [series] = /<c:ser>[^]*?<\/c:ser>/.exec(xml)!;
  inOrder(children(series), SERIES, "highlighted series");
  const points = [...series.matchAll(/<c:dPt>[^]*?<\/c:dPt>/g)].map((m) => m[0]);
  assert.equal(points.length, 1);
  assert.match(points[0], /<c:idx val="1"\/>[^]*AA0011/);
  inOrder(children(points[0]), ["idx", "invertIfNegative", "marker", "bubble3D", "explosion", "spPr"], "point");
});

test("Word: the page, the alternative text and the note", async () => {
  const doc = async (change: Partial<ChartExportInput>) => read(new AdmZip(await chartFile(input("docx", chartOf("bar"), change))), "word/document.xml");
  const page = await doc({});
  // 16 × 9 cm, upright A4.
  assert.match(page, /<wp:extent cx="5760000" cy="3240000"\/>/);
  assert.match(page, /w:w="11906" w:h="16838"\/>/);
  assert.match(page, /descr="Temas &amp; soportes"/);
  assert.match(page, />Fuente: propia\.<[^]*>Datos ajustados\.</);
  const wide = await doc({ width: 25.4, height: 14.3 });
  assert.match(wide, /w:w="16838" w:h="11906" w:orient="landscape"/);
  // Larger than any page: it shrinks and keeps its shape.
  const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(await doc({ width: 50, height: 25 }))!;
  assert.ok(Number(cx) < 29.7 * 360000);
  assert.ok(Math.abs(Number(cx) / Number(cy) - 2) < 0.001);
});

test("Word: as an image it carries the SVG and a PNG for older versions", async () => {
  const chart = chartOf("heatmap"),
    data = input("docx", chart, { native: false, png: await pixels() }),
    zip = new AdmZip(await chartFile(data));
  links(zip);
  assert.equal(zip.getEntry("word/charts/chart1.xml"), null);
  assert.equal(read(zip, "word/media/chart.svg"), data.svg);
  assert.equal((await sharp(zip.readFile("word/media/chart.png")!).metadata()).density, 300);
  await assert.rejects(chartFile({ ...data, png: null }), /No se pudo crear la imagen/);
});

test("Excel: the figures of the chart, as percentages when they are", async () => {
  const chart = chartOf("bar", { unit: "percent", series: [{ key: "share", label: "% de registros", color: "#2a78d6", values: [0.5162, null, 0.1] }] }),
    book = new AdmZip(await chartFile(input("xlsx", chart)));
  links(book);
  const sheet = read(book, "xl/worksheets/sheet1.xml");
  assert.match(sheet, /<c r="B2" s="1"><v>0\.5162<\/v><\/c>/);
  assert.match(sheet, /<c r="B3"\/>/);
  assert.match(read(book, "xl/styles.xml"), /formatCode="0\.0%"/);
  const counts = new AdmZip(await chartFile(input("xlsx", chartOf("bar"))));
  links(counts);
  assert.match(read(counts, "xl/worksheets/sheet1.xml"), /<c r="B2"><v>30<\/v><\/c>/);
});

test("images keep their size in pixels and say their resolution", async () => {
  const png = await pixels();
  for (const format of ["png", "jpeg", "tiff"] as const) {
    const file = await chartFile(input(format, chartOf("bar"), { png, dpi: 600 })),
      meta = await sharp(file).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, Math.round(meta.density!)], [format, 300, 150, 600]);
    assert.equal(meta.hasAlpha, format !== "jpeg");
    await assert.rejects(chartFile(input(format, chartOf("bar"))), /No se pudo crear la imagen/);
  }
  // Transparent becomes white paper, not black.
  const { data } = await sharp(await chartFile(input("jpeg", chartOf("bar"), { png }))).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 250 && data[1] > 250 && data[2] > 250);
  assert.match((await chartFile(input("svg", chartOf("bar")))).toString("utf8"), /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg /);
});

test("the export only takes a sound chart", () => {
  const good = input("docx", chartOf("bar"));
  assert.equal(schemas.chartExport.safeParse(good).success, true);
  for (const bad of [
    { ...good, format: "exe" },
    { ...good, sheet: "a/b" },
    { ...good, svg: "" },
    { ...good, extra: 1 },
    { ...good, chart: { ...good.chart, series: [{ ...good.chart.series[0], color: 'red"/>' }] } },
    { ...good, chart: { ...good.chart, series: [{ ...good.chart.series[0], values: [NaN] }] } },
  ])
    assert.equal(schemas.chartExport.safeParse(bad).success, false);
  // The editor asks for more values than a screen shows.
  const spec = { kind: "frequency", columnId: "c", limit: 200 };
  assert.equal(schemas.statisticCompute.safeParse({ search: { databaseIds: ["d"] }, spec }).success, true);
  assert.equal(schemas.statisticCompute.safeParse({ search: { databaseIds: ["d"] }, spec: { ...spec, limit: 201 } }).success, false);
});

test("choices remembered: the look for every chart, the rest for its own statistic and only if it is the same", () => {
  const kept = new Map<string, string>(),
    scope = globalThis as { localStorage?: unknown },
    previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
  });
  try {
    assert.deepEqual(readChartPrefs("s1", "a"), { options: {}, settings: { format: "docx", dpi: 300, native: true } });
    writeChartPrefs("s1", "a", { type: "pie", title: "Mío", font: "Georgia", width: 8 }, { format: "tiff", dpi: 600, native: false });
    assert.deepEqual(readChartPrefs("s1", "a"), {
      options: { type: "pie", title: "Mío", font: "Georgia", width: 8 },
      settings: { format: "tiff", dpi: 600, native: false },
    });
    // Another statistic, or the same one counting something else, only takes the look.
    assert.deepEqual(readChartPrefs("s2", "a").options, { font: "Georgia", width: 8 });
    assert.deepEqual(readChartPrefs("s1", "b").options, { font: "Georgia", width: 8 });
    forgetChartPrefs("s1");
    assert.equal(readChartPrefs("s1", "a").options.title, undefined);
    // What is damaged or out of range is ignored, not obeyed.
    kept.set("imago.chartExport.s3", JSON.stringify({ signature: "a", options: { type: "spiral", limit: 9999, colors: { A: "url(x)" }, title: "Vale", unknown: 1 } }));
    assert.deepEqual(readChartPrefs("s3", "a").options, { font: "Georgia", width: 8, title: "Vale" });
    kept.set("imago.chartExport.style", "{no");
    assert.equal(readChartPrefs(null, "a").settings.format, "docx");
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete scope.localStorage;
  }
});
