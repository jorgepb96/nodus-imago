// Statistics view: build a statistic over the records the view selects
// (filters and search box), see it as a chart with its figures and test,
// and save it with the database to come back to it.
import { isHeritageColumn } from "../../shared/heritage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChartColumn,
  ChartLine,
  ClipboardCopy,
  Grid3x3,
  Hash,
  ImageDown,
  Plus,
  Save,
  Sigma,
  Trash2,
} from "lucide-react";
import type { DatabaseColumn, DatabaseDetail } from "../../shared/databases";
import type { Commands, SearchInput } from "../../shared/imago";
import {
  countsAppearances,
  GROUP_TYPES,
  MULTI_TYPES,
  type SavedStatistic,
  type StatResult,
  type StatSpec,
} from "../../shared/statistics";
import type { ColumnPrefs } from "../columnPrefs";
import { formatNumber, uiLocale, useT } from "../i18n";
import { BarList, ColumnChart, Heatmap, LineChart } from "./charts";
import { ChartExportDialog, type ChartExportSource } from "./ChartExportDialog";
import { forgetChartPrefs } from "../chartExportPrefs";
import { CriteriaSelect } from "./CriteriaSelect";
import type { Perform } from "./Properties";
import { Button, Empty, Modal, Spinner } from "./ui";
import { ActiveFilters } from "./ActiveFilters";

type Kind = StatSpec["kind"];
/** Which unit a table or an evolution shows; frequencies show both at once. */
type Unit = "records" | "groups";
type Calculation = { revision: number; result?: StatResult; error?: string };
const RESULT_CACHE_SIZE = 12;
const KINDS: { id: Kind; label: string; hint: string; icon: typeof Sigma }[] = [
  { id: "frequency", label: "Frecuencias", hint: "Cuántos registros tiene cada valor", icon: ChartColumn },
  { id: "crosstab", label: "Tabla cruzada · χ²", hint: "Relación entre dos propiedades, con prueba de chi cuadrado", icon: Grid3x3 },
  { id: "cooccurrence", label: "Coocurrencias", hint: "Qué etiquetas aparecen juntas en los mismos registros", icon: Sigma },
  { id: "trend", label: "Evolución", hint: "Registros por año o década, opcionalmente por categoría", icon: ChartLine },
  { id: "numeric", label: "Numérica", hint: "Distribución de una propiedad numérica", icon: Hash },
];
// Relations count the titles of the records they link to.
const NOT_CATEGORICAL = new Set([
  "title", "rich_text", "attachment", "files", "documents", "button", "ai_image", "unique_id",
]);
const categorical = (c: DatabaseColumn) => !NOT_CATEGORICAL.has(c.type);

/**
 * Properties worth counting first: few, repeated values (options or a
 * checkbox) before free text, whose values are usually all different.
 */
function rankCategorical(columns: DatabaseColumn[], single = false) {
  const score = (c: DatabaseColumn) => {
    if (["select", "status"].includes(c.type)) return c.options.length >= 2 && c.options.length <= 60 ? 0 : 2;
    if (c.type === "multi_select") return single ? 4 : c.options.length <= 120 ? 1 : 3;
    if (c.type === "checkbox") return 2;
    return 5;
  };
  return columns
    .filter(categorical)
    .map((c, i) => ({ c, s: score(c) * 1000 + i }))
    .sort((a, b) => a.s - b.s)
    .map(({ c }) => c);
}
function defaultSpec(kind: Kind, columns: DatabaseColumn[], yearColumn: string | null): StatSpec | null {
  const cats = rankCategorical(columns, kind === "crosstab"),
    multi = columns.find((c) => MULTI_TYPES.includes(c.type)),
    number = columns.find((c) => c.type === "number");
  switch (kind) {
    case "frequency":
      return cats[0] ? { kind, columnId: cats[0].id, limit: 20, chart: "bar" } : null;
    case "crosstab":
      return cats.length > 1
        ? { kind, rowColumnId: cats[0].id, colColumnId: cats[1].id, limit: 12, measure: "count" }
        : null;
    case "cooccurrence":
      return multi ? { kind, columnId: multi.id, limit: 15 } : null;
    case "trend":
      return yearColumn ? { kind, yearColumnId: yearColumn, seriesColumnId: null, bucket: "year", limit: 6 } : null;
    case "numeric":
      return number ? { kind, columnId: number.id, bins: 12 } : null;
  }
}
const pct = (n: number) => n.toLocaleString(uiLocale(), { style: "percent", maximumFractionDigits: 1 });
const pValue = (p: number) =>
  p < 0.001
    ? `p < ${(0.001).toLocaleString(uiLocale())}`
    : `p = ${p.toLocaleString(uiLocale(), { maximumFractionDigits: 3 })}`;

export function StatisticsView({
  detail,
  search,
  prefs,
  onPrefs,
  revision,
  perform,
}: {
  detail: DatabaseDetail;
  search: SearchInput;
  prefs: ColumnPrefs;
  onPrefs: (change: (current: ColumnPrefs) => ColumnPrefs) => void;
  revision: number;
  perform: Perform;
}) {
  const t = useT(),
    api = window.imago,
    databaseId = detail.database.id,
    [saved, setSaved] = useState<SavedStatistic[] | null>(null),
    [years, setYears] = useState<Commands["timelineCandidates"]["result"]>([]),
    [draft, setDraft] = useState<{ id: string | null; name: string; spec: StatSpec | null }>({
      id: null,
      name: "",
      spec: null,
    }),
    [results, setResults] = useState(() => new Map<string, Calculation>()),
    pending = useRef(new Set<string>()),
    [readyForYears, setReadyForYears] = useState(false),
    [error, setError] = useState<string | null>(null),
    [confirmDelete, setConfirmDelete] = useState(false),
    [copied, setCopied] = useState(false),
    [exporting, setExporting] = useState<ChartExportSource | null>(null),
    [unit, setUnit] = useState<Unit>("records"),
    /** The property detected as the one that gathers the records. */
    [detected, setDetected] = useState<string | null>(null);
  const columns = detail.columns,
    name = (id: string | null | undefined) => columns.find((c) => c.id === id)?.name ?? "—",
    /** The name a statistic has until the user writes one: what it calculates and of which property. */
    defaultName = (spec: StatSpec) => `${t(KINDS.find((k) => k.id === spec.kind)!.label)} · ${name(specColumn(spec))}`;

  // Relations first: they say which record of another database each one belongs to.
  const groupColumns = useMemo(
    () => [...columns.filter((c) => c.type === "relation"), ...columns.filter((c) => c.type !== "relation" && GROUP_TYPES.includes(c.type))],
    [columns],
  );
  /** A new statistic groups as last chosen in this database, or by the detected property. */
  const withGroup = (spec: StatSpec | null, found = detected): StatSpec | null => {
    const id = prefs.statisticGroup === undefined ? found : prefs.statisticGroup;
    return spec && id && groupColumns.some((c) => c.id === id) && !countsAppearances(spec, columns) ? { ...spec, groupColumnId: id } : spec;
  };

  const load = useCallback(() => api.call("statisticsList", { databaseId }), [api, databaseId]);
  useEffect(() => {
    let alive = true;
    // Without a suggestion a new statistic counts records only.
    const suggestion = api.call("statisticGroupSuggestion", { databaseId }).then((s) => s?.columnId ?? null, () => null);
    void Promise.all([load(), suggestion])
      .then(([list, found]) => {
        if (!alive) return;
        setSaved(list);
        setDetected(found);
        const open = list.find((s) => s.id === prefs.statistic) ?? list[0];
        if (open) setDraft({ id: open.id, name: open.name, spec: open.spec });
        else {
          const spec = withGroup(defaultSpec("frequency", columns, null), found);
          setDraft({ id: null, name: spec ? defaultName(spec) : "", spec });
          if (!spec) setReadyForYears(true);
        }
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // Loaded once per database; later changes go through the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databaseId]);

  const specKey = JSON.stringify(draft.spec);
  const analysisSpec = draft.spec && { ...draft.spec, chart: undefined, measure: undefined };
  // Relative date filters can select different records on a different day.
  const analysisKey = JSON.stringify([uiLocale(), new Date().toDateString(), search, analysisSpec]);
  const calculation = results.get(analysisKey);
  const result = calculation?.result;
  const loading = calculation?.revision !== revision;
  useEffect(() => {
    const spec = draft.spec;
    if (!spec || calculation?.revision === revision) return;
    const timer = setTimeout(() => {
      // Let a calculation finish even if another data revision arrives meanwhile.
      if (pending.current.has(analysisKey)) return;
      pending.current.add(analysisKey);
      const finish = (value: { result: StatResult } | { error: string }) => {
        pending.current.delete(analysisKey);
        setResults((current) => {
          const previous = current.get(analysisKey);
          const next = new Map(current);
          next.delete(analysisKey);
          next.set(analysisKey, { result: previous?.result, ...value, revision });
          if (next.size > RESULT_CACHE_SIZE) next.delete(next.keys().next().value!);
          return next;
        });
        setReadyForYears(true);
      };
      void api.call("statisticCompute", { search, spec }).then(
        (result) => finish({ result }),
        (e) => finish({ error: e.message }),
      );
    }, 75);
    return () => clearTimeout(timer);
    // The key carries the search and calculation. Chart and measure are used in the renderer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, analysisKey, revision, calculation]);

  useEffect(() => {
    if (!readyForYears) return;
    let alive = true;
    void api.call("timelineCandidates", { databaseId })
      .then((candidates) => alive && setYears(candidates))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [api, databaseId, readyForYears]);

  const savedSpec = saved?.find((s) => s.id === draft.id),
    dirty = !savedSpec || savedSpec.name !== draft.name || JSON.stringify(savedSpec.spec) !== specKey;
  const setSpec = (change: Partial<StatSpec>) =>
    setDraft((d) => {
      if (!d.spec) return d;
      const spec = { ...d.spec, ...change } as StatSpec;
      // The default name follows the property; one the user wrote stays.
      const named = { ...d, name: d.name === defaultName(d.spec) ? defaultName(spec) : d.name };
      // Appearances are regions: they have no groups.
      if (countsAppearances(spec, columns)) delete spec.groupColumnId;
      else if (countsAppearances(d.spec, columns)) return { ...named, spec: withGroup(spec) };
      return { ...named, spec };
    });
  const setGroup = (id: string | null) => {
    setSpec({ groupColumnId: id ?? undefined });
    onPrefs((p) => ({ ...p, statisticGroup: id }));
  };
  const choose = (s: SavedStatistic) => {
    setDraft({ id: s.id, name: s.name, spec: s.spec });
    onPrefs((p) => ({ ...p, statistic: s.id }));
  };
  const startNew = (kind: Kind = "frequency") => {
    const spec = withGroup(defaultSpec(kind, columns, years[0]?.columnId ?? null));
    setDraft({
      id: null,
      name: spec ? defaultName(spec) : t(KINDS.find((k) => k.id === kind)!.label),
      spec,
    });
  };
  const save = (asNew: boolean) =>
    void perform(async () => {
      if (!draft.spec) return;
      const stored = await api.call("statisticSave", {
        ...(draft.id && !asNew ? { id: draft.id } : {}),
        databaseId,
        name: draft.name.trim() || t("Estadística sin nombre"),
        spec: draft.spec,
      });
      setSaved(await load());
      choose(stored);
    }, t("Estadística guardada"));

  const table = useMemo(() => (result ? resultTable(result, t) : null), [result, t]);
  const copy = () =>
    void perform(async () => {
      if (!table) return;
      await navigator.clipboard.writeText([table.head, ...table.rows].map((r) => r.join("\t")).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });

  const kind = draft.spec?.kind ?? "frequency",
    spec = draft.spec;
  const appearances = !!spec && countsAppearances(spec, columns),
    group = groupColumns.find((c) => c.id === spec?.groupColumnId);
  const unitSwitch = group && (
    <div className="stat-field">
      <span>{t("Unidad")}</span>
      <div className="segmented" role="group" aria-label={t("Unidad")} data-testid="stats-unit">
        {(["records", "groups"] as const).map((u) => (
          <button
            key={u}
            type="button"
            aria-pressed={unit === u}
            className={unit === u ? "active" : ""}
            onClick={() => setUnit(u)}
            title={u === "records" ? t("Cada registro pesa lo mismo") : t("Cada grupo de «{name}» pesa lo mismo").replace("{name}", group.name)}
          >
            {t(u === "records" ? "Registros" : "Por grupo")}
          </button>
        ))}
      </div>
    </div>
  );
  const columnSelect = (label: string, value: string | null | undefined, options: DatabaseColumn[], onChange: (id: string) => void, extra?: { value: string; label: string }[]) => (
    <label className="stat-field">
      <span>{label}</span>
      <CriteriaSelect
        label={label}
        options={[...(extra ?? []), ...options.map((c) => ({ value: c.id, label: c.name }))]}
        values={value ? [value] : extra ? [extra[0].value] : []}
        placeholder={t("Elegir propiedad…")}
        onChange={(v) => onChange(v[0])}
      />
    </label>
  );
  const limitSelect = (value: number | undefined, choices: number[], label = t("Mostrar")) => (
    <label className="stat-field narrow">
      <span>{label}</span>
      <CriteriaSelect
        label={label}
        options={choices.map((n) => ({ value: String(n), label: t("Los {n} principales").replace("{n}", String(n)) }))}
        values={[String(value ?? choices[1])]}
        onChange={(v) => setSpec({ limit: Number(v[0]) } as Partial<StatSpec>)}
      />
    </label>
  );

  return (
    <div className="stats-view">
      <aside className="stats-list" aria-label={t("Estadísticas guardadas")}>
        <header>
          <strong>{t("Estadísticas guardadas")}</strong>
          <Button icon aria-label={t("Nueva estadística")} title={t("Nueva estadística")} onClick={() => startNew()}>
            <Plus size={15} />
          </Button>
        </header>
        {saved === null ? (
          <div className="stats-list-loading" role="status">
            <Spinner />
          </div>
        ) : saved.length ? (
          <ul>
            {saved.map((s) => {
              const Icon = KINDS.find((k) => k.id === s.spec.kind)?.icon ?? Sigma;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className={s.id === draft.id ? "active" : ""}
                    aria-current={s.id === draft.id}
                    onClick={() => choose(s)}
                  >
                    <Icon size={14} />
                    <span>{s.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">{t("Guarda una estadística para volver a ella cuando quieras.")}</p>
        )}
      </aside>
      <section className="stats-main">
        <div className="stats-editor">
          <div className="stats-title-row">
            <input
              className="stats-name"
              aria-label={t("Nombre de la estadística")}
              placeholder={t("Nombre de la estadística")}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            />
            <Button primary disabled={!spec || (!!draft.id && !dirty)} onClick={() => save(false)}>
              <Save size={14} />
              {t(draft.id ? (dirty ? "Guardar cambios" : "Guardada") : "Guardar")}
            </Button>
            {draft.id && (
              <Button disabled={!spec} onClick={() => save(true)}>
                {t("Guardar como nueva")}
              </Button>
            )}
            {spec && (
              <Button
                disabled={!table?.rows.length || loading}
                data-testid="stats-export"
                onClick={() => {
                  const by = spec.kind === "trend" ? columns.find((c) => c.id === spec.seriesColumnId) : undefined;
                  setExporting({
                    statistic: { id: draft.id, name: draft.name },
                    spec,
                    result: result!,
                    search,
                    unit: result!.grouping ? unit : "records",
                    name,
                    multiSeries: !!by && (MULTI_TYPES.includes(by.type) || by.type === "relation" || isHeritageColumn(by)),
                  });
                }}
              >
                <ImageDown size={14} />
                {t("Exportar gráfico")}
              </Button>
            )}
            {draft.id && (
              <Button
                icon
                className="danger"
                aria-label={t("Eliminar estadística")}
                title={t("Eliminar estadística")}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={15} />
              </Button>
            )}
          </div>
          <div className="stats-kinds" role="tablist" aria-label={t("Tipo de estadística")}>
            {KINDS.map((k) => {
              const possible = !!defaultSpec(k.id, columns, years[0]?.columnId ?? null);
              return (
                <button
                  key={k.id}
                  type="button"
                  role="tab"
                  aria-selected={kind === k.id}
                  className={kind === k.id ? "active" : ""}
                  disabled={!possible}
                  title={possible ? t(k.hint) : t("Esta base no tiene propiedades para este cálculo.")}
                  onClick={() => {
                    if (kind === k.id) return;
                    // Another kind is another statistic: a saved one is never
                    // overwritten by switching tabs.
                    startNew(k.id);
                  }}
                >
                  <k.icon size={14} />
                  {t(k.label)}
                </button>
              );
            })}
          </div>
          {spec && (
            <div className="stats-fields">
              {spec.kind === "frequency" && (
                <>
                  {columnSelect(t("Propiedad"), spec.columnId, columns.filter(categorical), (id) => setSpec({ columnId: id }))}
                  {limitSelect(spec.limit, [10, 20, 30, 50])}
                  {columns.find((c) => c.id === spec.columnId)?.config.visualTags && (
                    <div className="stat-field">
                      <span>{t("Contar")}</span>
                      <div className="segmented" role="group" aria-label={t("Qué se cuenta")} data-testid="stats-visual-count">
                        {(["records", "appearances"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            aria-pressed={(spec.count ?? "records") === m}
                            className={(spec.count ?? "records") === m ? "active" : ""}
                            onClick={() => setSpec({ count: m })}
                            title={t(m === "records" ? "Registros (fotografías) que tienen cada etiqueta" : "Regiones dibujadas con cada etiqueta, todas las veces que aparece")}
                          >
                            {t(m === "records" ? "Fotografías" : "Apariciones")}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
              {spec.kind === "crosstab" && (
                <>
                  {columnSelect(t("Filas"), spec.rowColumnId, columns.filter(categorical), (id) => setSpec({ rowColumnId: id }))}
                  {columnSelect(t("Columnas"), spec.colColumnId, columns.filter(categorical), (id) => setSpec({ colColumnId: id }))}
                  {limitSelect(spec.limit, [6, 12, 20, 30])}
                  {unitSwitch}
                  <div className="stat-field">
                    <span>{t("Colorear por")}</span>
                    <div className="segmented" role="group" aria-label={t("Qué colorea el mapa de calor")}>
                      {(["count", "row", "residual"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={shownMeasure(spec, !!group && unit === "groups") === m}
                          className={shownMeasure(spec, !!group && unit === "groups") === m ? "active" : ""}
                          disabled={m === "residual" && !!group && unit === "groups"}
                          onClick={() => setSpec({ measure: m })}
                          title={t(
                            m === "residual" && !!group && unit === "groups"
                              ? "Los residuos son una prueba por registros: no valen para la tabla por grupo."
                              : m === "residual"
                              ? "Residuos tipificados: azul, más de lo esperado; rojo, menos. Más allá de ±1,96 la diferencia es significativa al 5 %."
                              : m === "row"
                                ? "Porcentaje de cada fila"
                                : group && unit === "groups"
                                  ? "Número de grupos"
                                  : "Número de registros",
                          )}
                        >
                          {t(m === "count" ? "Recuentos" : m === "row" ? "% por fila" : "Residuos")}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
              {spec.kind === "cooccurrence" && (
                <>
                  {columnSelect(t("Propiedad de etiquetas"), spec.columnId, columns.filter((c) => MULTI_TYPES.includes(c.type)), (id) => setSpec({ columnId: id }))}
                  {limitSelect(spec.limit, [10, 15, 25, 40], t("Etiquetas"))}
                </>
              )}
              {spec.kind === "trend" && (
                <>
                  {columnSelect(
                    t("Fecha o año"),
                    spec.yearColumnId,
                    years.map((y) => columns.find((c) => c.id === y.columnId)!).filter(Boolean),
                    (id) => setSpec({ yearColumnId: id }),
                  )}
                  {columnSelect(
                    t("Separar por"),
                    spec.seriesColumnId ?? "",
                    columns.filter(categorical),
                    (id) => setSpec({ seriesColumnId: id || null }),
                    [{ value: "", label: t("Sin separar (total)") }],
                  )}
                  {unitSwitch}
                  <div className="stat-field">
                    <span>{t("Agrupar por")}</span>
                    <div className="segmented" role="group" aria-label={t("Agrupar por")}>
                      {(["year", "decade"] as const).map((b) => (
                        <button
                          key={b}
                          type="button"
                          aria-pressed={(spec.bucket ?? "year") === b}
                          className={(spec.bucket ?? "year") === b ? "active" : ""}
                          onClick={() => setSpec({ bucket: b })}
                        >
                          {t(b === "year" ? "Años" : "Décadas")}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="stat-field">
                    <span>{t("Gráfico")}</span>
                    <div className="segmented" role="group" aria-label={t("Gráfico")}>
                      {(["line", "column"] as const).map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-pressed={(spec.chart ?? "line") === c}
                          className={(spec.chart ?? "line") === c ? "active" : ""}
                          disabled={c === "column" && !!spec.seriesColumnId}
                          onClick={() => setSpec({ chart: c })}
                        >
                          {t(c === "line" ? "Líneas" : "Columnas")}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
              {spec.kind === "numeric" &&
                columnSelect(t("Propiedad numérica"), spec.columnId, columns.filter((c) => c.type === "number"), (id) => setSpec({ columnId: id }))}
              {appearances ? (
                <p className="stat-note stat-group-note" data-testid="stats-group-none">
                  {t("Las apariciones son regiones dibujadas, no registros: no se pueden contar por grupo. Elige «Fotografías» para agrupar.")}
                </p>
              ) : (
                !!groupColumns.length && (
                  <div data-testid="stats-group" data-tour="stats-group">
                    {columnSelect(
                      t("Contar también por"),
                      group?.id ?? "",
                      groupColumns.map((c) => (c.id === detected ? { ...c, name: `${c.name} · ${t("Detectada")}` } : c)),
                      (id) => setGroup(id || null),
                      [{ value: "", label: t("Solo registros") }],
                    )}
                  </div>
                )
              )}
              {spec.kind !== "numeric" &&
                [
                  spec.kind === "crosstab" ? spec.rowColumnId : null,
                  spec.kind === "crosstab" ? spec.colColumnId : null,
                  spec.kind === "trend" ? spec.seriesColumnId : null,
                  "columnId" in spec ? spec.columnId : null,
                ].some((id) => id && columns.some((c) => c.id === id && isHeritageColumn(c))) && (
                  <div className="heritage-stat-options" data-testid="heritage-stat-options">
                    <span className="option-menu-label">{t("Patrimonio")}</span>
                    <div className="segmented" role="group" aria-label={t("Contar por")}>
                      {(["element", "type", "group"] as const).map((level) => (
                        <button
                          key={level}
                          type="button"
                          aria-pressed={(spec.heritageLevel ?? "element") === level}
                          className={(spec.heritageLevel ?? "element") === level ? "active" : ""}
                          onClick={() => setSpec({ heritageLevel: level, ...(level !== "element" ? { includeParts: false } : {}) })}
                        >
                          {t(level === "element" ? "Elemento" : level === "type" ? "Tipo" : "Grupo")}
                        </button>
                      ))}
                    </div>
                    {(spec.heritageLevel ?? "element") === "element" && (
                      <label className="check-label">
                        <input type="checkbox" checked={!!spec.includeParts} onChange={(e) => setSpec({ includeParts: e.target.checked })} />
                        {t("Incluir sus partes")}
                      </label>
                    )}
                  </div>
                )}
            </div>
          )}
        </div>
        {error && <p className="notice error">{t(error)}</p>}
        {!loading && calculation?.error && (
          <div className="notice error">
            {t(calculation.error)}{" "}
            <Button
              onClick={() => setResults((current) => {
                const next = new Map(current);
                next.delete(analysisKey);
                return next;
              })}
            >
              {t("Reintentar")}
            </Button>
          </div>
        )}
        {!spec ? (
          <Empty
            title={t("Elige un tipo de estadística")}
            description={t("Esta base no tiene propiedades para este cálculo.")}
          />
        ) : !result ? (
          loading && (
            <div className="stats-loading" role="status">
              <Spinner />
            </div>
          )
        ) : (
          <div className="stats-result stat-viz" aria-busy={loading}>
            <ActiveFilters detail={detail} search={search} records={result.records} />
            {result.groupingLost && (
              <p className="notice" data-testid="stats-group-lost">
                {t(
                  result.groupingLost === "deleted"
                    ? "La propiedad por la que agrupaba esta estadística ya no existe: se cuenta solo por registros. Elige otra en «Contar también por»."
                    : "La propiedad por la que agrupaba esta estadística ha cambiado de tipo y ya no puede agrupar: se cuenta solo por registros. Elige otra en «Contar también por».",
                )}
              </p>
            )}
            <ResultView result={result} spec={spec} name={name} unit={result.grouping ? unit : "records"} />
            {table && (
              <details className="stats-table">
                <summary>
                  {t("Tabla de datos")}
                  <Button
                    onClick={(e) => {
                      e.preventDefault();
                      copy();
                    }}
                  >
                    <ClipboardCopy size={14} />
                    {t(copied ? "Copiada" : "Copiar tabla")}
                  </Button>
                </summary>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        {table.head.map((h, i) => (
                          <th key={i}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((r, i) => (
                        <tr key={i}>
                          {r.map((v, j) => (
                            <td key={j}>{v}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </div>
        )}
      </section>
      {exporting && (
        <ChartExportDialog
          source={exporting}
          onClose={() => setExporting(null)}
          onDone={(message) => void perform(async () => {}, message)}
        />
      )}
      {confirmDelete && draft.id && (
        <Modal icon={Trash2} title={t("Eliminar estadística")} onClose={() => setConfirmDelete(false)}>
          <div className="modal-body">
            <h3>{draft.name}</h3>
            <p>{t("Se elimina la estadística guardada; los registros no cambian.")}</p>
          </div>
          <footer>
            <Button onClick={() => setConfirmDelete(false)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              onClick={() =>
                void perform(async () => {
                  await api.call("statisticDelete", { id: draft.id! });
                  forgetChartPrefs(draft.id!);
                  setConfirmDelete(false);
                  const list = await load();
                  setSaved(list);
                  if (list[0]) choose(list[0]);
                  else startNew();
                })
              }
            >
              <Trash2 size={14} />
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

function specColumn(spec: StatSpec) {
  return spec.kind === "crosstab" ? spec.rowColumnId : spec.kind === "trend" ? spec.yearColumnId : spec.columnId;
}

/** Residuals test records against independence, so a table by group has none. */
const shownMeasure = (spec: StatSpec, byGroup: boolean) => {
  const measure = spec.kind === "crosstab" ? (spec.measure ?? "count") : "count";
  return byGroup && measure === "residual" ? "count" : measure;
};

function Tiles({ items }: { items: [string, string][] }) {
  return (
    <dl className="stat-tiles">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ResultView({
  result,
  spec,
  name,
  unit,
}: {
  result: StatResult;
  spec: StatSpec;
  name: (id: string | null | undefined) => string;
  unit: Unit;
}) {
  const t = useT(),
    n = (v: number) => v.toLocaleString(uiLocale()),
    share = (v: number | null | undefined) => (v == null ? "—" : pct(v)),
    grouping = result.grouping,
    groupName = grouping?.property?.name ?? "",
    byGroup = !!grouping && unit === "groups",
    // Indicators every grouped result carries, after the records analysed.
    groupTiles: [string, string][] = grouping
      ? [
          [`${t("Grupos")} (${groupName})`, n(grouping.groups)],
          [t("Registros sin grupo"), n(grouping.ungrouped)],
        ]
      : [],
    ofGroups = (count: number, total: number) => t("{n} de {total} grupos").replace("{n}", n(count)).replace("{total}", n(total)),
    groupNotes = grouping && (
      <>
        {!!grouping.ungrouped && (
          <p className="stat-note">
            {t("Los registros sin grupo cuentan en las medidas por registro, pero no en las medidas por grupo.")}
          </p>
        )}
        {grouping.multi && (
          <p className="stat-note warning">
            {t("Algunos registros pertenecen a varios grupos: cada uno cuenta entero en todos los suyos.")}
          </p>
        )}
      </>
    );
  switch (result.kind) {
    case "frequency":
      return (
        <>
          <Tiles
            items={
              result.visual
                ? [
                    [t("Registros analizados"), n(result.records)],
                    ...groupTiles,
                    [t("Apariciones"), n(result.visual.total)],
                    [t("Sin revisar"), n(result.visual.unreviewed)],
                    [t("Revisadas, sin elementos"), n(result.visual.reviewedEmpty)],
                  ]
                : [
                    [t("Registros analizados"), n(result.records)],
                    ...groupTiles,
                    [t("Valores distintos"), n(result.distinct)],
                    [t("Sin valor"), `${n(result.empty)} (${pct(result.records ? result.empty / result.records : 0)})`],
                  ]
            }
          />
          {result.categories.length && grouping ? (
            <>
              <BarList
                legend={[t("% de registros"), t("Media por grupo")]}
                asideLabel={t("% de grupos que lo incluyen")}
                valueLabel={pct}
                items={result.categories.map((c) => ({
                  label: c.label,
                  value: c.share,
                  second: c.groupMean ?? 0,
                  aside: share(c.groupShare),
                  asideNote: t("{n} de {total}").replace("{n}", n(c.groupCount ?? 0)).replace("{total}", n(grouping.groups)),
                  note: [
                    `${n(c.count)} ${t("registros")} (${pct(c.share)})`,
                    `${t("Media por grupo")}: ${share(c.groupMean)}`,
                    `${ofGroups(c.groupCount ?? 0, grouping.groups)} (${share(c.groupShare)})`,
                    ...(result.visual ? [t("{n} apariciones").replace("{n}", n(result.visual.appearances[c.label] ?? 0))] : []),
                  ].join(" · "),
                }))}
              />
              {!!result.other && (
                <p className="stat-note">
                  {t("Los valores que no se muestran suman {n} recuentos más.").replace("{n}", n(result.other))}
                </p>
              )}
              <p className="stat-note" data-testid="stats-group-explained">
                {t("«% de grupos que lo incluyen» dice en cuántos grupos de «{name}» aparece el valor, aunque sea en un solo registro. «Media por grupo» dice qué parte de los registros ocupa, de media, en cada grupo: todos los grupos pesan igual, tengan muchos registros o pocos, y cuentan como 0 los que no lo tienen.").replace("{name}", groupName)}
              </p>
              {groupNotes}
            </>
          ) : result.categories.length ? (
            <BarList
              items={[
                ...result.categories.map((c) => ({
                  label: c.label,
                  value: c.count,
                  // Visual tags: the other measure beside each bar.
                  note: result.visual
                    ? result.visual.by === "appearances"
                      ? `${pct(c.share)} · ${t("en {n} fotos").replace("{n}", n(recordsOf(result, c.label)))}`
                      : `${pct(c.share)} · ${t("{n} apariciones").replace("{n}", n(result.visual.appearances[c.label] ?? 0))}`
                    : pct(c.share),
                })),
                ...(result.other ? [{ label: t("Otros"), value: result.other }] : []),
              ]}
            />
          ) : (
            <p className="muted">{t("Ningún registro tiene valor en esta propiedad.")}</p>
          )}
          {result.visual ? (
            <p className="stat-note">
              {t(
                result.visual.by === "appearances"
                  ? "Cada barra cuenta las regiones dibujadas con la etiqueta; los porcentajes son del total de apariciones."
                  : "Cada barra cuenta los registros que tienen la etiqueta; un registro con varias cuenta en todas, así que los porcentajes pueden sumar más de 100 %.",
              )}
            </p>
          ) : (
            result.multi && (
              <p className="stat-note">
                {t("Un registro puede tener varias etiquetas: los porcentajes son de registros y pueden sumar más de 100 %.")}
              </p>
            )
          )}
        </>
      );
    case "crosstab": {
      const measure = shownMeasure(spec, byGroup),
        weighted = result.weighted;
      const values =
        byGroup && weighted
          ? measure === "row"
            ? weighted.rowShares
            : weighted.groupCounts
          : measure === "residual"
          ? result.residuals
          : measure === "row"
            ? result.counts.map((r, i) => r.map((v) => (result.rowTotals[i] ? v / result.rowTotals[i] : 0)))
            : result.counts;
      const chi = result.chi;
      // A table much wider than tall reads better turned on its side.
      const flip = result.cols.length > result.rows.length && result.cols.length > 6,
        rowName = name(spec.kind === "crosstab" ? (flip ? spec.colColumnId : spec.rowColumnId) : null),
        colName = name(spec.kind === "crosstab" ? (flip ? spec.rowColumnId : spec.colColumnId) : null),
        at = <T,>(m: T[][], i: number, j: number) => (flip ? m[j][i] : m[i][j]),
        shownRows = flip ? result.cols : result.rows,
        shownCols = flip ? result.rows : result.cols;
      const strength = !chi
        ? null
        : chi.cramersV < 0.1
          ? "muy débil"
          : chi.cramersV < 0.2
            ? "débil"
            : chi.cramersV < 0.4
              ? "moderada"
              : "fuerte";
      return (
        <>
          <Tiles
            items={[
              [t("Registros analizados"), n(result.records)],
              ...groupTiles,
              ...(byGroup
                ? []
                : ([
                    [t("Chi cuadrado"), chi ? `χ² = ${chi.statistic.toLocaleString(uiLocale())} · ${t("gl")} = ${chi.df}` : "—"],
                    [t("Significación"), chi ? pValue(chi.p) : "—"],
                  ] as [string, string][])),
              [t("V de Cramér"), chi ? chi.cramersV.toLocaleString(uiLocale()) : "—"],
              ...(weighted
                ? ([[t("V de Cramér por grupo"), weighted.cramersV === null ? "—" : weighted.cramersV.toLocaleString(uiLocale())]] as [string, string][])
                : []),
            ]}
          />
          {chi && !byGroup && (
            <p className="stat-verdict">
              {chi.p < 0.05
                ? `${t("Hay asociación entre")} ${name(spec.kind === "crosstab" ? spec.rowColumnId : null)} ${t("y")} ${name(spec.kind === "crosstab" ? spec.colColumnId : null)} (${pValue(chi.p)}), ${t("de intensidad")} ${t(strength!)}.`
                : `${t("No hay evidencia de asociación entre las dos propiedades")} (${pValue(chi.p)}).`}
            </p>
          )}
          {!chi && <p className="stat-note">{t("Hacen falta al menos dos valores en cada propiedad para la prueba.")}</p>}
          <Heatmap
            rows={shownRows}
            cols={shownCols}
            values={shownRows.map((_, i) => shownCols.map((_, j) => at(values, i, j)))}
            scale={measure === "residual" ? "diverging" : "sequential"}
            corner={
              <span className="heatmap-corner">
                {rowName} ↓ · {colName} →
              </span>
            }
            display={(v) =>
              measure === "row"
                ? pct(v)
                : measure === "residual"
                  ? v.toLocaleString(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
                  : n(v)
            }
            tooltip={(i, j) => {
              const r = flip ? j : i,
                c = flip ? i : j;
              return (
                `${result.rows[r]} × ${result.cols[c]}: ${n(result.counts[r][c])} ${t("registros")}` +
                ` · ${pct(result.rowTotals[r] ? result.counts[r][c] / result.rowTotals[r] : 0)} ${t("de la fila")} ${result.rows[r]}` +
                (weighted ? ` · ${t("Por grupo")}: ${ofGroups(weighted.groupCounts[r][c], weighted.groups)}, ${pct(weighted.rowShares[r][c])} ${t("de la fila")}` : "") +
                ` · ${t("residuo")} ${result.residuals[r][c].toLocaleString(uiLocale(), { maximumFractionDigits: 2 })}`
              );
            }}
          />
          {measure === "residual" && (
            <p className="stat-note">
              {t("Azul: más registros de los esperados si no hubiera relación; rojo: menos. Más allá de ±1,96 la diferencia es significativa al 5 %.")}
            </p>
          )}
          {byGroup && (
            <p className="stat-note">
              {t(
                measure === "row"
                  ? "Cada registro pesa 1/n, donde n son los registros de su grupo con valor en las dos propiedades: así todos los grupos pesan igual. Los porcentajes son de cada fila."
                  : "Cada celda cuenta los grupos que tienen algún registro con esa combinación. Elige «% por fila» para ver los porcentajes con todos los grupos pesando igual.",
              )}{" "}
              {t("La tabla por grupo no tiene chi cuadrado ni valor p: no sería una prueba válida.")}
            </p>
          )}
          {grouping && chi && !byGroup && (
            <p className="stat-note warning">
              {t("El valor p supone que los registros son independientes, y los de un mismo grupo no lo son: tómalo como orientativo.")}
            </p>
          )}
          {groupNotes}
          {chi && !byGroup && chi.lowExpected > 0.2 && (
            <p className="stat-note warning">
              {`${pct(chi.lowExpected)} ${t("de las celdas esperan menos de 5 registros: la prueba es menos fiable. Reduce el número de valores o agrupa categorías.")}`}
            </p>
          )}
          {result.multi && !byGroup && (
            <p className="stat-note warning">
              {t("Alguna propiedad tiene varias etiquetas por registro: cada combinación cuenta una vez y las celdas no son independientes, así que el valor p es orientativo.")}
            </p>
          )}
        </>
      );
    }
    case "cooccurrence":
      return (
        <>
          <Tiles
            items={[
              [t("Registros con etiquetas"), n(result.records)],
              ...groupTiles,
              [t("Etiquetas mostradas"), n(result.labels.length)],
              [t("Pares distintos"), n(result.pairs.length)],
            ]}
          />
          {result.labels.length > 1 ? (
            <Heatmap
              rows={result.labels}
              cols={result.labels}
              values={result.matrix.map((r, i) => r.map((v, j) => (i === j ? 0 : v)))}
              scale="sequential"
              display={(v, i, j) => (i === j ? "—" : v ? n(v) : "")}
              tooltip={(i, j) =>
                i === j
                  ? `${result.labels[i]}: ${n(result.singles[i])} ${t("registros")}`
                  : `${result.labels[i]} + ${result.labels[j]}: ${n(result.matrix[i][j])} ${t("registros")}${grouping && result.groupMatrix ? ` · ${ofGroups(result.groupMatrix[i][j], grouping.groups)}` : ""}`
              }
            />
          ) : (
            <p className="muted">{t("Hacen falta al menos dos etiquetas.")}</p>
          )}
          {!!result.pairs.length && (
            <>
              <h4 className="stat-subtitle">{t("Pares más frecuentes")}</h4>
              <BarList
                asideLabel={grouping ? t("Grupos con el par") : undefined}
                items={result.pairs.slice(0, 15).map((p) => ({
                  label: `${p.a} + ${p.b}`,
                  value: p.count,
                  ...(grouping
                    ? { aside: n(p.groups ?? 0), asideNote: pct(grouping.groups ? (p.groups ?? 0) / grouping.groups : 0) }
                    : {}),
                  note: `Jaccard ${p.jaccard.toLocaleString(uiLocale())} · lift ${p.lift.toLocaleString(uiLocale())}`,
                }))}
              />
              <p className="stat-note">
                {t("Lift mayor que 1: aparecen juntas más de lo que cabría esperar por azar. Jaccard: parte de los registros con alguna de las dos que tienen ambas.")}
              </p>
              {grouping && (
                <p className="stat-note">
                  {t("Un par cuenta en un grupo cuando las dos etiquetas están juntas en un mismo registro de ese grupo.")}
                </p>
              )}
              {groupNotes}
            </>
          )}
        </>
      );
    case "trend": {
      const labels = result.buckets.map((b) => (result.bucket === "decade" ? `${b}s` : String(b)));
      const chart = spec.kind === "trend" ? (spec.chart ?? "line") : "line";
      const groupTotals = result.groupTotals,
        totals = byGroup && groupTotals ? groupTotals : result.totals,
        unitName = t(byGroup ? "Grupos" : "Registros"),
        totalNotes = grouping && groupTotals
          ? result.totals.map((v, i) => `${n(v)} ${t("registros")} · ${n(groupTotals[i])} ${t("grupos")}`)
          : undefined;
      // With groups, a series is a share of each period in both units, so the
      // two can be compared; the counts stay in the tooltip and the table.
      const series = grouping
        ? result.series.map((s) => ({
            label: s.label,
            values: (byGroup ? s.groupMeans : s.shares) ?? [],
            notes: s.values.map((v, i) => [
              `${share(s.shares?.[i])} (${n(v)})`,
              share(s.groupMeans?.[i]),
              t("{n} de {total}").replace("{n}", n(s.groupCounts?.[i] ?? 0)).replace("{total}", n(groupTotals?.[i] ?? 0)),
            ]),
          }))
        : result.series;
      const noteHeads = grouping && (result.series.length ? [t("% de registros"), t("Media por grupo"), t("Grupos")] : [t("Registros"), t("Grupos")]);
      const peak = totals.length ? totals.indexOf(Math.max(...totals)) : -1;
      return (
        <>
          <Tiles
            items={[
              [t("Registros fechados"), n(result.records - result.undated)],
              ...groupTiles,
              [t("Sin fecha"), n(result.undated)],
              [t("Periodo"), labels.length ? `${labels[0]} – ${labels[labels.length - 1]}` : "—"],
              [t("Máximo"), peak >= 0 ? `${labels[peak]} (${n(totals[peak])}${grouping ? ` ${t(byGroup ? "grupos" : "registros")}` : ""})` : "—"],
            ]}
          />
          {!labels.length ? (
            <p className="muted">{t("Ningún registro tiene fecha en esta propiedad.")}</p>
          ) : result.series.length ? (
            <LineChart labels={labels} series={series} label={t("Evolución")} percent={!!grouping} noteHeads={noteHeads} />
          ) : chart === "column" ? (
            <ColumnChart items={labels.map((l, i) => ({ label: l, value: totals[i], note: totalNotes?.[i] }))} label={t("Evolución")} />
          ) : (
            <LineChart labels={labels} series={[{ label: unitName, values: totals, notes: groupTotals && result.totals.map((v, i) => [n(v), n(groupTotals[i])]) }]} label={t("Evolución")} noteHeads={noteHeads} />
          )}
          {grouping && !!labels.length && (
            <p className="stat-note">
              {t(
                !result.series.length
                  ? "Un grupo con registros de varios periodos cuenta en cada uno de ellos."
                  : byGroup
                    ? "Media por grupo: qué parte de los registros de cada periodo tiene el valor, de media entre los grupos presentes en él. Un periodo sin grupos deja un hueco."
                    : "Porcentaje de los registros de cada periodo que tienen el valor. Un periodo sin registros deja un hueco.",
              )}
            </p>
          )}
          {groupNotes}
        </>
      );
    }
    case "numeric":
      return (
        <>
          <Tiles
            items={[
              [t("Con valor"), `${n(result.n)} / ${n(result.records)}`],
              ...groupTiles,
              [t("Media"), result.mean !== null ? formatNumber(result.mean) : "—"],
              [t("Mediana"), result.median !== null ? formatNumber(result.median) : "—"],
              ...(result.byGroup
                ? ([
                    [t("Grupos con valor"), n(result.byGroup.groups)],
                    [t("Media de los grupos"), result.byGroup.mean !== null ? formatNumber(result.byGroup.mean) : "—"],
                    [t("Mediana de los grupos"), result.byGroup.median !== null ? formatNumber(result.byGroup.median) : "—"],
                  ] as [string, string][])
                : []),
              [t("Desviación típica"), result.sd !== null ? formatNumber(result.sd) : "—"],
              [t("Mínimo – máximo"), result.min !== null ? `${formatNumber(result.min)} – ${formatNumber(result.max!)}` : "—"],
            ]}
          />
          {result.histogram.length ? (
            <ColumnChart
              items={result.histogram.map((h) => ({
                label: `${formatNumber(h.from)}–${formatNumber(h.to)}`,
                value: h.count,
              }))}
              label={t("Distribución")}
            />
          ) : (
            <p className="muted">{t("Ningún registro tiene valor en esta propiedad.")}</p>
          )}
          {grouping && (
            <p className="stat-note">
              {t("«Media de los grupos» y «Mediana de los grupos» se calculan sobre la media de cada grupo, así que todos pesan igual. El gráfico cuenta registros.")}
            </p>
          )}
          {groupNotes}
        </>
      );
  }
}

/** How many records hold a tag, whatever a visual frequency counts. */
function recordsOf(result: Extract<StatResult, { kind: "frequency" }>, label: string): number {
  return result.visual?.records?.[label] ?? (result.visual?.by === "records" ? (result.categories.find((c) => c.label === label)?.count ?? 0) : 0);
}

/** The figures behind a result, for the table view and the clipboard. */
function resultTable(result: StatResult, t: (s: string) => string): { head: string[]; rows: string[][] } {
  const grouping = result.grouping,
    groupsHead = `${t("Grupos")}${grouping?.property ? ` (${grouping.property.name})` : ""}`,
    share = (v: number | null | undefined) => (v == null ? "" : pct(v)),
    // Both units side by side, in the same order as the chart.
    valueHead = grouping ? [groupsHead, t("% de grupos que lo incluyen"), t("Media por grupo")] : [],
    valueCells = (c: { groupCount?: number; groupShare?: number; groupMean?: number }) =>
      grouping ? [String(c.groupCount ?? 0), share(c.groupShare), share(c.groupMean)] : [];
  switch (result.kind) {
    case "frequency":
      if (result.visual) {
        const visual = result.visual;
        return {
          head: [t("Etiqueta"), t("Fotografías"), t("Apariciones"), t("Porcentaje"), ...valueHead],
          rows: [
            ...result.categories.map((c) => [c.label, String(recordsOf(result, c.label)), String(visual.appearances[c.label] ?? 0), pct(c.share), ...valueCells(c)]),
            [t("Sin revisar"), String(visual.unreviewed), "", "", ...valueHead.map(() => "")],
            [t("Revisadas, sin elementos"), String(visual.reviewedEmpty), "", "", ...valueHead.map(() => "")],
          ],
        };
      }
      return {
        head: [t("Valor"), t("Registros"), t("Porcentaje"), ...valueHead],
        rows: result.categories.map((c) => [c.label, String(c.count), pct(c.share), ...valueCells(c)]),
      };
    case "crosstab": {
      const weighted = result.weighted;
      return {
        head: [
          "",
          ...result.cols,
          t("Total"),
          ...(weighted
            ? [
                ...result.cols.map((c) => `${c} · ${t("Grupos")}`),
                ...result.cols.map((c) => `${c} · ${t("peso por grupo")}`),
                ...result.cols.map((c) => `${c} · ${t("% de la fila por grupo")}`),
              ]
            : []),
        ],
        rows: [
          ...result.rows.map((r, i) => [
            r,
            ...result.counts[i].map(String),
            String(result.rowTotals[i]),
            ...(weighted ? [...weighted.groupCounts[i].map(String), ...weighted.counts[i].map(String), ...weighted.rowShares[i].map(share)] : []),
          ]),
          [
            t("Total"),
            ...result.colTotals.map(String),
            String(result.total),
            ...(weighted ? [...result.cols.map(() => ""), ...weighted.colTotals.map(String), ...result.cols.map(() => "")] : []),
          ],
        ],
      };
    }
    case "cooccurrence":
      return {
        head: [t("Etiqueta A"), t("Etiqueta B"), t("Registros"), "Jaccard", "Lift", ...(grouping ? [groupsHead] : [])],
        rows: result.pairs.map((p) => [p.a, p.b, String(p.count), String(p.jaccard), String(p.lift), ...(grouping ? [String(p.groups ?? 0)] : [])]),
      };
    case "trend":
      return {
        head: [
          t("Periodo"),
          t("Total"),
          ...result.series.map((s) => s.label),
          ...(grouping
            ? [
                groupsHead,
                ...result.series.flatMap((s) => [
                  `${s.label} · ${t("% de registros")}`,
                  `${s.label} · ${t("Grupos")}`,
                  `${s.label} · ${t("% de grupos que lo incluyen")}`,
                  `${s.label} · ${t("Media por grupo")}`,
                ]),
              ]
            : []),
        ],
        rows: result.buckets.map((b, i) => [
          result.bucket === "decade" ? `${b}s` : String(b),
          String(result.totals[i]),
          ...result.series.map((s) => String(s.values[i])),
          ...(grouping
            ? [
                String(result.groupTotals?.[i] ?? 0),
                ...result.series.flatMap((s) => [share(s.shares?.[i]), String(s.groupCounts?.[i] ?? 0), share(s.groupShares?.[i]), share(s.groupMeans?.[i])]),
              ]
            : []),
        ]),
      };
    case "numeric":
      return {
        head: [t("Desde"), t("Hasta"), t("Registros")],
        rows: [
          ...result.histogram.map((h) => [String(h.from), String(h.to), String(h.count)]),
          ...(result.byGroup
            ? [
                [t("Grupos con valor"), "", String(result.byGroup.groups)],
                [t("Media de los grupos"), "", String(result.byGroup.mean ?? "")],
                [t("Mediana de los grupos"), "", String(result.byGroup.median ?? "")],
              ]
            : []),
        ],
      };
  }
}
