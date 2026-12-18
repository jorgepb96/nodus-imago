// The rest of Imago's workspaces: comparison boards, «Antes y ahora»,
// automations, the AI proposals that wait for review, and the analysis of
// versions of the same photograph.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AutomationAction, AutomationRule, AutomationRun } from "../../shared/automations";
import type { CompareBoard, CompareItem } from "../../shared/compare";
import type { DatabaseDetail } from "../../shared/databases";
import type { Proposal } from "../../shared/imago";
import { mcpCellValue, mcpEncodeValue, mcpFilterLabel } from "../../shared/mcp";
import { DEFAULT_COMPARE, DEFAULT_DESIGN, MAX_LAYERS, type LayerSource, type ThenNowComposition, type ThenNowFile, type ThenNowImage } from "../../shared/thenNow";
import { clip, databaseRef, DESTRUCTIVE, idRef, imageRecord, propertyRef, READ, savedItem, ToolError, WRITE, type ToolKit } from "./kit";
import { readableFile } from "./files";

const IMAGE_FILES = ["jpg", "jpeg", "png", "webp", "tif", "tiff", "heic", "heif", "gif", "bmp", "avif"];
const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);

export function registerStudioTools(kit: ToolKit) {
  const { server, ctx, run, handler, resolveDatabase, resolveProperty, getRecord } = kit;

  // ── Comparison boards ─────────────────────────────────────────────────────
  server.registerTool(
    "imago_list_boards",
    {
      title: "Comparison boards",
      description: "The comparison boards the user saved; with board, the images of one, with their records and dates.",
      inputSchema: { board: z.string().min(1).max(300).optional().describe("Id or exact name.") },
      annotations: READ,
    },
    handler("imago_list_boards", "read", async ({ board }: { board?: string }) => {
      const boards: CompareBoard[] = await run("boardsList");
      if (!board) return { boards: boards.map(({ assetIds, ...b }) => ({ ...b, images: assetIds.length })) };
      const found: CompareBoard & { items: CompareItem[] } = await run("boardGet", { id: savedItem(boards, board, "la mesa").id });
      return {
        id: found.id,
        name: found.name,
        images: found.items.map((i) => ({ imageId: i.assetId, recordId: i.rowId, title: i.title, database: i.databaseName, date: i.date, year: i.year })),
      };
    }),
  );

  // ── Antes y ahora ─────────────────────────────────────────────────────────
  server.registerTool(
    "imago_list_then_now",
    {
      title: "Then and now",
      description: "The «Antes y ahora» compositions: photographs of one place aligned and compared. With compositionId, one in full: its images, the points that align them and its design.",
      inputSchema: { compositionId: idRef.optional() },
      annotations: READ,
    },
    handler("imago_list_then_now", "read", async ({ compositionId }: { compositionId?: string }) =>
      compositionId ? run("thenNowGet", { id: compositionId }) : { compositions: await run("thenNowList") },
    ),
  );

  // ── Automations ───────────────────────────────────────────────────────────
  const nameOf = (detail: DatabaseDetail, id: string) => detail.columns.find((c) => c.id === id)?.name ?? id;
  function ruleOut(detail: DatabaseDetail, rule: AutomationRule) {
    const column = (id: string) => detail.columns.find((c) => c.id === id);
    return {
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      trigger: rule.trigger,
      ...(rule.watchColumnId ? { watchProperty: nameOf(detail, rule.watchColumnId) } : {}),
      ...(rule.trigger === "schedule" ? { intervalMinutes: rule.intervalMinutes } : {}),
      filters: rule.filters.map((f) => {
        const c = column(f.columnId);
        return { property: nameOf(detail, f.columnId), op: f.op, value: c && f.value !== "" ? mcpFilterLabel(c, f.value) : f.value };
      }),
      filterLogic: rule.filterLogic ?? "and",
      ...(rule.filterGroups?.length ? { filterGroups: rule.filterGroups } : {}),
      actions: rule.actions.map((a) =>
        a.kind === "analyze"
          ? { kind: a.kind, properties: a.columnIds.map((id) => nameOf(detail, id)) }
          : a.kind === "copy"
            ? { kind: a.kind, property: nameOf(detail, a.columnId), fromProperty: nameOf(detail, a.sourceColumnId), overwrite: a.overwrite }
            : {
                kind: a.kind,
                property: nameOf(detail, a.columnId),
                value: column(a.columnId) ? mcpCellValue(column(a.columnId)!, { cells: { [a.columnId]: a.value } } as any) : a.value,
                overwrite: a.overwrite,
              },
      ),
    };
  }
  server.registerTool(
    "imago_list_automations",
    {
      title: "Automations",
      description: "The automations of a database: when each runs, on which records and what it does, with its last runs.",
      inputSchema: { database: databaseRef },
      annotations: READ,
    },
    handler("imago_list_automations", "read", async ({ database }: { database: string }) => {
      const detail = await resolveDatabase(database),
        databaseId = detail.database.id;
      const rules: AutomationRule[] = await run("automationList", { databaseId });
      const history: AutomationRun[] = await run("automationHistory", { databaseId });
      return {
        automations: rules.map((r) => ruleOut(detail, r)),
        lastRuns: history.slice(0, 50).map((h) => ({ automationId: h.ruleId, recordId: h.rowId, state: h.state, message: h.message, at: h.createdAt })),
      };
    }),
  );

  server.registerTool(
    "imago_save_automation",
    {
      title: "Create or change an automation [Administrator]",
      description:
        "[Administrator] Saves an automation of a database: when a record is created or changed, every so often, or by hand, it sets a value, copies one property to another or queues AI analyses (which may use a paid API) on the records that meet the conditions. With automationId it replaces that one whole. It keeps running on its own: tell the user exactly what it will do first.",
      inputSchema: {
        database: databaseRef,
        automationId: idRef.optional(),
        name: z.string().trim().min(1).max(300),
        enabled: z.boolean(),
        trigger: z.enum(["created", "changed", "manual", "schedule"]),
        watchProperty: propertyRef.optional().describe("changed: only when this property changes."),
        intervalMinutes: z.number().int().min(5).max(525600).optional().describe("schedule. Default 60."),
        filters: kit.shapes.filters,
        filterLogic: kit.shapes.filterLogic,
        actions: z
          .array(
            z.discriminatedUnion("kind", [
              z.object({ kind: z.literal("set"), property: propertyRef, value: z.unknown().describe("A plain value, as in imago_update_records; null clears."), overwrite: z.boolean() }),
              z.object({ kind: z.literal("copy"), property: propertyRef, fromProperty: propertyRef, overwrite: z.boolean() }),
              z.object({ kind: z.literal("analyze"), properties: z.array(propertyRef).min(1).max(30) }),
            ]),
          )
          .min(1)
          .max(10),
      },
      annotations: WRITE,
    },
    handler("imago_save_automation", "admin", async (args: any) => {
      const detail = await resolveDatabase(args.database),
        databaseId = detail.database.id;
      const rules: AutomationRule[] = await run("automationList", { databaseId });
      if (args.automationId && !rules.some((r) => r.id === args.automationId)) throw new ToolError(`No existe la automatización «${args.automationId}» en esta base de datos.`);
      const actions: AutomationAction[] = args.actions.map((a: any): AutomationAction => {
        if (a.kind === "analyze") return { kind: "analyze", columnIds: a.properties.map((p: string) => resolveProperty(detail, p).id) };
        const column = resolveProperty(detail, a.property);
        if (a.kind === "copy") return { kind: "copy", columnId: column.id, sourceColumnId: resolveProperty(detail, a.fromProperty).id, overwrite: a.overwrite };
        return { kind: "set", columnId: column.id, value: mcpEncodeValue(column, a.value ?? null), overwrite: a.overwrite };
      });
      const rule: AutomationRule = await run("automationSave", {
        id: args.automationId ?? randomUUID(),
        databaseId,
        name: args.name,
        enabled: args.enabled,
        trigger: args.trigger,
        watchColumnId: args.watchProperty ? resolveProperty(detail, args.watchProperty).id : null,
        intervalMinutes: args.intervalMinutes ?? 60,
        filters: kit.compileFilters(detail, args.filters),
        filterLogic: args.filterLogic ?? "and",
        actions,
      });
      return ruleOut(detail, rule);
    }),
  );

  const automation = async (args: { database: string; automation: string }) => {
    const databaseId = (await resolveDatabase(args.database)).database.id;
    return savedItem((await run("automationList", { databaseId })) as AutomationRule[], args.automation, "la automatización");
  };
  const automationRef = z.string().min(1).max(300).describe("Id or exact name.");
  server.registerTool(
    "imago_run_automation",
    {
      title: "Run an automation [Administrator]",
      description: "[Administrator] Runs an automation now over the records of its database that meet its conditions. It must be enabled. The result appears in imago_list_automations.",
      inputSchema: { database: databaseRef, automation: automationRef },
      annotations: WRITE,
    },
    handler("imago_run_automation", "admin", async (args: { database: string; automation: string }) => {
      const rule = await automation(args);
      return { automation: rule.name, recordsToCheck: await run("automationRun", { id: rule.id }) };
    }),
  );
  server.registerTool(
    "imago_delete_automation",
    {
      title: "Delete an automation [Administrator]",
      description: "[Administrator] Deletes an automation. What it already did stays. It cannot be undone: ask the user first.",
      inputSchema: { database: databaseRef, automation: automationRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_automation", "admin", async (args: { database: string; automation: string }) => {
      const rule = await automation(args);
      await run("automationDelete", { id: rule.id });
      return { deleted: { id: rule.id, name: rule.name } };
    }),
  );

  // ── AI proposals ──────────────────────────────────────────────────────────
  server.registerTool(
    "imago_list_ai_proposals",
    {
      title: "AI proposals waiting for review",
      description: "The values Imago's AI proposed and nobody has accepted or rejected yet: the record, the property, what it holds now, what is proposed and the model.",
      inputSchema: { limit: z.number().int().min(1).max(200).optional().describe("Default 50."), offset: z.number().int().min(0).optional() },
      annotations: READ,
    },
    handler("imago_list_ai_proposals", "read", async (args: { limit?: number; offset?: number }) => {
      const all: (Proposal & { columnName: string; title: string })[] = await run("proposals");
      const offset = args.offset ?? 0,
        out = [];
      for (const p of all.slice(offset, offset + (args.limit ?? 50))) {
        const row = await getRecord(p.rowId),
          detail: DatabaseDetail = await run("detail", { id: row.databaseId }),
          column = detail.columns.find((c) => c.id === p.columnId);
        const plain = (value: string | null) => clip(column ? mcpCellValue(column, { ...row, cells: { ...row.cells, [p.columnId]: value } }) : value);
        out.push({ proposalId: p.id, recordId: p.rowId, title: p.title, database: row.databaseName, property: p.columnName, current: plain(p.before), proposed: plain(p.value), model: p.model, createdAt: p.createdAt });
      }
      return { total: all.length, proposals: out };
    }),
  );

  // ── Versions of the same photograph ───────────────────────────────────────
  server.registerTool(
    "imago_prepare_variants",
    {
      title: "Queue the analysis of versions [Administrator]",
      description: "[Administrator] Queues the analysis that finds versions of the same photograph (copies, crops, reproductions) among images not analysed yet. It runs on this computer. Read the result with imago_circulation_summary.",
      inputSchema: { databases: z.array(databaseRef).max(50).optional().describe("All databases when omitted.") },
      annotations: WRITE,
    },
    handler("imago_prepare_variants", "admin", async ({ databases }: { databases?: string[] }) => {
      const databaseIds = databases?.length ? await Promise.all(databases.map(async (d) => (await resolveDatabase(d)).database.id)) : undefined;
      const jobId: string | null = await run("variantsPrepare", databaseIds ? { databaseIds } : {});
      return { jobId, ...(jobId ? {} : { note: "Nothing was pending: every image is already analysed." }) };
    }),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_review_ai_proposals",
    {
      title: "Accept or reject AI proposals",
      description: "Accepts (writes the value in the record) or rejects proposals of Imago's AI. Accepting is in the history: imago_undo reverts it. A record changed since the proposal counts as a conflict and is left as it is.",
      inputSchema: { proposalIds: z.array(idRef).min(1).max(5000), action: z.enum(["accept", "reject"]) },
      annotations: WRITE,
    },
    handler("imago_review_ai_proposals", "write", async (args: { proposalIds: string[]; action: string }) => run("reviewProposals", { ids: args.proposalIds, action: args.action })),
  );

  server.registerTool(
    "imago_save_board",
    {
      title: "Save a comparison board",
      description: "Creates a board with up to six images side by side, or changes one (board): its name or its images.",
      inputSchema: { board: z.string().min(1).max(300).optional().describe("Id or exact name of the board to change."), name: z.string().trim().min(1).max(200).optional(), imageIds: z.array(idRef).max(6).optional() },
      annotations: WRITE,
    },
    handler("imago_save_board", "write", async (args: { board?: string; name?: string; imageIds?: string[] }) => {
      const current = args.board ? savedItem((await run("boardsList")) as CompareBoard[], args.board, "la mesa") : null;
      if (!current && !args.imageIds?.length) throw new ToolError("Indica imageIds.");
      for (const id of args.imageIds ?? []) await imageRecord(kit, id);
      const saved: CompareBoard = await run("boardSave", { ...(current ? { id: current.id } : {}), ...(args.name ? { name: args.name } : {}), ...(args.imageIds ? { assetIds: args.imageIds } : {}) });
      return { id: saved.id, name: saved.name, imageIds: saved.assetIds };
    }),
  );
  server.registerTool(
    "imago_delete_board",
    {
      title: "Delete a comparison board",
      description: "Deletes a comparison board. Its images stay in their records. It cannot be undone: ask the user first.",
      inputSchema: { board: z.string().min(1).max(300) },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_board", "write", async ({ board }: { board: string }) => {
      const found = savedItem((await run("boardsList")) as CompareBoard[], board, "la mesa");
      await run("boardDelete", { id: found.id });
      return { deleted: { id: found.id, name: found.name } };
    }),
  );

  server.registerTool(
    "imago_save_then_now",
    {
      title: "Save a then-and-now composition",
      description:
        `Creates an «Antes y ahora» composition with two to ${MAX_LAYERS} photographs of one place, or changes one (compositionId: what is not given stays). The first image is the reference. Each of the others is aligned by points that show the same thing on both, as fractions (0–1) of each image: at least two pairs, four or more spread out for a change of viewpoint. Look at the images to place them. Save the finished picture with imago_export_data.`,
      inputSchema: {
        compositionId: idRef.optional(),
        name: z.string().trim().min(1).max(200).optional(),
        images: z
          .array(
            z.object({
              imageId: idRef.optional().describe("An image of a record."),
              path: z.string().min(1).max(4000).optional().describe("Or an image file of this computer (Imago keeps a copy)."),
              label: z.string().max(80).optional().describe("Year or date shown with it."),
              caption: z.string().max(500).optional(),
              credit: z.string().max(500).optional(),
              points: z.array(z.object({ reference: point, image: point })).max(24).optional(),
            }),
          )
          .min(2)
          .max(MAX_LAYERS)
          .optional(),
        template: z.enum(["divider", "diptych", "window", "fade", "grid", "strip"]).optional(),
        frame: z.enum(["none", "line", "mat", "polaroid", "archive", "dark"]).optional(),
        title: z.string().max(300).optional(),
        subtitle: z.string().max(300).optional(),
        longSide: z.number().int().min(256).max(6000).optional().describe("Long side of the exported picture, in pixels."),
      },
      annotations: WRITE,
    },
    handler("imago_save_then_now", "write", async (args: any) => {
      const current: ThenNowComposition | null = args.compositionId ? await run("thenNowGet", { id: args.compositionId }) : null;
      if (!current && !args.images) throw new ToolError("Indica images: al menos dos fotografías.");
      let layers = current?.layers ?? [];
      if (args.images) {
        const sources: LayerSource[] = [];
        // Everything is checked before any file is copied.
        for (const image of args.images) {
          if (!!image.imageId === !!image.path) throw new ToolError("Cada imagen necesita imageId o path (uno de los dos).");
          if (image.imageId) await imageRecord(kit, image.imageId);
          else await readableFile(image.path, IMAGE_FILES);
        }
        for (const image of args.images) {
          if (image.imageId) sources.push({ kind: "asset", assetId: image.imageId });
          else sources.push({ kind: "file", hash: ((await ctx.call("_thenNowImportFile", { path: image.path })) as ThenNowFile).hash });
        }
        const known: (ThenNowImage | null)[] = await run("thenNowImages", { sources });
        layers = args.images.map((image: any, i: number) => {
          const info = known[i];
          if (!info) throw new ToolError(`No se puede leer la imagen ${i + 1}.`);
          return {
            id: randomUUID(),
            source: sources[i],
            width: info.width,
            height: info.height,
            label: (image.label ?? info.label).slice(0, 80),
            caption: (image.caption ?? info.caption).slice(0, 500),
            credit: (image.credit ?? info.credit).slice(0, 500),
            points: i === 0 ? [] : (image.points ?? []).map((p: { reference: [number, number]; image: [number, number] }) => ({ ref: p.reference, img: p.image })),
          };
        });
      }
      const design = {
        ...(current?.design ?? DEFAULT_DESIGN),
        ...(args.template ? { template: args.template } : {}),
        ...(args.frame ? { frame: args.frame } : {}),
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.subtitle !== undefined ? { subtitle: args.subtitle } : {}),
        ...(args.longSide ? { size: args.longSide } : {}),
      };
      const saved: ThenNowComposition = await run("thenNowSave", {
        id: current?.id ?? null,
        name: args.name ?? current?.name ?? (args.title || "Antes y ahora"),
        layers,
        compare: current?.compare ?? DEFAULT_COMPARE,
        design,
      });
      const unaligned = saved.layers.slice(1).filter((l) => l.points.length < 2).length;
      return {
        compositionId: saved.id,
        name: saved.name,
        images: saved.layers.length,
        ...(unaligned ? { note: `${unaligned} image(s) without alignment points: they are only fitted by size.` } : {}),
      };
    }),
  );
  server.registerTool(
    "imago_delete_then_now",
    {
      title: "Delete a then-and-now composition",
      description: "Deletes an «Antes y ahora» composition and the files only it used. Images of records stay. It cannot be undone: ask the user first.",
      inputSchema: { compositionId: idRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_then_now", "write", async ({ compositionId }: { compositionId: string }) => {
      const found: ThenNowComposition = await run("thenNowGet", { id: compositionId });
      await run("thenNowDelete", { id: compositionId });
      return { deleted: { compositionId, name: found.name } };
    }),
  );
}
