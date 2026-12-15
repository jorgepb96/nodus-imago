// Where a photograph appears: one line per record of its family (its versions
// in the collection) and the reproductions added by hand, in date order. The
// work, page and caption come from the record's properties: a relation to a
// "sources" database, or properties named like work/page/caption, or those
// the researcher chooses for each database.
import { randomUUID } from "node:crypto";
import type { Repository } from "./repository";
import type { Variants } from "./variants";
import type { Works } from "./works";
import type { DatabaseColumn, DatabaseDetail } from "../../shared/databases";
import type { RecordRow } from "../../shared/imago";
import type {
  AppearanceFields,
  ImageAppearance,
  ImageVariantMember,
  ManualAppearance,
  Sensitivity,
} from "../../shared/variants";
import { exportCellText } from "../../shared/databaseExport";

const WORK = /obra|fuente|libro|publicaci|revista|[aá]lbum|source|work|book|journal|magazine/i,
  PAGE = /^p[aá]g|page/i,
  CAPTION = /pie|caption|leyenda|^t[ií]tulo$|^title$/i,
  AUTHOR = /autor|author|creador|creator/i,
  YEAR = /^a[nñ]o$|fecha|year|date/i;
/** Properties of a source that say when it was printed, most telling first. */
const PUBLISHED_YEAR = [/edici[oó]n|edition|publicaci[oó]n|publicad|published|impres|printed/i, /^a[nñ]o$|^year$/i, YEAR];
const TEXTUAL = ["text", "rich_text", "select", "multi_select", "status", "number", "url"];

/**
 * The relations that can say where a record was printed, best first: to a
 * Sources database, then to any other one that is not a photographic work, a
 * person or an event.
 */
export function sourceRelations(repo: Repository, detail: DatabaseDetail): DatabaseColumn[] {
  const kindOf = (column: DatabaseColumn) => {
    try {
      return repo.detail(column.config.relationTargetDatabaseId as string).database.kind ?? null;
    } catch {
      return null;
    }
  };
  const printed = detail.columns
    .filter((c) => c.type === "relation" && c.config.relationTargetDatabaseId && c.config.relationTargetDatabaseId !== detail.database.id)
    .map((column) => ({ column, kind: kindOf(column) }))
    .filter(({ kind }) => !["works", "people", "events"].includes(kind ?? ""));
  return [...printed.filter(({ kind }) => kind === "sources"), ...printed.filter(({ kind }) => kind !== "sources")].map(({ column }) => column);
}
/** Properties whose name says they hold the work a record was printed in. */
export const namedLikeWork = (columns: DatabaseColumn[], types = TEXTUAL) =>
  columns.filter((c) => c.type !== "title" && types.includes(c.type) && WORK.test(c.name.trim()));

type Row = {
  id: string;
  content_hash: string;
  work: string;
  author: string | null;
  year: number | null;
  page: string | null;
  caption: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};
const manualOf = (r: Row): ManualAppearance => ({
  id: r.id,
  contentHash: r.content_hash,
  work: r.work,
  author: r.author,
  year: r.year,
  page: r.page,
  caption: r.caption,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class Appearances {
  constructor(
    private repo: Repository,
    private variants: Variants,
    private workIndex?: Works,
  ) {}

  /** Reproductions added by hand to these files. */
  manual(hashes: string[]): ManualAppearance[] {
    if (!hashes.length) return [];
    return (
      this.repo.db
        .prepare(`SELECT * FROM image_appearances WHERE content_hash IN (${hashes.map(() => "?").join(",")}) ORDER BY year,work`)
        .all(...hashes) as Row[]
    ).map(manualOf);
  }

  save(input: {
    id?: string;
    assetId: string;
    work: string;
    author?: string | null;
    year?: number | null;
    page?: string | null;
    caption?: string | null;
    note?: string | null;
  }): ManualAppearance {
    const hash = (this.repo.asset(input.assetId) as { content_hash: string }).content_hash,
      at = new Date().toISOString(),
      clean = (v?: string | null) => (v?.trim() ? v.trim() : null);
    const id = input.id ?? randomUUID();
    if (input.id && !this.repo.db.prepare("SELECT 1 FROM image_appearances WHERE id=?").get(input.id))
      throw new Error("La aparición ya no existe.");
    this.repo.db
      .prepare(
        `INSERT INTO image_appearances VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET work=excluded.work,author=excluded.author,year=excluded.year,page=excluded.page,caption=excluded.caption,note=excluded.note,updated_at=excluded.updated_at`,
      )
      .run(id, hash, input.work.trim(), clean(input.author), input.year ?? null, clean(input.page), clean(input.caption), clean(input.note), at, at);
    return manualOf(this.repo.db.prepare("SELECT * FROM image_appearances WHERE id=?").get(id) as Row);
  }

  delete(id: string) {
    this.repo.db.prepare("DELETE FROM image_appearances WHERE id=?").run(id);
  }

  /** The properties that give work, page and caption in a database. */
  fieldsFor(detail: DatabaseDetail, chosen: AppearanceFields = {}) {
    const columns = detail.columns,
      byId = (id?: string | null) => (id ? (columns.find((c) => c.id === id) ?? null) : null),
      named = (pattern: RegExp, types = TEXTUAL) =>
        columns.find((c) => c.type !== "title" && types.includes(c.type) && pattern.test(c.name.trim())) ?? null;
    return {
      work: chosen.work === null ? null : (byId(chosen.work) ?? sourceRelations(this.repo, detail)[0] ?? namedLikeWork(columns)[0] ?? null),
      page: chosen.page === null ? null : (byId(chosen.page) ?? named(PAGE)),
      caption: chosen.caption === null ? null : (byId(chosen.caption) ?? named(CAPTION)),
    };
  }

  /**
   * The works of a record: one per related source record (with its author
   * and year, and the page, figure and caption its link records), or the
   * text of a property.
   */
  private works(column: DatabaseColumn | null, row: RecordRow) {
    type Work = {
      key: string | null;
      work: string | null;
      author: string | null;
      workDetail: string | null;
      year: number | null;
      page: string | null;
      figure: string | null;
      caption: string | null;
      note: string | null;
    };
    const none: Work = { key: null, work: null, author: null, workDetail: null, year: null, page: null, figure: null, caption: null, note: null };
    if (!column) return [none];
    if (column.type !== "relation") return [{ ...none, work: exportCellText(column, row).trim() || null }];
    const links = row.links?.[column.id] ?? [];
    if (!links.length) return [none];
    const sources = new Map(this.repo.hydrate(links.map((l) => l.id)).map((r) => [r.id, r]));
    const details = new Map<string, DatabaseDetail>();
    const detail = (id: string) => details.get(id) ?? details.set(id, this.repo.detail(id)).get(id)!;
    const text = (source: RecordRow, pattern: RegExp) => {
      const col = detail(source.databaseId).columns.find((c) => c.type !== "title" && pattern.test(c.name.trim()));
      return col ? exportCellText(col, source).trim() || null : null;
    };
    // When a work was printed: an edition or publication date first, then a plain year, then any date.
    const printedIn = (source: RecordRow) => {
      const columns = detail(source.databaseId).columns.filter((c) => ["number", "text", "date", "historical_date", "select"].includes(c.type));
      for (const pattern of PUBLISHED_YEAR) {
        const col = columns.find((c) => pattern.test(c.name.trim()));
        const value = col ? exportCellText(col, source).trim() : "";
        if (value) return value;
      }
      return null;
    };
    return links.map((link): Work => {
      const source = sources.get(link.id);
      const author = source ? text(source, AUTHOR) : null,
        year = source ? printedIn(source) : null,
        parsed = year?.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
      return {
        key: link.id,
        work: link.title,
        author,
        workDetail: [author, year].filter(Boolean).join(" · ") || null,
        year: parsed ? Number(parsed[1]) : null,
        page: link.page ?? null,
        figure: link.figure ?? null,
        caption: link.caption ?? null,
        note: link.note ?? null,
      };
    });
  }

  /**
   * When and with which caption a record was published: one entry per work it
   * is linked to (the source's year and the link's caption), or its own
   * caption property. For the circulation of a whole collection.
   */
  publications(row: RecordRow): { year: number | null; caption: string | null }[] {
    const used = this.fieldsFor(this.repo.detail(row.databaseId));
    const caption = used.caption ? exportCellText(used.caption, row).trim() || null : null;
    return this.works(used.work, row).map((w) => ({ year: w.year, caption: w.caption ?? caption }));
  }

  /** Every appearance of the image's family, the image's own record first among equal years. */
  async list(assetId: string, sensitivity: Sensitivity = "balanced", fields: Record<string, AppearanceFields> = {}): Promise<ImageAppearance[]> {
    const family = await this.variants.ofImage(assetId, sensitivity);
    const anchor = this.repo.asset(assetId) as { id: string; row_id: string; content_hash: string };
    const own = this.variants.describeOne(assetId);
    const entries: { member: ImageVariantMember | null; rowId: string; assetId: string; year: number | null; date: string | null; revision?: string }[] = [];
    if (own) entries.push({ member: null, rowId: anchor.row_id, assetId, year: own.year, date: own.date, revision: own.revision });
    const seen = new Set([anchor.row_id]);
    for (const m of family.members)
      if (!seen.has(m.rowId)) {
        seen.add(m.rowId);
        entries.push({ member: m, rowId: m.rowId, assetId: m.assetId, year: m.year, date: m.date, revision: m.revision });
      }
    // The records gathered with this one under a work count too, matched or not.
    const work = this.workIndex?.workOf(anchor.row_id) ?? null;
    if (work) {
      const others = this.repo.hydrate(work.reproductions.filter((id) => !seen.has(id)));
      for (const r of others) {
        seen.add(r.id);
        const image = r.images[0];
        const item = image ? this.variants.describeOne(image.id) : null;
        entries.push({
          member: { match: "confirmed" } as ImageVariantMember,
          rowId: r.id,
          assetId: image?.id ?? "",
          year: item?.year ?? null,
          date: item?.date ?? null,
          revision: image?.revision,
        });
      }
    }
    const rows = new Map(this.repo.hydrate(entries.map((e) => e.rowId)).map((r) => [r.id, r]));
    const hashOf = new Map([...rows.values()].flatMap((r) => r.images.map((i) => [i.id, i.contentHash] as const)));
    const details = new Map<string, DatabaseDetail>();
    const detail = (id: string) => details.get(id) ?? details.set(id, this.repo.detail(id)).get(id)!;
    const lines: ImageAppearance[] = entries.flatMap((e) => {
      const row = rows.get(e.rowId);
      if (!row) return [];
      const used = this.fieldsFor(detail(row.databaseId), fields[row.databaseId]);
      const page = used.page ? exportCellText(used.page, row).trim() || null : null,
        caption = used.caption ? exportCellText(used.caption, row).trim() || null : null;
      // One line per work the record is linked to: the same photograph in
      // five books is five appearances, each with its own page and caption.
      const works = this.works(used.work, row);
      return works.map((work) => ({
        id: works.length > 1 && work.key ? `${row.id}:${work.key}` : row.id,
        manual: false,
        assetId: e.assetId || null,
        rowId: row.id,
        databaseId: row.databaseId,
        databaseName: row.databaseName,
        title: row.title,
        revision: e.revision,
        work: work.work,
        workDetail: work.workDetail,
        author: work.author,
        // The record's date; the source's year when the record has none.
        year: e.year ?? work.year,
        date: e.date ?? (work.year ? String(work.year) : null),
        page: work.page ?? page,
        figure: work.figure,
        caption: work.caption ?? caption,
        note: work.note,
        // Kept apart for the circulation: when the work printed it, and when this copy was made.
        publicationYear: work.year,
        copyYear: e.year,
        copyDate: e.date,
        contentHash: e.member?.contentHash ?? (e.member ? null : anchor.content_hash) ?? hashOf.get(e.assetId) ?? null,
        match: e.member ? e.member.match : "self",
        fields: { work: used.work?.id ?? null, page: used.page?.id ?? null, caption: used.caption?.id ?? null },
      }));
    });
    const hashes = [family.contentHash, ...new Set(family.members.map((m) => m.contentHash))];
    for (const m of this.manual(hashes))
      lines.push({
        id: m.id,
        manual: true,
        assetId: null,
        rowId: null,
        databaseId: null,
        databaseName: null,
        title: null,
        work: m.work,
        workDetail: [m.author, m.year].filter(Boolean).join(" · ") || null,
        author: m.author,
        year: m.year,
        date: m.year ? String(m.year) : null,
        page: m.page,
        caption: m.caption,
        note: m.note,
        publicationYear: m.year,
        copyYear: null,
        copyDate: null,
        contentHash: m.contentHash,
        match: null,
      });
    return lines.sort(
      (a, b) =>
        (a.year ?? 9999) - (b.year ?? 9999) ||
        Number(a.match !== "self") - Number(b.match !== "self") ||
        (a.work ?? a.title ?? "").localeCompare(b.work ?? b.title ?? "", "es", { numeric: true }),
    );
  }
}
