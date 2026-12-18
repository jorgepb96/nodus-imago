// What a model connected through MCP can do in Imago. Every tool goes through
// the same service commands as the window (and the same validation), so its
// changes keep Imago's rules and its history: Deshacer reverts them too.
// Write tools are offered only when the user has granted write access, and
// each one checks that access again when it runs. Administrator tools (Imago's
// own machinery: property types, the queue, indexing, providers and models)
// are always listed, so a model knows they exist, and refuse to run until the
// user turns on administrator mode.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { validateCommand } from "../../shared/validation";
import {
  COLUMN_TYPES,
  columnTypeHasOptions,
  isAiColumn,
  DATABASE_KINDS,
  ROLLUP_FUNCTIONS,
  type DatabaseColumn,
  type DatabaseDetail,
  type DatabaseKind,
  type DatabaseSummary,
} from "../../shared/databases";
import { filterOperators, pruneViewCriteria } from "../../shared/viewCriteria";
import { combineCriteria, DATABASE_VIEWS, type DatabaseViewId, type SavedView, type SavedViewCriteria } from "../../shared/savedViews";
import { importedOptionColor } from "../../shared/databaseCsv";
import type { ImagePlan, Job, Page, PropertyFilter, PropertyFilterGroup, RecordRow, SearchInput, ViewSort } from "../../shared/imago";
import { asLanguage, LANGUAGE_NAMES } from "../../shared/language";
import { jobTitle } from "../../shared/jobTitles";
import {
  MCP_READ_ONLY_TYPES,
  mcpCellValue,
  mcpEncodeValue,
  mcpFilterLabel,
  mcpFilterValue,
  mcpMissingOptions,
  optionKey,
  mcpAccessAllows,
  type McpAccess,
} from "../../shared/mcp";
import { GROUP_TYPES, type StatResult, type StatSpec } from "../../shared/statistics";
import { PROVIDERS, type ApiProvider, type ModelChoice } from "../../shared/aiConfig";
import { agreementColumn, defaultAgreementConfig, type AgreementResult } from "../../shared/agreement";

import { clip, databaseRef, DESTRUCTIVE, failure, json, propertyRef, READ, savedItem, ToolError, WRITE, type ImagoMcpContext, type ToolKit } from "./kit";
import { registerDocumentTools } from "./documents";
import { registerImageTools } from "./images";
import { registerTransferTools } from "./transfer";
import { registerResearchTools } from "./research";
import { registerHeritageTools } from "./heritage";
import { registerVisualTagTools } from "./visualTags";
import { registerStudioTools } from "./studio";

export type { ImagoMcpContext } from "./kit";

/** What a model is told when it calls a tool its access does not cover. */
export const MCP_ADMIN_REFUSAL =
  "Esta herramienta es del modo administrador y el usuario no lo ha activado. Explica al usuario qué harías y que necesita activar «Administrador» en Imago → Ajustes → Servidor MCP (Imago le pedirá un código que muestra en pantalla). No pidas el código: solo se escribe en Imago.";
const WRITE_REFUSAL =
  "Imago no permite escribir a este cliente: el usuario solo ha concedido lectura en Ajustes → Servidor MCP.";

/** The administrator tools, as imago_get_overview lists them. */
const ADMIN_TOOLS = [
  { name: "imago_convert_property", does: "change a property's type" },
  { name: "imago_run_ai_properties", does: "queue AI analyses of records" },
  { name: "imago_manage_jobs", does: "pause, resume, cancel or clear tasks" },
  { name: "imago_queue_indexing", does: "queue indexing of images, texts and documents" },
  { name: "imago_queue_visual_tags", does: "queue AI suggestions of visual tags" },
  { name: "imago_queue_upscale", does: "queue AI upscaling of images" },
  { name: "imago_queue_heritage_search", does: "queue the identification of heritage elements" },
  { name: "imago_prepare_variants", does: "queue the analysis of versions of the same photograph" },
  { name: "imago_restore_image", does: "restore or colourise an image with AI" },
  { name: "imago_list_image_models", does: "list the models that restore, colourise or upscale" },
  { name: "imago_save_automation", does: "create or change an automation" },
  { name: "imago_run_automation", does: "run an automation over its database" },
  { name: "imago_delete_automation", does: "delete an automation" },
  { name: "imago_list_ai_providers", does: "list AI providers, keys saved and local models" },
  { name: "imago_list_provider_models", does: "load a provider's models" },
  { name: "imago_list_favorite_models", does: "see the models the user starred" },
  { name: "imago_choose_model", does: "choose the models Imago uses" },
];

const FILTER_OPS = [
  "contains", "not_contains", "starts_with", "ends_with", "equals", "not_equals", "gt", "gte", "lt", "lte",
  "between", "any", "all", "none", "empty", "not_empty", "checked", "unchecked", "relative_date",
  "has_coordinates", "no_coordinates",
] as const;
const SUMMARY_FNS = [
  "count", "count_values", "count_empty", "count_unique", "percent_empty", "percent_not_empty", "sum", "average",
  "median", "min", "max", "range", "earliest_date", "latest_date", "date_range", "checked", "unchecked",
  "percent_checked", "percent_unchecked", "show_unique",
] as const;
const COLUMN_TYPE_IDS = COLUMN_TYPES.map((t) => t.id) as [string, ...string[]];

const filtersSchema = z
  .array(
    z.object({
      property: propertyRef,
      op: z.enum(FILTER_OPS),
      value: z
        .union([z.string().max(10000), z.array(z.string().max(10000)).max(1000)])
        .optional()
        .describe("Option labels for select/status/multi_select, names for people, years for historical dates, ISO dates for dates; two values for «between»."),
    }),
  )
  .max(50)
  .optional()
  .describe("Conditions on properties. imago_get_database lists the operators each property accepts.");
const textSearchSchema = z
  .object({
    text: z.string().min(1).max(2000),
    mode: z.enum(["literal", "semantic", "hybrid"]).optional().describe("literal: exact words; semantic: meaning (embeddings, also over images); hybrid: both. Default literal."),
    match: z.enum(["words", "phrase", "partial"]).optional().describe("Literal matching: all words (default), the exact phrase, or partial words."),
    semanticSources: z.enum(["both", "images", "text"]).optional().describe("What a semantic query is compared with."),
  })
  .optional();

const sortsSchema = z
  .array(
    z.object({
      property: propertyRef,
      direction: z.enum(["asc", "desc"]),
      empty: z.enum(["first", "last"]).optional().describe("Where records without a value go (default last)."),
      by: z
        .enum(["label", "position", "count"])
        .optional()
        .describe("Selections only: by the option's name (natural order, default for select/multi-select), by the order of the options (default for status) or, for multi-select, by how many are set."),
    }),
  )
  .max(8);
const viewRef = z.string().min(1).max(300).describe("Saved view id or exact name (imago_list_saved lists them).");
const VIEW_KINDS_HELP =
  "How the view shows its records: table, gallery, map, tree (needs a hierarchy property), timeline, stats, variants, network or visualmap.";

/** What each measure of a grouped statistic means, so a model does not mix them up. */
const GROUP_MEASURES: Record<StatResult["kind"], Record<string, string>> = {
  frequency: {
    share: "Records with the value / records analysed.",
    groupCount: "Groups with at least one record that has the value.",
    groupShare: "groupCount / groups analysed: how widespread the value is. It says nothing about how much of each group it takes up.",
    groupMean: "Within each group, records with the value / all its analysed records; then the plain mean over ALL groups, 0 where the value is absent: how prominent it is when every group weighs the same.",
  },
  crosstab: {
    counts: "Records in each cell.",
    "weighted.counts": "The same table with each record weighing 1/n, n being its group's records with a value in both properties, so every group weighs the same.",
    "weighted.rowShares": "Row proportions of the weighted table, over the columns shown.",
    "weighted.groupCounts": "Groups with at least one record in each cell.",
    "weighted.cramersV": "Cramér's V of the weighted table. It has no p or chi-square: they would not be valid.",
    "chi.p": "Assumes independent records. Records of one group are not independent, so p is likely too small: do not present it as a firm test.",
  },
  trend: {
    totals: "Records in each period.",
    groupTotals: "Groups with some record in each period (a group can be in several).",
    "series.values": "Records of the period with the value.",
    "series.shares": "values / records of that period; null when it has none.",
    "series.groupShares": "Groups of the period with at least one such record / groups present in the period.",
    "series.groupMeans": "The value's proportion among each group's records of the period, averaged over the groups present in it.",
  },
  cooccurrence: {
    "pairs.count": "Records with both labels.",
    "pairs.groups": "Groups with at least one record that has both labels itself.",
  },
  numeric: {
    mean: "Over records with a value.",
    "byGroup.groups": "Groups with some value.",
    "byGroup.mean": "Mean of the groups' own means: every group weighs the same.",
    "byGroup.median": "Median of the groups' own means.",
  },
};
function groupingNotes(result: StatResult) {
  if (result.groupingLost)
    return {
      warning:
        result.groupingLost === "deleted"
          ? "The property this statistic was grouped by has been deleted: only records were counted. Pass groupProperty to group by another one."
          : "The property this statistic was grouped by changed to a type that cannot group: only records were counted. Pass groupProperty to group by another one.",
    };
  if (!result.grouping) return {};
  const { ungrouped, multi } = result.grouping,
    notes = [
      ...(ungrouped ? [`${ungrouped} records have no group: they count in the measures by record and not in those by group.`] : []),
      ...(multi ? ["Some records belong to several groups and count in full in each one."] : []),
    ];
  return { measures: GROUP_MEASURES[result.kind], ...(notes.length ? { notes } : {}) };
}

export function registerImagoTools(server: McpServer, ctx: ImagoMcpContext, options: { access: McpAccess }) {
  const run = (command: string, input?: unknown): Promise<any> =>
    command.startsWith("_") ? ctx.call(command, input) : ctx.call(command, validateCommand(command, input));

  /** One tool: errors become a readable refusal, writes check access and refresh the window. */
  const handler =
    <A,>(name: string, kind: McpAccess, fn: (args: A) => Promise<unknown>, raw = false) =>
    async (args: A) => {
      const write = kind !== "read",
        admin = kind === "admin";
      const entry = { tool: name, write, ...(admin ? { admin } : {}) };
      let allowed = false;
      try {
        if (!mcpAccessAllows(ctx.access(), kind)) throw new ToolError(admin ? MCP_ADMIN_REFUSAL : WRITE_REFUSAL);
        allowed = true;
        const result = await fn(args);
        ctx.activity?.({ at: new Date().toISOString(), ...entry, ok: true });
        return raw ? (result as ReturnType<typeof json>) : json(result);
      } catch (error) {
        ctx.activity?.({
          at: new Date().toISOString(),
          ...entry,
          ok: false,
          error: String((error as Error)?.message ?? error).slice(0, 300),
        });
        return failure(error);
      } finally {
        if (write && allowed) ctx.changed();
      }
    };

  // ── Lookups ────────────────────────────────────────────────────────────────
  const listDatabases = (): Promise<DatabaseSummary[]> => run("listDatabases");
  const detailCache = new Map<string, Promise<DatabaseDetail>>();
  const detailOf = (id: string, fresh = false): Promise<DatabaseDetail> => {
    if (fresh || !detailCache.has(id)) detailCache.set(id, run("detail", { id }));
    return detailCache.get(id)!;
  };
  async function resolveDatabase(ref: string): Promise<DatabaseDetail> {
    const list = await listDatabases(),
      text = ref.trim();
    const exact = list.find((d) => d.id === text) ?? list.find((d) => d.shortId.toLowerCase() === text.toLowerCase());
    const named = exact ? [exact] : list.filter((d) => optionKey(d.name) === optionKey(text));
    if (named.length > 1)
      throw new ToolError(`Hay varias bases de datos llamadas «${ref}»; usa su id: ${named.map((d) => d.id).join(", ")}.`);
    if (!named.length)
      throw new ToolError(
        `No existe la base de datos «${ref}». Disponibles: ${list.slice(0, 40).map((d) => `«${d.name}» (${d.id})`).join(", ") || "ninguna"}.`,
      );
    return detailOf(named[0].id, true);
  }
  function resolveProperty(detail: DatabaseDetail, ref: string): DatabaseColumn {
    const text = ref.trim();
    const byId = detail.columns.find((c) => c.id === text);
    if (byId) return byId;
    const named = detail.columns.filter((c) => optionKey(c.name) === optionKey(text));
    if (named.length > 1)
      throw new ToolError(`«${detail.database.name}» tiene varias propiedades llamadas «${ref}»; usa su id: ${named.map((c) => c.id).join(", ")}.`);
    if (!named.length)
      throw new ToolError(
        `«${detail.database.name}» no tiene la propiedad «${ref}». Propiedades: ${detail.columns.map((c) => `«${c.name}»`).join(", ")}.`,
      );
    return named[0];
  }
  async function getRecord(id: string): Promise<RecordRow> {
    const row: RecordRow | null = await run("getRow", { id }).catch(() => null);
    if (!row) throw new ToolError(`No existe el registro «${id}».`);
    return row;
  }

  /** Property names as keys; a repeated name gets its position so nothing is lost. */
  function keysOf(columns: DatabaseColumn[]) {
    const seen = new Map<string, number>();
    return columns.map((c) => {
      const n = (seen.get(c.name) ?? 0) + 1;
      seen.set(c.name, n);
      return n === 1 ? c.name : `${c.name} (${n})`;
    });
  }
  function describeColumn(c: DatabaseColumn, databases: DatabaseSummary[]) {
    const { width: _width, fitContent: _fit, ...config } = c.config ?? {};
    const target = c.config.relationTargetDatabaseId
      ? databases.find((d) => d.id === c.config.relationTargetDatabaseId)
      : undefined;
    return {
      id: c.id,
      name: c.name,
      type: c.type,
      writable: !MCP_READ_ONLY_TYPES.has(c.type),
      ...(columnTypeHasOptions(c.type) ? { options: c.options.map((o) => ({ id: o.id, label: o.label, color: o.color })) } : {}),
      ...(target ? { relationTarget: { id: target.id, name: target.name } } : {}),
      ...(Object.keys(config).length ? { config } : {}),
      filterOperators: filterOperators(c),
    };
  }
  function recordOut(
    row: RecordRow,
    columns: DatabaseColumn[],
    { only, images = true }: { only?: Set<string>; images?: boolean } = {},
  ) {
    const keys = keysOf(columns),
      values: Record<string, unknown> = {};
    columns.forEach((column, i) => {
      if (only && !only.has(column.id)) return;
      values[keys[i]] = clip(mcpCellValue(column, row));
    });
    return {
      id: row.id,
      title: row.title,
      databaseId: row.databaseId,
      databaseName: row.databaseName,
      ...(row.score != null ? { score: Math.round(row.score * 1000) / 1000 } : {}),
      ...(row.snippet ? { snippet: row.snippet } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      values,
      ...(images
        ? {
            images: row.images.map((a) => ({
              imageId: a.id,
              fileName: a.fileName,
              width: a.width,
              height: a.height,
              ...(a.description ? { description: clip(a.description) } : {}),
            })),
          }
        : { imageCount: row.images.length }),
    };
  }
  /** A view's conditions with property names and option labels turned into ids. */
  function compileFilters(detail: DatabaseDetail, filters: z.infer<typeof filtersSchema>) {
    return (filters ?? []).map((f, i) => {
      const column = resolveProperty(detail, f.property);
      return {
        id: `mcp-${i}`,
        columnId: column.id,
        op: f.op,
        value: f.value == null ? "" : mcpFilterValue(column, f.value),
      };
    });
  }
  function compileSorts(detail: DatabaseDetail, sorts: z.infer<typeof sortsSchema> | undefined): ViewSort[] {
    return (sorts ?? []).map((s) => ({
      columnId: resolveProperty(detail, s.property).id,
      direction: s.direction,
      ...(s.empty ? { empty: s.empty } : {}),
      ...(s.by ? { by: s.by } : {}),
    }));
  }
  /** A saved view of the database, by id or exact name. */
  async function resolveView(detail: DatabaseDetail, ref: string): Promise<SavedView> {
    const views: SavedView[] = await run("savedViewsList", { databaseId: detail.database.id });
    const text = ref.trim();
    const found = views.find((v) => v.id === text) ?? views.find((v) => optionKey(v.name) === optionKey(text));
    if (!found)
      throw new ToolError(
        `«${detail.database.name}» no tiene la vista «${text}».${views.length ? ` Vistas: ${views.map((v) => `«${v.name}»`).join(", ")}.` : " No tiene vistas guardadas."}`,
      );
    return found;
  }
  /** A saved view's criteria without the properties deleted since it was saved. */
  function liveCriteria(detail: DatabaseDetail, criteria: SavedViewCriteria): SavedViewCriteria {
    const pruned = pruneViewCriteria(
      { filters: criteria.filters, groups: criteria.filterGroups, logic: criteria.filterLogic, sorts: criteria.sorts },
      new Set(detail.columns.map((c) => c.id)),
    );
    return { filters: pruned.filters, filterLogic: pruned.logic, filterGroups: pruned.groups, sorts: pruned.sorts };
  }
  /** A saved view as a model reads it: property names and option labels instead of ids. */
  function viewOut(detail: DatabaseDetail, view: SavedView) {
    const name = (id: string) => detail.columns.find((c) => c.id === id)?.name ?? id;
    const filter = (f: PropertyFilter) => {
      const column = detail.columns.find((c) => c.id === f.columnId);
      const value = column && f.value !== "" ? mcpFilterLabel(column, f.value) : f.value;
      return {
        property: name(f.columnId),
        ...(f.columnIds && f.columnIds.length > 1 ? { properties: f.columnIds.map(name) } : {}),
        op: f.op,
        ...(value === "" || (Array.isArray(value) && !value.length) ? {} : { value }),
        ...(f.disabled ? { disabled: true } : {}),
      };
    };
    const group = (g: PropertyFilterGroup): unknown => ({
      logic: g.logic,
      filters: g.filters.map(filter),
      ...(g.groups?.length ? { groups: g.groups.map(group) } : {}),
    });
    const c = view.criteria;
    return {
      id: view.id,
      name: view.name,
      kind: view.view,
      filters: c.filters.map(filter),
      filterLogic: c.filterLogic,
      ...(c.filterGroups.length ? { filterGroups: c.filterGroups.map(group) } : {}),
      sorts: c.sorts.map((s) => ({ property: name(s.columnId), direction: s.direction, ...(s.empty ? { empty: s.empty } : {}), ...(s.by ? { by: s.by } : {}) })),
      updatedAt: view.updatedAt,
    };
  }
  function searchInput(
    detail: DatabaseDetail,
    args: { filters?: z.infer<typeof filtersSchema>; filterLogic?: "and" | "or"; search?: z.infer<typeof textSearchSchema> },
  ): SearchInput {
    return {
      databaseIds: [detail.database.id],
      filters: compileFilters(detail, args.filters),
      filterLogic: args.filterLogic ?? "and",
      ...(args.search
        ? {
            query: args.search.text,
            mode: args.search.mode ?? "literal",
            match: args.search.match,
            semanticSources: args.search.semanticSources,
          }
        : {}),
    };
  }
  /**
   * The search of a call that can name a saved view: the view's records,
   * narrowed by the filters given with it, and its sort.
   */
  async function viewSearch(
    detail: DatabaseDetail,
    args: { view?: string } & Parameters<typeof searchInput>[1],
  ): Promise<{ saved: SavedView | null; input: SearchInput; sorts: ViewSort[] }> {
    const own = searchInput(detail, args);
    if (!args.view) return { saved: null, input: own, sorts: [] };
    const saved = await resolveView(detail, args.view);
    const criteria = liveCriteria(detail, saved.criteria);
    const both = combineCriteria(criteria, { filters: own.filters ?? [], filterLogic: own.filterLogic ?? "and", filterGroups: [] });
    return {
      saved,
      input: { ...own, filters: both.filters, filterLogic: both.filterLogic, filterGroups: both.filterGroups },
      sorts: criteria.sorts,
    };
  }
  /** The property a statistic is grouped by, checked. */
  function groupColumn(detail: DatabaseDetail, ref?: string): string | undefined {
    if (!ref) return undefined;
    const column = resolveProperty(detail, ref);
    if (!GROUP_TYPES.includes(column.type))
      throw new ToolError(`«${column.name}» (${column.type}) no puede agrupar registros. Usa una propiedad de tipo ${GROUP_TYPES.join(", ")}.`);
    return column.id;
  }
  /** The statistic a call describes, with property names turned into ids. */
  function statisticSpec(detail: DatabaseDetail, args: any): StatSpec {
    const heritage = { heritageLevel: args.heritageLevel, includeParts: args.includeParts };
    const id = (ref: string | undefined, what: string) => {
      if (!ref) throw new ToolError(`Falta «${what}» para la estadística «${args.kind}».`);
      return resolveProperty(detail, ref).id;
    };
    const spec =
      args.kind === "frequency"
        ? { kind: "frequency", columnId: id(args.property, "property"), limit: args.limit, count: args.count, ...heritage }
        : args.kind === "cooccurrence"
        ? { kind: "cooccurrence", columnId: id(args.property, "property"), limit: args.limit, ...heritage }
        : args.kind === "crosstab"
          ? { kind: "crosstab", rowColumnId: id(args.rowProperty, "rowProperty"), colColumnId: id(args.columnProperty, "columnProperty"), measure: args.measure, limit: args.limit, ...heritage }
          : args.kind === "trend"
            ? {
                kind: "trend",
                yearColumnId: id(args.yearProperty, "yearProperty"),
                seriesColumnId: args.seriesProperty ? id(args.seriesProperty, "seriesProperty") : null,
                bucket: args.bucket,
                limit: args.limit,
                ...heritage,
              }
            : { kind: "numeric", columnId: id(args.property, "property"), bins: args.bins };
    for (const key of Object.keys(spec)) if ((spec as Record<string, unknown>)[key] === undefined) delete (spec as Record<string, unknown>)[key];
    const groupColumnId = groupColumn(detail, args.groupProperty);
    return { ...(spec as StatSpec), ...(groupColumnId ? { groupColumnId } : {}) };
  }
  /** An agreement analysis over the raters a call names. */
  async function runAgreement(detail: DatabaseDetail, args: any): Promise<AgreementResult> {
    if (!args.raters?.length) throw new ToolError("Indica los codificadores en «raters» o un experimento guardado en «saved».");
    const config = defaultAgreementConfig();
    const property = (ref: string) => {
      const column = resolveProperty(detail, ref);
      if (!agreementColumn(column))
        throw new ToolError(`«${column.name}» no sirve para la concordancia: usa propiedades de selección, estado, selección múltiple, texto o IA.`);
      return column;
    };
    config.raters = args.raters.map((r: { property: string; label?: string; model?: string }) => {
      const column = property(r.property);
      return { columnId: column.id, label: r.label ?? column.name, model: r.model ?? "", prompt: "" };
    });
    if (args.reference) config.referenceId = property(args.reference).id;
    for (const key of ["mode", "delimiter", "ignoreCase", "placeholdersMissing", "emptySetValid", "imagesOnly", "cohort", "weight", "categoryOrder"] as const)
      if (args[key] !== undefined) (config as Record<string, unknown>)[key] = args[key];
    config.aliases = (args.aliases ?? []).map((a: { property: string; from: string; to: string }) => ({
      columnId: resolveProperty(detail, a.property).id,
      from: a.from,
      to: a.to,
    }));
    const search = searchInput(detail, args);
    return run("agreementRun", { databaseId: detail.database.id, config, filters: search.filters, filterLogic: search.filterLogic });
  }
  function coverage(page: Page, mode: string | undefined) {
    if (!mode || mode === "literal") return {};
    const warning =
      !page.indexed && !page.textIndexed
        ? "Nothing is indexed for the current embedding model: an empty or poor semantic result does NOT mean the collection lacks the topic. Suggest indexing in Imago, or use a literal search."
        : undefined;
    return { indexedImages: page.indexed ?? 0, indexedRecords: page.textIndexed ?? 0, ...(warning ? { warning } : {}) };
  }
  /** Records as ids → plain values, across databases. */
  async function rowsOut(rows: RecordRow[], images = true) {
    const out = [];
    for (const row of rows) out.push(recordOut(row, (await detailOf(row.databaseId)).columns, { images }));
    return out;
  }
  type Cell = { rowId: string; columnId: string; value: string | null };
  /**
   * Values by property name as the cells Imago stores, for several records of
   * one database. Every name is checked and every value encoded before
   * anything is written; option labels that do not exist yet are added first
   * (or refused when createOptions is false).
   */
  async function encodeValues(databaseId: string, list: Record<string, unknown>[], createOptions: boolean) {
    let detail = await detailOf(databaseId, true);
    const missing = new Map<string, Map<string, string>>();
    for (const values of list)
      for (const [ref, value] of Object.entries(values ?? {})) {
        const column = resolveProperty(detail, ref);
        for (const label of mcpMissingOptions(column, value))
          (missing.get(column.id) ?? missing.set(column.id, new Map()).get(column.id)!).set(optionKey(label), label);
      }
    if (missing.size && !createOptions) {
      const [columnId, labels] = [...missing][0];
      throw new ToolError(
        `«${detail.columns.find((c) => c.id === columnId)!.name}» no tiene las opciones ${[...labels.values()].map((m) => `«${m}»`).join(", ")}. Créalas con createMissingOptions o imago_update_property.`,
      );
    }
    for (const [columnId, labels] of missing) {
      const column = detail.columns.find((c) => c.id === columnId)!;
      await run("saveOptions", {
        columnId,
        options: [
          ...column.options.map((o) => ({ id: o.id, label: o.label, color: o.color })),
          ...[...labels.values()].map((label, i) => ({ label, color: importedOptionColor(column.options.length + i) })),
        ],
      });
    }
    if (missing.size) detail = await detailOf(databaseId, true);
    const out: { columnId: string; name: string; value: string | null }[][] = [];
    for (const values of list) {
      const cells = [];
      for (const [ref, value] of Object.entries(values ?? {})) {
        const column = resolveProperty(detail, ref);
        cells.push({
          columnId: column.id,
          name: column.name,
          value: mcpEncodeValue(column, column.type === "relation" ? await relationIds(column, value) : value),
        });
      }
      out.push(cells);
    }
    return out;
  }
  /** Writes cells as one Undo step; one refused cell writes none. */
  const writeCells = (cells: Cell[]) => (cells.length ? run("_mcpSetCells", { cells }) : Promise.resolve(0));
  /** Relation targets by record id or, failing that, by exact title in the related database. */
  async function relationIds(column: DatabaseColumn, value: unknown): Promise<unknown> {
    if (value == null || value === "") return value;
    const target = column.config.relationTargetDatabaseId;
    const items = (Array.isArray(value) ? value : [value]).map(String);
    const ids: string[] = [];
    for (const item of items) {
      const row: RecordRow | null = await run("getRow", { id: item }).catch(() => null);
      if (row) {
        ids.push(row.id);
        continue;
      }
      if (!target) throw new ToolError(`«${column.name}»: no existe el registro «${item}».`);
      const page: Page = await run("search", { databaseIds: [target], query: item, mode: "literal", match: "phrase", limit: 200 });
      const hits = page.rows.filter((r) => optionKey(r.title) === optionKey(item));
      if (hits.length !== 1)
        throw new ToolError(
          hits.length
            ? `«${column.name}»: varios registros se titulan «${item}»; usa su id.`
            : `«${column.name}»: ningún registro de la base relacionada se titula «${item}».`,
        );
      ids.push(hits[0].id);
    }
    return ids;
  }
  async function fetchAll(input: SearchInput, cap = 100_000): Promise<RecordRow[]> {
    const rows: RecordRow[] = [];
    for (let offset = 0; offset < cap; offset += 200) {
      const page: Page = await run("search", { ...input, limit: 200, offset });
      rows.push(...page.rows);
      if (page.rows.length < 200 || rows.length >= page.total) break;
    }
    return rows;
  }

  const statisticShape = {
    groupProperty: propertyRef.optional().describe("Also count by the groups this property makes (relation, select, status, person, multi_select or text), by id or exact name. With «saved» it replaces the saved grouping. Not available for visual tags counted by appearances."),
    kind: z.enum(["frequency", "crosstab", "cooccurrence", "trend", "numeric"]).optional().describe("Required unless «saved» is given."),
    property: propertyRef.optional().describe("frequency, cooccurrence and numeric: the property."),
    rowProperty: propertyRef.optional().describe("crosstab: rows."),
    columnProperty: propertyRef.optional().describe("crosstab: columns."),
    measure: z.enum(["count", "row", "residual"]).optional().describe("crosstab measure."),
    yearProperty: propertyRef.optional().describe("trend: the property with the date or year."),
    seriesProperty: propertyRef.optional().describe("trend: split into series by this property."),
    bucket: z.enum(["year", "decade"]).optional(),
    bins: z.number().int().min(2).max(60).optional().describe("numeric: number of bins."),
    limit: z.number().int().min(2).max(60).optional().describe("How many values to keep."),
    count: z.enum(["records", "appearances"]).optional().describe("frequency of a visual-tags property: records that hold a tag (default) or every appearance drawn."),
    heritageLevel: z.enum(["element", "type", "group"]).optional().describe("Heritage properties: count elements (default), their types or their groups."),
    includeParts: z.boolean().optional().describe("Heritage properties: also count a part within its whole."),
  };
  const agreementShape = {
    raters: z
      .array(
        z.object({
          property: propertyRef,
          label: z.string().min(1).max(200).optional().describe("Name in the report; default the property's name."),
          model: z.string().max(1000).optional().describe("The model behind this coder, documented in the report."),
        }),
      )
      .min(1)
      .max(8)
      .optional()
      .describe("The coders: select, status, multi-select, text or AI properties."),
    reference: propertyRef.optional().describe("A human reference property the coders are compared with."),
    mode: z.enum(["nominal", "multilabel"]).optional().describe("nominal: one category per record (default); multilabel: several."),
    delimiter: z.string().max(10).optional().describe("Separator of several labels in text values. Default «;»."),
    ignoreCase: z.boolean().optional().describe("Default true."),
    placeholdersMissing: z.boolean().optional().describe("Read «-», «s.d.» or «n/a» as missing, not as a category. Default true."),
    emptySetValid: z.boolean().optional().describe("multilabel: an empty set is a valid answer. Default false."),
    imagesOnly: z.boolean().optional().describe("Only records with an image. Default false."),
    cohort: z.enum(["pairwise", "complete"]).optional().describe("pairwise: every pair on the records both coded (default); complete: only records every coder coded."),
    aliases: z
      .array(z.object({ property: propertyRef, from: z.string().min(1).max(500), to: z.string().min(1).max(500) }))
      .max(500)
      .optional()
      .describe("Labels of one coder read as another category."),
    weight: z.enum(["none", "linear", "quadratic"]).optional().describe("Weighted kappa for ordered categories. Default none."),
    categoryOrder: z.array(z.string().min(1).max(500)).max(100).optional().describe("The order of the categories, for weighted kappa."),
  };

  // ── Reading ────────────────────────────────────────────────────────────────
  server.registerTool(
    "imago_get_overview",
    {
      title: "Imago overview",
      description:
        "Start here. Returns the Imago version, how many databases, records and images the collection holds, how much is indexed for semantic search, the access this client has (read or write), the property types and how values are written. Call imago_list_databases next.",
      inputSchema: {},
      annotations: READ,
    },
    handler("imago_get_overview", "read", async () => {
      const status = await run("status"),
        documents: { documents: number; chunks: number } = await run("documentStats");
      return {
        app: "Nodus Imago",
        version: ctx.version,
        access: ctx.access(),
        collection: {
          databases: status.databases,
          records: status.rows,
          images: status.images,
          documents: documents.documents,
          indexedImages: status.indexed,
          indexedRecords: status.textIndexed,
          semanticSearchReady: status.semanticReady,
          embeddingModel: status.settings?.embeddingModel,
          language: status.settings?.language,
        },
        propertyTypes: COLUMN_TYPES.map((t) => ({ id: t.id, label: t.label, writable: !MCP_READ_ONLY_TYPES.has(t.id) })),
        values: {
          read: "Records come back as {property name: plain value}: option labels, numbers, booleans, ISO dates, historical dates as {text,start,end,certainty}, people as names, locations as {name,address,latitude,longitude}, relations as record ids (imago_get_record also lists each link's title, page, figure, caption and note), images as {imageId,fileName}, documents as {documentId,fileName,state,pages}.",
          write:
            "Write the same plain values. select/status take a label, multi_select a list of labels (missing ones are created unless createMissingOptions is false), date «YYYY-MM-DD» or {start,end,includeTime}, historical_date free text («c. 1930», «s. XIX», «1925-1930») or {text,start,end}, relation record ids or exact titles, null to clear. Formula, rollup, created/edited times, unique ids, images and documents are not written this way: imago_import_images and imago_add_documents attach files.",
        },
        rollupFunctions: ROLLUP_FUNCTIONS.map((f) => f.id),
        write:
          ctx.access() !== "read"
            ? "Write tools are available. Each call that changes values is one step of Imago's history (imago_undo reverts it); deleting records, properties or databases cannot be undone, so ask the user first."
            : "Read only. The user can grant write access in Imago → Ajustes → Servidor MCP.",
        administrator: {
          enabled: ctx.access() === "admin",
          tools: ADMIN_TOOLS,
          note:
            ctx.access() === "admin"
              ? "Administrator mode is on: these tools run. They change how Imago works (property types, the task queue, indexing, the models it uses) and may start paid API work; say what you are about to do."
              : "Administrator mode is off: these tools are listed but refuse to run. If one would help, tell the user; only they can turn it on in Imago → Ajustes → Servidor MCP, by typing a code Imago shows on screen.",
        },
      };
    }),
  );

  server.registerTool(
    "imago_list_databases",
    {
      title: "List databases",
      description: "Every database in Imago with its id, short id, name, kind, number of records and number of properties, and whether the user wrote down methodological decisions for it (read them with imago_get_database).",
      inputSchema: {},
      annotations: READ,
    },
    handler("imago_list_databases", "read", async () => {
      const list = await listDatabases();
      const out = [];
      for (const d of list) {
        const detail = await detailOf(d.id, true),
          decisions: { updatedAt: string | null } = await run("decisionsGet", { databaseId: d.id });
        out.push({
          id: d.id,
          shortId: d.shortId,
          name: d.name,
          kind: d.kind ?? null,
          icon: d.icon,
          records: d.rowCount,
          properties: detail.columns.length,
          methodologicalDecisions: !!decisions.updatedAt,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
        });
      }
      return { databases: out };
    }),
  );

  server.registerTool(
    "imago_get_database",
    {
      title: "Database schema",
      description:
        "One database's properties: id, name, type, options (for select, status and multi-select), configuration, whether a model can write it, and the filter operators it accepts. Also the methodological decisions the user wrote down for it (Markdown): the criteria used to code and describe its records. Follow them whenever you read, code or describe this database.",
      inputSchema: { database: databaseRef },
      annotations: READ,
    },
    handler("imago_get_database", "read", async ({ database }: { database: string }) => {
      const detail = await resolveDatabase(database),
        list = await listDatabases(),
        decisions: { markdown: string; updatedAt: string | null } = await run("decisionsGet", { databaseId: detail.database.id }),
        suggested: { columnId: string } | null = await run("statisticGroupSuggestion", { databaseId: detail.database.id }),
        group = detail.columns.find((c) => c.id === suggested?.columnId);
      return {
        id: detail.database.id,
        shortId: detail.database.shortId,
        name: detail.database.name,
        kind: detail.database.kind ?? null,
        records: detail.database.rowCount,
        // First, so a model reads the criteria before the properties.
        methodologicalDecisions: decisions.updatedAt
          ? { markdown: decisions.markdown, updatedAt: decisions.updatedAt, note: "Criteria the user set for this database: follow them." }
          : null,
        // The property that gathers the records, for statistics by group.
        suggestedGroupProperty: group ? { id: group.id, name: group.name, use: "groupProperty of imago_compute_statistic" } : null,
        properties: detail.columns.map((c) => describeColumn(c, list)),
      };
    }),
  );

  server.registerTool(
    "imago_query_records",
    {
      title: "Query records",
      description:
        "Reads the records of one database, with every cell as a plain value. Filter by properties, sort, search by words or by meaning, choose the properties to return and page through with limit/offset (total says how many match). «view» reads the records of a view the user saved, with its filters and sort: filters given here narrow it further and sorts given here replace its sort.",
      inputSchema: {
        database: databaseRef,
        view: viewRef.optional(),
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
        search: textSearchSchema,
        sorts: sortsSchema.optional(),
        properties: z.array(propertyRef).max(500).optional().describe("Only these properties (all when omitted)."),
        includeImages: z.boolean().optional().describe("List each record's images (default true)."),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    handler(
      "imago_query_records",
      "read",
      async (args: {
        database: string;
        filters?: z.infer<typeof filtersSchema>;
        filterLogic?: "and" | "or";
        search?: z.infer<typeof textSearchSchema>;
        sorts?: z.infer<typeof sortsSchema>;
        view?: string;
        properties?: string[];
        includeImages?: boolean;
        limit?: number;
        offset?: number;
      }) => {
        const detail = await resolveDatabase(args.database);
        const { saved, input: own, sorts } = await viewSearch(detail, args);
        const input: SearchInput = {
          ...own,
          sorts: args.sorts?.length ? compileSorts(detail, args.sorts) : sorts,
          limit: args.limit ?? 50,
          offset: args.offset ?? 0,
        };
        const page: Page = await run("search", input);
        const only = args.properties?.length ? new Set(args.properties.map((p) => resolveProperty(detail, p).id)) : undefined;
        // The user's criteria come with the first page, so a model that starts
        // reading records straight away still sees them.
        const decisions: { markdown: string; updatedAt: string | null } | null = input.offset
          ? null
          : await run("decisionsGet", { databaseId: detail.database.id });
        return {
          database: { id: detail.database.id, name: detail.database.name },
          ...(saved ? { view: { id: saved.id, name: saved.name, kind: saved.view } } : {}),
          ...(decisions?.updatedAt
            ? { methodologicalDecisions: { markdown: decisions.markdown, note: "Criteria the user set for this database: follow them." } }
            : {}),
          total: page.total,
          offset: input.offset,
          returned: page.rows.length,
          hasMore: (input.offset ?? 0) + page.rows.length < page.total,
          ...coverage(page, input.mode),
          records: page.rows.map((row) => recordOut(row, detail.columns, { only, images: args.includeImages !== false })),
        };
      },
    ),
  );

  server.registerTool(
    "imago_get_record",
    {
      title: "Get record",
      description:
        "One record in full: every property with its type and value, its images (with their ids for imago_get_image), its documents (with their ids for imago_read_document), the regions annotated on them and the records linked to it.",
      inputSchema: { recordId: z.string().min(1).max(200) },
      annotations: READ,
    },
    handler("imago_get_record", "read", async ({ recordId }: { recordId: string }) => {
      const row = await getRecord(recordId),
        detail = await detailOf(row.databaseId, true);
      const linked = await run("linkedRecords", { rowId: row.id }).catch(() => []);
      return {
        ...recordOut(row, detail.columns),
        properties: detail.columns.map((c) => ({ id: c.id, name: c.name, type: c.type, value: clip(mcpCellValue(c, row)) })),
        annotations: (row.annotations ?? []).map((a) => ({
          id: a.id,
          imageId: a.assetId,
          region: { x: a.x, y: a.y, w: a.w, h: a.h },
          note: a.note,
          tags: a.tags,
        })),
        linkedRecords: linked,
        // What each link records: where the linked record shows this one.
        links: detail.columns
          .filter((c) => c.type === "relation" && row.links?.[c.id]?.length)
          .map((c) => ({ property: c.name, records: row.links![c.id].map(({ databaseId: _db, ...link }) => link) })),
      };
    }),
  );

  server.registerTool(
    "imago_search",
    {
      title: "Search the collection",
      description:
        "Searches records across databases. literal finds the words; semantic compares meaning with the embeddings of the records' text and images (it finds photographs by what they show); hybrid combines both. Semantic results report index coverage: with nothing indexed an empty result means nothing.",
      inputSchema: {
        query: z.string().min(1).max(2000),
        mode: z.enum(["literal", "semantic", "hybrid"]).optional().describe("Default hybrid."),
        databases: z.array(databaseRef).max(50).optional().describe("Limit to these databases (all when omitted)."),
        semanticSources: z.enum(["both", "images", "text"]).optional(),
        match: z.enum(["words", "phrase", "partial"]).optional(),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    handler(
      "imago_search",
      "read",
      async (args: {
        query: string;
        mode?: "literal" | "semantic" | "hybrid";
        databases?: string[];
        semanticSources?: "both" | "images" | "text";
        match?: "words" | "phrase" | "partial";
        limit?: number;
        offset?: number;
      }) => {
        const databaseIds = args.databases?.length
          ? await Promise.all(args.databases.map(async (d) => (await resolveDatabase(d)).database.id))
          : (await listDatabases()).map((d) => d.id);
        const mode = args.mode ?? "hybrid";
        const page: Page = await run("search", {
          databaseIds,
          query: args.query,
          mode,
          match: args.match,
          semanticSources: args.semanticSources,
          limit: args.limit ?? 20,
          offset: args.offset ?? 0,
        });
        return { total: page.total, mode, ...coverage(page, mode), records: await rowsOut(page.rows, true) };
      },
    ),
  );

  server.registerTool(
    "imago_find_similar_images",
    {
      title: "Find similar images",
      description:
        "Records whose images look like a given image (by its image embeddings). With a region (fractions 0–1 of the image), finds that detail — a building, an object, a sign — in the other images.",
      inputSchema: {
        imageId: z.string().min(1).max(200),
        region: z
          .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.01).max(1), h: z.number().min(0.01).max(1) })
          .optional(),
        databases: z.array(databaseRef).max(50).optional(),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
      },
      annotations: READ,
    },
    handler(
      "imago_find_similar_images",
      "read",
      async (args: { imageId: string; region?: { x: number; y: number; w: number; h: number }; databases?: string[]; limit?: number }) => {
        const databaseIds = args.databases?.length
          ? await Promise.all(args.databases.map(async (d) => (await resolveDatabase(d)).database.id))
          : (await listDatabases()).map((d) => d.id);
        if (args.region) {
          const result = await run("detailSearch", { assetId: args.imageId, region: args.region, databaseIds });
          return result;
        }
        const page: Page = await run("search", {
          databaseIds,
          similarAssetId: args.imageId,
          mode: "semantic",
          limit: args.limit ?? 20,
        });
        return { total: page.total, ...coverage(page, "semantic"), records: await rowsOut(page.rows, true) };
      },
    ),
  );

  server.registerTool(
    "imago_get_image",
    {
      title: "Get image",
      description:
        "Returns images so you can look at them and analyse them: by imageId, or the images of a record. They come as Imago shows them (turned and cropped), as JPEG, with their file name, size, description and the regions annotated on them.",
      inputSchema: {
        imageId: z.string().min(1).max(200).optional(),
        recordId: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(6).optional().describe("With recordId: how many of its images (default 1)."),
        maxSize: z.number().int().min(256).max(2200).optional().describe("Longest side in pixels (default 1568)."),
      },
      annotations: READ,
    },
    handler(
      "imago_get_image",
      "read",
      async (args: { imageId?: string; recordId?: string; limit?: number; maxSize?: number }) => {
        if (!!args.imageId === !!args.recordId) throw new ToolError("Indica imageId o recordId (uno de los dos).");
        let row: RecordRow, assets: RecordRow["images"];
        if (args.recordId) {
          row = await getRecord(args.recordId);
          assets = row.images.slice(0, args.limit ?? 1);
          if (!assets.length) throw new ToolError("El registro no tiene imágenes.");
        } else {
          const found: RecordRow | null = await findImageRecord(args.imageId!);
          if (!found) throw new ToolError(`No existe la imagen «${args.imageId}».`);
          row = found;
          assets = row.images.filter((a) => a.id === args.imageId);
        }
        const content: ({ type: "image"; data: string; mimeType: string } | { type: "text"; text: string })[] = [];
        const described = [];
        for (const asset of assets) {
          const image = await run("_mcpImage", { id: asset.id, maxSize: args.maxSize });
          content.push({ type: "image", data: image.data, mimeType: image.mimeType });
          described.push({
            imageId: asset.id,
            fileName: asset.fileName,
            originalSize: { width: asset.width, height: asset.height },
            sentSize: { width: image.width, height: image.height },
            ...(asset.description ? { description: asset.description } : {}),
            annotations: (row.annotations ?? [])
              .filter((a) => a.assetId === asset.id)
              .map((a) => ({ region: { x: a.x, y: a.y, w: a.w, h: a.h }, note: a.note, tags: a.tags })),
          });
        }
        content.push({
          type: "text",
          text: JSON.stringify({ record: { id: row.id, title: row.title, database: row.databaseName }, images: described }, null, 1),
        });
        return { content };
      },
      true,
    ),
  );
  async function findImageRecord(imageId: string): Promise<RecordRow | null> {
    const owner: string | null = await run("_mcpImageOwner", { id: imageId });
    return owner ? getRecord(owner) : null;
  }

  server.registerTool(
    "imago_summarize_property",
    {
      title: "Summarise a property",
      description:
        "One figure for a property over the records that match: count, distinct values, empties, sum, average, median, min, max, range, earliest/latest date, checked… (as the footer of a table column).",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        function: z.enum(SUMMARY_FNS),
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
        search: textSearchSchema,
      },
      annotations: READ,
    },
    handler(
      "imago_summarize_property",
      "read",
      async (args: {
        database: string;
        property: string;
        function: (typeof SUMMARY_FNS)[number];
        filters?: z.infer<typeof filtersSchema>;
        filterLogic?: "and" | "or";
        search?: z.infer<typeof textSearchSchema>;
      }) => {
        const detail = await resolveDatabase(args.database),
          column = resolveProperty(detail, args.property);
        const result = await run("columnSummary", { search: searchInput(detail, args), columnId: column.id, fn: args.function });
        return { property: column.name, function: args.function, ...result };
      },
    ),
  );

  server.registerTool(
    "imago_compute_statistic",
    {
      title: "Compute a statistic",
      description:
        "Imago's statistics over the records that match, the same as its Statistics view: frequency of a property's values, a crosstab of two properties (count, row percentages or standardised residuals), co-occurrence of tags, a trend over years or decades (optionally split by a series) and the distribution of a number. Heritage properties can be counted by element, type or group. «saved» runs a statistic the user saved (imago_list_saved lists them); «view» computes over the records of a saved view.\n" +
        "By default every record weighs the same, so a group with 400 records outweighs one with 10. «groupProperty» adds a second unit: the property that gathers the records (imago_get_database suggests one as suggestedGroupProperty). Both units come together; «measures» defines each one. Choose by the question: share = how much of the material (of all the records); groupShare = in how many groups it appears at all, even once (how widespread); groupMean = how much of a typical group it takes up, every group weighing the same (how prominent). groupShare and groupMean are not interchangeable: a value found in a single record of every large group has groupShare 1 and a groupMean near 0. Always say which unit a figure refers to.",
      inputSchema: {
        database: databaseRef,
        saved: z.string().min(1).max(300).optional().describe("Id or exact name of a saved statistic: runs it as saved (kind and properties are then not needed)."),
        view: viewRef.optional().describe("Saved view, by id or exact name: computes over its records, narrowed by any filters given here (imago_list_saved lists them)."),
        ...statisticShape,
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
        search: textSearchSchema,
      },
      annotations: READ,
    },
    handler("imago_compute_statistic", "read", async (args: any) => {
      const detail = await resolveDatabase(args.database);
      const { saved: view, input: search } = await viewSearch(detail, args);
      const groupColumnId = groupColumn(detail, args.groupProperty);
      const compute = async (spec: StatSpec) => {
        const result: StatResult = await run("statisticCompute", { search, spec: groupColumnId ? { ...spec, groupColumnId } : spec });
        return { ...(view ? { view: { id: view.id, name: view.name } } : {}), ...result, ...groupingNotes(result) };
      };
      if (args.saved) {
        const list: { id: string; name: string; spec: StatSpec }[] = await run("statisticsList", { databaseId: detail.database.id });
        const saved = list.find((s) => s.id === args.saved) ?? list.find((s) => optionKey(s.name) === optionKey(args.saved));
        if (!saved) throw new ToolError(`No hay ninguna estadística guardada «${args.saved}» en esta base de datos.`);
        return { saved: saved.name, ...(await compute(saved.spec)) };
      }
      if (!args.kind) throw new ToolError("Indica «kind» o el nombre de una estadística guardada en «saved».");
      return compute(statisticSpec(detail, args));
    }),
  );

  server.registerTool(
    "imago_measure_agreement",
    {
      title: "Measure agreement between coders",
      description:
        "Imago's agreement analysis (the «Concordancia» view): how far several coders agree on the same records, typically AI properties against each other and against a human reference. Reports coverage, Fleiss' kappa and Krippendorff's alpha for the group, Cohen's kappa (optionally weighted), exact agreement and Jaccard for every pair with its confusion, per-category precision, recall and F1, agreement with the reference, and the records where coders disagree. «saved» opens an experiment the user saved (imago_list_saved lists them); otherwise give the raters.",
      inputSchema: {
        database: databaseRef,
        saved: z.string().min(1).max(300).optional().describe("Id or exact name of a saved agreement experiment."),
        ...agreementShape,
        disagreements: z.number().int().min(0).max(500).optional().describe("How many records with disagreement to list. Default 20."),
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
      },
      annotations: READ,
    },
    handler("imago_measure_agreement", "read", async (args: any) => {
      const detail = await resolveDatabase(args.database);
      let result: AgreementResult;
      if (args.saved) {
        const list: { id: string; name: string }[] = await run("agreementList", { databaseId: detail.database.id });
        const saved = list.find((s) => s.id === args.saved) ?? list.find((s) => optionKey(s.name) === optionKey(args.saved));
        if (!saved) throw new ToolError(`No hay ningún experimento de concordancia guardado «${args.saved}» en esta base de datos.`);
        result = await run("agreementLoad", { id: saved.id });
      } else {
        result = await runAgreement(detail, args);
      }
      const { report, snapshot } = result,
        name = (columnId: string) => snapshot.columns.find((c) => c.id === columnId)?.name ?? columnId;
      const limit = args.disagreements ?? 20,
        disagreeing = report.rows.filter((r) => r.modelDisagreement || r.humanDisagreement);
      return {
        database: snapshot.database.name,
        matched: snapshot.matched,
        raters: snapshot.input.config.raters.map((r) => ({ property: name(r.columnId), label: r.label, model: r.model || undefined })),
        reference: snapshot.input.config.referenceId ? name(snapshot.input.config.referenceId) : undefined,
        provenance: snapshot.provenance.map((p) => ({ property: name(p.columnId), model: p.model, records: p.count, state: p.state })),
        total: report.total,
        complete: report.complete,
        categories: report.categories,
        coverage: report.coverage.map((c) => ({ property: name(c.columnId), valid: c.valid, missing: c.missing, invalid: c.invalid })),
        models: report.models,
        all: report.all,
        reference_agreement: report.human,
        pairs: report.pairs.map((p) => ({ ...p, confusion: p.confusion.slice(0, 100) })),
        disagreements: {
          total: disagreeing.length,
          records: disagreeing.slice(0, limit).map((r) => ({
            id: r.source.id,
            title: r.source.title,
            judgments: Object.fromEntries(
              Object.entries(r.judgments).map(([columnId, j]) => [name(columnId), j.labels ?? j.issue]),
            ),
          })),
        },
      };
    }),
  );

  server.registerTool(
    "imago_cooccurrence_network",
    {
      title: "Co-occurrence network",
      description:
        "The network Imago draws in its Network view: the values of two or three properties as nodes (with how many records hold each) and how often two values appear on the same record as weighted edges. Optionally limited to a range of years.",
      inputSchema: {
        database: databaseRef,
        properties: z.array(propertyRef).min(2).max(3).describe("Two or three properties whose values become nodes (tags, options, people, relations…)."),
        minWeight: z.number().int().min(1).max(10000).optional().describe("Only edges seen at least this many times."),
        maxNodes: z.number().int().min(10).max(200).optional().describe("The most frequent nodes to keep."),
        yearProperty: propertyRef.optional().describe("A date property, to limit the records to «from»–«to»."),
        from: z.number().int().min(-3000).max(2200).optional(),
        to: z.number().int().min(-3000).max(2200).optional(),
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
        search: textSearchSchema,
      },
      annotations: READ,
    },
    handler("imago_cooccurrence_network", "read", async (args: any) => {
      const detail = await resolveDatabase(args.database);
      const network = await run("network", {
        search: searchInput(detail, args),
        columnIds: args.properties.map((ref: string) => resolveProperty(detail, ref).id),
        ...(args.minWeight ? { minWeight: args.minWeight } : {}),
        ...(args.maxNodes ? { maxNodes: args.maxNodes } : {}),
        ...(args.yearProperty ? { yearColumnId: resolveProperty(detail, args.yearProperty).id, from: args.from ?? null, to: args.to ?? null } : {}),
      });
      const label = new Map<string, string>(network.nodes.map((n: { id: string; property: string; label: string }) => [n.id, `${n.property}: ${n.label}`]));
      return {
        records: network.records,
        hiddenNodes: network.hidden,
        nodes: network.nodes.map((n: { property: string; label: string; count: number }) => ({ property: n.property, value: n.label, records: n.count })),
        edges: network.edges
          .slice()
          .sort((a: { weight: number }, b: { weight: number }) => b.weight - a.weight)
          .map((e: { source: string; target: string; weight: number }) => ({ a: label.get(e.source), b: label.get(e.target), records: e.weight })),
      };
    }),
  );

  server.registerTool(
    "imago_circulation_summary",
    {
      title: "Circulation of photographs",
      description:
        "The summary of Imago's Variants view: families of versions of the same photograph across the collection, the most reproduced ones with their uses and publication years, first publications by year, years between the taking and the first publication, and families whose captions change. Needs the images analysed for variants in Imago (Variants view).",
      inputSchema: {
        databases: z.array(databaseRef).max(50).optional().describe("Databases to include. Default: all."),
        sensitivity: z.enum(["strict", "balanced", "broad"]).optional().describe("How alike two images must be to count as versions. Default balanced."),
        database: databaseRef.optional().describe("With filters or search: the database they apply to."),
        filters: filtersSchema,
        filterLogic: z.enum(["and", "or"]).optional(),
        search: textSearchSchema,
      },
      annotations: READ,
    },
    handler("imago_circulation_summary", "read", async (args: any) => {
      const databaseIds = args.databases?.length
        ? await Promise.all(args.databases.map(async (ref: string) => (await resolveDatabase(ref)).database.id))
        : undefined;
      const scoped = args.database ? await resolveDatabase(args.database) : null;
      if (!scoped && (args.filters?.length || args.search))
        throw new ToolError("Para filtrar o buscar, indica en «database» la base de datos a la que se aplican.");
      const status = await run("variantsStatus", { databaseIds: databaseIds ?? (scoped ? [scoped.database.id] : undefined) });
      const summary = await run("circulationSummary", {
        databaseIds: databaseIds ?? (scoped ? [scoped.database.id] : undefined),
        sensitivity: args.sensitivity ?? "balanced",
        ...(scoped ? { search: searchInput(scoped, args) } : {}),
      });
      return {
        ...summary,
        top: summary.top.map(({ revision: _revision, ...item }: { revision?: string }) => item),
        analysedImages: status.vectors,
        images: status.images,
        ...(status.vectors < status.images
          ? { warning: `Only ${status.vectors} of ${status.images} images are analysed for variants: the summary leaves the others out. The user can prepare them in Imago's Variants view.` }
          : {}),
      };
    }),
  );

  server.registerTool(
    "imago_count_values",
    {
      title: "Count every value",
      description:
        "Every distinct value of a property with how many records hold it (a multi-select counts each label), most frequent first. For a filtered or more elaborate count use imago_compute_statistic or imago_run_calculation.",
      inputSchema: { database: databaseRef, property: propertyRef, limit: z.number().int().min(1).max(5000).optional().describe("Default 500.") },
      annotations: READ,
    },
    handler("imago_count_values", "read", async (args: { database: string; property: string; limit?: number }) => {
      const detail = await resolveDatabase(args.database),
        column = resolveProperty(detail, args.property);
      const rows = await fetchAll({ databaseIds: [detail.database.id] });
      const counts = new Map<string, number>();
      let empty = 0;
      for (const row of rows) {
        const value = mcpCellValue(column, row);
        const items = (Array.isArray(value) ? value : [value])
          .map((v) => (v != null && typeof v === "object" ? ((v as { text?: string; name?: string; fileName?: string }).text ?? (v as { name?: string }).name ?? (v as { fileName?: string }).fileName ?? JSON.stringify(v)) : v))
          .filter((v) => v != null && v !== "");
        if (!items.length) empty++;
        for (const v of new Set(items.map(String))) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const limit = args.limit ?? 500;
      return {
        property: column.name,
        records: rows.length,
        empty,
        distinct: sorted.length,
        values: sorted.slice(0, limit).map(([value, count]) => ({ value: clip(value), count })),
        truncated: sorted.length > limit,
      };
    }),
  );

  server.registerTool(
    "imago_timeline",
    {
      title: "Timeline",
      description: "How many records fall in each year according to a date, historical date or year property, over the records that match.",
      inputSchema: { database: databaseRef, property: propertyRef, filters: filtersSchema, filterLogic: z.enum(["and", "or"]).optional(), search: textSearchSchema },
      annotations: READ,
    },
    handler("imago_timeline", "read", async (args: any) => {
      const detail = await resolveDatabase(args.database),
        column = resolveProperty(detail, args.property);
      return run("timeline", { search: searchInput(detail, args), columnId: column.id });
    }),
  );

  if (ctx.calc)
    server.registerTool(
      "imago_run_calculation",
      {
        title: "Run a calculation",
        description:
          "Runs JavaScript over every record of the chosen databases in an isolated process (no files, network or modules; 15 s). The code sees `databases`: [{name, columns:[{name,type}], rows:[{_id, _images, <property name>: plain value}]}] and the helpers yearOf(value), countBy(rows, row => key) and top(object, n). It must `return` a JSON-serialisable result (console.log is captured). Use it for any calculation the other tools do not cover.",
        inputSchema: {
          databases: z.array(databaseRef).min(1).max(10),
          code: z.string().min(1).max(20000),
        },
        annotations: READ,
      },
      handler("imago_run_calculation", "read", async (args: { databases: string[]; code: string }) => {
        const ids = await Promise.all(args.databases.map(async (d) => (await resolveDatabase(d)).database.id));
        const dataset = JSON.stringify(await run("_chatDataset", { databaseIds: ids }));
        const outcome = await ctx.calc!(args.code, dataset, 15_000);
        if (!outcome.ok) throw new ToolError(`El cálculo falló: ${outcome.error}${outcome.logs.length ? `\nlogs: ${outcome.logs.join("\n")}` : ""}`);
        return { result: JSON.parse(outcome.result), logs: outcome.logs, ms: outcome.ms };
      }),
    );

  server.registerTool(
    "imago_list_saved",
    {
      title: "Saved views and statistics",
      description: "The views (filters and sorts), statistics and agreement experiments the user saved for a database. Read a view's records with imago_query_records (view), run a saved statistic with imago_compute_statistic and open an experiment with imago_measure_agreement.",
      inputSchema: { database: databaseRef },
      annotations: READ,
    },
    handler("imago_list_saved", "read", async ({ database }: { database: string }) => {
      const detail = await resolveDatabase(database);
      const [views, statistics, agreements] = await Promise.all([
        run("savedViewsList", { databaseId: detail.database.id }),
        run("statisticsList", { databaseId: detail.database.id }),
        run("agreementList", { databaseId: detail.database.id }),
      ]);
      return { views: (views as SavedView[]).map((v) => viewOut(detail, v)), statistics, agreements };
    }),
  );

  server.registerTool(
    "imago_list_jobs",
    {
      title: "Task queue",
      description:
        "Imago's task queue with its state and progress: image imports, conversion of documents, indexing, AI analyses, visual tags, upscaling, heritage searches and analysis of versions. The tools that queue work return its jobId.",
      inputSchema: {},
      annotations: READ,
    },
    handler("imago_list_jobs", "read", async () => ({
      jobs: ((await run("jobs")) as Job[]).slice(0, 50).map((job) => ({ ...job, label: job.label || jobTitle(job) })),
    })),
  );

  // ── Administrator ─────────────────────────────────────────────────────────
  // Listed whatever the access, so a model knows what it could ask for; each
  // one refuses until the user turns on administrator mode in Settings.
  const providerIds = Object.keys(PROVIDERS) as [ApiProvider, ...ApiProvider[]];
  const providerSchema = z.enum(providerIds).describe("Provider id, as imago_list_ai_providers lists them.");
  const loopback = (provider: ApiProvider, settings: any) => {
    const base = settings.apiProfiles?.[provider]?.baseUrl || PROVIDERS[provider].baseUrl;
    try {
      return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname);
    } catch {
      return false;
    }
  };
  const favouritesOf = (settings: any, provider: ApiProvider): string[] => settings.apiProfiles?.[provider]?.models ?? [];
  const choiceOut = (choice: ModelChoice | undefined) =>
    choice ? { provider: choice.provider, providerLabel: choice.provider === "local" ? "Local" : PROVIDERS[choice.provider]?.label, model: choice.model } : null;
  const localModels = async () =>
    ((await run("status")).models as { id: string; label: string; task: string; installed: boolean; verified: boolean }[])
      .filter((m) => m.task === "vision")
      .map((m) => ({ id: m.id, label: m.label, installed: m.installed, verified: m.verified }));

  server.registerTool(
    "imago_convert_property",
    {
      title: "Change a property's type [Administrator]",
      description:
        "[Administrator] Converts a property to another type, keeping what each value can keep. With apply false it only reports what would change; apply true converts. Call with apply false first and tell the user what would be lost.",
      inputSchema: { database: databaseRef, property: propertyRef, type: z.enum(COLUMN_TYPE_IDS), apply: z.boolean() },
      annotations: DESTRUCTIVE,
    },
    handler("imago_convert_property", "admin", async (args: { database: string; property: string; type: string; apply: boolean }) => {
      const detail = await resolveDatabase(args.database),
        column = resolveProperty(detail, args.property);
      return run("convertColumn", { id: column.id, type: args.type, apply: args.apply });
    }),
  );

  server.registerTool(
    "imago_run_ai_properties",
    {
      title: "Queue AI analyses [Administrator]",
      description:
        "[Administrator] Queues Imago's own AI (the models the user configured) to fill AI properties — descriptions, tags, transcriptions, AI selections — for some records or a whole database. It may use a paid API the user set up. Runs in the background: follow it with imago_list_jobs.",
      inputSchema: {
        database: databaseRef,
        properties: z.array(propertyRef).min(1).max(50),
        recordIds: z.array(z.string().min(1).max(200)).max(100000).optional().describe("All records when omitted."),
        overwrite: z.boolean().optional().describe("Also replace cells that already have a value (default false)."),
      },
      annotations: WRITE,
    },
    handler("imago_run_ai_properties", "admin", async (args: { database: string; properties: string[]; recordIds?: string[]; overwrite?: boolean }) => {
      const detail = await resolveDatabase(args.database);
      const settings = await run("_settings");
      const jobId = await run("analyze", {
        ...(args.recordIds?.length ? { rowIds: args.recordIds } : { databaseId: detail.database.id }),
        columnIds: args.properties.map((p) => resolveProperty(detail, p).id),
        language: LANGUAGE_NAMES[asLanguage(settings.language)],
        detailed: false,
        ...(args.overwrite ? { overwrite: true } : {}),
      });
      return { jobId };
    }),
  );

  server.registerTool(
    "imago_manage_jobs",
    {
      title: "Manage the task queue [Administrator]",
      description:
        "[Administrator] Pauses, resumes or cancels a task of Imago's queue (imports, documents, indexing, AI analyses, upscaling, downloads), pauses or resumes them all, or clears finished ones from the list. imago_list_jobs gives the ids.",
      inputSchema: {
        action: z.enum(["pause", "resume", "cancel", "pause_all", "resume_all", "clear_finished"]),
        jobId: z.string().min(1).max(200).optional().describe("Needed for pause, resume and cancel."),
      },
      annotations: WRITE,
    },
    handler("imago_manage_jobs", "admin", async (args: { action: string; jobId?: string }) => {
      if (["pause", "resume", "cancel"].includes(args.action)) {
        if (!args.jobId) throw new ToolError(`«${args.action}» necesita jobId (imago_list_jobs da los ids).`);
        const jobs: { id: string }[] = await run("jobs");
        if (!jobs.some((j) => j.id === args.jobId)) throw new ToolError(`No existe la tarea «${args.jobId}».`);
        await run("controlJob", { id: args.jobId, action: args.action });
      } else if (args.action === "pause_all") await run("pauseAllJobs");
      else if (args.action === "resume_all") await run("resumePausedJobs");
      else return { cleared: await run("clearJobs") };
      const jobs: { id: string; label: string; state: string; done: number; total: number }[] = await run("jobs");
      return { jobs: jobs.slice(0, 20).map(({ id, label, state, done, total }) => ({ id, label, state, done, total })) };
    }),
  );

  server.registerTool(
    "imago_queue_indexing",
    {
      title: "Queue indexing [Administrator]",
      description:
        "[Administrator] Queues indexing for semantic search of what is not indexed yet (or is out of date): the images, the records' texts with the passages of their documents, or both, for some databases or all. Uses the embedding model chosen in Imago (it may be a paid API). Runs in the background: follow it with imago_list_jobs.",
      inputSchema: {
        target: z.enum(["images", "texts", "all"]).describe("images: the photographs; texts: each record's own text and its documents; all: both."),
        databases: z.array(databaseRef).max(200).optional().describe("All databases when omitted."),
      },
      annotations: WRITE,
    },
    handler("imago_queue_indexing", "admin", async (args: { target: "images" | "texts" | "all"; databases?: string[] }) => {
      const databaseIds = args.databases?.length
        ? await Promise.all(args.databases.map(async (d) => (await resolveDatabase(d)).database.id))
        : undefined;
      const jobId: string = await run("indexImages", {
        ...(databaseIds ? { databaseIds } : {}),
        ...(args.target === "images" ? { only: "images" } : args.target === "texts" ? { only: "records" } : {}),
      });
      const job = ((await run("jobs")) as { id: string; state: string; total: number; indexRows?: number | null; indexAssets?: number | null; indexChunks?: number | null }[]).find(
        (j) => j.id === jobId,
      );
      return {
        jobId,
        state: job?.state ?? null,
        records: job?.indexRows ?? null,
        images: job?.indexAssets ?? null,
        documentPassages: job?.indexChunks ?? null,
        ...(job && !job.total ? { note: "Nothing was pending: everything asked for is already indexed." } : {}),
      };
    }),
  );

  server.registerTool(
    "imago_list_ai_providers",
    {
      title: "AI providers [Administrator]",
      description:
        "[Administrator] The AI providers Imago knows, whether each has a key saved (never the key), whether it can be used now, its endpoint and the models the user starred; the local models on this computer; and the models Imago uses by default for descriptions and for classification.",
      inputSchema: {},
      annotations: READ,
    },
    handler("imago_list_ai_providers", "admin", async () => {
      const settings = await run("_settings");
      const keys = ctx.ai ? await ctx.ai.keyStatus() : { providers: {} as Record<string, boolean> };
      return {
        remoteApisAllowed: settings.remoteEnabled,
        defaults: { description: choiceOut(settings.descriptionModel), classification: choiceOut(settings.classificationModel) },
        embeddingModel: settings.embeddingModel,
        providers: providerIds.map((id) => {
          const local = loopback(id, settings),
            keySaved = !!keys.providers[id];
          return {
            id,
            label: PROVIDERS[id].label,
            endpoint: settings.apiProfiles?.[id]?.baseUrl || PROVIDERS[id].baseUrl || null,
            onThisComputer: local,
            keySaved,
            usable: local || (keySaved && settings.remoteEnabled),
            favourites: favouritesOf(settings, id),
          };
        }),
        localModels: await localModels(),
      };
    }),
  );

  server.registerTool(
    "imago_list_provider_models",
    {
      title: "Load a provider's models [Administrator]",
      description:
        "[Administrator] Loads a provider's catalogue of models, as «Cargar modelos» does in Imago's settings: id, name, whether it accepts images (vision), context length and whether the user starred it. Filter by text or to vision models.",
      inputSchema: {
        provider: providerSchema,
        search: z.string().max(200).optional().describe("Only models whose id or name contains this text."),
        visionOnly: z.boolean().optional().describe("Only models that accept images (needed to describe photographs)."),
        limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
      },
      annotations: { ...READ, openWorldHint: true },
    },
    handler("imago_list_provider_models", "admin", async (args: { provider: ApiProvider; search?: string; visionOnly?: boolean; limit?: number }) => {
      if (!ctx.ai) throw new ToolError("Este Imago no puede consultar catálogos de proveedores desde MCP.");
      const settings = await run("_settings");
      const favourites = new Set(favouritesOf(settings, args.provider));
      const needle = args.search?.trim().toLowerCase();
      const models = (await ctx.ai.listModels(args.provider)).filter(
        (m) =>
          (!needle || m.id.toLowerCase().includes(needle) || (m.name ?? "").toLowerCase().includes(needle)) &&
          (!args.visionOnly || m.vision === true),
      );
      const limit = args.limit ?? 100;
      return {
        provider: args.provider,
        total: models.length,
        models: models.slice(0, limit).map((m) => ({
          id: m.id,
          ...(m.name && m.name !== m.id ? { name: m.name } : {}),
          ...(m.vision !== undefined ? { vision: m.vision } : {}),
          ...(m.imageOutput ? { imageOutput: true } : {}),
          ...(m.contextLength ? { contextLength: m.contextLength } : {}),
          favourite: favourites.has(m.id),
        })),
        truncated: models.length > limit,
      };
    }),
  );

  server.registerTool(
    "imago_list_favorite_models",
    {
      title: "Favourite models [Administrator]",
      description:
        "[Administrator] The models the user starred in Imago: by provider (offered by every model selector), the image models of AI restoration and the online upscaling models; and which ones Imago uses by default.",
      inputSchema: {},
      annotations: READ,
    },
    handler("imago_list_favorite_models", "admin", async () => {
      const settings = await run("_settings");
      return {
        byProvider: providerIds
          .map((id) => ({ provider: id, label: PROVIDERS[id].label, models: favouritesOf(settings, id) }))
          .filter((p) => p.models.length),
        restorationImageModels: settings.favoriteImageModels ?? [],
        upscalingModels: settings.upscale?.favorites ?? [],
        defaults: { description: choiceOut(settings.descriptionModel), classification: choiceOut(settings.classificationModel) },
      };
    }),
  );

  server.registerTool(
    "imago_choose_model",
    {
      title: "Choose a model [Administrator]",
      description:
        "[Administrator] Chooses the model Imago uses: the default for descriptions (AI text properties), the default for classification (AI selections and tags), or the model of one AI property (give database and property; model null goes back to the default). provider «local» uses a model installed on this computer (imago_list_ai_providers lists them). Imago refuses while tasks are running.",
      inputSchema: {
        use: z.enum(["description", "classification", "property"]),
        provider: z.union([z.literal("local"), providerSchema]).optional().describe("Needed unless model is null."),
        model: z.string().min(1).max(400).nullable().describe("Model id; null only for a property, to use the default again."),
        database: databaseRef.optional(),
        property: propertyRef.optional(),
      },
      annotations: WRITE,
    },
    handler(
      "imago_choose_model",
      "admin",
      async (args: { use: "description" | "classification" | "property"; provider?: "local" | ApiProvider; model: string | null; database?: string; property?: string }) => {
        const settings = await run("_settings");
        let choice: ModelChoice | null = null;
        const warnings: string[] = [];
        if (args.model !== null) {
          if (!args.provider) throw new ToolError("Falta provider («local» o un proveedor de imago_list_ai_providers).");
          choice = { provider: args.provider, model: args.model.trim() };
          if (choice.provider === "local") {
            const local = (await localModels()).find((m) => m.id === choice!.model);
            if (!local) throw new ToolError(`No hay un modelo local «${choice.model}». Locales: ${(await localModels()).map((m) => m.id).join(", ") || "ninguno"}.`);
            if (!local.installed || !local.verified) throw new ToolError(`El modelo local «${choice.model}» no está instalado y verificado en este equipo.`);
          } else {
            const provider = choice.provider,
              local = loopback(provider, settings);
            if (!local && !settings.remoteEnabled) throw new ToolError("Las APIs remotas están desactivadas en Imago: el usuario debe permitirlas en Ajustes.");
            const keys = ctx.ai ? await ctx.ai.keyStatus() : null;
            if (!local && keys && !keys.providers[provider])
              throw new ToolError(`${PROVIDERS[provider].label} no tiene clave guardada en Imago: el usuario debe añadirla en Ajustes → IA.`);
            if (ctx.ai) {
              const catalogue = await ctx.ai.listModels(provider).catch(() => null);
              if (!catalogue) warnings.push(`No se pudo leer el catálogo de ${PROVIDERS[provider].label}; se guarda «${choice.model}» sin comprobarlo.`);
              else {
                const found = catalogue.find((m) => m.id === choice!.model);
                if (!found) throw new ToolError(`${PROVIDERS[provider].label} no ofrece «${choice.model}». Usa imago_list_provider_models para ver sus modelos.`);
                if (found.vision === false) warnings.push(`«${choice.model}» no acepta imágenes: solo podrá trabajar con el texto de los registros.`);
              }
            }
          }
        } else if (args.use !== "property") throw new ToolError("model null solo vale para una propiedad (vuelve al modelo por defecto).");
        if (args.use === "property") {
          if (!args.database || !args.property) throw new ToolError("Indica database y property.");
          const detail = await resolveDatabase(args.database),
            column = resolveProperty(detail, args.property);
          if (!isAiColumn(column))
            throw new ToolError(`«${column.name}» no es una propiedad de IA (tipo IA, o selección con IA activada).`);
          await run("updateColumn", {
            id: column.id,
            config: {
              ...column.config,
              aiModel: choice ? { provider: choice.provider === "local" ? "nodus" : choice.provider, model: choice.model } : null,
            },
          });
          return { property: column.name, model: choice ? choiceOut(choice) : "default", ...(warnings.length ? { warnings } : {}) };
        }
        const updated = await run("updateSettings", { [args.use === "description" ? "descriptionModel" : "classificationModel"]: choice });
        return {
          defaults: { description: choiceOut(updated.descriptionModel), classification: choiceOut(updated.classificationModel) },
          ...(warnings.length ? { warnings } : {}),
        };
      },
    ),
  );

  const kit: ToolKit = {
    server,
    ctx,
    writing: options.access !== "read",
    run,
    handler,
    resolveDatabase,
    resolveProperty,
    getRecord,
    viewSearch,
    fetchAll,
    compileFilters,
    statisticSpec,
    runAgreement,
    shapes: {
      filters: filtersSchema,
      filterLogic: z.enum(["and", "or"]).optional(),
      view: viewRef.optional(),
      statistic: statisticShape,
      agreement: agreementShape,
    },
  };
  registerDocumentTools(kit);
  registerImageTools(kit);
  registerTransferTools(kit);
  registerResearchTools(kit);
  registerHeritageTools(kit);
  registerVisualTagTools(kit);
  registerStudioTools(kit);

  if (options.access === "read") return;

  // ── Writing ───────────────────────────────────────────────────────────────
  const valuesSchema = z
    .record(z.string(), z.unknown())
    .describe("{property name or id: plain value}; null clears a cell.");

  server.registerTool(
    "imago_create_database",
    {
      title: "Create a database",
      description:
        "Creates a database. kind chooses its starting properties: images (title, images, author, historical date, location, categories…), sources (books, magazines, albums), works (each photograph once: photographer, date taken, place; its prints and reproductions link to it), people, events, custom (title and images); without kind it starts with a title and an images property.",
      inputSchema: {
        name: z.string().trim().min(1).max(300),
        kind: z.enum(DATABASE_KINDS).optional(),
        icon: z.string().max(40).optional().describe("An icon name from Imago's set (optional)."),
      },
      annotations: WRITE,
    },
    handler("imago_create_database", "write", async (args: { name: string; kind?: DatabaseKind; icon?: string }) => {
      const detail: DatabaseDetail = await run("createDatabase", { name: args.name, ...(args.kind ? { kind: args.kind } : {}) });
      if (args.icon) await run("setDatabaseIcon", { id: detail.database.id, icon: args.icon });
      const list = await listDatabases();
      const fresh = await detailOf(detail.database.id, true);
      return { id: fresh.database.id, shortId: fresh.database.shortId, name: fresh.database.name, properties: fresh.columns.map((c) => describeColumn(c, list)) };
    }),
  );

  server.registerTool(
    "imago_update_database",
    {
      title: "Update a database",
      description: "Renames a database, or changes its icon or kind.",
      inputSchema: {
        database: databaseRef,
        name: z.string().trim().min(1).max(300).optional(),
        icon: z.string().max(40).nullable().optional(),
        kind: z.enum(DATABASE_KINDS).nullable().optional(),
      },
      annotations: WRITE,
    },
    handler("imago_update_database", "write", async (args: { database: string; name?: string; icon?: string | null; kind?: DatabaseKind | null }) => {
      const detail = await resolveDatabase(args.database),
        id = detail.database.id;
      if (args.name) await run("renameDatabase", { id, name: args.name });
      if (args.icon !== undefined) await run("setDatabaseIcon", { id, icon: args.icon });
      if (args.kind !== undefined) await run("setDatabaseKind", { id, kind: args.kind });
      const fresh = await detailOf(id, true);
      return { id, name: fresh.database.name, icon: fresh.database.icon, kind: fresh.database.kind ?? null };
    }),
  );

  server.registerTool(
    "imago_delete_database",
    {
      title: "Delete a database",
      description:
        "Deletes a database with all its records and images. This cannot be undone. Ask the user first, and repeat the database's exact name in confirmName.",
      inputSchema: { database: databaseRef, confirmName: z.string().min(1).max(300) },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_database", "write", async (args: { database: string; confirmName: string }) => {
      const detail = await resolveDatabase(args.database);
      if (args.confirmName.trim() !== detail.database.name.trim())
        throw new ToolError(`confirmName debe ser exactamente «${detail.database.name}».`);
      await run("deleteDatabase", { id: detail.database.id });
      detailCache.delete(detail.database.id);
      return { deleted: { id: detail.database.id, name: detail.database.name, records: detail.database.rowCount } };
    }),
  );

  server.registerTool(
    "imago_add_property",
    {
      title: "Add a property",
      description:
        "Adds a property of any type to a database. options: the choices of a select, status or multi-select. relation: the related database (twoWayName also adds the property on the other side). rollup: aggregates a property of the related records. config: any other setting, as imago_get_database shows it (number format, AI instructions, formula…). A heritage property (buildings, monuments and works with typology and place) is a multi_select with config {heritage: true}; documents go in one of type «documents».",
      inputSchema: {
        database: databaseRef,
        name: z.string().trim().min(1).max(300),
        type: z.enum(COLUMN_TYPE_IDS),
        options: z.array(z.union([z.string().min(1).max(300), z.object({ label: z.string().min(1).max(300), color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional() })])).max(1000).optional(),
        relation: z
          .object({
            targetDatabase: databaseRef,
            twoWayName: z.string().trim().max(200).optional().describe("Name of the twin property on the related database."),
            cardinality: z.enum(["one", "many"]).optional(),
          })
          .optional(),
        rollup: z
          .object({
            relationProperty: propertyRef.describe("A relation property of this database."),
            targetProperty: z.string().min(1).max(300).describe("A property of the related database, or «__title__»."),
            function: z.enum(ROLLUP_FUNCTIONS.map((f) => f.id) as [string, ...string[]]),
          })
          .optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      },
      annotations: WRITE,
    },
    handler("imago_add_property", "write", async (args: any) => {
      const detail = await resolveDatabase(args.database);
      const config: Record<string, unknown> = { ...(args.config ?? {}) };
      if (args.type === "relation") {
        if (!args.relation) throw new ToolError("Una relación necesita «relation.targetDatabase».");
        const target = await resolveDatabase(args.relation.targetDatabase);
        Object.assign(config, {
          relationTargetKind: "db_row",
          relationTargetDatabaseId: target.database.id,
          ...(args.relation.cardinality ? { relationCardinality: args.relation.cardinality } : {}),
          ...(args.relation.twoWayName ? { relationInverseName: args.relation.twoWayName } : {}),
        });
      }
      if (args.type === "rollup") {
        if (!args.rollup) throw new ToolError("Un rollup necesita «rollup».");
        const relation = resolveProperty(detail, args.rollup.relationProperty);
        if (relation.type !== "relation" || !relation.config.relationTargetDatabaseId)
          throw new ToolError(`«${relation.name}» no es una relación con otra base de datos.`);
        const target = await detailOf(relation.config.relationTargetDatabaseId, true);
        Object.assign(config, {
          rollupRelationColumnId: relation.id,
          rollupTargetColumnId: args.rollup.targetProperty === "__title__" ? "__title__" : resolveProperty(target, args.rollup.targetProperty).id,
          rollupFunction: args.rollup.function,
        });
      }
      const column: DatabaseColumn = await run("addColumn", { databaseId: detail.database.id, name: args.name, type: args.type, config });
      if (args.options?.length) {
        if (!columnTypeHasOptions(column.type)) throw new ToolError(`Las propiedades de tipo ${column.type} no tienen opciones.`);
        await run("saveOptions", {
          columnId: column.id,
          options: args.options.map((o: string | { label: string; color?: string | null }, i: number) =>
            typeof o === "string" ? { label: o, color: importedOptionColor(i) } : { label: o.label, color: o.color ?? importedOptionColor(i) },
          ),
        });
      }
      const fresh = await detailOf(detail.database.id, true);
      return describeColumn(fresh.columns.find((c) => c.id === column.id)!, await listDatabases());
    }),
  );

  server.registerTool(
    "imago_update_property",
    {
      title: "Update a property",
      description:
        "Renames a property, changes its configuration (merged into the current one) or edits its options: add, rename or remove them (an option still in use cannot be removed).",
      inputSchema: {
        database: databaseRef,
        property: propertyRef,
        name: z.string().trim().min(1).max(300).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        addOptions: z.array(z.string().min(1).max(300)).max(1000).optional(),
        renameOptions: z.array(z.object({ from: z.string().min(1).max(300), to: z.string().min(1).max(300) })).max(1000).optional(),
        removeOptions: z.array(z.string().min(1).max(300)).max(1000).optional(),
      },
      annotations: WRITE,
    },
    handler("imago_update_property", "write", async (args: any) => {
      const detail = await resolveDatabase(args.database),
        column = resolveProperty(detail, args.property);
      if (args.name || args.config)
        await run("updateColumn", { id: column.id, ...(args.name ? { name: args.name } : {}), ...(args.config ? { config: { ...column.config, ...args.config } } : {}) });
      if (args.addOptions?.length || args.renameOptions?.length || args.removeOptions?.length) {
        if (!columnTypeHasOptions(column.type)) throw new ToolError(`Las propiedades de tipo ${column.type} no tienen opciones.`);
        const find = (label: string) => {
          const option = column.options.find((o) => o.id === label || optionKey(o.label) === optionKey(label));
          if (!option) throw new ToolError(`«${column.name}» no tiene la opción «${label}».`);
          return option;
        };
        const renames = new Map((args.renameOptions ?? []).map((r: { from: string; to: string }) => [find(r.from).id, r.to.trim()]));
        const removed = new Set((args.removeOptions ?? []).map((l: string) => find(l).id));
        const kept = column.options
          .filter((o) => !removed.has(o.id))
          .map((o) => ({ id: o.id, label: (renames.get(o.id) as string | undefined) ?? o.label, color: o.color }));
        const added = (args.addOptions ?? [])
          .filter((l: string) => !kept.some((o) => optionKey(o.label) === optionKey(l)))
          .map((label: string, i: number) => ({ label: label.trim(), color: importedOptionColor(kept.length + i) }));
        await run("saveOptions", { columnId: column.id, options: [...kept, ...added] });
      }
      const fresh = await detailOf(detail.database.id, true);
      return describeColumn(fresh.columns.find((c) => c.id === column.id)!, await listDatabases());
    }),
  );


  server.registerTool(
    "imago_delete_property",
    {
      title: "Delete a property",
      description: "Deletes a property and its values from every record. This cannot be undone: ask the user first.",
      inputSchema: { database: databaseRef, property: propertyRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_property", "write", async (args: { database: string; property: string }) => {
      const detail = await resolveDatabase(args.database),
        column = resolveProperty(detail, args.property);
      await run("deleteColumn", { id: column.id });
      return { deleted: { id: column.id, name: column.name, type: column.type } };
    }),
  );

  server.registerTool(
    "imago_reorder_properties",
    {
      title: "Reorder properties",
      description: "Sets the order of a database's properties. List every property once.",
      inputSchema: { database: databaseRef, properties: z.array(propertyRef).min(1).max(500) },
      annotations: WRITE,
    },
    handler("imago_reorder_properties", "write", async (args: { database: string; properties: string[] }) => {
      const detail = await resolveDatabase(args.database);
      await run("reorderColumns", { databaseId: detail.database.id, columnIds: args.properties.map((p) => resolveProperty(detail, p).id) });
      return { order: (await detailOf(detail.database.id, true)).columns.map((c) => c.name) };
    }),
  );

  server.registerTool(
    "imago_set_link_details",
    {
      title: "Describe a link between two records",
      description:
        "Records where a linked record shows this one (page, figure or plate, caption as printed) and a note, on the link of a relation property: a photograph on page 12 of a book. Both records see the same details. Pass null or \"\" to clear a field; omitted fields keep their value. One step of the history.",
      inputSchema: {
        recordId: z.string().min(1).max(200),
        property: propertyRef.describe("A relation property of the record."),
        linked: z.string().min(1).max(500).describe("The linked record: its id or exact title."),
        page: z.string().max(200).nullable().optional(),
        figure: z.string().max(200).nullable().optional(),
        caption: z.string().max(4000).nullable().optional(),
        note: z.string().max(4000).nullable().optional(),
      },
      annotations: WRITE,
    },
    handler(
      "imago_set_link_details",
      "write",
      async (args: { recordId: string; property: string; linked: string; page?: string | null; figure?: string | null; caption?: string | null; note?: string | null }) => {
        const row = await getRecord(args.recordId),
          detail = await detailOf(row.databaseId, true),
          column = resolveProperty(detail, args.property);
        if (column.type !== "relation") throw new ToolError(`«${column.name}» no es una relación.`);
        const links = row.links?.[column.id] ?? [];
        const matches = links.filter((l) => l.id === args.linked || optionKey(l.title) === optionKey(args.linked));
        if (matches.length !== 1)
          throw new ToolError(
            matches.length
              ? `Varios registros enlazados se titulan «${args.linked}»; usa su id.`
              : `«${args.linked}» no está enlazado por «${column.name}».`,
          );
        const current = matches[0];
        const next = { page: current.page, figure: current.figure, caption: current.caption, note: current.note };
        for (const key of ["page", "figure", "caption", "note"] as const) if (args[key] !== undefined) next[key] = args[key];
        const saved = await run("setLinkDetails", { rowId: row.id, columnId: column.id, targetId: current.id, details: next });
        return { record: { id: row.id, title: row.title }, property: column.name, linked: { id: current.id, title: current.title }, details: saved };
      },
    ),
  );

  // ── Saved views ─────────────────────────────────────────────────────────────
  const viewKind = z.enum(DATABASE_VIEWS).describe(VIEW_KINDS_HELP);
  const viewCriteriaIn = {
    filters: filtersSchema,
    filterLogic: z.enum(["and", "or"]).optional().describe("How the filters combine (default and)."),
    sorts: sortsSchema.optional(),
  };
  const checkKind = (detail: DatabaseDetail, kind: DatabaseViewId) => {
    if (kind === "tree" && !detail.columns.some((c) => c.type === "relation" && c.config.relationTargetDatabaseId === detail.database.id))
      throw new ToolError("La vista de árbol necesita una propiedad de jerarquía (una relación con la misma base).");
  };
  const savedViewOut = async (detail: DatabaseDetail, view: SavedView) => {
    const page: Page = await run("search", {
      databaseIds: [detail.database.id],
      filters: view.criteria.filters,
      filterLogic: view.criteria.filterLogic,
      filterGroups: view.criteria.filterGroups,
      limit: 1,
    });
    return { view: viewOut(detail, view), records: page.total };
  };

  server.registerTool(
    "imago_create_view",
    {
      title: "Save a view",
      description:
        "Saves a view of a database, as the user does from the tabs above it: a name, how it shows the records (table, gallery, map…), and its filters and sort. The view appears as a tab in Imago; the records stay where they are. Filters and sorts work as in imago_query_records. Answers with the view and how many records it shows.",
      inputSchema: { database: databaseRef, name: z.string().trim().min(1).max(200), kind: viewKind.optional().describe(`${VIEW_KINDS_HELP} Default table.`), ...viewCriteriaIn },
      annotations: WRITE,
    },
    handler(
      "imago_create_view",
      "write",
      async (args: { database: string; name: string; kind?: DatabaseViewId; filters?: z.infer<typeof filtersSchema>; filterLogic?: "and" | "or"; sorts?: z.infer<typeof sortsSchema> }) => {
        const detail = await resolveDatabase(args.database);
        const kind = args.kind ?? "table";
        checkKind(detail, kind);
        const view: SavedView = await run("savedViewSave", {
          databaseId: detail.database.id,
          name: args.name,
          view: kind,
          criteria: { filters: compileFilters(detail, args.filters), filterLogic: args.filterLogic ?? "and", filterGroups: [], sorts: compileSorts(detail, args.sorts) },
        });
        return savedViewOut(detail, view);
      },
    ),
  );

  server.registerTool(
    "imago_update_view",
    {
      title: "Change a saved view",
      description:
        "Changes a view the user saved: its name, how it shows the records, its filters or its sort. What is not given stays as it was. «filters» replaces all the view's conditions (groups made in Imago included) and «sorts» its whole sort; an empty list removes them.",
      inputSchema: {
        database: databaseRef,
        view: viewRef,
        name: z.string().trim().min(1).max(200).optional(),
        kind: viewKind.optional(),
        ...viewCriteriaIn,
      },
      annotations: WRITE,
    },
    handler(
      "imago_update_view",
      "write",
      async (args: {
        database: string;
        view: string;
        name?: string;
        kind?: DatabaseViewId;
        filters?: z.infer<typeof filtersSchema>;
        filterLogic?: "and" | "or";
        sorts?: z.infer<typeof sortsSchema>;
      }) => {
        const detail = await resolveDatabase(args.database);
        const current = await resolveView(detail, args.view);
        const kind = args.kind ?? current.view;
        if (args.kind) checkKind(detail, kind);
        const c = current.criteria;
        const view: SavedView = await run("savedViewSave", {
          id: current.id,
          databaseId: detail.database.id,
          name: args.name ?? current.name,
          view: kind,
          criteria: {
            filters: args.filters ? compileFilters(detail, args.filters) : c.filters,
            filterLogic: args.filterLogic ?? c.filterLogic,
            filterGroups: args.filters ? [] : c.filterGroups,
            sorts: args.sorts ? compileSorts(detail, args.sorts) : c.sorts,
          },
        });
        return savedViewOut(detail, view);
      },
    ),
  );

  server.registerTool(
    "imago_delete_view",
    {
      title: "Delete a saved view",
      description: "Deletes a view the user saved. Only the view goes: its records stay in the database. It cannot be undone, so ask the user first.",
      inputSchema: { database: databaseRef, view: viewRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_view", "write", async (args: { database: string; view: string }) => {
      const detail = await resolveDatabase(args.database);
      const view = await resolveView(detail, args.view);
      await run("savedViewDelete", { id: view.id });
      return { deleted: { id: view.id, name: view.name } };
    }),
  );

  server.registerTool(
    "imago_create_records",
    {
      title: "Create records",
      description:
        "Creates records in a database and fills their values (by property name). Option labels that do not exist yet are added unless createMissingOptions is false. Up to 500 records per call.",
      inputSchema: {
        database: databaseRef,
        records: z.array(z.object({ values: valuesSchema })).min(1).max(500),
        createMissingOptions: z.boolean().optional().describe("Default true."),
      },
      annotations: WRITE,
    },
    handler(
      "imago_create_records",
      "write",
      async (args: { database: string; records: { values: Record<string, unknown> }[]; createMissingOptions?: boolean }) => {
        const detail = await resolveDatabase(args.database);
        // Every name and value is checked before any record is created.
        const encoded = await encodeValues(detail.database.id, args.records.map((r) => r.values ?? {}), args.createMissingOptions !== false);
        const ids: string[] = await run("createRows", { databaseId: detail.database.id, count: args.records.length });
        try {
          await writeCells(encoded.flatMap((cells, i) => cells.map((c) => ({ rowId: ids[i], columnId: c.columnId, value: c.value }))));
        } catch (error) {
          await run("deleteRows", { ids }).catch(() => {});
          throw error;
        }
        const created = ids.map((id, i) => ({ id, written: encoded[i].map((c) => c.name) }));
        return { created: created.length, records: created };
      },
    ),
  );

  server.registerTool(
    "imago_update_records",
    {
      title: "Update records",
      description:
        "Changes values of existing records (by property name; null clears). Option labels that do not exist yet are added unless createMissingOptions is false. Up to 500 records per call.",
      inputSchema: {
        updates: z.array(z.object({ recordId: z.string().min(1).max(200), values: valuesSchema })).min(1).max(500),
        createMissingOptions: z.boolean().optional().describe("Default true."),
      },
      annotations: WRITE,
    },
    handler(
      "imago_update_records",
      "write",
      async (args: { updates: { recordId: string; values: Record<string, unknown> }[]; createMissingOptions?: boolean }) => {
        const rows: RecordRow[] = [];
        for (const update of args.updates) rows.push(await getRecord(update.recordId));
        const byDatabase = new Map<string, number[]>();
        rows.forEach((row, i) => (byDatabase.get(row.databaseId) ?? byDatabase.set(row.databaseId, []).get(row.databaseId)!).push(i));
        const cells: Cell[] = [];
        const done: { id: string; written: string[] }[] = rows.map((row) => ({ id: row.id, written: [] }));
        for (const [databaseId, indexes] of byDatabase) {
          const encoded = await encodeValues(databaseId, indexes.map((i) => args.updates[i].values ?? {}), args.createMissingOptions !== false);
          indexes.forEach((index, k) => {
            done[index].written = encoded[k].map((c) => c.name);
            cells.push(...encoded[k].map((c) => ({ rowId: rows[index].id, columnId: c.columnId, value: c.value })));
          });
        }
        await writeCells(cells);
        return { updated: done.length, records: done };
      },
    ),
  );

  server.registerTool(
    "imago_delete_records",
    {
      title: "Delete records",
      description: "Deletes records and their images in Imago. This cannot be undone: ask the user first.",
      inputSchema: { recordIds: z.array(z.string().min(1).max(200)).min(1).max(5000) },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_records", "write", async ({ recordIds }: { recordIds: string[] }) => {
      for (const id of recordIds) await getRecord(id);
      await run("deleteRows", { ids: recordIds });
      return { deleted: recordIds.length };
    }),
  );

  server.registerTool(
    "imago_import_images",
    {
      title: "Import images",
      description:
        "Imports image files or folders from this computer into a database: all to one record with recordId; otherwise matched to existing records by file name when possible, otherwise one new record per image (createRecords). storage copy keeps a copy inside Imago (default); link points at the original files. Runs as a background task: follow it with imago_list_jobs.",
      inputSchema: {
        database: databaseRef,
        recordId: z.string().min(1).max(200).optional().describe("Add every image to this record of the database."),
        paths: z.array(z.string().min(1).max(4000)).min(1).max(10000).describe("Absolute paths of image files or folders."),
        property: propertyRef.optional().describe("The images property to fill (the first one when omitted)."),
        storage: z.enum(["copy", "link"]).optional(),
        createRecords: z.boolean().optional().describe("Create a record for each image without a match (default true)."),
      },
      annotations: WRITE,
    },
    handler("imago_import_images", "write", async (args: { database: string; recordId?: string; paths: string[]; property?: string; storage?: "copy" | "link"; createRecords?: boolean }) => {
      const detail = await resolveDatabase(args.database);
      const column = args.property ? resolveProperty(detail, args.property) : undefined;
      const row = args.recordId ? await getRecord(args.recordId) : null;
      if (row && row.databaseId !== detail.database.id) throw new ToolError(`El registro «${args.recordId}» no es de «${detail.database.name}».`);
      // The window passes paths chosen in a dialog; here they come from the tool's own schema.
      const plan: ImagePlan = await ctx.call("imagePreview", { databaseId: detail.database.id, paths: args.paths, ...(column ? { columnId: column.id } : {}) });
      if (!plan.matches.length) throw new ToolError("No hay imágenes compatibles en esas rutas.");
      const target = (m: ImagePlan["matches"][number]) => row?.id ?? (m.status === "safe" ? m.rowId : null);
      const matched = plan.matches.filter(target).length;
      const jobId = await run("importImages", {
        token: plan.token,
        storage: args.storage ?? "copy",
        createUnmatched: args.createRecords !== false,
        ...(plan.columnId ? { columnId: plan.columnId } : {}),
        assignments: plan.matches.map((m) => ({ pathToken: m.pathToken, rowId: target(m) })),
      });
      return {
        jobId,
        files: plan.files,
        matchedToRecords: matched,
        newRecords: args.createRecords !== false ? plan.matches.length - matched : 0,
      };
    }),
  );

  server.registerTool(
    "imago_annotate_image",
    {
      title: "Annotate an image",
      description: "Marks a region (fractions 0–1 of the image; w = h = 0 for a point) on an image with a note and tags, or edits an annotation by its id.",
      inputSchema: {
        imageId: z.string().min(1).max(200),
        annotationId: z.string().min(1).max(200).optional(),
        region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) }),
        note: z.string().max(20000),
        tags: z.array(z.string().max(120)).max(50).optional(),
        color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
      },
      annotations: WRITE,
    },
    handler("imago_annotate_image", "write", async (args: any) =>
      run("annotationSave", {
        ...(args.annotationId ? { id: args.annotationId } : {}),
        assetId: args.imageId,
        ...args.region,
        note: args.note,
        tags: args.tags ?? [],
        ...(args.color !== undefined ? { color: args.color } : {}),
      }),
    ),
  );

  server.registerTool(
    "imago_delete_annotation",
    {
      title: "Delete an annotation",
      description: "Removes an annotated region from an image.",
      inputSchema: { annotationId: z.string().min(1).max(200) },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_annotation", "write", async ({ annotationId }: { annotationId: string }) => {
      await run("annotationDelete", { id: annotationId });
      return { deleted: annotationId };
    }),
  );


  for (const [name, command] of [
    ["imago_undo", "undo"],
    ["imago_redo", "redo"],
  ] as const)
    server.registerTool(
      name,
      {
        title: command === "undo" ? "Undo" : "Redo",
        description:
          command === "undo"
            ? "Reverts the last change to values made in Imago (a whole tool call, or an edit in the window), as the Undo button does. Returns how many cells it changed. Deleted records, properties and databases do not come back."
            : "Applies again the last change that was undone.",
        inputSchema: {},
        annotations: WRITE,
      },
      handler(name, "write", async () => ({ changes: await run(command, { scope: "all" }) })),
    );
}
