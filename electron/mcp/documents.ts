// Documents attached to records (PDF, EPUB, Word, web pages, text, Markdown):
// a model adds them by their path, follows their conversion and reads or
// searches their text with the pages to cite.
import path from "node:path";
import { z } from "zod";
import { DOCUMENT_EXTENSIONS, type DocumentReading, type McpDocument, type PassagePage } from "../../shared/documents";
import type { DatabaseDetail } from "../../shared/databases";
import { clip, databaseRef, DESTRUCTIVE, idRef, propertyRef, READ, ToolError, WRITE, type ToolKit } from "./kit";
import { readableFiles } from "./files";

const MAX_FILES = 500;

export function registerDocumentTools(kit: ToolKit) {
  const { server, run, handler, resolveDatabase, resolveProperty, getRecord } = kit;

  const listed = (input: { databaseId?: string; rowId?: string; documentId?: string; state?: string; limit?: number; offset?: number }): Promise<{ total: number; documents: McpDocument[] }> =>
    run("_mcpDocuments", input);
  async function getDocument(documentId: string) {
    const found = (await listed({ documentId })).documents[0];
    if (!found) throw new ToolError(`No existe el documento «${documentId}» (imago_list_documents da los ids).`);
    return found;
  }
  function documentProperty(detail: DatabaseDetail, ref?: string) {
    const column = ref ? resolveProperty(detail, ref) : detail.columns.find((c) => c.type === "documents");
    if (!column)
      throw new ToolError(`«${detail.database.name}» no tiene una propiedad de documentos. Créala con imago_add_property (type «documents»).`);
    if (column.type !== "documents") throw new ToolError(`«${column.name}» no es una propiedad de documentos.`);
    return column;
  }

  server.registerTool(
    "imago_list_documents",
    {
      title: "List documents",
      description:
        "The documents (PDF, EPUB, Word, HTML, text, Markdown) attached to a record, to the records of a database or to the whole collection: id, file name, record, pages and where the conversion of their text stands (pending, running, done, failed with its reason). unreadPages are scanned pages this computer could not read.",
      inputSchema: {
        recordId: idRef.optional(),
        database: databaseRef.optional(),
        state: z.enum(["pending", "running", "done", "failed"]).optional(),
        limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ,
    },
    handler("imago_list_documents", "read", async (args: { recordId?: string; database?: string; state?: string; limit?: number; offset?: number }) => {
      if (args.recordId) await getRecord(args.recordId);
      const databaseId = args.database ? (await resolveDatabase(args.database)).database.id : undefined;
      return listed({ rowId: args.recordId, databaseId, state: args.state, limit: args.limit ?? 100, offset: args.offset ?? 0 });
    }),
  );

  server.registerTool(
    "imago_search_documents",
    {
      title: "Search inside documents",
      description:
        "Searches the text of the attached documents, passage by passage, and returns each passage with its document, record and pages so it can be cited. literal finds the words, semantic the meaning, hybrid (default) both. Read on around a result with imago_read_document (fromPassage). Only converted documents can be found.",
      inputSchema: {
        query: z.string().min(1).max(2000),
        mode: z.enum(["literal", "semantic", "hybrid"]).optional(),
        match: z.enum(["words", "phrase", "any"]).optional().describe("Every word, the exact phrase, or any significant word."),
        databases: z.array(databaseRef).max(100).optional(),
        recordIds: z.array(idRef).max(5000).optional().describe("Only the documents of these records."),
        documentIds: z.array(idRef).max(5000).optional(),
        perDocument: z.number().int().min(1).max(100).optional().describe("At most this many passages of each document, so results span several."),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
        offset: z.number().int().min(0).max(100000).optional(),
      },
      annotations: READ,
    },
    handler("imago_search_documents", "read", async (args: any) => {
      const databaseIds = args.databases?.length
        ? await Promise.all(args.databases.map(async (d: string) => (await resolveDatabase(d)).database.id))
        : undefined;
      const page: PassagePage = await run("searchPassages", {
        query: args.query,
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.match ? { match: args.match } : {}),
        ...(databaseIds ? { databaseIds } : {}),
        ...(args.recordIds ? { rowIds: args.recordIds } : {}),
        ...(args.documentIds ? { documentIds: args.documentIds } : {}),
        ...(args.perDocument ? { perDocument: args.perDocument } : {}),
        limit: args.limit ?? 20,
        offset: args.offset ?? 0,
      });
      const warning = !page.chunks
        ? "No converted text in scope: an empty result says nothing about the documents. Check their state with imago_list_documents."
        : args.mode !== "literal" && page.indexed < page.chunks
          ? `Only ${page.indexed} of ${page.chunks} passages are indexed by meaning: semantic results are incomplete (imago_queue_indexing indexes the rest).`
          : undefined;
      return {
        total: page.total,
        passagesInScope: page.chunks,
        indexedPassages: page.indexed,
        ...(warning ? { warning } : {}),
        results: page.passages.map((p) => ({
          documentId: p.documentId,
          fileName: p.fileName,
          recordId: p.rowId,
          recordTitle: p.recordTitle,
          database: p.databaseName,
          pages: p.pages,
          headings: p.headings,
          passage: p.index,
          text: clip(p.text),
          containsWords: p.literal,
          ...(p.score != null ? { score: Math.round(p.score * 1000) / 1000 } : {}),
        })),
      };
    }),
  );

  server.registerTool(
    "imago_read_document",
    {
      title: "Read a document",
      description:
        "The text of an attached document, as Markdown passages with their pages: from a page of the file (page, pages) or from a passage (fromPassage, passages), the start when neither is given. At most 40 passages per call; nextPassage says where to go on.",
      inputSchema: {
        documentId: idRef,
        page: z.number().int().min(1).optional().describe("Page of the file, from 1 (not the printed number)."),
        pages: z.number().int().min(1).max(40).optional().describe("How many pages from there. Default 1."),
        fromPassage: z.number().int().min(0).optional(),
        passages: z.number().int().min(1).max(40).optional().describe("Default 10."),
      },
      annotations: READ,
    },
    handler("imago_read_document", "read", async (args: { documentId: string; page?: number; pages?: number; fromPassage?: number; passages?: number }) => {
      if (args.page != null && args.fromPassage != null) throw new ToolError("Indica page o fromPassage, no los dos.");
      const document = await getDocument(args.documentId);
      if (document.state !== "done")
        return { document, note: "Its text is not ready: see state and error. Follow a conversion with imago_list_jobs." };
      const from = args.fromPassage ?? 0;
      const reading: DocumentReading = await run("readDocument", {
        documentId: args.documentId,
        ...(args.page != null ? { page: args.page, pages: args.pages ?? 1 } : { fromIndex: from, toIndex: from + (args.passages ?? 10) - 1 }),
      });
      const last = reading.parts.at(-1)?.index;
      return {
        document,
        totalPassages: reading.passages,
        ...(last != null && last + 1 < reading.passages ? { nextPassage: last + 1 } : {}),
        passages: reading.parts.map((p) => ({ passage: p.index, pages: p.pages, headings: p.headings, text: p.text })),
      };
    }),
  );

  if (!kit.writing) return;

  server.registerTool(
    "imago_add_documents",
    {
      title: "Add documents",
      description:
        `Attaches files of this computer to records: ${DOCUMENT_EXTENSIONS.map((e) => `.${e}`).join(", ")}. With recordId every file goes to that record; with database each file gets a new record titled with its file name. Imago keeps its own copy, and queues the conversion to text (with OCR for scanned pages where available) as a background task: follow it with imago_list_jobs; each document appears in its record, and in imago_list_documents, when the task reaches it. A folder stands for the documents directly in it. Attaching the same file twice to a record keeps one.`,
      inputSchema: {
        paths: z.array(z.string().min(1).max(4000)).min(1).max(MAX_FILES).describe("Absolute paths of files or folders."),
        recordId: idRef.optional(),
        database: databaseRef.optional(),
        property: propertyRef.optional().describe("The documents property (the first one when omitted)."),
      },
      annotations: WRITE,
    },
    handler("imago_add_documents", "write", async (args: { paths: string[]; recordId?: string; database?: string; property?: string }) => {
      if (!!args.recordId === !!args.database) throw new ToolError("Indica recordId (adjuntar a un registro) o database (un registro nuevo por archivo), uno de los dos.");
      const row = args.recordId ? await getRecord(args.recordId) : null;
      const detail = await resolveDatabase(row?.databaseId ?? args.database!);
      const column = documentProperty(detail, args.property);
      const { files, ignored } = await readableFiles(args.paths, DOCUMENT_EXTENSIONS, MAX_FILES);
      const jobs = new Set<string>(),
        records: { id: string; title: string; files: string[] }[] = [];
      if (row) {
        jobs.add(await run("_addDocuments", { rowId: row.id, columnId: column.id, paths: files }));
        records.push({ id: row.id, title: row.title, files: files.map((f) => path.basename(f)) });
      } else {
        const title = detail.columns.find((c) => c.type === "title");
        const titles = files.map((f) => path.basename(f, path.extname(f)));
        const ids: string[] = await run("createRows", { databaseId: detail.database.id, count: files.length });
        try {
          if (title) await run("_mcpSetCells", { cells: ids.map((rowId, i) => ({ rowId, columnId: title.id, value: titles[i] })) });
        } catch (error) {
          await run("deleteRows", { ids }).catch(() => {});
          throw error;
        }
        for (const [i, file] of files.entries()) {
          jobs.add(await run("_addDocuments", { rowId: ids[i], columnId: column.id, paths: [file] }));
          records.push({ id: ids[i], title: titles[i], files: [path.basename(file)] });
        }
      }
      return { jobIds: [...jobs], property: column.name, files: files.length, records, ...(ignored.length ? { ignored } : {}) };
    }),
  );

  server.registerTool(
    "imago_convert_document",
    {
      title: "Convert a document again",
      description: "Queues the conversion of an attached document to text again: after a failure, or when Imago reads that format better than before. Its passages are made and indexed anew.",
      inputSchema: { documentId: idRef },
      annotations: WRITE,
    },
    handler("imago_convert_document", "write", async ({ documentId }: { documentId: string }) => {
      const document = await getDocument(documentId);
      if (["pending", "running"].includes(document.state)) throw new ToolError(`«${document.fileName}» ya se está convirtiendo.`);
      return { jobId: await run("convertDocumentAgain", { id: documentId }), fileName: document.fileName };
    }),
  );

  server.registerTool(
    "imago_delete_document",
    {
      title: "Remove a document",
      description: "Takes a document out of its record, with its converted text. The file it was added from stays where it was. This cannot be undone: ask the user first.",
      inputSchema: { documentId: idRef },
      annotations: DESTRUCTIVE,
    },
    handler("imago_delete_document", "write", async ({ documentId }: { documentId: string }) => {
      const document = await getDocument(documentId);
      await run("deleteDocument", { id: documentId });
      return { deleted: { documentId, fileName: document.fileName, recordId: document.recordId } };
    }),
  );
}
