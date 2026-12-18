// The chart editor behind «Exportar gráfico»: what a statistic shows, how it
// looks and, if needed, figures corrected by hand, with the drawing that will
// be exported always in view. Nothing here changes the database.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftRight,
  ChartArea,
  ChartBar,
  ChartBarStacked,
  ChartColumn,
  ChartColumnStacked,
  ChartLine,
  ChartPie,
  ChevronDown,
  ChevronUp,
  Copy,
  Donut,
  FileDown,
  GitCommitHorizontal,
  Grid3x3,
  ImageDown,
  LayoutDashboard,
  Pencil,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import {
  applyEdits,
  canFold,
  canFoldSeries,
  canHighlight,
  canShowEmpty,
  chartRows,
  chartTable,
  chartTypes,
  chartValue,
  editKey,
  EMPTY,
  HIGH,
  LOW,
  MAX_SERIES,
  MAX_SLICES,
  MEASURE_PREFIX,
  NATIVE_TYPES,
  orderedItems,
  OTHER,
  PALETTES,
  resolveChart,
  selectedMeasures,
  SERIES_PREFIX,
  shownSeries,
  singleSeries,
  type ChartEdits,
  type ChartMeasure,
  type ChartOptions,
  type ChartType,
  type PaletteId,
} from "../../shared/chartExport";
import { drawChart } from "../../shared/chartSvg";
import { tableToCsv } from "../../shared/databaseExport";
import type { SearchInput } from "../../shared/imago";
import type { StatResult, StatSpec } from "../../shared/statistics";
import { FILES, readChartPrefs, writeChartPrefs, type ChartFile, type ExportSettings } from "../chartExportPrefs";
import { canvasMeasure, installedFonts, rasterise } from "../chartRaster";
import { formatNumber, uiLocale, useT } from "../i18n";
import { Button, Modal, Spinner } from "./ui";

const TYPES: { id: ChartType; label: string; icon: LucideIcon }[] = [
  { id: "bar", label: "Barras", icon: ChartBar },
  { id: "column", label: "Columnas", icon: ChartColumn },
  { id: "bar-stacked", label: "Barras apiladas", icon: ChartBarStacked },
  { id: "column-stacked", label: "Columnas apiladas", icon: ChartColumnStacked },
  { id: "bar-full", label: "Barras al 100 %", icon: ChartBarStacked },
  { id: "column-full", label: "Columnas al 100 %", icon: ChartColumnStacked },
  { id: "dot", label: "Puntos", icon: GitCommitHorizontal },
  { id: "line", label: "Líneas", icon: ChartLine },
  { id: "area", label: "Área", icon: ChartArea },
  { id: "pie", label: "Circular", icon: ChartPie },
  { id: "donut", label: "Anillo", icon: Donut },
  { id: "treemap", label: "Mapa de árbol", icon: LayoutDashboard },
  { id: "heatmap", label: "Mapa de calor", icon: Grid3x3 },
];
const FILE_LABELS: Record<ChartFile, string> = {
  docx: "Word (.docx)",
  svg: "SVG",
  png: "PNG",
  jpeg: "JPG",
  tiff: "TIFF",
  pdf: "PDF",
  xlsx: "Excel (.xlsx)",
  csv: "CSV",
};
const FILE_HINTS: Record<ChartFile, string> = {
  docx: "",
  svg: "Imagen vectorial: nítida a cualquier tamaño en Word 2019 o posterior, LibreOffice o Illustrator.",
  png: "Compatible con todo. 300 ppp basta para imprimir; 600 si lo pide la editorial.",
  jpeg: "Comprime los bordes de letras y líneas: úsalo solo si te lo piden.",
  tiff: "Sin pérdida, para revistas y editoriales que lo exigen.",
  pdf: "Vectorial y con las fuentes incluidas, para LaTeX, InDesign o imprenta.",
  xlsx: "Las cifras del gráfico en una hoja de cálculo.",
  csv: "Las cifras del gráfico en texto.",
};
const SIZES = [
  { id: "page", label: "Ancho de página (16 cm)", width: 16, height: null },
  { id: "half", label: "Media página (8 cm)", width: 8, height: null },
  { id: "slide", label: "Diapositiva (25,4 × 14,3 cm)", width: 25.4, height: 14.3 },
] as const;
const TABS = [
  { id: "content", label: "Contenido" },
  { id: "texts", label: "Textos" },
  { id: "look", label: "Aspecto" },
  { id: "data", label: "Datos" },
] as const;
const PIXELS: ChartFile[] = ["png", "jpeg", "tiff"];

/** A figure as a person writes it: «1.234,5», «51,6 %» or «51.6». */
function parseFigure(text: string, percent: boolean): number | null {
  let s = text.replace(/[\s\u00a0\u202f%]/g, "").replace(/−/g, "-");
  const comma = s.lastIndexOf(","),
    dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else {
    const mark = comma >= 0 ? "," : ".",
      groups = (12345.6).toLocaleString(uiLocale()).includes(`12${mark}345`);
    if (groups && new RegExp(`^-?\\d{1,3}(\\${mark}\\d{3})+$`).test(s)) s = s.split(mark).join("");
    else s = s.replace(",", ".");
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const value = Number(s);
  return percent ? value / 100 : value;
}

export type ChartExportSource = {
  statistic: { id: string | null; name: string };
  spec: StatSpec;
  result: StatResult;
  search: SearchInput;
  unit: "records" | "groups";
  name: (id: string | null | undefined) => string;
  /** A record can have several values of the property that makes the series. */
  multiSeries: boolean;
};

/** What the screen shows, as the first version of the chart. */
function defaults({ spec, result, statistic, unit }: ChartExportSource): ChartOptions {
  const grouped = !!result.grouping,
    groups = grouped && unit === "groups",
    ordinal = result.kind === "trend" || result.kind === "numeric";
  const measures =
    result.kind === "frequency"
      ? grouped
        ? ["share", "groupMean"]
        : ["count"]
      : spec.kind === "crosstab"
        ? [spec.measure === "row" ? (groups ? "groupMean" : "share") : spec.measure === "residual" && !groups ? "residual" : groups ? "groupCount" : "count"]
        : result.kind === "trend" && result.series.length
          ? [groups ? "groupMean" : grouped ? "share" : "count"]
          : [groups && result.kind === "trend" ? "groupCount" : "count"];
  return {
    type:
      result.kind === "frequency"
        ? "bar"
        : result.kind === "trend"
          ? spec.chart === "column" && !result.series.length
            ? "column"
            : "line"
          : result.kind === "numeric"
            ? "column"
            : "heatmap",
    measures,
    limit: result.kind === "frequency" ? ((spec.kind === "frequency" && spec.limit) || 20) : result.kind === "cooccurrence" ? 15 : 200,
    seriesLimit: result.kind === "trend" ? Math.max(1, result.series.length) : 200,
    order: "value",
    manual: [],
    hidden: [],
    names: {},
    colors: {},
    from: null,
    to: null,
    other: false,
    empty: false,
    swap: result.kind === "crosstab" && result.cols.length > result.rows.length && result.cols.length > 6,
    title: statistic.name.trim(),
    subtitle: "",
    note: "",
    itemsTitle: null,
    valuesTitle: null,
    legend: "auto",
    labels: result.kind !== "trend",
    grid: ordinal,
    decimals: 1,
    palette: "color",
    font: "Arial",
    fontSize: 10,
    width: 16,
    height: null,
    transparent: false,
  };
}
const signatureOf = (spec: StatSpec) =>
  JSON.stringify(
    Object.entries(spec)
      .filter(([k]) => k === "kind" || k === "count" || k === "bucket" || k === "bins" || k.endsWith("ColumnId") || k === "columnId")
      .sort(([a], [b]) => a.localeCompare(b)),
  );

export function ChartExportDialog({
  source,
  onClose,
  onDone,
}: {
  source: ChartExportSource;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useT(),
    { spec, statistic, name } = source,
    signature = useMemo(() => signatureOf(spec), [spec]),
    base = useMemo(() => defaults(source), [source]);
  const [{ options, settings }, setChosen] = useState(() => {
    const kept = readChartPrefs(statistic.id, signature);
    return { options: { ...base, ...kept.options }, settings: kept.settings };
  });
  const [result, setResult] = useState(source.result),
    [loading, setLoading] = useState(false),
    [tab, setTab] = useState<(typeof TABS)[number]["id"]>("content"),
    [edits, setEdits] = useState<ChartEdits>({}),
    [edited, setEdited] = useState(false),
    /** A correction waiting for the first-time notice. */
    [asking, setAsking] = useState<{ key: string; value: number } | null>(null),
    [accepted, setAccepted] = useState(false),
    [signed, setSigned] = useState(true),
    [leaving, setLeaving] = useState(false),
    [custom, setCustom] = useState(false),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false),
    [error, setError] = useState<string | null>(null);
  const set = (change: Partial<ChartOptions>) => setChosen((c) => ({ ...c, options: { ...c.options, ...change } }));
  const setFile = (change: Partial<ExportSettings>) => setChosen((c) => ({ ...c, settings: { ...c.settings, ...change } }));

  // The screen counts the first values only; here more can be chosen, and
  // «Otros» has to know them all.
  const wide = useMemo(
    () =>
      spec.kind === "frequency"
        ? { ...spec, limit: 200 }
        : spec.kind === "trend" && spec.seriesColumnId
          ? { ...spec, limit: Math.max(MAX_SERIES, spec.limit ?? 0) }
          : null,
    [spec],
  );
  useEffect(() => {
    if (!wide) return;
    let alive = true;
    setLoading(true);
    void window.imago
      .call("statisticCompute", { search: source.search, spec: wide })
      .then((full) => alive && setResult(full))
      .catch((e) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [wide, source.search]);

  // What is left as Imago suggested it is not stored: it follows the statistic.
  useEffect(() => {
    const kept = Object.fromEntries(
      Object.entries(options).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k as keyof ChartOptions])),
    );
    // At once: closing the window right after a change must not lose it.
    writeChartPrefs(statistic.id, signature, { ...kept, ...look(options) }, settings);
  }, [options, settings, base, signature, statistic.id]);

  const context = { t, name, spec, swap: options.swap, multiSeries: source.multiSeries, number: formatNumber };
  const plain = useMemo(
    () => chartTable(result, context),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [result, options.swap, spec, t],
  );
  const hasMatrix = result.kind === "cooccurrence" && result.labels.length > 1;
  const wanted = useMemo(
    () => (hasMatrix && options.type === "heatmap" ? chartTable(result, { ...context, matrix: true }) : plain),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plain, hasMatrix, options.type],
  );
  const { types, type, effective } = useMemo(() => {
    const types = chartTypes(plain, selectedMeasures(plain, options)[0], hasMatrix),
      type = types.includes(options.type) ? options.type : types[0];
    return { types, type, effective: { ...options, type } };
  }, [plain, options, hasMatrix]);
  const table = wanted,
    measures = selectedMeasures(table, effective),
    main = measures[0] as ChartMeasure | undefined;
  const edit = Object.keys(edits).length > 0,
    adjusted = t("Datos ajustados manualmente.");
  const chart = useMemo(() => {
    const resolved = resolveChart(table, effective, edits, t);
    return edit && signed ? { ...resolved, note: [resolved.note, adjusted].filter(Boolean).join(" ") } : resolved;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, effective, edits, signed, t]);
  const drawing = useMemo(() => drawChart(chart, uiLocale(), canvasMeasure(chart.font)), [chart]);
  const items = useMemo(() => orderedItems(applyEdits(table, edits), effective), [table, edits, effective]),
    series = useMemo(() => shownSeries(table, effective), [table, effective]),
    fonts = useMemo(() => installedFonts(), []);
  const slices = type === "pie" || type === "donut" || type === "treemap",
    cm = { width: (drawing.width / 72) * 2.54, height: (drawing.height / 72) * 2.54 },
    nativeType = NATIVE_TYPES.includes(type),
    native = settings.native && nativeType,
    shownCount = items.filter((i) => i.shown).length,
    size = custom ? "custom" : (SIZES.find((s) => s.width === options.width && s.height === options.height)?.id ?? "custom"),
    fileName = (options.title.trim() || statistic.name.trim() || t("Gráfico")).slice(0, 150);

  const close = () => (edit && !edited ? setLeaving(true) : onClose());
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      let file: string | null;
      if (settings.format === "csv") {
        const { head, rows } = chartRows(chart);
        file = await window.imago.call("saveCsv", { fileName, text: tableToCsv(head, rows.map((r) => r.map((v) => v ?? ""))) });
      } else {
        const pixels = PIXELS.includes(settings.format) || settings.format === "docx",
          dpi = PIXELS.includes(settings.format) ? settings.dpi : 300;
        file = await window.imago.call("chartExport", {
          format: settings.format,
          fileName,
          svg: drawing.svg,
          png: pixels && !(settings.format === "docx" && native) ? await rasterise(drawing.svg, drawing, dpi) : null,
          dpi,
          ...cm,
          native,
          sheet: t("Datos"),
          chart,
        });
      }
      if (!file) return;
      setEdited(true);
      onDone(t("Gráfico guardado: {file}").replace("{file}", file.split(/[\\/]/).pop()!));
    });
  const copy = () =>
    run(async () => {
      await window.imago.call("chartCopy", { png: await rasterise(drawing.svg, drawing, 300), dpi: 300 });
      setEdited(true);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });

  const pickType = (next: ChartType) =>
    set({
      type: next,
      // Parts of a whole: without what is left out they would look complete.
      ...((next === "pie" || next === "donut" || next === "treemap") && !slices ? { other: true, empty: true } : {}),
    });
  const pickMeasure = (m: ChartMeasure) => {
    const together = !table.series && !singleSeries(type) && main?.unit === m.unit && m.unit !== "number";
    if (!together) return set({ measures: [m.key] });
    const keys = measures.map((x) => x.key);
    if (!keys.includes(m.key)) set({ measures: table.measures.filter((x) => x === m || keys.includes(x.key)).map((x) => x.key) });
    else if (keys.length > 1) set({ measures: keys.filter((k) => k !== m.key) });
  };
  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const rename = (key: string, value: string) => {
    const names = { ...options.names };
    if (value) names[key] = value;
    else delete names[key];
    set({ names });
  };
  const pickItem = (key: string, shown: boolean) => {
    if (shown || options.hidden.includes(key)) return set({ hidden: toggle(options.hidden, key) });
    // Past the number shown: it joins them, after the last one.
    const visible = items.filter((i) => i.shown).map((i) => i.entry.key),
      rest = items.map((i) => i.entry.key).filter((k) => !visible.includes(k) && k !== key);
    set({ order: "manual", manual: [...visible, key, ...rest], limit: visible.length + 1 });
  };
  const move = (at: number, by: number) => {
    const keys = items.map((i) => i.entry.key);
    [keys[at], keys[at + by]] = [keys[at + by], keys[at]];
    set({ order: "manual", manual: keys });
  };
  const correct = (key: string, value: number) => {
    if (!accepted) return setAsking({ key, value });
    setEdits((e) => ({ ...e, [key]: value }));
    setEdited(false);
  };
  const restore = (key: string) => setEdits(({ [key]: _, ...rest }) => rest);

  const number = (label: string, value: number, low: number, high: number, onChange: (v: number) => void, step = 1) => (
    <NumberField label={label} value={value} low={low} high={high} step={step} onChange={onChange} />
  );
  const check = (label: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label className="check-label">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
  const field = (label: string, control: ReactNode) => (
    <label className="chart-field">
      <span>{label}</span>
      {control}
    </label>
  );
  const choice = <V extends string>(label: string, value: V, list: readonly { id: V; label: string }[], onChange: (v: V) => void) =>
    field(
      label,
      <select value={value} onChange={(e) => onChange(e.target.value as V)}>
        {list.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>,
    );
  /** One line per item or series: shown or not, its name and, if it applies, its place. */
  const entries = (
    list: { entry: { key: string; label: string }; shown: boolean }[],
    prefix: string,
    onToggle: (key: string, shown: boolean) => void,
    sortable: boolean,
  ) => (
    <ul className="chart-entries">
      {list.map(({ entry, shown }, i) => (
        <li key={entry.key} className={shown ? "" : "off"}>
          <input
            type="checkbox"
            checked={shown}
            aria-label={t("Mostrar «{name}»").replace("{name}", entry.label)}
            onChange={() => onToggle(entry.key, shown)}
          />
          <input
            aria-label={t("Nombre de «{name}» en el gráfico").replace("{name}", entry.label)}
            value={options.names[prefix + entry.key] ?? ""}
            placeholder={entry.label}
            onChange={(e) => rename(prefix + entry.key, e.target.value)}
          />
          {sortable && (
            <>
              <button type="button" disabled={!i} aria-label={t("Subir «{name}»").replace("{name}", entry.label)} onClick={() => move(i, -1)}>
                <ChevronUp size={13} />
              </button>
              <button
                type="button"
                disabled={i === list.length - 1}
                aria-label={t("Bajar «{name}»").replace("{name}", entry.label)}
                onClick={() => move(i, 1)}
              >
                <ChevronDown size={13} />
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );

  const left = canFold(table, effective) && !options.other && items.some((i) => !i.shown);
  const content = (
    <>
      <section>
        <h3>{t("Tipo de gráfico")}</h3>
        <div className="chart-types" role="group" aria-label={t("Tipo de gráfico")}>
          {TYPES.filter((x) => types.includes(x.id)).map((x) => (
            <button key={x.id} type="button" aria-pressed={type === x.id} className={type === x.id ? "active" : ""} onClick={() => pickType(x.id)}>
              <x.icon size={17} />
              {t(x.label).replace(" %", "\u00a0%")}
            </button>
          ))}
        </div>
        {result.kind === "frequency" && !plain.parts && (
          <p className="hint">{t("Un registro puede tener varios valores, así que no son partes de un total: no hay gráfico circular.")}</p>
        )}
      </section>
      {table.measures.length > 1 && (
        <section>
          <h3>{t("Qué se muestra")}</h3>
          <div className="chart-chips">
            {table.measures.map((m) => {
              const on = measures.includes(m);
              return (
                <button key={m.key} type="button" aria-pressed={on} className={on ? "active" : ""} onClick={() => pickMeasure(m)}>
                  {m.label}
                </button>
              );
            })}
          </div>
          {!table.series && !singleSeries(type) && table.measures.filter((m) => m.unit === main?.unit).length > 1 && (
            <p className="hint">{t("Puedes combinar las medidas que comparten escala: recuentos con recuentos y porcentajes con porcentajes.")}</p>
          )}
        </section>
      )}
      {result.kind === "crosstab" && (
        <Button onClick={() => set({ swap: !options.swap, hidden: [], manual: [], order: options.order === "manual" ? "value" : options.order })}>
          <ArrowLeftRight size={14} />
          {t("Intercambiar filas y columnas")}
        </Button>
      )}
      {table.ordinal ? (
        table.items.length > 2 && (
          <section>
            <h3>{table.itemsName || t("Periodo")}</h3>
            <div className="chart-fields">
              {(["from", "to"] as const).map((end) => (
                <label key={end} className="chart-field">
                  <span>{t(end === "from" ? "Desde" : "Hasta")}</span>
                  <select
                    value={options[end] ?? table.items[end === "from" ? 0 : table.items.length - 1].key}
                    onChange={(e) => set({ [end]: e.target.value })}
                  >
                    {table.items.map((i, n) => {
                      const other = table.items.findIndex((x) => x.key === options[end === "from" ? "to" : "from"]);
                      return (
                        <option key={i.key} value={i.key} disabled={other >= 0 && (end === "from" ? n > other : n < other)}>
                          {i.label}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ))}
            </div>
          </section>
        )
      ) : (
        <section>
          <h3>
            {table.itemsName || t("Elementos")} <small>{t("{n} de {total}").replace("{n}", String(shownCount)).replace("{total}", String(items.length))}</small>
          </h3>
          {!table.matrix && (
            <div className="chart-fields">
              {number(
                t("Elementos que aparecen"),
                Math.min(options.limit, type === "pie" || type === "donut" ? MAX_SLICES : items.length, items.length),
                1,
                type === "pie" || type === "donut" ? Math.min(MAX_SLICES, items.length) : items.length,
                (limit) => set({ limit }),
              )}
              {choice(
                t("Orden"),
                options.order,
                [
                  { id: "value", label: t("De mayor a menor") },
                  { id: "alpha", label: t("Alfabético") },
                  { id: "original", label: t("El de la estadística") },
                  { id: "manual", label: t("A mano") },
                ],
                (order) => set({ order, ...(order === "manual" ? { manual: items.map((i) => i.entry.key) } : {}) }),
              )}
            </div>
          )}
          {(canFold(table, effective) || canShowEmpty(table, effective)) && (
            <div className="chart-checks">
              {canFold(table, effective) && check(t("Sumar el resto en «Otros»"), options.other, (other) => set({ other }))}
              {canShowEmpty(table, effective) && check(t("Incluir los registros sin valor"), options.empty, (empty) => set({ empty }))}
            </div>
          )}
          {entries(items, "", pickItem, !table.matrix)}
        </section>
      )}
      {table.series && !table.matrix && (
        <section>
          <h3>
            {table.seriesName || t("Series")}{" "}
            <small>{t("{n} de {total}").replace("{n}", String(series.filter((s) => s.shown).length)).replace("{total}", String(series.length))}</small>
          </h3>
          <div className="chart-fields">
            {number(
              t("Series que aparecen"),
              Math.min(options.seriesLimit, series.length, type === "heatmap" ? Infinity : PALETTES[options.palette].series.length),
              1,
              type === "heatmap" ? series.length : Math.min(series.length, PALETTES[options.palette].series.length),
              (seriesLimit) => set({ seriesLimit }),
            )}
          </div>
          {canFoldSeries(table, effective) && !type.endsWith("-full") && (
            <div className="chart-checks">{check(t("Sumar lo que no se muestra en «Resto»"), options.other, (other) => set({ other }))}</div>
          )}
          {type !== "heatmap" && series.length > PALETTES[options.palette].series.length && (
            <p className="hint">{t("Con más series los colores no se distinguen: para verlas todas, usa el mapa de calor.")}</p>
          )}
          {entries(
            series,
            SERIES_PREFIX,
            (key, shown) => {
              const hiddenKey = SERIES_PREFIX + key;
              if (shown || options.hidden.includes(hiddenKey)) return set({ hidden: toggle(options.hidden, hiddenKey) });
              // Beyond the number shown: the others out make room for it.
              const top = type === "heatmap" ? series.length : PALETTES[options.palette].series.length,
                at = series.findIndex((s) => s.entry.key === key),
                skipped = series.filter((s, i) => i < at && !s.shown).map((s) => SERIES_PREFIX + s.entry.key);
              set({
                hidden: [...new Set([...options.hidden, ...skipped])],
                seriesLimit: Math.min(top, series.filter((s) => s.shown).length + 1),
              });
            },
            false,
          )}
        </section>
      )}
    </>
  );

  const texts = (
    <>
      {field(t("Título"), <input value={options.title} maxLength={300} onChange={(e) => set({ title: e.target.value })} data-testid="chart-title" />)}
      {field(t("Subtítulo"), <input value={options.subtitle} maxLength={500} onChange={(e) => set({ subtitle: e.target.value })} />)}
      {field(
        t("Nota o fuente al pie"),
        <textarea
          rows={3}
          value={options.note}
          maxLength={2000}
          placeholder={t("Fuente: elaboración propia.")}
          onChange={(e) => set({ note: e.target.value })}
        />,
      )}
      {!slices && type !== "heatmap" && (
        <section>
          <h3>{t("Ejes")}</h3>
          {axis(t("Eje de los valores"), "valuesTitle")}
          {axis(t("Eje de los elementos"), "itemsTitle")}
        </section>
      )}
      {(chart.series.length > 1 || type === "pie" || type === "donut") && type !== "heatmap" && (
        <section>
          <h3>{t("Leyenda")}</h3>
          {choice(
            t("Posición"),
            options.legend,
            [
              { id: "auto", label: t("Automática") },
              { id: "top", label: t("Arriba") },
              { id: "bottom", label: t("Abajo") },
              { id: "right", label: t("A la derecha") },
              { id: "none", label: t("Sin leyenda") },
            ],
            (legend) => set({ legend }),
          )}
          {!table.series &&
            type !== "pie" &&
            type !== "donut" &&
            measures.map((m) => (
              <label key={m.key} className="chart-field">
                <span>{m.label}</span>
                <input
                  value={options.names[MEASURE_PREFIX + m.key] ?? ""}
                  placeholder={m.label}
                  onChange={(e) => rename(MEASURE_PREFIX + m.key, e.target.value)}
                />
              </label>
            ))}
        </section>
      )}
    </>
  );
  function axis(label: string, key: "valuesTitle" | "itemsTitle") {
    const on = !!chart[key] || !!options[key];
    return (
      <div className="chart-axis">
        <input
          type="checkbox"
          checked={on || options[key] === " "}
          aria-label={label}
          onChange={(e) =>
            set({
              [key]: e.target.checked
                ? key === "itemsTitle"
                  ? table.itemsName || " "
                  : measures.length === 1
                    ? null
                    : t(main?.unit === "percent" ? "Porcentaje" : "Recuento")
                : "",
            })
          }
        />
        {field(
          label,
          <input
            value={options[key]?.trimStart() ?? chart[key]}
            maxLength={200}
            placeholder={t("Sin título")}
            onChange={(e) => set({ [key]: e.target.value })}
          />,
        )}
      </div>
    );
  }

  const colours: { key: string; label: string; color: string }[] =
    type === "heatmap"
      ? [
          { key: HIGH, label: t(chart.diverging ? "Más de lo esperado" : "Valores más altos"), color: chart.ramp[6] },
          ...(chart.diverging ? [{ key: LOW, label: t("Menos de lo esperado"), color: chart.ramp[0] }] : []),
        ]
      : type === "pie" || type === "donut"
        ? chart.items.map((e, i) => ({ key: e.key, label: e.label, color: chart.itemColors?.[i] ?? "#000000" }))
        : chart.series.map((s) => ({ key: (table.series ? SERIES_PREFIX : MEASURE_PREFIX) + s.key, label: s.label, color: s.color }));
  const swatches = (list: typeof colours) => (
    <div className="chart-colours">
      {list.map((c) => (
        <label key={c.key}>
          <input type="color" value={c.color} onChange={(e) => set({ colors: { ...options.colors, [c.key]: e.target.value } })} />
          <span>{c.label}</span>
        </label>
      ))}
    </div>
  );
  const appearance = (
    <>
      <section>
        <h3>{t("Tamaño")}</h3>
        {choice(
          t("Medidas"),
          size,
          [...SIZES.map((s) => ({ id: s.id as string, label: t(s.label) })), { id: "custom", label: t("A medida") }],
          (id) => {
            const next = SIZES.find((s) => s.id === id);
            setCustom(!next);
            if (next) set({ width: next.width, height: next.height });
          },
        )}
        {size === "custom" && (
          <>
            <div className="chart-fields">
              {number(t("Ancho (cm)"), options.width, 4, 60, (width) => set({ width }), 0.1)}
              {options.height !== null && number(t("Alto (cm)"), options.height, 3, 60, (height) => set({ height }), 0.1)}
            </div>
            {check(t("Alto automático"), options.height === null, (auto) => set({ height: auto ? null : Math.round(cm.height * 10) / 10 }))}
          </>
        )}
      </section>
      <section>
        <h3>{t("Letra")}</h3>
        <div className="chart-fields">
          {choice(
            t("Tipografía"),
            fonts.includes(options.font) ? options.font : "Arial",
            fonts.map((f) => ({ id: f, label: f })),
            (font) => set({ font }),
          )}
          {number(t("Cuerpo (pt)"), options.fontSize, 5, 24, (fontSize) => set({ fontSize }), 0.5)}
        </div>
      </section>
      <section>
        <h3>{t("Colores")}</h3>
        <div className="chart-palettes" role="group" aria-label={t("Paleta")}>
          {(
            [
              ["color", "Color"],
              ["safe", "Apta para daltonismo"],
              ["gray", "Grises"],
            ] as [PaletteId, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={options.palette === id}
              className={options.palette === id ? "active" : ""}
              onClick={() => set({ palette: id, colors: {} })}
            >
              <span>
                {(type === "heatmap" ? PALETTES[id].ramp : PALETTES[id].series).slice(0, 6).map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              {t(label)}
            </button>
          ))}
        </div>
        {!!colours.length && (
          <div role="group" aria-label={t("Elegir cada color")}>
            <p className="hint">{t("Elegir cada color")}</p>
            {swatches(colours)}
          </div>
        )}
        {canHighlight(table, effective) && !!chart.series.length && (
          <details className="chart-more">
            <summary>{t("Destacar elementos con otro color")}</summary>
            {swatches(chart.items.map((e, i) => ({ key: e.key, label: e.label, color: chart.itemColors?.[i] ?? chart.series[0].color })))}
          </details>
        )}
        {Object.keys(options.colors).length > 0 && (
          <Button onClick={() => set({ colors: {} })}>
            <Undo2 size={14} />
            {t("Volver a los colores de la paleta")}
          </Button>
        )}
      </section>
      <section>
        <h3>{t("Detalles")}</h3>
        <div className="chart-checks">
          {check(t("Escribir los valores"), options.labels, (labels) => set({ labels }))}
          {!slices && type !== "heatmap" && check(t("Escala y cuadrícula"), options.grid, (grid) => set({ grid }))}
          {check(t("Fondo transparente"), options.transparent, (transparent) => set({ transparent }))}
        </div>
        {number(t("Decimales"), options.decimals, 0, 4, (decimals) => set({ decimals }))}
      </section>
    </>
  );

  const rows = items.filter((i) => i.shown),
    cells = table.series
      ? main
        ? series.filter((s) => s.shown).map((s) => ({ measure: main, series: s.entry.key, index: s.index, label: options.names[SERIES_PREFIX + s.entry.key] || s.entry.label }))
        : []
      : table.measures.map((m) => ({ measure: m, series: "", index: 0, label: options.names[MEASURE_PREFIX + m.key] || m.label })),
    current = applyEdits(table, edits);
  const data = (
    <>
      <p className="hint">
        {t("Corrige aquí una cifra solo para esta exportación: la base de datos no cambia. Al corregir un recuento se recalculan los porcentajes; las medidas por grupo se corrigen aparte.")}
      </p>
      <div className="chart-data">
        <table>
          <thead>
            <tr>
              <th>{table.itemsName || t("Elemento")}</th>
              {cells.map((c) => (
                <th key={c.measure.key + c.series}>{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ entry, index }) => (
              <tr key={entry.key}>
                <th>{options.names[entry.key] || entry.label}</th>
                {cells.map((c) => {
                  const key = editKey(c.measure.key, c.series, entry.key),
                    original = table.values[c.measure.key][c.index][index],
                    value = current.values[c.measure.key][c.index][index],
                    show = (v: number | null) => chartValue({ unit: c.measure.unit, decimals: 2 }, v, uiLocale());
                  return (
                    <td key={key}>
                      <Figure
                        label={`${entry.label} · ${c.label}`}
                        shown={show(value)}
                        original={key in edits || value !== original ? show(original) : null}
                        own={key in edits}
                        onRestore={() => restore(key)}
                        onChange={(text) => {
                          const next = parseFigure(text, c.measure.unit === "percent");
                          if (next === null || (!c.measure.diverging && next < 0) || (c.measure.unit === "percent" && next > 1)) return false;
                          if (show(next) !== show(value)) correct(key, next);
                          return true;
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <div className="chart-checks">
          {check(t("Indicar al pie «Datos ajustados manualmente»"), signed, setSigned)}
          <Button onClick={() => setEdits({})}>
            <Undo2 size={14} />
            {t("Restaurar los datos originales")}
          </Button>
        </div>
      )}
    </>
  );

  return (
    <>
      <Modal icon={ImageDown} title={t("Exportar gráfico")} onClose={close} wide layout="panels">
        <div className="chart-export" data-testid="chart-export">
          <div className="chart-export-main">
            <div className="chart-preview">
              {chart.items.length && chart.series.length ? (
                <img
                  alt={options.title || statistic.name}
                  data-testid="chart-preview"
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing.svg)}`}
                />
              ) : (
                <p className="muted">{t("No hay nada que mostrar: marca algún elemento.")}</p>
              )}
              <p className="chart-size">
                {loading && <Spinner />}
                {`${formatNumber(cm.width, 1)} × ${formatNumber(cm.height, 1)} cm`}
                {edit && (
                  <span className="badge">
                    <Pencil size={10} /> {t("Datos ajustados")}
                  </span>
                )}
              </p>
              {drawing.crowded && (
                <p className="stat-note warning">{t("Algunas etiquetas o valores no caben: aumenta el tamaño, muestra menos elementos o usa barras horizontales.")}</p>
              )}
              {slices && left && <p className="stat-note warning">{t("Faltan valores para completar el total: marca «Otros» para incluirlos.")}</p>}
            </div>
            <div className="chart-options">
              <div className="chart-tabs" role="tablist" aria-label={t("Ajustes del gráfico")}>
                {TABS.map((x) => (
                  <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? "active" : ""} onClick={() => setTab(x.id)}>
                    {t(x.label)}
                  </button>
                ))}
              </div>
              <div className="chart-panel" role="tabpanel">
                {tab === "content" ? content : tab === "texts" ? texts : tab === "look" ? appearance : data}
              </div>
            </div>
          </div>
          {error && <p className="error chart-error">{t(error)}</p>}
          <footer className="chart-export-footer">
            <div className="chart-format">
              <select
                aria-label={t("Formato")}
                value={settings.format}
                data-testid="chart-format"
                onChange={(e) => setFile({ format: e.target.value as ChartFile })}
              >
                {FILES.map((f) => (
                  <option key={f} value={f}>
                    {FILE_LABELS[f]}
                  </option>
                ))}
              </select>
              {PIXELS.includes(settings.format) && (
                <select aria-label={t("Resolución")} value={settings.dpi} onChange={(e) => setFile({ dpi: Number(e.target.value) })}>
                  {[150, 300, 600].map((d) => (
                    <option key={d} value={d}>
                      {t("{n} ppp").replace("{n}", String(d))}
                    </option>
                  ))}
                </select>
              )}
              {settings.format === "docx" && nativeType && (
                <select aria-label={t("En Word")} value={native ? "native" : "image"} onChange={(e) => setFile({ native: e.target.value === "native" })}>
                  <option value="native">{t("Gráfico editable")}</option>
                  <option value="image">{t("Imagen vectorial")}</option>
                </select>
              )}
              <p className="hint">
                {settings.format !== "docx"
                  ? t(FILE_HINTS[settings.format])
                  : !nativeType
                    ? t("Word no dibuja este tipo de gráfico: irá como imagen vectorial, igual que la vista previa.")
                    : native
                      ? t("Podrás cambiar textos, colores y datos en Word. Puede verse algo distinto a la vista previa.")
                      : t("Idéntico a la vista previa, sin poder editarlo en Word.")}
              </p>
            </div>
            <Button disabled={busy || !chart.items.length || !chart.series.length} onClick={() => void copy()}>
              <Copy size={14} />
              {t(copied ? "Copiada" : "Copiar imagen")}
            </Button>
            <Button primary disabled={busy || loading || !chart.items.length || !chart.series.length} onClick={() => void save()} data-testid="chart-save">
              {busy ? <Spinner /> : <FileDown size={14} />}
              {t("Exportar")}
            </Button>
          </footer>
        </div>
      </Modal>
      {asking && (
        <Modal icon={Pencil} title={t("Modificar datos a mano")} onClose={() => setAsking(null)}>
          <div className="modal-body">
            <p>{t("El gráfico mostrará una cifra distinta de la que hay en tu base de datos.")}</p>
            <p>
              {t("El cambio solo se aplica a esta exportación y se pierde al cerrar la ventana. La cifra queda marcada, puedes restaurarla cuando quieras y no volveremos a avisarte hasta que abras otra exportación.")}
            </p>
          </div>
          <footer>
            <Button onClick={() => setAsking(null)}>{t("Cancelar")}</Button>
            <Button
              primary
              data-testid="chart-edit-confirm"
              onClick={() => {
                setEdits((e) => ({ ...e, [asking.key]: asking.value }));
                setEdited(false);
                setAccepted(true);
                setAsking(null);
              }}
            >
              {t("Modificar")}
            </Button>
          </footer>
        </Modal>
      )}
      {leaving && (
        <Modal icon={Pencil} title={t("Cerrar sin exportar")} onClose={() => setLeaving(false)}>
          <div className="modal-body">
            <p>{t("Los datos que has modificado a mano se perderán. El resto de los ajustes se conserva.")}</p>
          </div>
          <footer>
            <Button onClick={() => setLeaving(false)}>{t("Seguir editando")}</Button>
            <Button className="danger" onClick={onClose}>
              {t("Cerrar")}
            </Button>
          </footer>
        </Modal>
      )}
    </>
  );
}

const look = ({ palette, font, fontSize, width, height, transparent, decimals }: ChartOptions) => ({
  palette,
  font,
  fontSize,
  width,
  height,
  transparent,
  decimals,
});

/** A number typed freely and applied when it is a valid one. */
function NumberField({
  label,
  value,
  low,
  high,
  step,
  onChange,
}: {
  label: string;
  value: number;
  low: number;
  high: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="chart-field">
      <span>{label}</span>
      <input
        type="number"
        min={low}
        max={high}
        step={step}
        value={text ?? value}
        onChange={(e) => {
          setText(e.target.value);
          const next = Number(e.target.value);
          if (e.target.value && next >= low && next <= high && (step < 1 || Number.isInteger(next))) onChange(next);
        }}
        onBlur={() => {
          const next = Number(text);
          if (text) onChange(Math.min(high, Math.max(low, step < 1 ? next : Math.round(next))));
          setText(null);
        }}
      />
    </label>
  );
}

/** A figure of the chart, editable; `original` when it no longer is the calculated one. */
function Figure({
  label,
  shown,
  original,
  own,
  onChange,
  onRestore,
}: {
  label: string;
  shown: string;
  original: string | null;
  own: boolean;
  onChange: (text: string) => boolean;
  onRestore: () => void;
}) {
  const t = useT(),
    [text, setText] = useState<string | null>(null),
    [wrong, setWrong] = useState(false),
    cancelled = useRef(false);
  const commit = () => {
    if (text !== null && !cancelled.current && text !== shown && text.trim()) {
      const valid = onChange(text);
      setWrong(!valid);
      if (!valid) return;
    }
    cancelled.current = false;
    setWrong(false);
    setText(null);
  };
  return (
    <span className={`chart-figure${original !== null ? " changed" : ""}${wrong ? " wrong" : ""}`}>
      <input
        aria-label={label}
        aria-invalid={wrong}
        title={wrong ? t("Escribe una cifra válida.") : original !== null ? `${t("Original")}: ${original}` : undefined}
        value={text ?? shown}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          setWrong(false);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            // The same key press would answer the notice that may open now.
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape" && text !== null) {
            // Leaves the figure as it was, and the window open.
            e.preventDefault();
            e.stopPropagation();
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
      {original !== null && (
        <small>
          {original}
          {own && (
            <button type="button" aria-label={`${t("Restaurar")}: ${label}`} title={t("Restaurar")} onClick={onRestore}>
              <Undo2 size={11} />
            </button>
          )}
        </small>
      )}
    </span>
  );
}
