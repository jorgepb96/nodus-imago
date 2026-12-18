// Images beyond looking at them: how they are shown, where they belong, the
// versions made from them (restored, colourised, upscaled) and the tasks that
// make those versions. The original file is never changed by any of it.
import { z } from "zod";
import { asLanguage } from "../../shared/language";
import { RESTORATION_TASKS, restorationPrompt, type RestorationTask } from "../../shared/restoration";
import { estimateCost, UPSCALE_SERVICE_IDS, type ApiUpscaleModel, type UpscaleService } from "../../shared/upscaleApi";
import { CREATIVITY_MAX, planUpscale, type UpscaleScale, type UpscaleStatus } from "../../shared/upscale";
import type { ImageCatalogModel } from "../../shared/aiConfig";
import type { ImageVersion } from "../../shared/workshop";
import { desktop, DESTRUCTIVE, idRef, imageRecord, propertyRef, READ, regionSchema, ToolError, WRITE, type ToolKit } from "./kit";

export function registerImageTools(kit: ToolKit) {
  const { server, run, handler, resolveDatabase, resolveProperty, getRecord } = kit;
  const versionsOf = (imageId: string): Promise<ImageVersion[]> => run("workshopVersions", { assetId: imageId });
  const versionOut = (v: ImageVersion) => ({
    versionId: v.id,
    label: v.label,
    ai: v.ai,
    fromVersionId: v.parentId,
    width: v.width,
    height: v.height,
    createdAt: v.createdAt,
  });

  server.registerTool(
    "imago_list_image_versions",
    {
      title: "Versions of an image",
      description:
        "The versions made from an image in Imago (restored, repaired, colourised, upscaled or edited), with how each was made. The original stays as it was. With versionId, returns that version as an image so you can look at it.",
      inputSchema: {
        imageId: idRef,
        versionId: idRef.optional(),
        maxSize: z.number().int().min(256).max(2200).optional().describe("With versionId: longest side in pixels (default 1568)."),
      },
      annotations: READ,
    },
    handler(
      "imago_list_image_versions",
      "read",
      async (args: { imageId: string; versionId?: string; maxSize?: number }) => {
        const row = await imageRecord(kit, args.imageId);
        const versions = await versionsOf(args.imageId);
        const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value, null, 1) });
        if (!args.versionId)
          return { content: [text({ imageId: args.imageId, record: { id: row.id, title: row.title }, versions: versions.map(versionOut) })] };
        const version = versions.find((v) => v.id === args.versionId);
        if (!version) throw new ToolError(`Esa imagen no tiene la versión «${args.versionId}».`);
        const image = await run("_mcpVersion", { id: version.id, maxSize: args.maxSize });
        return { content: [{ type: "image" as const, data: image.data, mimeType: image.mimeType }, text({ imageId: args.imageId, ...versionOut(version) })] };
      },
      true,
    ),
  );

  // ── Administrator: AI that makes new versions ─────────────────────────────
  server.registerTool(
    "imago_list_image_models",
    {
      title: "Models that make images [Administrator]",
      description:
        "[Administrator] The models that can restore, colourise or upscale an image: those of the AI providers with a saved key, the specialised services (fal.ai, Replicate, Stability AI) with their prices where known, and whether local upscaling is installed on this computer.",
      inputSchema: { use: z.enum(["restore", "colorize", "upscale"]) },
      annotations: READ,
    },
    handler("imago_list_image_models", "admin", async ({ use }: { use: "restore" | "colorize" | "upscale" }) => {
      const [keys, services]: [Record<string, boolean>, ApiUpscaleModel[]] = await Promise.all([
        desktop(kit, "upscaleServicesStatus", undefined),
        desktop(kit, "upscaleApiCatalog", { task: use }),
      ]);
      const serviceModels = services
        .filter((m) => keys[m.service])
        .map((m) => ({ provider: m.service, model: m.id, name: m.name, changes: m.style, price: m.price ?? null, scales: m.scales ?? null, followsInstructions: !!m.instructed }));
      if (use === "upscale") {
        const local: UpscaleStatus = await run("upscaleStatus", {});
        return { local: { ready: local.ready }, services: serviceModels };
      }
      const providers: ImageCatalogModel[] = await desktop(kit, "imageModelCatalog", {});
      return { providers: providers.map((m) => ({ provider: m.provider, model: m.model, name: m.name ?? m.model })), services: serviceModels };
    }),
  );

  server.registerTool(
    "imago_restore_image",
    {
      title: "Restore or colourise an image [Administrator]",
      description:
        "[Administrator] Makes a new version of an image with an AI model: restore (dust, scratches, fading), repair (physical damage), sharpen, colorize, or custom with your own instructions. The image is sent to the provider chosen and it may cost money: say so before you call it. The version is saved beside the original, which never changes. It can take minutes: if your client gives up waiting, look for it with imago_list_image_versions before trying again. One at a time.",
      inputSchema: {
        imageId: idRef,
        task: z.enum(RESTORATION_TASKS as [string, ...string[]]),
        provider: z.string().min(1).max(40).describe("An AI provider or service, as imago_list_image_models lists them."),
        model: z.string().min(1).max(300),
        instructions: z.string().max(6000).optional().describe("Needed for custom; with another task, replaces Imago's own instructions."),
        context: z.string().max(6000).optional().describe("What is known about the photograph (place, date, subject). It is sent to the model."),
        region: regionSchema.optional().describe("Only this part of the image, pasted back in its place."),
        fromVersionId: idRef.optional().describe("Start from a version instead of the original."),
      },
      annotations: { ...WRITE, openWorldHint: true },
    },
    handler("imago_restore_image", "admin", async (args: any) => {
      await imageRecord(kit, args.imageId);
      if (args.fromVersionId && !(await versionsOf(args.imageId)).some((v) => v.id === args.fromVersionId))
        throw new ToolError(`Esa imagen no tiene la versión «${args.fromVersionId}».`);
      const task = args.task as RestorationTask;
      const settings = await run("_settings");
      const prompt = args.instructions?.trim() || restorationPrompt(task, asLanguage(settings.language), !!args.region);
      if (!prompt) throw new ToolError("La tarea «custom» necesita instructions.");
      const made = await desktop(kit, "restorationRun", {
        assetId: args.imageId,
        region: args.region ?? null,
        provider: args.provider,
        model: args.model,
        task,
        prompt,
        ...(args.context ? { context: args.context } : {}),
        baseId: args.fromVersionId ?? null,
        ...(task === "colorize" ? { keepDetail: true } : {}),
      });
      return { versionId: made.id, width: made.width, height: made.height, fidelity: made.check ?? null, notes: made.notes ?? [] };
    }),
  );

  server.registerTool(
    "imago_queue_upscale",
    {
      title: "Queue AI upscaling [Administrator]",
      description:
        "[Administrator] Queues the upscaling of images ×2 or ×4 as a background task: on this computer, or with a model of an online service (images are sent to it and it costs money: say so first). Each result is a new version of its image. What is not given uses the user's settings, and the user's price limit per image is respected. Follow it with imago_list_jobs.",
      inputSchema: {
        imageIds: z.array(idRef).min(1).max(500),
        scale: z.union([z.literal(2), z.literal(4)]).optional(),
        creativity: z.number().int().min(0).max(CREATIVITY_MAX).optional().describe("0 faithful, 8 creative (local model only)."),
        maxOutputSide: z.number().int().min(1024).max(16384).optional(),
        service: z.enum(UPSCALE_SERVICE_IDS as [UpscaleService, ...UpscaleService[]]).optional().describe("An online service; this computer when omitted."),
        model: z.string().min(1).max(300).optional().describe("With service: the model id (imago_list_image_models)."),
      },
      annotations: { ...WRITE, openWorldHint: true },
    },
    handler(
      "imago_queue_upscale",
      "admin",
      async (args: { imageIds: string[]; scale?: UpscaleScale; creativity?: number; maxOutputSide?: number; service?: UpscaleService; model?: string }) => {
        const prefs = (await run("_settings")).upscale ?? {};
        const scale: UpscaleScale = args.scale ?? prefs.scale ?? 2,
          maxOutputSide: number = args.maxOutputSide ?? prefs.maxOutputSide ?? 8192,
          fit: boolean = prefs.fit ?? true;
        const imageIds = [...new Set(args.imageIds)],
          images = [];
        for (const id of imageIds) images.push((await imageRecord(kit, id)).images.find((i) => i.id === id)!);
        let engine: { kind: "local" } | { kind: "api"; service: UpscaleService; model: string; name: string } = { kind: "local" };
        let cost: number | null = null;
        if (args.service) {
          if (!args.model) throw new ToolError("Indica model (imago_list_image_models los enumera).");
          const keys: Record<string, boolean> = await desktop(kit, "upscaleServicesStatus", undefined);
          if (!keys[args.service]) throw new ToolError(`«${args.service}» no tiene clave guardada en Imago: el usuario debe añadirla en Ajustes.`);
          const model = ((await desktop(kit, "upscaleApiCatalog", { task: "upscale" })) as ApiUpscaleModel[]).find((m) => m.service === args.service && m.id === args.model);
          if (!model) throw new ToolError(`«${args.service}» no ofrece el modelo «${args.model}» para escalar.`);
          const costs = images.map((i) => {
            const { output } = planUpscale(i.width, i.height, scale, { maxOutputSide, fit });
            return estimateCost(model.price, (output[0] * output[1]) / 1e6);
          });
          const limit: number | null = prefs.maxPrice ?? null;
          if (limit !== null && costs.some((c) => (c ?? Infinity) > limit))
            throw new ToolError(`Supera el límite de ${limit} USD por imagen que fijó el usuario, o su precio no se conoce.`);
          cost = costs.every((c) => c !== null) ? costs.reduce<number>((sum, c) => sum + c!, 0) : null;
          engine = { kind: "api", service: model.service, model: model.id, name: model.name };
        }
        const jobId = await run("upscaleEnqueue", {
          items: imageIds.map((assetId) => ({ assetId, region: null, baseId: null })),
          scale,
          creativity: args.creativity ?? prefs.creativity ?? 0,
          fit,
          maxOutputSide,
          engine,
        });
        return { jobId, images: imageIds.length, scale, engine: args.service ? `${args.service} · ${args.model}` : "local", ...(args.service ? { estimatedCostUSD: cost } : {}) };
      },
    ),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_edit_image",
    {
      title: "Turn, flip or crop an image",
      description:
        "Changes how an image is shown: a quarter turn, a reflection, a crop, or making it the main image of its record. Several at once are applied in that order, so crop refers to the image already turned. The original file is never changed: crop null shows it whole again, and a turn or reflection is undone by its opposite (imago_undo does not cover them).",
      inputSchema: {
        imageId: idRef,
        rotate: z.enum(["left", "right"]).optional(),
        flip: z.enum(["horizontal", "vertical"]).optional(),
        crop: regionSchema.nullable().optional(),
        makePrimary: z.boolean().optional(),
      },
      annotations: WRITE,
    },
    handler("imago_edit_image", "write", async (args: any) => {
      const id = args.imageId;
      await imageRecord(kit, id);
      if (!args.rotate && !args.flip && args.crop === undefined && !args.makePrimary) throw new ToolError("Indica rotate, flip, crop o makePrimary.");
      if (args.rotate) await run("rotateImage", { id, direction: args.rotate });
      if (args.flip) await run("flipImage", { id, axis: args.flip });
      if (args.crop !== undefined) await run("cropImage", { id, crop: args.crop });
      if (args.makePrimary) await run("setPrimary", { id });
      const row = await imageRecord(kit, id),
        image = row.images.find((i) => i.id === id)!;
      return { imageId: id, recordId: row.id, width: image.width, height: image.height, primary: row.images[0]?.id === id };
    }),
  );

  server.registerTool(
    "imago_move_images",
    {
      title: "Move images to another record",
      description: "Moves images, with their annotations, to another record of the same database. property chooses the images property they go to; each keeps its own when omitted.",
      inputSchema: { imageIds: z.array(idRef).min(1).max(1000), recordId: idRef, property: propertyRef.optional() },
      annotations: WRITE,
    },
    handler("imago_move_images", "write", async (args: { imageIds: string[]; recordId: string; property?: string }) => {
      const row = await getRecord(args.recordId);
      const column = args.property ? resolveProperty(await resolveDatabase(row.databaseId), args.property) : null;
      for (const id of args.imageIds) await imageRecord(kit, id);
      const moved = await run("reassignImages", { ids: [...new Set(args.imageIds)], rowId: row.id, ...(column ? { columnId: column.id } : {}) });
      return { moved, recordId: row.id, title: row.title };
    }),
  );

  server.registerTool(
    "imago_delete_images",
    {
      title: "Delete images",
      description: "Takes images out of their records, with their annotations. The records stay. This cannot be undone: ask the user first.",
      inputSchema: { imageIds: z.array(idRef).min(1).max(1000) },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_images", "write", async ({ imageIds }: { imageIds: string[] }) => {
      for (const id of imageIds) await imageRecord(kit, id);
      const ids = [...new Set(imageIds)];
      await run("deleteImages", { ids });
      return { deleted: ids.length };
    }),
  );

  server.registerTool(
    "imago_delete_image_version",
    {
      title: "Delete a version of an image",
      description: "Deletes a version made from an image (restored, colourised, upscaled or edited). The original stays. This cannot be undone: ask the user first.",
      inputSchema: { imageId: idRef, versionId: idRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_image_version", "write", async (args: { imageId: string; versionId: string }) => {
      if (!(await versionsOf(args.imageId)).some((v) => v.id === args.versionId)) throw new ToolError(`Esa imagen no tiene la versión «${args.versionId}».`);
      await run("restorationDelete", { id: args.versionId });
      return { deleted: args.versionId };
    }),
  );
}
