// Search over the passages of converted documents: by their words (FTS5,
// BM25), by meaning (one vector per passage, compared in memory), or both
// fused by rank. Results name the record, the file and the pages, so every
// passage found can be opened and cited.
import type { Repository } from "../db/repository";
import type { Engine } from "../ai/engine";
import { chunkPages } from "../../shared/documentChunks";
import type { DocumentReading, Passage, PassagePage, PassageSearchInput } from "../../shared/documents";
import { fuseRanks } from "../../shared/vectors";

/** Every passage vector of one model, held in one block of memory between searches. */
type Matrix = { contract: string; signature: string; ids: Int32Array; hashes: Int32Array; names: string[]; dims: number; data: Float32Array };

const CANDIDATES = 3000;

/** Words of a query as an FTS5 expression: each quoted, so no word is read as syntax. */
export function ftsQuery(query: string, match: "words" | "phrase" | "any" = "words"): string | null {
  const words = query
    .normalize("NFC")
    .split(/[^\p{L}\p{N}'’*-]+/u)
    .map((w) => w.replace(/^['’-]+|['’-]+$/g, ""))
    .filter((w) => w.replace(/\*/g, "").length > 0);
  if (!words.length) return null;
  const quote = (w: string) => {
    const prefix = w.endsWith("*") && w.length > 2;
    const core = w.replace(/\*/g, "").replace(/"/g, '""');
    return `"${core}"${prefix ? " *" : ""}`.replace(" *", "*");
  };
  if (match === "phrase") return `"${words.map((w) => w.replace(/\*/g, "").replace(/"/g, '""')).join(" ")}"`;
  // Short function words would match everything: "any" keeps the rest.
  const significant = match === "any" ? words.filter((w) => w.length > 2) : words;
  return (significant.length ? significant : words).map(quote).join(match === "any" ? " OR " : " AND ");
}

export class PassageSearch {
  private matrix: Matrix | null = null;
  constructor(
    private repo: Repository,
    private engine: Engine,
  ) {}

  /** Documents in scope, by content: one text can be attached to several records. */
  private scope(input: PassageSearchInput) {
    const where: string[] = [],
      params: string[] = [];
    const list = (column: string, values?: string[]) => {
      if (!values) return;
      where.push(values.length ? `${column} IN (${values.map(() => "?").join(",")})` : "0");
      params.push(...values);
    };
    list("d.database_id", input.databaseIds);
    list("d.row_id", input.rowIds);
    list("d.id", input.documentIds);
    const assets = this.repo.db
      .prepare(
        `SELECT d.id,d.row_id rowId,d.database_id databaseId,d.content_hash hash,d.file_name fileName,coalesce(db.name,'') databaseName,
          coalesce((SELECT ce.value_text FROM db_cells ce JOIN db_columns tc ON tc.id=ce.column_id WHERE ce.row_id=d.row_id AND tc.type='title'),'') recordTitle
         FROM document_assets d LEFT JOIN db_databases db ON db.id=d.database_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY d.database_id,d.row_id,d.position`,
      )
      .all(...params) as { id: string; rowId: string; databaseId: string; hash: string; fileName: string; databaseName: string; recordTitle: string }[];
    const byHash = new Map<string, typeof assets>();
    for (const asset of assets) byHash.set(asset.hash, [...(byHash.get(asset.hash) ?? []), asset]);
    return byHash;
  }

  private vectors(contract: string): Matrix {
    const signature = JSON.stringify(
      this.repo.db.prepare("SELECT count(*) n,coalesce(max(rowid),0) m,coalesce(sum(chunk_id),0) s FROM chunk_embeddings WHERE contract=?").get(contract),
    );
    if (this.matrix?.contract === contract && this.matrix.signature === signature) return this.matrix;
    const rows = this.repo.db
      .prepare("SELECT e.chunk_id id,c.content_hash hash,e.vector FROM chunk_embeddings e JOIN document_chunks c ON c.id=e.chunk_id WHERE e.contract=?")
      .all(contract) as { id: number; hash: string; vector: Buffer }[];
    const dims = rows.length ? rows[0].vector.byteLength / 4 : 0;
    const ids = new Int32Array(rows.length),
      hashes = new Int32Array(rows.length),
      names: string[] = [],
      index = new Map<string, number>(),
      data = new Float32Array(rows.length * dims);
    rows.forEach((row, i) => {
      ids[i] = row.id;
      let h = index.get(row.hash);
      if (h === undefined) index.set(row.hash, (h = names.push(row.hash) - 1));
      hashes[i] = h;
      const v = new Float32Array(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength / 4);
      if (v.length === dims) data.set(v, i * dims);
    });
    this.matrix = { contract, signature, ids, hashes, names, dims, data };
    return this.matrix;
  }

  /** Ids of passages by their words, best first. */
  private literal(input: PassageSearchInput, hashes: Set<string>, match: "words" | "phrase" | "any"): number[] {
    const expression = ftsQuery(input.query, match);
    if (!expression) return [];
    const rows = this.repo.db
      .prepare(
        `SELECT c.id,c.content_hash hash FROM document_chunks_fts f JOIN document_chunks c ON c.id=f.rowid WHERE document_chunks_fts MATCH ? ORDER BY bm25(document_chunks_fts) LIMIT ${CANDIDATES * 4}`,
      )
      .all(expression) as { id: number; hash: string }[];
    return rows.filter((r) => hashes.has(r.hash)).map((r) => r.id).slice(0, CANDIDATES);
  }

  /** Ids of passages by meaning, best first, with their similarity. */
  private async semantic(input: PassageSearchInput, hashes: Set<string>) {
    const contract = this.engine.textContract();
    const matrix = this.vectors(contract);
    const scores = new Map<number, number>();
    if (!matrix.ids.length) return { ids: [] as number[], scores };
    const [query] = await this.engine.embed([{ text: input.query, role: "query" }]);
    if (query.length !== matrix.dims) throw new Error("Índice vectorial incompatible. Reconstrúyelo.");
    const allowed = new Uint8Array(matrix.names.length);
    matrix.names.forEach((name, i) => (allowed[i] = hashes.has(name) ? 1 : 0));
    const q = Float32Array.from(query);
    // Keep the best candidates without sorting every passage.
    const best: [number, number][] = [];
    let floor = -Infinity;
    for (let i = 0; i < matrix.ids.length; i++) {
      if (!allowed[matrix.hashes[i]]) continue;
      let dot = 0;
      const base = i * matrix.dims;
      for (let k = 0; k < matrix.dims; k++) dot += matrix.data[base + k] * q[k];
      if (best.length < CANDIDATES || dot > floor) {
        best.push([matrix.ids[i], dot]);
        if (best.length > CANDIDATES * 2) {
          best.sort((a, b) => b[1] - a[1]);
          best.length = CANDIDATES;
          floor = best[best.length - 1][1];
        }
      }
    }
    best.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    best.length = Math.min(best.length, CANDIDATES);
    for (const [id, value] of best) scores.set(id, value);
    return { ids: best.map(([id]) => id), scores };
  }

  async search(input: PassageSearchInput): Promise<PassagePage> {
    const query = input.query?.trim() ?? "";
    if (!query) throw new Error("Escribe una consulta.");
    const byHash = this.scope(input);
    const hashes = new Set(byHash.keys());
    const counts = hashes.size
      ? (this.repo.db
          .prepare(
            `SELECT count(*) chunks,count(e.chunk_id) vectors FROM document_chunks c LEFT JOIN chunk_embeddings e ON e.chunk_id=c.id AND e.contract=? WHERE c.content_hash IN (${[...hashes].map(() => "?").join(",")})`,
          )
          .get(this.engine.textContract(), ...hashes) as { chunks: number; vectors: number })
      : { chunks: 0, vectors: 0 };
    const mode = input.mode ?? "hybrid";
    const literalIds = mode === "semantic" ? [] : this.literal(input, hashes, input.match ?? (mode === "hybrid" ? "any" : "words"));
    const semantic = mode === "literal" || !counts.vectors ? { ids: [] as number[], scores: new Map<number, number>() } : await this.semantic(input, hashes);
    const exact = new Set(mode === "literal" ? literalIds : this.literal(input, hashes, input.match === "phrase" ? "phrase" : "words"));
    let ranked: number[];
    if (mode === "literal") ranked = literalIds;
    else if (mode === "semantic") ranked = semantic.ids;
    else
      ranked = fuseRanks(literalIds.map(String), semantic.ids.map(String), 0.5)
        .filter(([, value]) => value > 0)
        .map(([id]) => Number(id));
    // A few passages per document at most, so the results span the books.
    if (input.perDocument) {
      const perHash = new Map<string, number>();
      const hashOf = this.hashesOf(ranked);
      ranked = ranked.filter((id) => {
        const hash = hashOf.get(id) ?? "";
        const seen = perHash.get(hash) ?? 0;
        perHash.set(hash, seen + 1);
        return seen < input.perDocument!;
      });
    }
    const offset = input.offset ?? 0,
      limit = Math.min(input.limit ?? 20, 200);
    const page = ranked.slice(offset, offset + limit);
    const rows = page.length
      ? (this.repo.db
          .prepare(`SELECT * FROM document_chunks WHERE id IN (${page.map(() => "?").join(",")})`)
          .all(...page) as { id: number; content_hash: string; idx: number; text: string; headings_json: string; page_from: number | null; page_to: number | null; label_from: string | null; label_to: string | null; marks_json: string }[])
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const passages: Passage[] = [];
    for (const id of page) {
      const row = byId.get(id);
      if (!row) continue;
      const asset = byHash.get(row.content_hash)?.[0];
      if (!asset) continue;
      const chunk = { pageFrom: row.page_from, pageTo: row.page_to, labelFrom: row.label_from, labelTo: row.label_to };
      passages.push({
        chunkId: id,
        documentId: asset.id,
        rowId: asset.rowId,
        databaseId: asset.databaseId,
        databaseName: asset.databaseName,
        recordTitle: asset.recordTitle,
        fileName: asset.fileName,
        index: row.idx,
        text: row.text,
        headings: (JSON.parse(row.headings_json) as string[]).filter(Boolean),
        ...chunk,
        pages: chunkPages(chunk),
        marks: JSON.parse(row.marks_json),
        score: semantic.scores.get(id),
        literal: exact.has(id),
      });
    }
    return { passages, total: ranked.length, chunks: counts.chunks, indexed: counts.vectors };
  }

  private hashesOf(ids: number[]) {
    const out = new Map<number, string>();
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      for (const row of this.repo.db
        .prepare(`SELECT id,content_hash hash FROM document_chunks WHERE id IN (${part.map(() => "?").join(",")})`)
        .all(...part) as { id: number; hash: string }[])
        out.set(row.id, row.hash);
    }
    return out;
  }

  /**
   * The text around a passage or a page of a document, for reading on: the
   * passages from `from` to `to` (inclusive) of the document's text.
   */
  read(input: { documentId: string; fromIndex?: number; toIndex?: number; page?: number; pages?: number }): DocumentReading {
    const asset = this.repo.db.prepare("SELECT content_hash hash,file_name fileName,row_id rowId FROM document_assets WHERE id=?").get(input.documentId) as
      | { hash: string; fileName: string; rowId: string }
      | undefined;
    if (!asset) throw new Error("Documento no encontrado.");
    const total = (this.repo.db.prepare("SELECT count(*) n FROM document_chunks WHERE content_hash=?").get(asset.hash) as { n: number }).n;
    let rows: { idx: number; text: string; headings_json: string; page_from: number | null; page_to: number | null; label_from: string | null; label_to: string | null; marks_json: string }[];
    if (input.page !== undefined) {
      const last = input.page + Math.max(0, (input.pages ?? 1) - 1);
      rows = this.repo.db
        .prepare("SELECT * FROM document_chunks WHERE content_hash=? AND coalesce(page_to,page_from)>=? AND page_from<=? ORDER BY idx LIMIT 40")
        .all(asset.hash, input.page, last) as typeof rows;
    } else {
      const from = Math.max(0, input.fromIndex ?? 0),
        to = Math.min(total - 1, Math.max(from, input.toIndex ?? from), from + 39);
      rows = this.repo.db.prepare("SELECT * FROM document_chunks WHERE content_hash=? AND idx BETWEEN ? AND ? ORDER BY idx").all(asset.hash, from, to) as typeof rows;
    }
    return {
      documentId: input.documentId,
      rowId: asset.rowId,
      fileName: asset.fileName,
      passages: total,
      parts: rows.map((r) => {
        const chunk = { pageFrom: r.page_from, pageTo: r.page_to, labelFrom: r.label_from, labelTo: r.label_to };
        return { index: r.idx, headings: (JSON.parse(r.headings_json) as string[]).filter(Boolean), pages: chunkPages(chunk), ...chunk, marks: JSON.parse(r.marks_json), text: r.text };
      }),
    };
  }
}
