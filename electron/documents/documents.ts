// The documents of «Documentos» properties: the managed copy of each file,
// the task that brings them in and converts them, and their Markdown.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID as uuid } from "node:crypto";
import { Repository, now } from "../db/repository";
import { hashFile } from "../import/images";
import { documentFormat, type DocumentFormat, type DocumentText, type McpDocument } from "../../shared/documents";
import { convertDocument, type ConvertProgress } from "./convert";
import { chunkMarkdown } from "../../shared/documentChunks";

/**
 * One task per «Añadir documento»: each item is a file to copy and convert,
 * or a document already in the collection to convert again.
 */
export type DocumentJobPayload = {
  databaseId: string;
  rowId: string;
  columnId: string;
  /** Each file names its own record: one waiting task gathers the files of many records. */
  files: { path?: string; name: string; assetId?: string; databaseId?: string; rowId?: string; columnId?: string }[];
};

type AssetRow = {
  id: string;
  row_id: string;
  column_id: string;
  file_name: string;
  original_path: string;
  content_hash: string;
  format: DocumentFormat;
};

/** At most this many documents per «Añadir documento». */
export const MAX_DOCUMENTS_PER_BATCH = 500;

export class Documents {
  constructor(public repo: Repository) {}

  /** Queues the files chosen for a record (paths come from the system dialog only). */
  enqueue(rowId: string, columnId: string, paths: string[]) {
    const row = this.repo.getRow(rowId);
    const column = this.repo.column(columnId);
    if (column.databaseId !== row.databaseId || column.type !== "documents")
      throw new Error("Elige una propiedad de documentos de este registro.");
    const files = paths
      .filter((file) => documentFormat(file))
      .map((file) => ({ path: file, name: path.basename(file) }));
    if (!files.length) throw new Error("No hay documentos compatibles entre los archivos elegidos.");
    if (files.length > MAX_DOCUMENTS_PER_BATCH)
      throw new Error("Añade como máximo 500 documentos cada vez.");
    return this.queue({ databaseId: row.databaseId, rowId, columnId, files });
  }

  /**
   * Adds the files to the conversion task that is still waiting, so attaching
   * a text to each of two hundred records makes one task, not two hundred.
   */
  private queue(payload: DocumentJobPayload) {
    const files = payload.files.map((file) => ({
      ...file,
      databaseId: payload.databaseId,
      rowId: payload.rowId,
      columnId: payload.columnId,
    }));
    return this.repo.db.transaction(() => {
      const waiting = this.repo.db
        .prepare("SELECT id,payload_json FROM jobs WHERE kind='documents' AND state='queued' AND done=0 ORDER BY rowid DESC LIMIT 1")
        .get() as { id: string; payload_json: string } | undefined;
      if (waiting) {
        const current = JSON.parse(waiting.payload_json) as DocumentJobPayload;
        const merged = [
          ...current.files.map((file) => ({
            ...file,
            databaseId: file.databaseId ?? current.databaseId,
            rowId: file.rowId ?? current.rowId,
            columnId: file.columnId ?? current.columnId,
          })),
          ...files,
        ];
        this.repo.db
          .prepare("UPDATE jobs SET payload_json=?,total=?,updated_at=? WHERE id=?")
          .run(JSON.stringify({ ...current, files: merged }), merged.length, now(), waiting.id);
        return waiting.id;
      }
      return this.repo.newJob("documents", { ...payload, files }, files.length);
    })();
  }

  /** Converts a document again (after a failure, or with a better engine). */
  reconvert(id: string) {
    const asset = this.asset(id);
    this.repo.db.transaction(() => {
      this.repo.db.prepare("DELETE FROM document_pages WHERE content_hash=?").run(asset.content_hash);
      this.repo.db.prepare("DELETE FROM document_chunks WHERE content_hash=?").run(asset.content_hash);
      this.repo.db
        .prepare("UPDATE document_texts SET state='pending',done_pages=0,unread_pages=0,markdown=NULL,error=NULL,updated_at=? WHERE content_hash=?")
        .run(now(), asset.content_hash);
      // A failed task for this document alone is replaced by the new attempt.
      const failed = this.repo.db.prepare("SELECT id,payload_json FROM jobs WHERE kind='documents' AND state='failed'").all() as { id: string; payload_json: string }[];
      for (const job of failed) {
        const payload = JSON.parse(job.payload_json) as DocumentJobPayload;
        const only = payload.files.every((file) => (file.rowId ?? payload.rowId) === asset.row_id && file.name === asset.file_name);
        if (payload.files.length && only) this.repo.db.prepare("DELETE FROM jobs WHERE id=?").run(job.id);
      }
    })();
    const row = this.repo.getRow(asset.row_id);
    return this.queue({
      databaseId: row.databaseId,
      rowId: asset.row_id,
      columnId: asset.column_id,
      files: [{ name: asset.file_name, assetId: asset.id }],
    });
  }

  /** Takes a document out of its record. Its file and text stay while another record uses them. */
  remove(id: string) {
    const asset = this.asset(id);
    this.repo.db.transaction(() => {
      this.repo.db.prepare("DELETE FROM document_assets WHERE id=?").run(id);
      if (!this.repo.db.prepare("SELECT 1 FROM document_assets WHERE content_hash=? LIMIT 1").get(asset.content_hash)) {
        this.repo.db.prepare("DELETE FROM document_pages WHERE content_hash=?").run(asset.content_hash);
        this.repo.db.prepare("DELETE FROM document_chunks WHERE content_hash=?").run(asset.content_hash);
        this.repo.db.prepare("DELETE FROM document_texts WHERE content_hash=?").run(asset.content_hash);
      }
    })();
  }

  /** The file to open in the system's own reader. */
  originalPath(id: string) {
    const file = this.asset(id).original_path;
    if (!fs.existsSync(file)) throw new Error("No se encuentra el archivo original.");
    return file;
  }

  text(id: string): DocumentText {
    const asset = this.asset(id);
    const text = this.repo.db
      .prepare("SELECT state,pages,markdown,engine FROM document_texts WHERE content_hash=?")
      .get(asset.content_hash) as { state: DocumentText["state"]; pages: number | null; markdown: string | null; engine: string | null } | undefined;
    return {
      id,
      fileName: asset.file_name,
      format: asset.format,
      state: text?.state ?? "pending",
      pages: text?.pages ?? null,
      markdown: text?.markdown ?? "",
      engine: text?.engine ?? null,
    };
  }

  /** The documents of a record, a database or the collection, with their state, for MCP. */
  list(input: { databaseId?: string; rowId?: string; documentId?: string; state?: string; limit?: number; offset?: number }): { total: number; documents: McpDocument[] } {
    const where: string[] = [],
      params: string[] = [];
    for (const [column, value] of [
      ["a.database_id", input.databaseId],
      ["a.row_id", input.rowId],
      ["a.id", input.documentId],
      ["coalesce(t.state,'pending')", input.state],
    ] as const)
      if (value) {
        where.push(`${column}=?`);
        params.push(value);
      }
    const from = `FROM document_assets a LEFT JOIN document_texts t ON t.content_hash=a.content_hash ${where.length ? "WHERE " + where.join(" AND ") : ""}`;
    const total = (this.repo.db.prepare(`SELECT count(*) n ${from}`).get(...params) as { n: number }).n;
    const documents = this.repo.db
      .prepare(
        `SELECT a.id documentId,a.file_name fileName,a.format,a.bytes,a.row_id recordId,
           coalesce((SELECT ce.value_text FROM db_cells ce JOIN db_columns tc ON tc.id=ce.column_id WHERE ce.row_id=a.row_id AND tc.type='title'),'') recordTitle,
           a.database_id databaseId,coalesce((SELECT name FROM db_databases WHERE id=a.database_id),'') database,a.column_id propertyId,
           coalesce(t.state,'pending') state,t.pages,coalesce(t.done_pages,0) donePages,coalesce(t.unread_pages,0) unreadPages,t.error
         ${from} ORDER BY a.database_id,a.row_id,a.position,a.created_at LIMIT ? OFFSET ?`,
      )
      .all(...params, Math.min(input.limit ?? 100, 500), input.offset ?? 0) as McpDocument[];
    return { total, documents };
  }

  /** One item of a «documents» task: bring the file in, then read it. */
  async processOne(
    payload: DocumentJobPayload,
    index: number,
    signal: AbortSignal,
    message: (text: string) => void,
  ): Promise<"imported" | "skipped"> {
    const item = payload.files[index];
    const target = {
      databaseId: item.databaseId ?? payload.databaseId,
      rowId: item.rowId ?? payload.rowId,
      columnId: item.columnId ?? payload.columnId,
    };
    const asset = item.assetId ? this.asset(item.assetId) : await this.bringIn(target, item, message);
    const state = this.repo.db
      .prepare("SELECT state FROM document_texts WHERE content_hash=?")
      .get(asset.content_hash) as { state: string } | undefined;
    if (state?.state === "done") return item.assetId ? "imported" : "skipped";
    this.repo.db
      .prepare("UPDATE document_texts SET state='running',error=NULL,updated_at=? WHERE content_hash=?")
      .run(now(), asset.content_hash);
    const progress: ConvertProgress = (done, total, unread) => {
      this.repo.db
        .prepare("UPDATE document_texts SET pages=?,done_pages=?,unread_pages=?,updated_at=? WHERE content_hash=?")
        .run(total, done, unread, now(), asset.content_hash);
      message(`${asset.file_name} · ${done.toLocaleString("es")} / ${total.toLocaleString("es")} págs.`);
    };
    try {
      const result = await convertDocument(this.repo, asset, signal, progress);
      this.repo.db
        .prepare("UPDATE document_texts SET state='done',pages=?,done_pages=?,unread_pages=?,markdown=?,engine=?,error=NULL,updated_at=? WHERE content_hash=?")
        .run(result.pages, result.pages, result.unreadPages, result.markdown, result.engine, now(), asset.content_hash);
      this.rechunk(asset.content_hash, result.markdown);
    } catch (error) {
      const paused = signal.aborted;
      this.repo.db
        .prepare("UPDATE document_texts SET state=?,error=?,updated_at=? WHERE content_hash=?")
        .run(paused ? "pending" : "failed", paused ? null : error instanceof Error ? error.message : String(error), now(), asset.content_hash);
      throw error;
    }
    return "imported";
  }

  /**
   * The passages of a converted text, for search. Their vectors come with the
   * next indexing pass, by the model the researcher chose.
   */
  rechunk(hash: string, markdown: string) {
    const insert = this.repo.db.prepare(
      "INSERT INTO document_chunks(content_hash,idx,text,headings_json,page_from,page_to,label_from,label_to,marks_json) VALUES(?,?,?,?,?,?,?,?,?)",
    );
    this.repo.db.transaction(() => {
      this.repo.db.prepare("DELETE FROM document_chunks WHERE content_hash=?").run(hash);
      for (const chunk of chunkMarkdown(markdown))
        insert.run(hash, chunk.index, chunk.text, JSON.stringify(chunk.headings), chunk.pageFrom, chunk.pageTo, chunk.labelFrom, chunk.labelTo, JSON.stringify(chunk.marks));
    })();
  }

  /** Copies the file into the collection (once per content) and lists it in the record. */
  private async bringIn(
    payload: Pick<DocumentJobPayload, "databaseId" | "rowId" | "columnId">,
    item: DocumentJobPayload["files"][number],
    message: (text: string) => void,
  ): Promise<AssetRow> {
    if (!item.path) throw new Error("Falta el archivo.");
    const format = documentFormat(item.path);
    if (!format) throw new Error("Formato de documento no compatible.");
    const stat = await fsp.stat(item.path);
    if (!stat.isFile()) throw new Error("El original no es un archivo.");
    message(`${item.name} · copiando`);
    const hash = await hashFile(item.path);
    const original = path.join(this.repo.root, "originals", hash + path.extname(item.path).toLowerCase());
    if (!fs.existsSync(original)) {
      const temp = path.join(this.repo.root, "staging", uuid());
      // A clone where the disk allows it (APFS): instant, and no space until either copy changes.
      await fsp.copyFile(item.path, temp, fs.constants.COPYFILE_FICLONE);
      if ((await hashFile(temp)) !== hash) {
        await fsp.unlink(temp);
        throw new Error("El original cambió durante la copia.");
      }
      await fsp.rename(temp, original);
    } else if ((await hashFile(original)) !== hash)
      throw new Error("La copia gestionada no supera la verificación de integridad.");
    const existing = this.repo.db
      .prepare("SELECT * FROM document_assets WHERE row_id=? AND column_id=? AND content_hash=?")
      .get(payload.rowId, payload.columnId, hash) as AssetRow | undefined;
    if (existing) return existing;
    const id = uuid(),
      at = now();
    this.repo.db.transaction(() => {
      const position = (
        this.repo.db
          .prepare("SELECT coalesce(max(position)+1,0) n FROM document_assets WHERE row_id=? AND column_id=?")
          .get(payload.rowId, payload.columnId) as { n: number }
      ).n;
      this.repo.db
        .prepare(
          "INSERT INTO document_assets(id,database_id,row_id,column_id,file_name,original_path,managed,content_hash,format,bytes,position,created_at) VALUES(?,?,?,?,?,?,1,?,?,?,?,?)",
        )
        .run(id, payload.databaseId, payload.rowId, payload.columnId, item.name, original, hash, format, stat.size, position, at);
      this.repo.db
        .prepare("INSERT OR IGNORE INTO document_texts(content_hash,format,state,updated_at) VALUES(?,?,'pending',?)")
        .run(hash, format, at);
      this.repo.db.prepare("UPDATE db_rows SET updated_at=? WHERE id=?").run(at, payload.rowId);
    })();
    return this.asset(id);
  }

  private asset(id: string): AssetRow {
    const asset = this.repo.db.prepare("SELECT * FROM document_assets WHERE id=?").get(id) as AssetRow | undefined;
    if (!asset) throw new Error("Documento no encontrado.");
    return asset;
  }
}
