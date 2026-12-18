import { z } from "zod";
import { DATABASE_VIEWS, SAVED_VIEW_NAME_LIMIT } from "./savedViews";
import { backupPreferencesSchema } from "./backups";
import { updatePreferencesSchema } from "./updates";
import { DATABASE_KINDS, isDatabaseColumnType } from "./databases";
import { isDatabaseIconValue } from "./databaseIcons";
import { FILTER_LABELS } from "./viewCriteria";
import { externalHttpsUrl } from "./externalLinks";
import { LANGUAGES } from "./language";
import { CHAT_EFFORTS } from "./chatReasoning";
import { API_PARALLEL_MAX, API_PARALLEL_MIN } from "./apiParallel";
import { CHAT_PROMPT_NAME_LIMIT, CHAT_PROMPT_TEXT_LIMIT } from "./chat";
import { CHART_TYPES } from "./chartExport";
import type { PropertyFilterGroup, PropertyFilterOp } from "./imago";
const id = z.string().min(1).max(200);
const authorityLink = z
  .object({
    source: z.enum(["wikidata", "iconclass"]),
    id: z.string().min(1).max(80),
    label: z.string().max(500),
    description: z.string().max(1000).nullable(),
    uri: z.string().url().max(300),
    ulan: z.string().max(40).nullable().optional(),
    tgn: z.string().max(40).nullable().optional(),
    aat: z.string().max(40).nullable().optional(),
    iconclass: z.string().max(120).nullable().optional(),
    coordinates: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable().optional(),
    born: z.number().int().nullable().optional(),
    died: z.number().int().nullable().optional(),
    kind: z.enum(["person", "place", "subject", "other"]).optional(),
    instances: z.array(z.string().regex(/^Q\d+$/)).max(20).optional(),
    partOf: z.array(z.string().regex(/^Q\d+$/)).max(20).optional(),
  })
  .strict();
const name = z.string().trim().min(1).max(300);
const ids = z.array(id).max(100000);
const type = z.string().refine(isDatabaseColumnType);
const value = z.string().max(1_000_000).nullable();
/** An operation of the image workshop: its tool and plain numeric or point parameters. */
const workshopPoint = z.tuple([z.number().min(-1).max(2), z.number().min(-1).max(2)]);
const workshopOp = z
  .object({
    tool: z.enum(["adjust", "levels", "curve", "sharpen", "denoise", "descreen", "clahe", "rotate", "crop", "straighten", "invert", "grayscale", "edges", "falsecolor", "channel"]),
  })
  .catchall(z.union([z.number().min(-1000).max(1000), z.boolean(), z.string().max(20), z.array(z.union([workshopPoint, z.tuple([z.number().min(0).max(255), z.number().min(0).max(255)]), z.null()])).max(16)]));
export const providerSchema = z.enum([
  "anthropic",
  "openai",
  "openrouter",
  "gemini",
  "groq",
  "cerebras",
  "deepseek",
  "xiaomi",
  "ollama",
  "lmstudio",
  "custom",
]);
const choice = z
  .object({ provider: z.enum(["local", ...providerSchema.options]), model: id })
  .strict();
const chatMode = z.enum(["fast", "extended"]);

const filter = z
  .object({
    id: id.optional(),
    disabled: z.boolean().optional(),
    databaseId: id.optional(),
    columnId: id,
    columnIds: z.array(id).min(1).max(100).optional(),
    groupId: id.optional(),
    op: z.enum(
      Object.keys(FILTER_LABELS) as [PropertyFilterOp, ...PropertyFilterOp[]],
    ),
    value: z.union([
      z.string().max(10000),
      z.array(z.string().max(10000)).max(1000),
    ]),
  })
  .strict();
const sort = z
  .object({
    columnId: id,
    direction: z.enum(["asc", "desc"]),
    empty: z.enum(["first", "last"]).optional(),
    by: z.enum(["label", "position", "count"]).optional(),
  })
  .strict();
function groupSchema(depth: number): z.ZodType<PropertyFilterGroup> {
  return z
    .object({
      id,
      logic: z.enum(["and", "or"]),
      filters: z.array(filter).max(100),
      groups:
        depth < 2
          ? z
              .array(groupSchema(depth + 1))
              .max(20)
              .optional()
          : z.array(z.never()).max(0).optional(),
    })
    .strict();
}
const groups = z
  .array(groupSchema(0))
  .max(20)
  .refine((items) => {
    const count = (items: PropertyFilterGroup[]): number =>
      items.reduce(
        (n, item) => n + item.filters.length + 1 + count(item.groups ?? []),
        0,
      );
    return count(items) <= 150;
  }, "Demasiadas condiciones de filtro.");
/** One chat turn, checked in the main process before anything is sent. */
export const chatTurnSchema = z
  .object({
    conversationId: id,
    question: z.string().max(20000),
    databaseIds: z.array(id).min(1).max(50),
    viewIds: z.array(id).max(200).optional(),
    criteria: z
      .object({
        databaseId: id,
        name: z.string().max(200),
        filters: z.array(filter).max(100),
        filterLogic: z.enum(["and", "or"]),
        filterGroups: groups,
      })
      .strict()
      .nullable()
      .optional(),
    model: choice,
    mode: chatMode,
    effort: z.enum(CHAT_EFFORTS).optional(),
    systemPromptId: id.nullable().optional(),
    concilium: z
      .object({
        chairman: z.number().int().min(0).max(4),
        members: z
          .array(z.object({ model: choice, effort: z.enum(CHAT_EFFORTS).optional() }).strict())
          .min(2)
          .max(5),
      })
      .strict()
      .nullable()
      .optional(),
    regenerate: z.boolean().optional(),
    web: z.boolean().optional(),
  })
  .strict();
export const searchSchema = z
  .object({
    databaseIds: ids.optional(),
    query: z.string().max(10000).optional(),
    mode: z.enum(["literal", "semantic", "hybrid"]).optional(),
    match: z.enum(["words", "phrase", "partial"]).optional(),
    filters: z.array(filter).max(100).optional(),
    filterLogic: z.enum(["and", "or"]).optional(),
    filterGroups: groups.optional(),
    sorts: z.array(sort).max(8).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).max(100000000).optional(),
    sortColumn: id.optional(),
    descending: z.boolean().optional(),
    imageToken: id.optional(),
    similarAssetId: id.optional(),
    semanticWeight: z.number().min(0).max(1).optional(),
    semanticSources: z.enum(["both", "images", "text"]).optional(),
    semanticLimit: z.number().int().min(1).max(5000).optional(),
  })
  .strict();
const chart = z.enum(["bar", "column", "line", "heatmap", "table"]).optional();
const limit = z.number().int().min(2).max(60).optional();
/** Heritage properties: count elements, their types or their groups; parts in their wholes. */
const heritageLevel = z.enum(["element", "type", "group"]).optional();
const includeParts = z.boolean().optional();
/** Statistics: the property that gathers records into groups, counted besides the records. */
const groupColumnId = id.optional();
const chartText = z.string().max(5000),
  chartColor = z.string().regex(/^#[0-9a-f]{6}$/i);
/** A chart ready to draw (shared/chartExport.ts), as it reaches the export. */
const resolvedChart = z
  .object({
    type: z.enum(CHART_TYPES),
    unit: z.enum(["count", "percent", "number"]),
    diverging: z.boolean(),
    ordinal: z.boolean(),
    items: z.array(z.object({ key: chartText, label: chartText }).strict()).max(2000),
    itemsName: chartText,
    series: z
      .array(z.object({ key: chartText, label: chartText, color: chartColor, values: z.array(z.number().nullable()).max(2000) }).strict())
      .max(200),
    itemColors: z.array(chartColor).max(2000).nullable(),
    ramp: z.array(chartColor).length(7),
    title: chartText,
    subtitle: chartText,
    note: chartText,
    itemsTitle: chartText,
    valuesTitle: chartText,
    legend: z.enum(["none", "top", "bottom", "right"]),
    labels: z.boolean(),
    grid: z.boolean(),
    decimals: z.number().int().min(0).max(4),
    font: z.string().min(1).max(100),
    fontSize: z.number().min(4).max(40),
    width: z.number().min(3).max(60),
    height: z.number().min(3).max(60).nullable(),
    transparent: z.boolean(),
  })
  .strict();
export const statSpec = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("frequency"), columnId: id, // More than a screen shows: an export can take them.
      limit: z.number().int().min(2).max(200).optional(), chart, heritageLevel, includeParts, groupColumnId, count: z.enum(["records", "appearances"]).optional() }).strict(),
  z
    .object({
      kind: z.literal("crosstab"),
      rowColumnId: id,
      colColumnId: id,
      limit,
      measure: z.enum(["count", "row", "residual"]).optional(),
      chart,
      heritageLevel,
      includeParts,
      groupColumnId,
    })
    .strict(),
  z.object({ kind: z.literal("cooccurrence"), columnId: id, limit, chart, heritageLevel, includeParts, groupColumnId }).strict(),
  z
    .object({
      kind: z.literal("trend"),
      yearColumnId: id,
      seriesColumnId: id.nullable().optional(),
      bucket: z.enum(["year", "decade"]).optional(),
      limit,
      chart,
      heritageLevel,
      includeParts,
      groupColumnId,
    })
    .strict(),
  z
    .object({
      kind: z.literal("numeric"),
      columnId: id,
      bins: z.number().int().min(2).max(60).optional(),
      chart,
      groupColumnId,
    })
    .strict(),
]);
export const automationRuleSchema = z
  .object({
    id,
    name,
    databaseId: id,
    enabled: z.boolean(),
    trigger: z.enum(["created", "changed", "manual", "schedule"]),
    watchColumnId: id.nullable(),
    intervalMinutes: z.number().int().min(5).max(525600),
    filters: z.array(filter).max(30),
    filterGroups: groups.optional(),
    filterLogic: z.enum(["and", "or"]).optional(),
    actions: z
      .array(
        z.discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("set"),
              columnId: id,
              value,
              overwrite: z.boolean(),
            })
            .strict(),
          z
            .object({
              kind: z.literal("copy"),
              columnId: id,
              sourceColumnId: id,
              overwrite: z.boolean(),
            })
            .strict(),
          z
            .object({
              kind: z.literal("analyze"),
              columnIds: z.array(id).min(1).max(30),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(10),
  })
  .strict();
export const settingsSchema = z
  .object({
    embeddingModel: z.enum([
      "embeddinggemma2-onnx",
      "harrier-oss-v1-0.6b-q8_0",
      "embeddinggemma2",
      "api-embedding",
    ]),
    embeddingApi: z
      .object({
        provider: z.enum(["gemini", "openai", "openrouter", "ollama", "lmstudio", "custom"]),
        model: z.string().trim().min(1).max(300),
        dimensions: z.number().int().min(64).max(4096),
      })
      .strict()
      .optional(),
    visionBudget: z.union([z.literal(70), z.literal(140), z.literal(280)]).optional(),
    indexQualityChosen: z.boolean().optional(),
    autoIndex: z
      .object({ local: z.boolean().optional(), api: z.boolean().optional() })
      .strict()
      .optional(),
    /** Introduction and guided tour already seen (their version). */
    welcomeVersion: z.number().int().min(0).max(1000).optional(),
    whatsNewVersion: z.string().regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/).optional(),
    tourVersion: z.number().int().min(0).max(1000).optional(),
    mode: z.enum(["light", "dark", "system"]),
    theme: z.string().max(100),
    accent: z.string().regex(/^#[0-9a-f]{6}$/i),
    language: z.enum(LANGUAGES),
    profile: z.enum(["light", "balanced", "advanced"]),
    dimensions: z.union([z.literal(256), z.literal(512), z.literal(768)]),
    python: z.string().min(1).max(2000),
    device: z.enum(["cpu", "mps", "cuda"]),
    visionModel: id,
    descriptionModel: choice,
    classificationModel: choice,
    remoteEnabled: z.boolean(),
    apiProfiles: z.partialRecord(
      providerSchema,
      z
        .object({
          baseUrl: z.string().max(2000),
          models: z.array(id).max(10000),
        })
        .strict(),
    ),
    apiDelayMs: z.number().int().min(0).max(60000),
    imageModels: z.array(z.string().max(400)).max(200).optional(),
    citationTemplates: z.record(id, z.string().max(1000)).optional(),
    favoriteImageModels: z.array(z.string().max(400)).max(200).optional(),
    aiUserPresets: z
      .array(
        z
          .object({
            id: z.string().min(1).max(100),
            name: z.string().trim().min(1).max(120),
            prompt: z.string().trim().min(1).max(8000),
            output: z.enum(["text", "tags"]),
          })
          .strict(),
      )
      .max(200)
      .optional(),
    watermark: z
      .object({
        enabled: z.boolean(),
        text: z.string().max(80),
        position: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]),
      })
      .strict()
      .optional(),
    upscale: z
      .object({
        profile: z.enum(["auto", "full", "balanced", "low", "minimum", "cpu"]).optional(),
        scale: z.union([z.literal(2), z.literal(4)]).optional(),
        creativity: z.number().int().min(0).max(8).optional(),
        fit: z.boolean().optional(),
        maxOutputSide: z.number().int().min(1024).max(16384).optional(),
        measured: z.partialRecord(z.enum(["full", "balanced", "low", "minimum", "cpu"]), z.number().min(0).max(36000)).optional(),
        engine: z.enum(["local", "api"]).optional(),
        apiModel: z.string().max(400).optional(),
        favorites: z.array(z.string().max(400)).max(200).optional(),
        maxPrice: z.number().min(0).max(100).nullable().optional(),
      })
      .strict()
      .optional(),
    parallelJobs: z.number().int().min(1).max(4),
    apiParallel: z.number().int().min(API_PARALLEL_MIN).max(API_PARALLEL_MAX).optional(),
    fieldEquivalences: z
      .array(
        z
          .object({
            id,
            name,
            columnIds: z.array(id).min(1).max(100),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
/** «Antes y ahora»: a composition as the page sends it. */
const unit = z.number().min(-2).max(3);
const thenNowSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asset"), assetId: id }).strict(),
  z.object({ kind: z.literal("file"), hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
const thenNowPoint = z.tuple([unit, unit]);
const thenNowComposition = z
  .object({
    id: id,
    name: z.string().max(300),
    layers: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            source: thenNowSource,
            width: z.number().int().min(1).max(200000),
            height: z.number().int().min(1).max(200000),
            label: z.string().max(80),
            caption: z.string().max(500),
            credit: z.string().max(500),
            points: z.array(z.object({ ref: thenNowPoint, img: thenNowPoint }).strict()).max(24),
          })
          .strict(),
      )
      .max(6),
    compare: z
      .object({
        mode: z.enum(["divider", "opacity", "lens", "blink", "side", "sequence"]),
        a: z.number().int().min(0).max(5),
        b: z.number().int().min(0).max(5),
        split: unit,
        angle: z.number().min(-180).max(180),
        feather: z.number().min(0).max(1),
        line: z.boolean(),
        opacity: unit,
        lens: z.number().min(0.02).max(0.6),
        time: z.number().min(0).max(5),
        crop: z.boolean(),
      })
      .strict(),
    design: z
      .object({
        template: z.enum(["divider", "diptych", "window", "fade", "grid", "strip", "cutout"]),
        frame: z.enum(["none", "line", "mat", "polaroid", "archive", "dark"]),
        font: z.enum(["serif", "sans", "mono"]),
        title: z.string().max(300),
        subtitle: z.string().max(300),
        labels: z.boolean(),
        credits: z.boolean(),
        size: z.number().int().min(256).max(6000),
        split: unit,
        angle: z.number().min(-180).max(180),
        line: z.boolean(),
        orientation: z.enum(["auto", "row", "column"]),
        window: z.object({ x: unit, y: unit, w: unit, h: unit }).strict(),
        a: z.number().int().min(0).max(5),
        b: z.number().int().min(0).max(5),
        cutout: z
          .object({
            shape: z.enum(["rect", "ellipse", "lasso"]),
            box: z.object({ x: unit, y: unit, w: unit, h: unit }).strict(),
            points: z.array(thenNowPoint).max(400),
            opacity: z.number().min(0).max(1),
            feather: z.number().min(0).max(0.5),
            outline: z.boolean(),
          })
          .strict()
          // Compositions saved before cutouts existed.
          .optional(),
      })
      .strict(),
    createdAt: z.string().max(40),
    updatedAt: z.string().max(40),
  })
  .strict();
export const schemas: Record<string, z.ZodTypeAny> = {
  updateStatus:z.undefined(),updateConfigure:updatePreferencesSchema,updateCheck:z.undefined(),updateDownload:z.undefined(),updateInstall:z.union([z.undefined(),z.object({password:z.string().min(8).max(1024).optional()}).strict()]),
  reloadInterface:z.undefined(),
  backupStatus:z.undefined(), backupChooseFolder:z.undefined(), backupRun:z.union([z.undefined(),z.object({password:z.string().min(8).max(1024).optional()}).strict()]), backupPickRestore:z.undefined(),
  backupConfigure:backupPreferencesSchema,
  backupSetPassword:z.object({password:z.string().min(8).max(1024)}).strict(),
  backupInspect:z.object({token:id,password:z.string().max(1024).optional()}).strict(),
  backupRestore:z.object({token:id,password:z.string().max(1024).optional(),replace:z.boolean(),restoreCredentials:z.boolean()}).strict(),
  backupVerify:z.object({id,password:z.string().max(1024).optional()}).strict(),
  backupArchive:z.object({id,archived:z.boolean()}).strict(),
  backupReveal:z.object({id:id.optional()}).strict(),
  embeddingApiProbe: z
    .object({
      provider: z.enum(["gemini", "openai", "openrouter", "ollama", "lmstudio", "custom"]),
      model: z.string().trim().min(1).max(300),
      dimensions: z.number().int().min(64).max(4096),
    })
    .strict(),
  inferenceDiagnostics: z.undefined(),
  modelPreparation: z.undefined(),
  prepareModels: z.object({ consent: z.literal(true) }).strict(),
  probeExperimentalPython: z.undefined(),
  announcementsList: z.undefined(),
  announcementsMarkRead: z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }).strict(),
  announcementsClear: z.undefined(),
  announcementsConfigure: z.object({ enabled: z.boolean() }).strict(),
  announcementsRefresh: z.undefined(),
  latestCitation: z.undefined(),
  // A work or a PDF page of the user's Zotero library, opened in Zotero.
  openZotero: z
    .object({
      library: z.string().regex(/^(users\/0|groups\/\d{1,12})$/),
      key: z.string().regex(/^[A-Z0-9]{8}$/),
      page: z.number().int().min(1).max(100_000).optional(),
    })
    .strict(),
  openExternalLink: z
    .object({
      url: z
        .string()
        .max(4000)
        .refine((value) => externalHttpsUrl(value) !== null),
    })
    .strict(),
  agreementRun: searchSchema
    .pick({ filters: true, filterLogic: true, filterGroups: true })
    .extend({
      databaseId: id,
      config: z
        .object({
          raters: z
            .array(
              z
                .object({
                  columnId: id,
                  label: name,
                  model: z.string().max(1000),
                  prompt: z.string().max(30000),
                })
                .strict(),
            )
            .min(1)
            .max(8),
          referenceId: id.optional(),
          mode: z.enum(["nominal", "multilabel"]),
          delimiter: z.string().max(10),
          ignoreCase: z.boolean(),
          placeholdersMissing: z.boolean().optional(),
          emptySetValid: z.boolean(),
          imagesOnly: z.boolean(),
          cohort: z.enum(["pairwise", "complete"]),
          aliases: z
            .array(
              z
                .object({
                  columnId: id,
                  from: z.string().trim().min(1).max(500),
                  to: z.string().trim().min(1).max(500),
                })
                .strict(),
            )
            .max(500),
          weight: z.enum(["none", "linear", "quadratic"]),
          categoryOrder: z.array(z.string().trim().min(1).max(500)).max(100),
          notes: z.string().max(30000),
        })
        .strict(),
    })
    .strict(),
  agreementList: z.object({ databaseId: id }).strict(),
  decisionsGet: z.object({ databaseId: id }).strict(),
  decisionsSave: z.object({ databaseId: id, markdown: z.string().max(1_000_000) }).strict(),
  agreementSave: z.object({ token: id, name }).strict(),
  agreementLoad: z.object({ id }).strict(),
  agreementDelete: z.object({ id }).strict(),
  agreementExport: z
    .object({ token: id, format: z.enum(["json", "csv"]) })
    .strict(),
  mapRecords: searchSchema
    .pick({ filters: true, filterLogic: true, filterGroups: true, sorts: true })
    .extend({ databaseId: id, columnId: id, fallbackColumnId: id.nullable().optional() })
    .strict(),
  heritageMap: searchSchema
    .pick({ filters: true, filterLogic: true, filterGroups: true, sorts: true })
    .extend({ databaseId: id, columnId: id, includeParts: z.boolean() })
    .strict(),
  propertyChoices: z
    .object({
      columnIds: z.array(id).min(1).max(100),
      query: z.string().max(300).optional(),
      offset: z.number().int().min(0).max(100000).optional(),
      selected: z.array(z.string().max(10000)).max(1000).optional(),
    })
    .strict(),
  searchPlaces: z.object({ query: z.string().trim().max(200) }).strict(),
  openMapAttribution: z.undefined(),
  status: z.undefined(),
  mcpStatus: z.undefined(),
  mcpConfigure: z
    .object({
      enabled: z.boolean().optional(),
      port: z.number().int().min(1024).max(65535).optional(),
      access: z.enum(["read", "write", "admin"]).optional(),
    })
    .strict(),
  mcpRegenerateToken: z.undefined(),
  mcpTunnelStatus: z.undefined(),
  mcpTunnelConnect: z
    .object({ tunnelId: z.string().trim().regex(/^tunnel_[0-9a-f]{32}$/), apiKey: z.string().trim().max(1000).optional() })
    .strict(),
  mcpTunnelDisconnect: z.undefined(),
  mcpTunnelForget: z.undefined(),
  mcpTunnelDiagnostics: z.undefined(),
  listDatabases: z.undefined(),
  createDatabase: z.object({ name, kind: z.enum(DATABASE_KINDS).optional() }).strict(),
  convertToRelation: z
    .object({
      id,
      targetDatabaseId: id,
      matchColumnId: id.nullable().optional(),
      keepCopy: z.boolean().optional(),
      createMissing: z.boolean().optional(),
      inverseName: z.string().trim().max(200).nullable().optional(),
      apply: z.boolean(),
    })
    .strict(),
  pairRelation: z.object({ columnId: id, name: z.string().trim().max(200) }).strict(),
  unpairRelation: z.object({ columnId: id }).strict(),
  linkedRecords: z.object({ rowId: id, includePhotos: z.boolean().optional() }).strict(),
  setLinkDetails: z
    .object({
      rowId: id,
      columnId: id,
      targetId: id,
      details: z
        .object({
          page: z.string().max(200).nullable().optional(),
          figure: z.string().max(200).nullable().optional(),
          caption: z.string().max(4000).nullable().optional(),
          note: z.string().max(4000).nullable().optional(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  setRelationPlace: z.object({ columnId: id, place: z.boolean() }).strict(),
  setDatabaseKind: z.object({ id, kind: z.enum(DATABASE_KINDS).nullable() }).strict(),
  setDatabaseIcon: z
    .object({ id, icon: z.string().max(40).refine(isDatabaseIconValue, "Icono desconocido.").nullable() })
    .strict(),
  renameDatabase: z.object({ id, name }).strict(),
  reorderDatabases: z.object({ ids: z.array(id).min(1).max(10000) }).strict(),
  deleteDatabase: z.object({ id }).strict(),
  detail: z.object({ id }).strict(),
  pageDocument: z.object({ rowId: id, columnId: id }).strict(),
  automationList: z.object({ databaseId: id }).strict(),
  automationHistory: z.object({ databaseId: id }).strict(),
  automationSave: automationRuleSchema,
  automationDelete: z.object({ id }).strict(),
  automationRun: z.object({ id }).strict(),
  addColumn: z
    .object({
      databaseId: id,
      name,
      type,
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  updateColumn: z
    .object({
      id,
      name: name.optional(),
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  deleteColumn: z.object({ id }).strict(),
  convertColumn: z
    .object({ id, type, apply: z.boolean() })
    .strict(),
  duplicateColumn: z
    .object({ id, copy: z.string().trim().min(1).max(40).optional() })
    .strict(),
  columnSummary: z
    .object({
      search: searchSchema,
      columnId: id,
      fn: z.enum([
        "show", "show_unique", "count", "count_values", "count_empty", "count_unique",
        "percent_empty", "percent_not_empty", "sum", "average", "median", "min", "max",
        "range", "earliest_date", "latest_date", "date_range", "checked", "unchecked",
        "percent_checked", "percent_unchecked",
      ]),
    })
    .strict(),
  reorderColumns: z
    .object({ databaseId: id, columnIds: z.array(id).min(1).max(500) })
    .strict(),
  statisticsList: z.object({ databaseId: id }).strict(),
  statisticSave: z
    .object({ id: id.optional(), databaseId: id, name, spec: statSpec })
    .strict(),
  statisticDelete: z.object({ id }).strict(),
  savedViewsList: z.object({ databaseId: id }).strict(),
  savedViewSave: z
    .object({
      id: id.optional(),
      databaseId: id,
      name: z.string().trim().min(1).max(SAVED_VIEW_NAME_LIMIT),
      copy: z.string().trim().min(1).max(40).optional(),
      view: z.enum(DATABASE_VIEWS),
      criteria: z
        .object({
          filters: z.array(filter).max(100),
          filterLogic: z.enum(["and", "or"]),
          filterGroups: groups,
          sorts: z.array(sort).max(8),
        })
        .strict(),
    })
    .strict()
    .refine(({ id, copy }) => !id || !copy),
  savedViewDelete: z.object({ id }).strict(),
  statisticCompute: z.object({ search: searchSchema, spec: statSpec }).strict(),
  detailSearch: z
    .object({
      assetId: id,
      region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.01).max(1), h: z.number().min(0.01).max(1) }).strict(),
      databaseIds: z.array(id).max(50).optional(),
      inside: z.boolean().optional(),
    })
    .strict(),
  neighbourSuggestions: z.object({ databaseId: id, columnId: id, limit: z.number().int().min(1).max(5000).optional() }).strict(),
  neighbourSuggestionsApply: z
    .object({ items: z.array(z.object({ rowId: id, columnId: id, value: z.string().max(100000) }).strict()).min(1).max(5000) })
    .strict(),
  restorationsList: z.object({ assetId: id.optional() }).strict(),
  upscaleStatus: z.object({ refresh: z.boolean().optional() }).strict().optional(),
  upscaleInstall: z.undefined(),
  upscaleUninstall: z.undefined(),
  webSearchStatus: z.undefined(),
  webSearchInstall: z.undefined(),
  webSearchUninstall: z.undefined(),
  upscaleProbe: z.undefined(),
  upscaleEnqueue: z
    .object({
      items: z
        .array(
          z
            .object({
              assetId: id,
              region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.005).max(1), h: z.number().min(0.005).max(1) }).strict().nullable(),
              baseId: id.nullable(),
            })
            .strict(),
        )
        .min(1)
        .max(500),
      scale: z.union([z.literal(2), z.literal(4)]),
      creativity: z.number().int().min(0).max(8),
      fit: z.boolean(),
      maxOutputSide: z.number().int().min(1024).max(16384),
      engine: z
        .union([
          z.object({ kind: z.literal("local") }).strict(),
          z.object({ kind: z.literal("api"), service: z.enum(["fal", "replicate", "stability"]), model: z.string().trim().min(1).max(300), name: z.string().max(300) }).strict(),
        ])
        .optional(),
    })
    .strict(),
  upscalesList: z.object({ assetId: id.optional() }).strict(),
  upscaleActive: z.undefined(),
  workshopPreview: z
    .object({ session: z.string().min(1).max(64), assetId: id, versionId: id.nullable(), ops: z.array(workshopOp).max(60), maxSide: z.number().int().min(256).max(4096).optional() })
    .strict(),
  workshopAnalyze: z.object({ assetId: id, versionId: id.nullable() }).strict(),
  workshopSave: z.object({ assetId: id, versionId: id.nullable(), ops: z.array(workshopOp).min(1).max(60) }).strict(),
  workshopVersions: z.object({ assetId: id }).strict(),
  workshopIntegrity: z.object({ assetId: id }).strict(),
  restorationDelete: z.object({ id }).strict(),
  restorationRun: z
    .object({
      assetId: id,
      region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.005).max(1), h: z.number().min(0.005).max(1) }).strict().nullable(),
      provider: z.union([providerSchema, z.enum(["fal", "replicate"])]),
      model: z.string().trim().min(1).max(300),
      task: z.enum(["restore", "repair", "sharpen", "colorize", "custom"]),
      prompt: z.string().trim().min(1).max(8000),
      context: z.string().max(6000).optional(),
      baseId: id.nullable().optional(),
      keepDetail: z.boolean().optional(),
    })
    .strict(),
  restorationCancel: z.undefined(),
  restorationContext: z.object({ assetId: id }).strict(),
  restorationCheck: z.object({ id }).strict(),
  annotationsExport: z.object({ databaseId: id }).strict(),
  tropyImport: z.undefined(),
  iiifImport: z.object({ url: z.string().url().max(2000).refine((u) => u.startsWith("https://")), perCanvas: z.boolean() }).strict(),
  saveCsv: z.object({ fileName: z.string().trim().min(1).max(200), text: z.string().max(20_000_000) }).strict(),
  saveText: z.object({ fileName: z.string().trim().min(1).max(200), format: z.enum(["md", "json"]), text: z.string().max(60_000_000) }).strict(),
  chartExport: z
    .object({
      format: z.enum(["docx", "svg", "png", "jpeg", "tiff", "pdf", "xlsx"]),
      fileName: z.string().trim().min(1).max(200),
      svg: z.string().min(1).max(20_000_000),
      /** The drawing at the chosen resolution; only the formats that carry pixels need it. */
      png: z.instanceof(Uint8Array).nullable(),
      dpi: z.number().int().min(72).max(1200),
      width: z.number().positive().max(100),
      height: z.number().positive().max(300),
      native: z.boolean(),
      sheet: z.string().regex(/^[^[\]:*?/\\']{1,31}$/),
      chart: resolvedChart,
    })
    .strict(),
  chartCopy: z.object({ png: z.instanceof(Uint8Array), dpi: z.number().int().min(72).max(1200) }).strict(),
  methodologyData: z.object({ databaseIds: z.array(id).min(1).max(100) }).strict(),
  methodologyPdf: z
    .object({
      html: z.string().min(1).max(30_000_000),
      fileName: z.string().trim().min(1).max(200),
      annex: z.string().max(30_000_000).nullable(),
    })
    .strict(),
  platesExport: z
    .object({
      rowIds: z.array(id).min(1).max(500),
      template: z.string().max(1000),
      title: z.string().max(300),
      label: z.string().max(40),
      listTitle: z.string().max(200),
      start: z.number().int().min(1).max(100000),
    })
    .strict(),
  authoritySearch: z
    .object({ source: z.enum(["wikidata", "iconclass"]), query: z.string().trim().min(1).max(250), kind: z.enum(["person", "place", "subject"]).nullable().optional() })
    .strict(),
  authorityLinks: z.object({ columnId: id }).strict(),
  authoritySet: z
    .object({
      columnId: id,
      items: z
        .array(
          z
            .object({
              optionId: id,
              link: authorityLink.nullable(),
            })
            .strict(),
        )
        .max(2000),
    })
    .strict(),
  authorityLocate: z.object({ columnId: id, name: z.string().trim().min(1).max(120) }).strict(),
  heritageElements: z.object({ columnId: id }).strict(),
  heritageSave: z
    .object({
      columnId: id,
      items: z
        .array(
          z
            .object({
              optionId: id,
              parentId: id.nullable(),
              group: z.string().max(40).nullable(),
              type: z.string().max(40).nullable(),
              latitude: z.number().min(-90).max(90).nullable(),
              longitude: z.number().min(-180).max(180).nullable(),
              coordSource: z.enum(["wikidata", "osm", "town", "manual"]).nullable(),
              osm: z.string().max(80).nullable().optional(),
            })
            .strict(),
        )
        .max(5000),
    })
    .strict(),
  heritageCandidates: z
    .object({ items: z.array(z.object({ optionId: id, label: z.string().trim().min(1).max(500) }).strict()).min(1).max(20) })
    .strict(),
  heritageApplyLinks: z
    .object({
      columnId: id,
      items: z
        .array(
          z
            .object({
              optionId: id,
              link: authorityLink,
              group: z.string().max(40).nullable().optional(),
              type: z.string().max(40).nullable().optional(),
              parentId: id.nullable().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(5000),
    })
    .strict(),
  heritageAddElement: z.object({ columnId: id, label: z.string().trim().min(1).max(500), link: authorityLink.nullable() }).strict(),
  heritageSelectDictionary: z.object({ databaseId: id, sourceId: id.nullable() }).strict(),
  heritageSuggest: z
    .object({
      assetId: id,
      columnId: id,
      whole: z.boolean(),
      zones: z.array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) }).strict()).max(6),
      choice,
      allowNew: z.boolean().optional(),
    })
    .strict(),
  heritageApplySuggestions: z.object({
    assetId: id, columnId: id, imageVersion: z.string().length(64), allowNew: z.boolean(),
    items: z.array(z.object({
      optionId: id.nullable(), name: z.string().trim().min(1).max(500), place: z.string().trim().max(120).nullable(),
      box: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.005).max(1), h: z.number().min(0.005).max(1) }).strict().nullable(),
      link: authorityLink.nullable(),
    }).strict()).min(1).max(100),
  }).strict(),
  heritageRowsWith: z.object({ columnId: id, optionId: id, rowIds: z.array(id).max(500) }).strict(),
  heritageAddToRows: z
    .object({
      columnId: id,
      optionId: id,
      items: z.array(z.object({ rowId: id, assetId: id.optional(), box: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) }).strict().nullable().optional() }).strict()).min(1).max(500),
    })
    .strict(),
  heritageInferTypes: z.object({ columnId: id }).strict(),
  heritageApplyPlaces: z
    .object({
      columnId: id,
      items: z
        .array(
          z
            .object({
              optionId: id,
              latitude: z.number().min(-90).max(90),
              longitude: z.number().min(-180).max(180),
              osm: z.string().regex(/^(node|way|relation)\/\d+$/).nullable().optional(),
              town: z.boolean().optional(),
              group: z.string().max(40).nullable().optional(),
              type: z.string().max(40).nullable().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(5000),
    })
    .strict(),
  heritageIdentifyStart: z.object({ columnId: id, source: z.enum(["wikidata", "osm", "town"]) }).strict(),
  heritageJobs: z.object({ columnId: id }).strict(),
  heritageProposals: z.object({ columnId: id, source: z.enum(["wikidata", "osm", "town"]) }).strict(),
  heritageProposalUpdate: z.object({ id, chosen: z.number().int().min(0).max(20).optional(), accepted: z.boolean().optional() }).strict(),
  heritageProposalsAccept: z.object({ ids: z.array(id).max(5000), accepted: z.boolean() }).strict(),
  heritageProposalsDismiss: z.object({ ids: z.array(id).max(5000) }).strict(),
  heritageProposalsApply: z.object({ columnId: id, source: z.enum(["wikidata", "osm", "town"]) }).strict(),
  heritageLinkBatches: z.object({ columnId: id }).strict(),
  heritageRevertBatch: z.object({ id }).strict(),
  valueClusters: z.object({ columnId: id }).strict(),
  valueCounts: z.object({ columnId: id }).strict(),
  valueMerge: z
    .object({ columnId: id, groups: z.array(z.object({ members: z.array(z.string().min(1).max(2000)).min(2).max(500), target: z.string().trim().min(1).max(500) }).strict()).min(1).max(1000) })
    .strict(),
  thenNowList: z.undefined(),
  thenNowGet: z.object({ id }).strict(),
  thenNowSave: thenNowComposition.omit({ id: true, createdAt: true, updatedAt: true }).extend({ id: id.nullable().optional() }).strict(),
  thenNowDelete: z.object({ id }).strict(),
  thenNowImages: z.object({ sources: z.array(thenNowSource).max(60) }).strict(),
  thenNowAddFiles: z.undefined(),
  thenNowCommons: z
    .object({
      photo: z
        .object({
          title: z.string().max(500),
          page: z.string().max(1000),
          thumbnail: z.string().max(1000),
          large: z.string().max(1000),
          latitude: z.number().min(-90).max(90),
          longitude: z.number().min(-180).max(180),
          distance: z.number(),
          author: z.string().max(1000).nullable(),
          license: z.string().max(200).nullable(),
          date: z.string().max(40).nullable(),
        })
        .strict(),
    })
    .strict(),
  thenNowPreview: z.object({ session: z.string().min(1).max(64), composition: thenNowComposition, maxSide: z.number().int().min(256).max(2400).optional() }).strict(),
  thenNowRefine: z.object({ composition: thenNowComposition, layer: z.number().int().min(1).max(5) }).strict(),
  thenNowExport: z
    .object({ composition: thenNowComposition, format: z.enum(["png", "jpeg", "webp", "gif"]), animation: z.enum(["sweep", "fade"]).nullable().optional() })
    .strict(),
  commonsNearby: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radius: z.number().min(10).max(10000).optional() })
    .strict(),
  restorationExport: z
    .object({
      id,
      format: z.enum(["png", "jpeg"]),
      watermark: z.object({ enabled: z.boolean(), text: z.string().max(80), position: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]) }).strict(),
      xmp: z.boolean().optional(),
      history: z.boolean().optional(),
    })
    .strict(),
  variantsStatus: z.object({ databaseIds: z.array(id).max(50).optional() }).strict(),
  variantsPrepare: z.object({ databaseIds: z.array(id).max(50).optional() }).strict(),
  variantFamilies: z
    .object({
      databaseIds: z.array(id).max(50).optional(),
      sensitivity: z.enum(["strict", "balanced", "broad"]),
      // The records of the view on screen (data source and filters): only
      // their images are grouped. Without it, every image in databaseIds.
      search: searchSchema.optional(),
    })
    .strict(),
  circulationSummary: z
    .object({
      databaseIds: z.array(id).max(50).optional(),
      sensitivity: z.enum(["strict", "balanced", "broad"]),
      // The records of the view on screen (data source and filters): only
      // their images are grouped. Without it, every image in databaseIds.
      search: searchSchema.optional(),
    })
    .strict(),
  variantsOf: z.object({ assetId: id, sensitivity: z.enum(["strict", "balanced", "broad"]).optional() }).strict(),
  imageVariants: z.object({ assetId: id, sensitivity: z.enum(["strict", "balanced", "broad"]).optional() }).strict(),
  variantVerdict: z
    .object({
      assetId: id,
      otherAssetId: id,
      verdict: z.enum(["same", "different"]).nullable(),
      kind: z.enum(["copy", "crop", "retouch", "reproduction", "other_take"]).nullable().optional(),
    })
    .strict(),
  workOf: z.object({ rowId: id }).strict(),
  visualTagsList: z.object({ assetId: id }).strict(),
  visualTagsListMany: z.object({ assetIds: z.array(id).max(40) }).strict(),
  visualTagSave: z
    .object({
      id: id.optional(),
      assetId: id,
      dictionaryId: id.nullable().optional(),
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      w: z.number().min(0).max(1),
      h: z.number().min(0).max(1),
      tags: z.array(z.union([
        z.object({ optionId: id }).strict(),
        z.object({ label: z.string().trim().min(1).max(200) }).strict(),
      ])).min(1).max(200).optional(),
      optionId: id.nullable().optional(),
      label: z.string().trim().max(200).nullable().optional(),
    })
    .strict(),
  visualTagDelete: z.object({ id }).strict(),
  visualTagReview: z.object({ assetId: id, reviewed: z.boolean(), dictionaryId: id.nullable().optional() }).strict(),
  visualTagPending: z.object({ databaseId: id, dictionaryId: id.nullable(), rowIds: z.array(id).max(100) }).strict(),
  visualTagUndo: z.object({ assetId: id, dictionaryId: id.nullable() }).strict(),
  visualTagRedo: z.object({ assetId: id, dictionaryId: id.nullable() }).strict(),
  visualTagsSummary: z.object({ databaseId: id }).strict(),
  visualTagDictionary: z.object({ databaseId: id, columnId: id.nullable() }).strict(),
  visualTagModels: z.undefined(),
  visualTagSuggest: z.object({ assetId: id, dictionaryId: id, choice }).strict(),
  visualTagStoredSuggestions: z.object({ assetId: id, dictionaryId: id }).strict(),
  visualTagDiscardSuggestions: z.object({ assetId: id, dictionaryId: id }).strict(),
  visualTagQueued: z.undefined(),
  visualTagQueue: z.object({ dictionaryId: id, choice, assetIds: z.array(id).min(1).max(200) }).strict(),
  visualTagApplySuggestions: z.object({
    assetId: id, dictionaryId: id, choice, imageVersion: z.string().min(1).max(400),
    regions: z.array(z.object({
      x: z.number().min(0).max(1), y: z.number().min(0).max(1),
      w: z.number().min(0.004).max(1), h: z.number().min(0.004).max(1),
      optionIds: z.array(id).min(1).max(200),
      choice: choice.optional(),
    }).strict()).min(1).max(2000),
  }).strict(),
  imageCirculation: z
    .object({
      assetId: id,
      sensitivity: z.enum(["strict", "balanced", "broad"]).optional(),
      fields: z
        .record(id, z.object({ work: id.nullable().optional(), page: id.nullable().optional(), caption: id.nullable().optional() }).strict())
        .refine((value) => Object.keys(value).length <= 50, "Demasiadas bases de datos.")
        .optional(),
    })
    .strict(),
  imageOrigin: z.object({ assetId: id, sourceAssetId: id.nullable() }).strict(),
  createWorkFromFamily: z
    .object({
      assetId: id,
      sensitivity: z.enum(["strict", "balanced", "broad"]).optional(),
      databaseId: id.nullable().optional(),
      title: z.string().trim().max(500).nullable().optional(),
    })
    .strict(),
  imageAppearances: z
    .object({
      assetId: id,
      sensitivity: z.enum(["strict", "balanced", "broad"]).optional(),
      fields: z
        .record(id, z.object({ work: id.nullable().optional(), page: id.nullable().optional(), caption: id.nullable().optional() }).strict())
        .refine((value) => Object.keys(value).length <= 50, "Demasiadas bases de datos.")
        .optional(),
    })
    .strict(),
  appearanceSave: z
    .object({
      id: id.optional(),
      assetId: id,
      work: z.string().trim().min(1).max(500),
      author: z.string().max(500).nullable().optional(),
      year: z.number().int().min(0).max(3000).nullable().optional(),
      page: z.string().max(100).nullable().optional(),
      caption: z.string().max(4000).nullable().optional(),
      note: z.string().max(4000).nullable().optional(),
    })
    .strict(),
  appearanceDelete: z.object({ id }).strict(),
  boardsList: z.undefined(),
  boardGet: z.object({ id }).strict(),
  boardSave: z
    .object({ id: id.optional(), name: z.string().max(200).optional(), assetIds: z.array(id).max(6).optional() })
    .strict(),
  boardDelete: z.object({ id }).strict(),
  compareItems: z.object({ assetIds: z.array(id).max(6) }).strict(),
  annotationsList: z
    .object({ assetId: id.optional(), rowId: id.optional() })
    .strict()
    .refine((v) => !!v.assetId !== !!v.rowId),
  annotationSave: z
    .object({
      id: id.optional(),
      assetId: id,
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      w: z.number().min(0).max(1),
      h: z.number().min(0).max(1),
      note: z.string().max(20000),
      tags: z.array(z.string().max(120)).max(50),
      color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
      kind: z.enum(["rect", "point"]).optional(),
      optionId: id.nullable().optional(),
    })
    .strict(),
  annotationDelete: z.object({ id }).strict(),
  annotationTags: z.object({ databaseId: id }).strict(),
  chatList: z.object({ includeArchived: z.boolean().optional() }).strict(),
  chatGet: z.object({ id }).strict(),
  chatCreate: z
    .object({
      title: z.string().max(300).optional(),
      databaseIds: z.array(id).max(50),
      viewIds: z.array(id).max(200).optional(),
      folderId: id.nullable().optional(),
      model: choice.nullable().optional(),
      mode: chatMode.optional(),
      systemPromptId: id.nullable().optional(),
    })
    .strict(),
  chatUpdate: z
    .object({
      ids: z.array(id).min(1).max(5000),
      title: z.string().max(300).optional(),
      folderId: id.nullable().optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
      databaseIds: z.array(id).max(50).optional(),
      viewIds: z.array(id).max(200).optional(),
      model: choice.nullable().optional(),
      mode: chatMode.optional(),
      systemPromptId: id.nullable().optional(),
    })
    .strict(),
  chatDelete: z.object({ ids: z.array(id).min(1).max(5000) }).strict(),
  restorePointsList: z.undefined(),
  restorePointRestore: z.object({ id: z.string().regex(/^[\w-]{8,120}$/) }).strict(),
  restorePointDelete: z.object({ id: z.string().regex(/^[\w-]{8,120}$/) }).strict(),
  chatPrompts: z.object({}).strict(),
  chatPromptSave: z
    .object({
      id: id.optional(),
      name: z.string().trim().min(1).max(CHAT_PROMPT_NAME_LIMIT),
      instructions: z.string().trim().min(1).max(CHAT_PROMPT_TEXT_LIMIT),
    })
    .strict(),
  chatPromptDelete: z.object({ id }).strict(),
  chatViews: z.object({ databaseIds: z.array(id).max(50) }).strict(),
  chatFolderSave: z
    .object({
      id: id.optional(),
      parentId: id.nullable().optional(),
      name: z.string().trim().max(120).optional(),
      color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
      icon: z.string().max(40).nullable().optional(),
    })
    .strict(),
  chatFolderDelete: z.object({ id }).strict(),
  timelineCandidates: z.object({ databaseId: id }).strict(),
  statisticGroupSuggestion: z.object({ databaseId: id }).strict(),
  timeline: z.object({ search: searchSchema, columnId: id }).strict(),
  visualMap: z.object({ search: searchSchema, colorColumnId: id.nullable().optional() }).strict(),
  network: z
    .object({
      search: searchSchema,
      columnIds: z.array(id).min(2).max(3),
      minWeight: z.number().int().min(1).max(10000).optional(),
      maxNodes: z.number().int().min(10).max(200).optional(),
      yearColumnId: id.nullable().optional(),
      from: z.number().int().min(-3000).max(2200).nullable().optional(),
      to: z.number().int().min(-3000).max(2200).nullable().optional(),
    })
    .strict(),
  saveOptions: z
    .object({
      columnId: id,
      options: z
        .array(
          z
            .object({
              id: id.optional(),
              label: name,
              color: z
                .string()
                .regex(/^#[0-9a-f]{6}$/i)
                .nullable(),
            })
            .strict(),
        )
        .max(10000),
      dropFromCells: z.boolean().optional(),
    })
    .strict(),
  createRow: z.object({ databaseId: id }).strict(),
  createRows: z
    .object({
      databaseId: id,
      count: z.number().int().min(1).max(1000),
    })
    .strict(),
  getRow: z.object({ id }).strict(),
  getRows: z.object({ ids: z.array(id).max(100) }).strict(),
  setCell: z.object({ rowId: id, columnId: id, value }).strict(),
  setCells: z
    .object({ cells: z.array(z.object({ rowId: id, columnId: id, value }).strict()).min(1).max(50000) })
    .strict(),
  clearTableCells: z.object({ databaseId: id, cells: z.array(z.object({ rowId: id, columnId: id }).strict()).min(1).max(50000) }).strict(),
  deleteRows: z.object({ ids }).strict(),
  search: searchSchema,
  csvPreview: z.undefined(),
  csvImport: z
    .object({
      token: id,
      name,
      types: z.array(type).max(500),
      headers: z.array(name).max(500),
      nullMarkersAsEmpty: z.boolean().optional(),
      kind: z.enum(DATABASE_KINDS).optional(),
    })
    .strict(),
  imagePreview: z
    .object({
      databaseId: id,
      columnId: id.optional(),
      referenceColumnId: id.optional(),
      source: z.enum(["files", "folder"]),
      pattern: z.string().max(200).optional(),
      partial: z.boolean().optional(),
    })
    .strict(),
  rematchImages: z
    .object({
      token: id,
      referenceColumnId: id.optional(),
      pattern: z.string().max(200).optional(),
      partial: z.boolean().optional(),
    })
    .strict(),
  importImages: z
    .object({
      token: id,
      storage: z.enum(["copy", "link"]),
      createUnmatched: z.boolean(),
      columnId: id.optional(),
      assignments: z
        .array(z.object({ pathToken: id, rowId: id.nullable() }).strict())
        .max(100000),
    })
    .strict(),
  queryImage: z.undefined(),
  setPrimary: z.object({ id }).strict(),
  deleteImage: z.object({ id }).strict(),
  addDocuments: z.object({ rowId: id, columnId: id }).strict(),
  openDocument: z.object({ id }).strict(),
  deleteDocument: z.object({ id }).strict(),
  documentText: z.object({ id }).strict(),
  searchPassages: z
    .object({
      query: z.string().min(1).max(2000),
      mode: z.enum(["literal", "semantic", "hybrid"]).optional(),
      match: z.enum(["words", "phrase", "any"]).optional(),
      databaseIds: z.array(id).max(500).optional(),
      rowIds: z.array(id).max(5000).optional(),
      documentIds: z.array(id).max(5000).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(100000).optional(),
      perDocument: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  readDocument: z
    .object({
      documentId: id,
      fromIndex: z.number().int().min(0).optional(),
      toIndex: z.number().int().min(0).optional(),
      page: z.number().int().min(1).optional(),
      pages: z.number().int().min(1).max(40).optional(),
    })
    .strict(),
  convertDocumentAgain: z.object({ id }).strict(),
  reassignImage: z.object({ id, rowId: id, columnId: id }).strict(),
  deleteImages: z.object({ ids }).strict(),
  reassignImages: z
    .object({ ids, rowId: id, columnId: id.optional() })
    .strict(),
  relinkImage: z.object({ id }).strict(),
  rotateImage: z.object({ id, direction: z.enum(["left", "right"]) }).strict(),
  flipImage: z.object({ id, axis: z.enum(["horizontal", "vertical"]) }).strict(),
  cropImage: z
    .object({
      id,
      crop: z
        .object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          w: z.number().min(0).max(1),
          h: z.number().min(0).max(1),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  export: z
    .object({
      databaseId: id,
      format: z.enum(["csv", "json", "xlsx"]),
      rowIds: ids.optional(),
    })
    .strict(),
  backup: z.undefined(),
  restore: z.undefined(),
  notionImport: z.undefined(),
  nodusImport: z.undefined(),
  probeRuntime: z.undefined(),
  updateSettings: settingsSchema.partial(),
  jobs: z.undefined(),
  controlJob: z
    .object({ id, action: z.enum(["pause", "resume", "cancel"]) })
    .strict(),
  pauseAllJobs: z.undefined(),
  clearJobs: z.undefined(),
  resumePausedJobs: z.undefined(),
  rebuildText: z.undefined(),
  indexImages: z.object({ databaseIds: ids.optional(), only: z.enum(["records", "images"]).optional() }).strict(),
  startIndexing: z.object({ visionBudget: z.union([z.literal(70), z.literal(140), z.literal(280)]) }).strict(),
  downloadModel: z.object({ id }).strict(),
  importModel: z.object({ id }).strict(),
  deleteModel: z.object({ id }).strict(),
  verifyModel: z.object({ id }).strict(),
  modelLicense: z.object({ id }).strict(),
  analyze: z
    .object({
      rowIds: ids.optional(),
      databaseId: id.optional(),
      columnIds: ids,
      language: z.string().max(100),
      detailed: z.boolean(),
      task: z.enum(["describe", "transcribe"]).optional(),
      overwrite: z.boolean().optional(),
    })
    .strict(),
  provenance: z.object({ rowId: id }).strict(),
  proposals: z.undefined(),
  reviewProposals: z
    .object({ ids, action: z.enum(["accept", "reject"]) })
    .strict(),
  undo: z.object({ scope: z.enum(["all", "proposals"]), databaseId: id.optional(), batchId: id.optional() }).strict(),
  redo: z.object({ scope: z.enum(["all", "proposals"]), databaseId: id.optional(), batchId: id.optional() }).strict(),
  historyState: z.object({ scope: z.enum(["all", "proposals"]), databaseId: id.optional() }).strict(),
  credentialsStatus: z.undefined(),
  setApiKey: z
    .object({ provider: providerSchema, key: z.string().max(10000) })
    .strict(),
  clearApiKey: z.object({ provider: providerSchema }).strict(),
  upscaleServicesStatus: z.undefined(),
  setUpscaleKey: z.object({ service: z.enum(["fal", "replicate", "stability"]), key: z.string().max(10000) }).strict(),
  clearUpscaleKey: z.object({ service: z.enum(["fal", "replicate", "stability"]) }).strict(),
  checkUpscaleKey: z.object({ service: z.enum(["fal", "replicate", "stability"]) }).strict(),
  upscaleApiCatalog: z.object({ refresh: z.boolean().optional(), task: z.enum(["upscale", "restore", "colorize"]).optional() }).strict().optional(),
  listProviderModels: z.object({ provider: providerSchema }).strict(),
  imageModelCatalog: z.object({ refresh: z.boolean().optional() }).strict(),
  savedSearches: z.undefined(),
  warmSearch: z.undefined(),
  documentStats: z.undefined(),
  saveSearch: z.object({ name, input: searchSchema }).strict(),
  removeSearch: z.object({ id }).strict(),
};
export function validateCommand(command: string, input: unknown) {
  if (!Object.hasOwn(schemas, command))
    throw new Error("Operación no permitida");
  return schemas[command].parse(input);
}
