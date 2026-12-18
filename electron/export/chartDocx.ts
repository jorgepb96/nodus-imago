// A chart as a Word document: drawn by Word itself, with its figures in an
// embedded workbook («Edit data» works), or as a vector image with a PNG for
// the versions of Word that cannot read SVG.
import AdmZip from "adm-zip";
import { chartRows, chartTicks, type ResolvedChart } from "../../shared/chartExport";
import { inkOn } from "../../shared/chartSvg";
import { buildXlsxWorkbook } from "./xlsx";

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const EMU = 12700,
  PT = 72 / 2.54,
  INK = "1F2328",
  MUTED = "57606A",
  HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const column = (i: number) => (i > 25 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + (i % 26));

/** The workbook behind a chart: one row per item, one column per series. */
export function chartWorkbook(chart: ResolvedChart, sheet: string): Buffer {
  const { head, rows } = chartRows(chart);
  return buildXlsxWorkbook([
    {
      name: sheet,
      header: head,
      body: rows.map((r) => r.map((v) => (typeof v === "number" ? { text: "", numeric: v } : { text: v ?? "", numeric: null }))),
      percentColumns: chart.unit === "percent" ? chart.series.map((_, i) => i + 1) : [],
    },
  ]);
}

/**
 * Word writes the figures of a 100 % chart as they are, not as the parts it
 * draws: it gets the parts themselves, so labels say what the bars show.
 */
export function shareParts(chart: ResolvedChart): ResolvedChart {
  if (!chart.type.endsWith("-full")) return chart;
  const totals = chart.items.map((_, i) => chart.series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  return {
    ...chart,
    unit: "percent",
    decimals: 0,
    series: chart.series.map((s) => ({ ...s, values: s.values.map((v, i) => (v === null ? null : totals[i] ? v / totals[i] : 0)) })),
  };
}

/** DrawingML chart; `sheet` is the worksheet its figures are in. */
export function chartXml(chart: ResolvedChart, sheet: string): string {
  const { type, items, series } = chart,
    fs = chart.fontSize,
    full = type.endsWith("-full"),
    stacked = type.endsWith("-stacked") || full,
    horizontal = type.startsWith("bar"),
    slices = type === "pie" || type === "donut",
    decimals = chart.unit === "number" ? Math.max(1, chart.decimals) : chart.decimals,
    // «0.##» would leave a bare point after whole numbers, so the decimals are fixed.
    places = decimals && series.some((s) => s.values.some((v) => v !== null && Math.abs(v * (chart.unit === "percent" ? 100 : 1) - Math.round(v * (chart.unit === "percent" ? 100 : 1))) > 1e-9)) ? `.${"0".repeat(decimals)}` : "",
    format = chart.unit === "percent" ? `0${places}%` : `#,##0${places}`;
  const run = (size: number, color = INK, bold = false) =>
    `sz="${Math.round(size * 100)}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="${esc(chart.font)}"/><a:cs typeface="${esc(chart.font)}"/>`;
  const props = (size: number, color = INK, rotate = "") =>
    `<c:txPr><a:bodyPr${rotate}/><a:lstStyle/><a:p><a:pPr><a:defRPr ${run(size, color)}</a:defRPr></a:pPr><a:endParaRPr/></a:p></c:txPr>`;
  const title = (lines: { text: string; size: number; color?: string; bold?: boolean }[], rotate = "") =>
    `<c:title><c:tx><c:rich><a:bodyPr${rotate}/><a:lstStyle/>${lines
      .map((l) => `<a:p><a:pPr><a:defRPr ${run(l.size, l.color, l.bold)}</a:defRPr></a:pPr><a:r><a:rPr ${run(l.size, l.color, l.bold)}</a:rPr><a:t>${esc(l.text)}</a:t></a:r></a:p>`)
      .join("")}</c:rich></c:tx><c:overlay val="0"/></c:title>`;
  const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color.replace("#", "").toUpperCase()}"/></a:solidFill>`,
    ref = `'${sheet.replace(/'/g, "''")}'!`,
    last = items.length + 1;
  const labels = (position: string | null, color = INK) =>
    `<c:dLbls><c:numFmt formatCode="${esc(format)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${props(fs * 0.88, color)}${position ? `<c:dLblPos val="${position}"/>` : ""}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`;
  const cat = `<c:cat><c:strRef><c:f>${ref}$A$2:$A$${last}</c:f><c:strCache><c:ptCount val="${items.length}"/>${items
    .map((e, i) => `<c:pt idx="${i}"><c:v>${esc(e.label)}</c:v></c:pt>`)
    .join("")}</c:strCache></c:strRef></c:cat>`;
  const tallest = Math.max(0, ...items.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0)));
  const ser = series
    .map((s, k) => {
      const col = column(k + 1),
        color = fill(s.color),
        line = type === "line",
        on = inkOn(s.color).replace("#", "").toUpperCase();
      const style = line
        ? `<c:spPr><a:ln w="22225" cap="rnd">${color}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="${chart.labels ? "circle" : "none"}"/>${chart.labels ? `<c:size val="5"/><c:spPr>${color}<a:ln w="6350">${color}</a:ln></c:spPr>` : ""}</c:marker>`
        : slices
          ? ""
          : `<c:spPr>${color}${stacked || (type === "area" && series.length > 1) ? `<a:ln w="9525">${fill("#ffffff")}</a:ln>` : "<a:ln><a:noFill/></a:ln>"}</c:spPr>`;
      const points = slices
        ? items
            .map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${fill(chart.itemColors![i])}<a:ln w="12700">${fill("#ffffff")}</a:ln></c:spPr></c:dPt>`)
            .join("")
        : chart.itemColors
          ? items
              .map((_, i) =>
                chart.itemColors![i] === s.color ? "" : `<c:dPt><c:idx val="${i}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr>${fill(chart.itemColors![i])}<a:ln><a:noFill/></a:ln></c:spPr></c:dPt>`,
              )
              .join("")
          : "";
      const dLbls = !chart.labels
        ? ""
        : line
          ? labels("t")
          : type === "area"
            ? ""
            : type === "donut"
              ? sliceLabels(chart, (color) => labels(null, color))
              : type === "pie"
                ? sliceLabels(chart, (color) => labels("bestFit", color))
                : stacked
                  ? // A figure taller than its part would cover the next one.
                    labels("ctr", on).replace(
                      "<c:dLbls>",
                      `<c:dLbls>${s.values.map((v, i) => ((v ?? 0) < tallest * 0.05 ? `<c:dLbl><c:idx val="${i}"/><c:delete val="1"/></c:dLbl>` : "")).join("")}`,
                    )
                  : labels("outEnd");
      return `<c:ser><c:idx val="${k}"/><c:order val="${k}"/><c:tx><c:strRef><c:f>${ref}$${col}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.label)}</c:v></c:pt></c:strCache></c:strRef></c:tx>${style}${line || slices || type === "area" ? "" : '<c:invertIfNegative val="0"/>'}${points}${dLbls}${cat}<c:val><c:numRef><c:f>${ref}$${col}$2:$${col}$${last}</c:f><c:numCache><c:formatCode>${esc(format)}</c:formatCode><c:ptCount val="${items.length}"/>${s.values
        .map((v, i) => (v === null ? "" : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`))
        .join("")}</c:numCache></c:numRef></c:val>${line ? '<c:smooth val="0"/>' : ""}</c:ser>`;
    })
    .join("");
  const axes = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const grouping = full ? "percentStacked" : stacked || (type === "area" && series.length > 1) ? "stacked" : type === "line" || type === "area" ? "standard" : "clustered";
  const plot = slices
    ? type === "pie"
      ? `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>`
      : `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="58"/></c:doughnutChart>`
    : type === "line"
      ? `<c:lineChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${ser}<c:marker val="1"/>${axes}</c:lineChart>`
      : type === "area"
        ? `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${ser}${axes}</c:areaChart>`
        : `<c:barChart><c:barDir val="${horizontal ? "bar" : "col"}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${ser}<c:gapWidth val="${stacked || series.length === 1 ? 45 : 35}"/>${stacked ? '<c:overlap val="100"/>' : ""}${axes}</c:barChart>`;
  const axisLine = (color: string) => `<c:spPr><a:ln w="9525">${color ? fill(color) : "<a:noFill/>"}</a:ln></c:spPr>`;
  // Both axes always start at zero, as in Imago.
  const peak = full ? 1 : Math.max(0, ...(stacked || (type === "area" && series.length > 1) ? items.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0)) : series.flatMap((s) => s.values.map((v) => v ?? 0)))),
    ticks = chartTicks(peak);
  const upright = ' rot="-5400000" vert="horz"';
  const axesXml = slices
    ? ""
    : `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "l" : "b"}"/>${chart.itemsTitle ? title([{ text: chart.itemsTitle, size: fs, color: MUTED }], horizontal ? upright : "") : ""}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${axisLine("#9aa2ab")}${props(horizontal ? fs : fs * 0.88)}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="1"/></c:catAx>` +
      `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/>${full ? '<c:max val="1"/>' : chart.grid ? `<c:max val="${ticks[ticks.length - 1]}"/>` : ""}<c:min val="0"/></c:scaling><c:delete val="${chart.grid ? 0 : chart.valuesTitle ? 0 : 1}"/><c:axPos val="${horizontal ? "b" : "l"}"/>${chart.grid ? `<c:majorGridlines><c:spPr><a:ln w="6350">${fill("#e3e6ea")}</a:ln></c:spPr></c:majorGridlines>` : ""}${chart.valuesTitle ? title([{ text: chart.valuesTitle, size: fs, color: MUTED }], horizontal ? "" : upright) : ""}<c:numFmt formatCode="${full ? "0%" : esc(format)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="${chart.grid ? "nextTo" : "none"}"/>${axisLine("")}${props(fs * 0.88, MUTED)}<c:crossAx val="111111111"/><c:crosses val="${horizontal ? "max" : "autoZero"}"/><c:crossBetween val="${type === "line" || type === "area" ? "midCat" : "between"}"/></c:valAx>`;
  const heading = [
    ...(chart.title ? [{ text: chart.title, size: fs * 1.3, bold: true }] : []),
    ...(chart.subtitle ? [{ text: chart.subtitle, size: fs, color: MUTED }] : []),
  ];
  const legend = chart.legend === "none" ? "" : `<c:legend><c:legendPos val="${{ top: "t", bottom: "b", right: "r" }[chart.legend]}"/><c:overlay val="0"/>${props(fs * 0.88)}</c:legend>`;
  return `${HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${heading.length ? title(heading) : ""}<c:autoTitleDeleted val="${heading.length ? 0 : 1}"/><c:plotArea><c:layout/>${plot}${axesXml}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr>${chart.transparent ? "<a:noFill/>" : fill("#ffffff")}<a:ln><a:noFill/></a:ln></c:spPr>${props(fs)}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

/** Each slice's figure in the ink that reads on its colour. */
function sliceLabels(chart: ResolvedChart, labels: (color?: string) => string): string {
  const all = labels(),
    [, format, rest] = /^<c:dLbls>(<c:numFmt[^>]*\/>)([\s\S]*)<\/c:dLbls>$/.exec(all)!;
  const points = chart.items
    .map((_, i) => {
      const [, own] = /^<c:dLbls><c:numFmt[^>]*\/>([\s\S]*)<\/c:dLbls>$/.exec(labels(inkOn(chart.itemColors![i]).replace("#", "").toUpperCase()))!;
      // Inside the slice, where its ink applies.
      return `<c:dLbl><c:idx val="${i}"/>${format}${own.replace('<c:dLblPos val="bestFit"/>', '<c:dLblPos val="inEnd"/>')}</c:dLbl>`;
    })
    .join("");
  return `<c:dLbls>${points}${format}${rest.replace('<c:dLblPos val="bestFit"/>', '<c:dLblPos val="inEnd"/>')}<c:showLeaderLines val="0"/></c:dLbls>`;
}

export function chartDocx(input: {
  chart: ResolvedChart;
  svg: string;
  png: Buffer;
  /** Centimetres of the drawing, its automatic height included. */
  width: number;
  height: number;
  native: boolean;
  sheet: string;
}): Buffer {
  const { native } = input,
    chart = native ? shareParts(input.chart) : input.chart;
  // A page as wide as the chart needs: A4, turned when it does not fit upright.
  const landscape = input.width > 17,
    page = landscape ? { w: 29.7, h: 21 } : { w: 21, h: 29.7 },
    margin = Math.max(0.5, Math.min(2.5, (page.w - input.width) / 2)),
    scale = Math.min(1, (page.w - margin * 2) / input.width, (page.h - 5) / input.height),
    cx = Math.round(input.width * scale * PT * EMU),
    cy = Math.round(input.height * scale * PT * EMU),
    twip = (cm: number) => Math.round(cm * PT * 20),
    alt = esc([chart.title, chart.subtitle].filter(Boolean).join(". ") || input.sheet),
    text = (s: string, size: number) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="${esc(chart.font)}" w:hAnsi="${esc(chart.font)}" w:cs="${esc(chart.font)}"/><w:color w:val="${MUTED}"/><w:sz w:val="${Math.round(size * 2)}"/></w:rPr><w:t xml:space="preserve">${esc(s)}</w:t></w:r></w:p>`;
  const graphic = native
    ? `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic>`
    : `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="chart.png" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId2"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId3"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
  const document = `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body><w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="${esc(input.sheet)}" descr="${alt}"/><wp:cNvGraphicFramePr/>${graphic}</wp:inline></w:drawing></w:r></w:p>${native && chart.note ? chart.note.split("\n").map((l) => text(l, chart.fontSize * 0.85)).join("") : ""}<w:sectPr><w:pgSz w:w="${twip(page.w)}" w:h="${twip(page.h)}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${twip(2)}" w:right="${twip(margin)}" w:bottom="${twip(2)}" w:left="${twip(margin)}" w:header="${twip(1)}" w:footer="${twip(1)}" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    rels = (list: [string, string, string][]) =>
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const zip = new AdmZip(),
    add = (name: string, data: string | Buffer) => zip.addFile(name, typeof data === "string" ? Buffer.from(data, "utf8") : data);
  add(
    "[Content_Types].xml",
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${native ? '<Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>' : ""}</Types>`,
  );
  add("_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]]));
  add("word/document.xml", document);
  add(
    "word/styles.xml",
    `${HEAD}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`,
  );
  add(
    "word/_rels/document.xml.rels",
    rels([
      ["rId1", "styles", "styles.xml"],
      ...((native
        ? [["rId2", "chart", "charts/chart1.xml"]]
        : [
            ["rId2", "image", "media/chart.png"],
            ["rId3", "image", "media/chart.svg"],
          ]) as [string, string, string][]),
    ]),
  );
  if (native) {
    add("word/charts/chart1.xml", chartXml(chart, input.sheet));
    add("word/charts/_rels/chart1.xml.rels", rels([["rId1", "package", "../embeddings/Microsoft_Excel_Worksheet.xlsx"]]));
    add("word/embeddings/Microsoft_Excel_Worksheet.xlsx", chartWorkbook(chart, input.sheet));
  } else {
    add("word/media/chart.png", input.png);
    add("word/media/chart.svg", input.svg);
  }
  return zip.toBuffer();
}
