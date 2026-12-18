// «Etiquetas visuales»: regions drawn on an image and named with tags, by a
// model or the user, and the suggestions Imago's own AI makes in the queue.
import { z } from "zod";
import type { VisionCatalogModel, ModelChoice } from "../../shared/aiConfig";
import type { VisualTagRegion, VisualTagSuggestion } from "../../shared/visualTags";
import type { DatabaseColumn } from "../../shared/databases";
import { databaseRef, desktop, DESTRUCTIVE, idRef, imageRecord, propertyRef, READ, regionSchema, ToolError, WRITE, type ToolKit } from "./kit";

type Selection = { regions: VisualTagRegion[]; reviewed: boolean; column: DatabaseColumn | null; dictionary: DatabaseColumn | null };
type Stored = { imageVersion: string; choice: ModelChoice; regions: { region: VisualTagSuggestion; applied: string[] }[] } | null;
const BATCH = 200;
const MAX_IMAGES = 5000;

export function registerVisualTagTools(kit: ToolKit) {
  const { server, run, handler, resolveDatabase, resolveProperty, getRecord } = kit;
  const selection = (imageId: string): Promise<Selection> => run("visualTagsList", { assetId: imageId });
  const storedFor = (imageId: string, dictionary: DatabaseColumn | null): Promise<Stored> =>
    dictionary ? run("visualTagStoredSuggestions", { assetId: imageId, dictionaryId: dictionary.id }) : Promise.resolve(null);
  const labels = (ids: string[], ...columns: (DatabaseColumn | null)[]) =>
    ids.map((id) => columns.flatMap((c) => c?.options ?? []).find((o) => o.id === id)?.label ?? id);
  const box = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({ x, y, w, h });

  server.registerTool(
    "imago_get_visual_tags",
    {
      title: "Visual tags",
      description:
        "With imageId: the tagged regions of an image, whether it was reviewed, the property that serves as dictionary of tags and the AI suggestions waiting for review. With database: how its images are tagged (reviewed images, regions by origin, and each tag with its appearances, records and images).",
      inputSchema: { imageId: idRef.optional(), database: databaseRef.optional() },
      annotations: READ,
    },
    handler("imago_get_visual_tags", "read", async (args: { imageId?: string; database?: string }) => {
      if (!!args.imageId === !!args.database) throw new ToolError("Indica imageId o database (uno de los dos).");
      if (args.database) return run("visualTagsSummary", { databaseId: (await resolveDatabase(args.database)).database.id });
      await imageRecord(kit, args.imageId!);
      const { regions, reviewed, column, dictionary } = await selection(args.imageId!);
      const stored = await storedFor(args.imageId!, dictionary);
      return {
        imageId: args.imageId,
        reviewed,
        dictionary: dictionary ? { id: dictionary.id, name: dictionary.name, tags: dictionary.options.map((o) => o.label) } : null,
        regions: regions.map((r) => ({ regionId: r.id, region: box(r), tags: labels(r.optionIds, column, dictionary), source: r.source, model: r.model })),
        suggestions: (stored?.regions ?? []).map(({ region, applied }, index) => ({
          index,
          region: box(region),
          tags: labels(region.optionIds, dictionary),
          accepted: labels(applied, dictionary),
        })),
      };
    }),
  );

  server.registerTool(
    "imago_queue_visual_tags",
    {
      title: "Queue AI suggestions of visual tags [Administrator]",
      description:
        "[Administrator] Queues the analysis of images by a vision model that looks for the tags of the database's dictionary and draws where they are. It only suggests: the user reviews them in the viewer, or you with imago_review_visual_tags. Images already reviewed or tagged are left out unless again is true, and those with suggestions of the same model waiting are skipped. It may use a paid API. Without provider and model, uses Imago's default for classification.",
      inputSchema: {
        database: databaseRef,
        recordIds: z.array(idRef).max(MAX_IMAGES).optional().describe("All records when omitted."),
        provider: z.string().min(1).max(40).optional().describe("«local» or an AI provider."),
        model: z.string().min(1).max(200).optional(),
        again: z.boolean().optional().describe("Also the images already reviewed or tagged."),
      },
      annotations: { ...WRITE, openWorldHint: true },
    },
    handler("imago_queue_visual_tags", "admin", async (args: { database: string; recordIds?: string[]; provider?: string; model?: string; again?: boolean }) => {
      if (!args.provider !== !args.model) throw new ToolError("Indica provider y model, o ninguno de los dos.");
      const detail = await resolveDatabase(args.database),
        databaseId = detail.database.id;
      const rows = args.recordIds?.length ? await Promise.all([...new Set(args.recordIds)].map(getRecord)) : await kit.fetchAll({ databaseIds: [databaseId] });
      if (rows.some((r) => r.databaseId !== databaseId)) throw new ToolError(`Algún registro no es de «${detail.database.name}».`);
      const sample = rows.find((r) => r.images.length)?.images[0];
      if (!sample) throw new ToolError("Esos registros no tienen imágenes.");
      const { dictionary } = await selection(sample.id);
      if (!dictionary?.options.length)
        throw new ToolError(`«${detail.database.name}» no tiene un diccionario de etiquetas activo: elige una propiedad de selección con imago_choose_tag_dictionary.`);
      const images: string[] = [];
      if (args.again) images.push(...rows.flatMap((r) => r.images.map((i) => i.id)));
      else
        for (let i = 0; i < rows.length; i += 100)
          images.push(...(await run("visualTagPending", { databaseId, dictionaryId: dictionary.id, rowIds: rows.slice(i, i + 100).map((r) => r.id) })));
      if (!images.length) return { jobIds: [], images: 0, note: "Every image is already reviewed or tagged." };
      if (images.length > MAX_IMAGES) throw new ToolError(`Son ${images.length} imágenes: encola como máximo ${MAX_IMAGES} cada vez, con recordIds.`);
      const choice = args.provider ? { provider: args.provider, model: args.model! } : (await run("_settings")).classificationModel;
      if (!choice) throw new ToolError("Indica provider y model: no hay un modelo de clasificación por defecto.");
      const available: VisionCatalogModel[] = await desktop(kit, "visualTagModels", undefined);
      if (!available.some((m) => m.choice.provider === choice.provider && m.choice.model === choice.model))
        throw new ToolError(`«${choice.model}» no está disponible o no admite imágenes. Disponibles: ${available.slice(0, 30).map((m) => `${m.choice.provider} · ${m.choice.model}`).join(", ") || "ninguno"}.`);
      const jobIds: string[] = [];
      for (let i = 0; i < images.length; i += BATCH)
        jobIds.push(await desktop(kit, "visualTagQueue", { dictionaryId: dictionary.id, choice: { provider: choice.provider, model: choice.model }, assetIds: images.slice(i, i + BATCH) }));
      return { jobIds, images: images.length, dictionary: dictionary.name, model: choice };
    }),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_save_visual_tag",
    {
      title: "Tag a region of an image",
      description:
        "Draws a region on an image and names it with one or more tags, or changes one (regionId). Tags are written by name; new ones are added. The record's «Etiquetas visuales» follows the regions by itself. For notes on a region use imago_annotate_image.",
      inputSchema: { imageId: idRef, regionId: idRef.optional(), region: regionSchema, tags: z.array(z.string().trim().min(1).max(200)).min(1).max(200) },
      annotations: WRITE,
    },
    handler("imago_save_visual_tag", "write", async (args: any) => {
      await imageRecord(kit, args.imageId);
      const { column, dictionary } = await selection(args.imageId);
      const tags = args.tags.map((name: string) => {
        const term = dictionary?.options.find((o) => o.label.trim().toLowerCase() === name.toLowerCase());
        return term ? { optionId: term.id } : { label: name };
      });
      const saved = await run("visualTagSave", { ...(args.regionId ? { id: args.regionId } : {}), assetId: args.imageId, ...args.region, tags });
      return { regionId: saved.id, region: box(saved), tags: labels(saved.optionIds, saved.column ?? null, column, dictionary) };
    }),
  );

  server.registerTool(
    "imago_delete_visual_tag",
    {
      title: "Delete a tagged region",
      description: "Deletes a tagged region of an image. The tag stays available for others.",
      inputSchema: { imageId: idRef, regionId: idRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_visual_tag", "write", async (args: { imageId: string; regionId: string }) => {
      if (!(await selection(args.imageId)).regions.some((r) => r.id === args.regionId)) throw new ToolError(`Esa imagen no tiene la región «${args.regionId}».`);
      await run("visualTagDelete", { id: args.regionId });
      return { deleted: args.regionId };
    }),
  );

  server.registerTool(
    "imago_review_visual_tags",
    {
      title: "Review the visual tags of an image",
      description:
        "Accepts AI suggestions of an image (all, or those with the indexes imago_get_visual_tags gives), discards the ones waiting, or marks the image as reviewed or not (also when there is nothing to tag). Look at the image before accepting.",
      inputSchema: {
        imageId: idRef,
        accept: z.union([z.literal("all"), z.array(z.number().int().min(0)).min(1).max(2000)]).optional(),
        discard: z.boolean().optional().describe("Forget the suggestions not accepted."),
        reviewed: z.boolean().optional(),
      },
      annotations: WRITE,
    },
    handler("imago_review_visual_tags", "write", async (args: { imageId: string; accept?: "all" | number[]; discard?: boolean; reviewed?: boolean }) => {
      if (!args.accept && !args.discard && args.reviewed === undefined) throw new ToolError("Indica accept, discard o reviewed.");
      await imageRecord(kit, args.imageId);
      const { dictionary } = await selection(args.imageId);
      let added = 0;
      if (args.accept) {
        const stored = await storedFor(args.imageId, dictionary);
        if (!stored?.regions.length) throw new ToolError("Esa imagen no tiene sugerencias vigentes.");
        const wanted = args.accept === "all" ? stored.regions : args.accept.map((i) => stored.regions[i]);
        if (wanted.some((r) => !r)) throw new ToolError(`Solo hay ${stored.regions.length} sugerencias, numeradas desde 0.`);
        added = await run("visualTagApplySuggestions", {
          assetId: args.imageId,
          dictionaryId: dictionary!.id,
          choice: stored.choice,
          imageVersion: stored.imageVersion,
          regions: wanted.map((r) => ({ ...box(r.region), optionIds: r.region.optionIds })),
        });
      }
      if (args.discard && dictionary) await run("visualTagDiscardSuggestions", { assetId: args.imageId, dictionaryId: dictionary.id });
      if (args.reviewed !== undefined) await run("visualTagReview", { assetId: args.imageId, reviewed: args.reviewed });
      return { added, reviewed: (await selection(args.imageId)).reviewed };
    }),
  );

  server.registerTool(
    "imago_choose_tag_dictionary",
    {
      title: "Choose the dictionary of visual tags",
      description: "Chooses the selection property whose options are the tags used to name regions in a database; null goes back to free tags. Regions already drawn stay with the dictionary they were made with.",
      inputSchema: { database: databaseRef, property: propertyRef.nullable() },
      annotations: WRITE,
    },
    handler("imago_choose_tag_dictionary", "write", async (args: { database: string; property: string | null }) => {
      const detail = await resolveDatabase(args.database),
        column = args.property ? resolveProperty(detail, args.property) : null;
      await run("visualTagDictionary", { databaseId: detail.database.id, columnId: column?.id ?? null });
      return { database: detail.database.name, dictionary: column?.name ?? null };
    }),
  );
}
