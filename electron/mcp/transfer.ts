// Bringing data in from other programs and taking it out to files. Paths are
// checked in files.ts: only the kinds of file each format uses, and an export
// never writes over a file that exists.
import fs from "node:fs/promises";
import { z } from "zod";
import { COLUMN_TYPES, DATABASE_KINDS, type DatabaseColumnType } from "../../shared/databases";
import { citationTemplate } from "../../shared/citation";
import type { CsvImportPlanData } from "../../shared/databaseCsv";
import type { RecordRow } from "../../shared/imago";
import type { AgreementResult } from "../../shared/agreement";
import { databaseRef, desktop, idRef, savedItem, ToolError, WRITE, type ToolKit } from "./kit";
import { readableFile, writableFile } from "./files";

const SOURCES = { csv: ["csv", "tsv", "txt"], notion: ["zip"], nodus: ["sqlite", "db", "sqlite3"], tropy: ["json", "jsonld"] };
const EXPORTS = {
  records: ["csv", "json", "xlsx"],
  annotations: ["jsonld", "json"],
  figures: ["pdf"],
  agreement: ["csv", "json"],
  image_version: ["png", "jpg", "jpeg"],
  then_now: ["png", "jpg", "jpeg", "webp", "gif"],
};

export function registerTransferTools(kit: ToolKit) {
  const { server, ctx, run, handler, resolveDatabase, viewSearch, fetchAll, getRecord } = kit;
  if (!kit.writing) return;

  server.registerTool(
    "imago_import_data",
    {
      title: "Import data",
      description:
        "Creates databases from another program: csv (a CSV or TSV file, one new database), notion (a Notion export ZIP), nodus (a Nodus SQLite file), tropy (a Tropy JSON-LD export) or iiif (the https address of a IIIF manifest, downloaded from its server). For csv, call first with previewOnly to see the columns, the types Imago suggests and some rows. To add images to a database use imago_import_images; for documents, imago_add_documents.",
      inputSchema: {
        source: z.enum(["csv", "notion", "nodus", "tropy", "iiif"]),
        path: z.string().min(1).max(4000).optional().describe("Absolute path of the file (all but iiif)."),
        url: z.string().url().max(2000).optional().describe("iiif: the manifest."),
        oneRecordPerPage: z.boolean().optional().describe("iiif: a record for each page instead of one for the whole object."),
        previewOnly: z.boolean().optional().describe("csv: read the file without creating anything."),
        name: z.string().trim().min(1).max(300).optional().describe("csv: name of the database (the file's when omitted)."),
        kind: z.enum(DATABASE_KINDS).optional().describe("csv: what the database is for."),
        types: z
          .record(z.string(), z.enum(COLUMN_TYPES.map((t) => t.id) as [string, ...string[]]))
          .optional()
          .describe("csv: {column header: property type} for the columns whose suggested type is not right."),
        nullMarkersAsEmpty: z.boolean().optional().describe("csv: read «-», «n/a» and the like as empty."),
      },
      annotations: { ...WRITE, openWorldHint: true },
    },
    handler("imago_import_data", "write", async (args: any) => {
      if (args.source === "iiif") {
        if (!args.url) throw new ToolError("Indica url: la dirección https del manifiesto IIIF.");
        return run("iiifImport", { url: args.url, perCanvas: args.oneRecordPerPage === true });
      }
      if (!args.path) throw new ToolError("Indica path: la ruta completa del archivo.");
      const file = await readableFile(args.path, SOURCES[args.source as keyof typeof SOURCES]);
      if (args.source === "notion") return ctx.call("notionImport", { file });
      if (args.source === "nodus") return ctx.call("nodusImport", { file });
      if (args.source === "tropy") return ctx.call("_tropyImport", { file });
      const plan: CsvImportPlanData = await ctx.call("csvPreview", { file });
      const types = Object.fromEntries(plan.headers.map((h, i) => [h, plan.suggestedTypes[i]])) as Record<string, DatabaseColumnType>;
      for (const header of Object.keys(args.types ?? {}))
        if (!(header in types)) throw new ToolError(`El archivo no tiene la columna «${header}». Columnas: ${plan.headers.map((h) => `«${h}»`).join(", ")}.`);
      if (args.previewOnly)
        return { preview: true, fileName: plan.fileName, rows: plan.rowCount, columns: plan.headers.map((h, i) => ({ header: h, suggestedType: plan.suggestedTypes[i] })), sampleRows: plan.sampleRows };
      const detail = await run("csvImport", {
        token: plan.token,
        name: args.name ?? (plan.fileName.replace(/\.[^.]+$/, "") || plan.fileName),
        headers: plan.headers,
        types: plan.headers.map((h, i) => args.types?.[h] ?? plan.suggestedTypes[i]),
        ...(args.nullMarkersAsEmpty ? { nullMarkersAsEmpty: true } : {}),
        ...(args.kind ? { kind: args.kind } : {}),
      });
      return { databaseId: detail.database.id, name: detail.database.name, records: plan.rowCount, properties: detail.columns.length };
    }),
  );

  server.registerTool(
    "imago_export_data",
    {
      title: "Export to a file",
      description:
        "Writes a new file on this computer (an existing one is never replaced). what: records of a database (.csv, .json, .xlsx; some of them with recordIds, view or filters), annotations of a database's images (W3C, .jsonld), figures (numbered plates with captions and a list of figures, .pdf), a saved agreement experiment (.csv, .json), an image_version (.png, .jpg) or a then_now composition (.png, .jpg, .webp, .gif). The extension chooses the format.",
      inputSchema: {
        what: z.enum(Object.keys(EXPORTS) as [keyof typeof EXPORTS, ...(keyof typeof EXPORTS)[]]),
        file: z.string().min(1).max(4000).describe("Absolute path of the file to create, in a folder that exists."),
        database: databaseRef.optional().describe("records, annotations, figures and agreement."),
        recordIds: z.array(idRef).max(100000).optional().describe("records and figures: only these, in this order for figures."),
        view: kit.shapes.view,
        filters: kit.shapes.filters,
        filterLogic: kit.shapes.filterLogic,
        title: z.string().max(300).optional().describe("figures: heading of the document."),
        captionTemplate: z.string().max(1000).optional().describe("figures: property names in braces, «{Autor}, {Título}, {Fecha}». Chicago style when omitted."),
        figureLabel: z.string().max(40).optional().describe("figures: word before the number. Default «Figura»."),
        firstNumber: z.number().int().min(1).max(100000).optional(),
        experiment: z.string().min(1).max(300).optional().describe("agreement: id or name of the saved experiment."),
        versionId: idRef.optional().describe("image_version: as imago_list_image_versions gives it."),
        compositionId: idRef.optional().describe("then_now: as imago_list_then_now gives it."),
        animation: z.enum(["sweep", "fade"]).optional().describe("then_now as .gif or .webp: moves from one image to the other."),
      },
      annotations: WRITE,
    },
    handler("imago_export_data", "write", async (args: any) => {
      const what = args.what as keyof typeof EXPORTS;
      const { file, extension } = await writableFile(args.file, EXPORTS[what]);
      const image = extension === "jpg" ? "jpeg" : extension;
      if (what === "image_version") {
        if (!args.versionId) throw new ToolError("Indica versionId.");
        await ctx.call("_restorationExport", { id: args.versionId, target: file, format: image, watermark: { enabled: false, text: "", position: "bottom-right" } });
        return { file };
      }
      if (what === "then_now") {
        if (!args.compositionId) throw new ToolError("Indica compositionId.");
        if (args.animation && !["gif", "webp"].includes(extension)) throw new ToolError("La animación se guarda como .gif o .webp.");
        if (extension === "gif" && !args.animation) throw new ToolError("Un .gif necesita animation («sweep» o «fade»).");
        const composition = await run("thenNowGet", { id: args.compositionId });
        const made = await ctx.call("_thenNowExport", { composition, target: file, format: image, animation: args.animation ?? null });
        return { file, ...(args.animation ? {} : { width: made.width, height: made.height }) };
      }
      if (!args.database) throw new ToolError("Indica database.");
      const detail = await resolveDatabase(args.database),
        databaseId = detail.database.id;
      if (what === "annotations") {
        const collection = await ctx.call("_annotationsW3c", { databaseId });
        await fs.writeFile(file, JSON.stringify(collection, null, 2), { flag: "wx" });
        return { file, annotations: collection.total };
      }
      if (what === "agreement") {
        if (!args.experiment) throw new ToolError("Indica experiment: el experimento guardado (imago_list_saved los enumera).");
        const saved = savedItem(await run("agreementList", { databaseId }), args.experiment, "el experimento de concordancia");
        const result: AgreementResult = await run("agreementLoad", { id: saved.id });
        await ctx.call("agreementExport", { token: result.token, format: extension, file });
        return { file, experiment: saved.name };
      }
      // Records and figures: the ones named, those of a view or filters, or all.
      const narrowed = args.view || args.filters?.length;
      if (args.recordIds && narrowed) throw new ToolError("Indica recordIds, o bien view o filters.");
      let rows: RecordRow[] | null = null;
      if (args.recordIds) {
        rows = [];
        for (const id of args.recordIds) rows.push(await getRecord(id));
        if (rows.some((r) => r.databaseId !== databaseId)) throw new ToolError(`Algún registro no es de «${detail.database.name}».`);
      } else if (narrowed || what === "figures") rows = await fetchAll((await viewSearch(detail, args)).input);
      if (rows && !rows.length) throw new ToolError("Ningún registro cumple esas condiciones.");
      if (what === "records") {
        await ctx.call("export", { databaseId, format: extension, file, ...(rows ? { rowIds: rows.map((r) => r.id) } : {}) });
        return { file, records: rows?.length ?? detail.database.rowCount };
      }
      const pictured = rows!.filter((r) => r.images.some((i) => i.width > 0));
      if (!pictured.length) throw new ToolError("Esos registros no tienen imágenes.");
      if (pictured.length > 500) throw new ToolError("Son más de 500 figuras: expórtalas por partes con recordIds o filters.");
      return desktop(
        kit,
        "platesExport",
        {
          rowIds: pictured.map((r) => r.id),
          template: args.captionTemplate ?? citationTemplate(detail.columns, "chicago", pictured.slice(0, 50)),
          title: args.title ?? "",
          label: args.figureLabel ?? "Figura",
          listTitle: "Lista de figuras",
          start: args.firstNumber ?? 1,
        },
        file,
      );
    }),
  );
}
