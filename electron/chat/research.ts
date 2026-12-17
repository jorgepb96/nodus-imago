// What the research tools of the chat read, in the process that holds the
// collection: passages of documents, records with their properties, images,
// documents and links, and the images themselves for a model to look at.
// The main process turns these results into text for the model and keeps
// the short references (T1, I4, R2…) its answer cites.
import type { Repository } from "../db/repository";
import type { Engine } from "../ai/engine";
import type { PassageSearch } from "../documents/search";
import { exportCellText } from "../../shared/databaseExport";
import { assetView } from "../../shared/imageRotation";
import { orientedImage } from "../import/images";
import type {
  ResearchImage,
  ResearchPassage,
  ResearchRecord,
  ResearchRequest,
} from "../../shared/research";

/** Properties that only hold layout, files or actions. */
const SKIPPED = new Set(["button", "files", "documents", "attachment", "ai_image", "relation"]);
const PROPERTY_LIMIT = 700;

const clip = (text: string, n: number) => (text.length > n ? text.slice(0, n - 1).trimEnd() + "…" : text);

export class ResearchData {
  constructor(
    private repo: Repository,
    private engine: Engine,
    private passages: PassageSearch,
  ) {}

  async run(request: ResearchRequest): Promise<unknown> {
    switch (request.tool) {
      case "search_texts":
        return this.searchTexts(request.args);
      case "read":
        return this.read(request.args);
      case "search_images":
        return this.searchImages(request.args);
      case "records":
        return { records: request.args.ids.slice(0, 30).flatMap((id) => this.record(id, request.args.full) ?? []) };
      case "images":
        return { images: await this.images(request.args.ids.slice(0, 8)) };
    }
  }

  private async searchTexts(args: Extract<ResearchRequest, { tool: "search_texts" }>["args"]) {
    const ready = this.semanticReady();
    const page = await this.passages.search({
      query: args.query,
      mode: !ready ? "literal" : (args.mode ?? "hybrid"),
      match: args.match,
      rowIds: args.rowIds,
      databaseIds: args.databaseIds,
      limit: Math.min(args.limit ?? 8, 20),
      offset: args.offset,
      perDocument: args.perDocument ?? 2,
    });
    const passages: ResearchPassage[] = page.passages.map((p) => ({
      chunkId: p.chunkId,
      documentId: p.documentId,
      rowId: p.rowId,
      recordTitle: p.recordTitle,
      databaseName: p.databaseName,
      fileName: p.fileName,
      index: p.index,
      headings: p.headings,
      pages: p.pages,
      pageFrom: p.pageFrom,
      pageTo: p.pageTo,
      labelFrom: p.labelFrom,
      labelTo: p.labelTo,
      marks: p.marks,
      text: p.text,
      literal: p.literal,
    }));
    return {
      passages,
      total: page.total,
      chunks: page.chunks,
      indexed: page.indexed,
      mode: !ready ? "literal" : (args.mode ?? "hybrid"),
    };
  }

  private read(args: Extract<ResearchRequest, { tool: "read" }>["args"]) {
    const reading = this.passages.read({
      documentId: args.documentId,
      page: args.page,
      pages: Math.min(args.pages ?? 2, 6),
      fromIndex: args.fromIndex,
      toIndex: args.toIndex === undefined ? undefined : Math.min(args.toIndex, (args.fromIndex ?? 0) + 5),
    });
    const record = this.repo.db
      .prepare(
        "SELECT coalesce((SELECT ce.value_text FROM db_cells ce JOIN db_columns tc ON tc.id=ce.column_id WHERE ce.row_id=? AND tc.type='title'),'') title",
      )
      .get(reading.rowId) as { title: string };
    const passages: ResearchPassage[] = reading.parts.map((part) => ({
      chunkId: 0,
      documentId: reading.documentId,
      rowId: reading.rowId,
      recordTitle: record.title,
      databaseName: "",
      fileName: reading.fileName,
      literal: false,
      ...part,
    }));
    return { passages, total: reading.passages };
  }

  private semanticReady() {
    try {
      this.engine.ready(this.repo.getSettings().embeddingModel);
      return true;
    } catch {
      return false;
    }
  }

  private async searchImages(args: Extract<ResearchRequest, { tool: "search_images" }>["args"]) {
    const ready = this.semanticReady();
    if (!ready && !args.query) throw new Error("La búsqueda por imagen necesita el modelo de búsqueda instalado.");
    const input = {
      query: args.query,
      mode: ready ? (args.mode ?? "semantic") : ("literal" as const),
      match: "any" as const,
      databaseIds: args.databaseIds,
      similarAssetId: args.similarTo,
      semanticSources: args.sources ?? "both",
      limit: Math.min(args.limit ?? 12, 30),
      offset: args.offset,
    };
    if (args.rowIds?.length) {
      // Within the agent's view: every match in order, keeping the view's records.
      const inside = new Set(args.rowIds);
      const ids = (await this.engine.matchIds({ ...input, limit: undefined, offset: undefined })).filter((id) => inside.has(id));
      const from = args.offset ?? 0;
      return {
        total: ids.length,
        ranked: input.mode !== "literal",
        indexed: undefined,
        records: ids
          .slice(from, from + input.limit)
          .map((id) => this.record(id))
          .filter((record): record is ResearchRecord => !!record),
      };
    }
    const page = await this.engine.search(input);
    return {
      total: page.total,
      // A search by meaning orders every record; its total is not a count of matches.
      ranked: input.mode !== "literal",
      indexed: page.indexed,
      records: page.rows.map((row) => ({
        ...(this.record(row.id, false, row) as ResearchRecord),
        score: row.score,
      })),
    };
  }

  /** A record as the model reads it: its values, images, documents and links. */
  record(id: string, full = false, loaded?: ReturnType<Repository["getRow"]>): ResearchRecord | null {
    let row = loaded;
    if (!row) {
      try {
        row = this.repo.getRow(id);
      } catch {
        return null;
      }
    }
    const columns = this.repo.detail(row.databaseId).columns;
    const properties: [string, string][] = [];
    for (const column of columns) {
      if (column.type === "title" || SKIPPED.has(column.type)) continue;
      const text = exportCellText(column, row).replace(/\s+/g, " ").trim();
      if (text) properties.push([column.name, clip(text, full ? 4000 : PROPERTY_LIMIT)]);
    }
    const links: ResearchRecord["links"] = [];
    for (const column of columns) {
      if (column.type !== "relation") continue;
      for (const link of row.links?.[column.id] ?? []) {
        const details = [link.page && `p. ${link.page}`, link.figure && `fig. ${link.figure}`].filter(Boolean).join(" · ");
        links.push({
          property: column.name,
          rowId: link.id,
          title: link.title,
          details: details || undefined,
          caption: link.caption ? clip(link.caption, 400) : undefined,
          note: link.note ? clip(link.note, 400) : undefined,
        });
      }
    }
    return {
      rowId: row.id,
      databaseId: row.databaseId,
      databaseName: row.databaseName,
      title: row.title,
      properties,
      images: row.images.slice(0, full ? 60 : 8).map((image) => image.id),
      imageCount: row.images.length,
      documents: (row.documents ?? []).map((d) => ({
        documentId: d.id,
        fileName: d.fileName,
        pages: d.pages,
        state: d.state,
      })),
      links: links.slice(0, full ? 200 : 30),
      linkCount: links.length,
    };
  }

  /** Images resized for a model to look at, with the record each belongs to. */
  private async images(ids: string[]): Promise<ResearchImage[]> {
    const out: ResearchImage[] = [];
    for (const id of ids) {
      const asset = this.repo.db
        .prepare(
          "SELECT a.id,a.row_id rowId,a.original_path path,a.metadata_json metadata,coalesce((SELECT ce.value_text FROM db_cells ce JOIN db_columns tc ON tc.id=ce.column_id WHERE ce.row_id=a.row_id AND tc.type='title'),'') title FROM image_assets a WHERE a.id=?",
        )
        .get(id) as { id: string; rowId: string; path: string; metadata: string; title: string } | undefined;
      if (!asset) continue;
      try {
        const buffer = await (await orientedImage(asset.path, assetView(asset.metadata)))
          .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        out.push({ assetId: asset.id, rowId: asset.rowId, title: asset.title, base64: buffer.toString("base64"), mediaType: "image/jpeg" });
      } catch {
        // A missing original is left out; the model is told which ones it got.
      }
    }
    return out;
  }
}
