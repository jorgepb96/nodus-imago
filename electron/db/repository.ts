import { isHeritageColumn } from "../../shared/heritage";
import { heritagePlaces, restoreHeritage, type HeritageRestore } from "./heritage";
import Database from "better-sqlite3";
import { createHash, randomUUID as uuid } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { schema, scopeLegacyVisualTags, visualTagReviewsSchema } from "./schema";
import type { RecordDocument } from "../../shared/documents";
import {
  columnTypeHasOptions,
  decodeMultiSelect,
  encodeMultiSelect,
  isDatabaseColumnType,
  newDatabaseShortId,
  normalizeCellValue,
  aggregateRollup,
  type RollupFunction,
} from "../../shared/databases";
import type {
  DatabaseColumn,
  DatabaseColumnConfig,
  DatabaseColumnType,
  DatabaseDetail,
  DatabaseKind,
  DatabaseRow,
  DatabaseSummary,
  LinkDetails,
  RelationLink,
} from "../../shared/databases";
import { DATABASE_TEMPLATES, LINK_FIELDS, cleanLinkDetails, relationHasPlace } from "../../shared/databases";
import { databaseCellStorage } from "../../shared/databaseCellStorage";
import { cellIsWritable } from "../../shared/cellClipboard";
import { legacyNotionImagePaths } from "../../shared/notionAttachments";
import { exportCellText, linkSearchText } from "../../shared/databaseExport";
import {
  splitMultiValue,
  normalizeCsvValue,
  isNullMarker,
  optionKey,
  importedOptionColor,
} from "../../shared/databaseCsv";
import type { CsvImportOptions } from "../../shared/databaseCsv";
import { recordEmbeddingText, recordEmbeddingValues } from "../../shared/recordEmbedding";
import { computeFormulas } from "../../shared/databaseFormulaEval";
import type {
  PropertyFilter,
  PropertyFilterGroup,
  ImageAnnotation,
  ImageAsset,
  Job,
  Page,
  Proposal,
  HistoryKind,
  HistoryScope,
  HistoryStep,
  RecordRow,
  RecordStripItem,
  SearchInput,
  Settings,
  MapRecord,
  MapRecordsInput,
} from "../../shared/imago";
import { decodeDatabaseLocation } from "../../shared/databaseProperties";
import {
  installViewFunctions,
  compileViewFilters,
  compileViewSorts,
  propertyChoices,
} from "./viewQuery";
import { settingsSchema } from "../../shared/validation";
import { defaultEmbeddingModel } from "../../shared/embeddingBackends";
import { markdownBlocks, type PageDocument } from "../../shared/pageBlocks";
import { recomputeRollups, validateRollup } from "./rollups";
import {
  assetRevision,
  assetView,
  flipView,
  mirrorRegion,
  shownSize,
  toShown,
  turnView,
  validCrop,
  viewKey,
  type FlipAxis,
  type ImageView,
  type Region,
  type RotationDirection,
} from "../../shared/imageRotation";

export const now = () => new Date().toISOString();
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const parse = (value: string | null) => (value ? JSON.parse(value) : {});

type HistoryTarget = { databaseId?: string; batchId?: string };
// Clear batches can also record the other side of a relation. Their source is the database where the selection was cleared.
const HISTORY_DATABASE = `AND (@databaseId IS NULL OR CASE WHEN h.kind='clear' THEN json_extract(h.source,'$.databaseId')=@databaseId ELSE
  EXISTS (SELECT 1 FROM db_rows r WHERE r.id=h.row_id AND r.database_id=@databaseId)
  AND NOT EXISTS (
    SELECT 1 FROM history other LEFT JOIN db_rows r ON r.id=other.row_id
    WHERE other.batch_id=h.batch_id AND r.database_id IS NOT @databaseId
  ) END)`;
export class Repository {
  db: Database.Database;
  constructor(public root: string) {
    fs.mkdirSync(root, { recursive: true });
    for (const folder of ["originals", "thumbnails", "models", "staging"])
      fs.mkdirSync(path.join(root, folder), { recursive: true });
    this.db = new Database(path.join(root, "imago.sqlite"));
    installViewFunctions(this.db);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    const version = this.db
      .prepare("SELECT name FROM sqlite_master WHERE name='imago_schema'")
      .get();
    if (
      version &&
      (
        this.db.prepare("SELECT version FROM imago_schema").get() as {
          version: number;
        }
      ).version !== 1
    )
      throw new Error("Esquema Imago incompatible.");
    this.db.exec(schema);
    if (!(this.db.prepare("PRAGMA table_info(db_select_options)").all() as { name: string }[]).some((c) => c.name === "visual_tag_dictionary_id"))
      this.db.transaction(() => {
        this.db.exec(`
          ALTER TABLE db_select_options ADD COLUMN visual_tag_dictionary_id TEXT;
          ALTER TABLE image_tag_reviews RENAME TO image_tag_reviews_legacy;
          ${visualTagReviewsSchema}
          INSERT INTO image_tag_reviews(asset_id,reviewed_at) SELECT asset_id,reviewed_at FROM image_tag_reviews_legacy;
          DROP TABLE image_tag_reviews_legacy;
        `);
        scopeLegacyVisualTags(this.db);
      })();
    if ((this.db.prepare("PRAGMA table_info(image_tags)").all() as { name: string }[]).some((c) => c.name === "option_id"))
      this.db.transaction(() => this.db.exec(`
        INSERT INTO image_tag_options(region_id,option_id,position) SELECT id,option_id,0 FROM image_tags;
        DROP INDEX IF EXISTS image_tags_option;
        ALTER TABLE image_tags DROP COLUMN option_id;
      `))();
    // Collections indexed before stale tracking existed gain the column.
    if (
      !(
        this.db.prepare("PRAGMA table_info(record_embeddings)").all() as {
          name: string;
        }[]
      ).some((c) => c.name === "stale")
    )
      this.db.exec(
        "ALTER TABLE record_embeddings ADD COLUMN stale INTEGER NOT NULL DEFAULT 0",
      );
    // Vectors learn the values they describe, so renaming a property does not
    // make them stale. Older vectors gain it when their text is still current.
    if (
      !(this.db.prepare("PRAGMA table_info(record_embeddings)").all() as { name: string }[]).some(
        (c) => c.name === "value_hash",
      )
    )
      this.db.exec("ALTER TABLE record_embeddings ADD COLUMN value_hash TEXT");
    // Undo history learns what made each batch (so the proposals dialog
    // touches only proposals) and in which order batches were undone (Redo).
    // Batches undone before this existed stay out of Redo.
    const historyColumns = new Set(
      (
        this.db.prepare("PRAGMA table_info(history)").all() as {
          name: string;
        }[]
      ).map((c) => c.name),
    );
    for (const [name, type] of [
      ["kind", "TEXT"],
      ["undone_seq", "INTEGER"],
      ["undo_mark", "INTEGER"],
      // What wrote an AI value: model, revision and the hash of the exact
      // instructions (kept in ai_prompts), for the methodology report.
      ["source", "TEXT"],
    ])
      if (!historyColumns.has(name))
        this.db.exec(`ALTER TABLE history ADD COLUMN ${name} ${type}`);
    // Regions can be points and name a heritage element (option) of the record.
    const annotationColumns = new Set(
      (this.db.prepare("PRAGMA table_info(image_annotations)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!annotationColumns.has("kind"))
      this.db.exec("ALTER TABLE image_annotations ADD COLUMN kind TEXT NOT NULL DEFAULT 'rect'");
    if (!annotationColumns.has("option_id"))
      this.db.exec("ALTER TABLE image_annotations ADD COLUMN option_id TEXT");
    this.db.exec("CREATE INDEX IF NOT EXISTS annotations_option ON image_annotations(option_id) WHERE option_id IS NOT NULL");
    // Databases have a kind (images, sources, custom); older ones have none.
    if (!(this.db.prepare("PRAGMA table_info(db_databases)").all() as { name: string }[]).some((c) => c.name === "kind"))
      this.db.exec("ALTER TABLE db_databases ADD COLUMN kind TEXT");
    // A restored version can start from an earlier one (restore, then colourise).
    if (!(this.db.prepare("PRAGMA table_info(restorations)").all() as { name: string }[]).some((c) => c.name === "base_id"))
      this.db.exec("ALTER TABLE restorations ADD COLUMN base_id TEXT");
    // An AI-upscaled version records the parameters of its run (scale, creativity, profile…).
    if (!(this.db.prepare("PRAGMA table_info(restorations)").all() as { name: string }[]).some((c) => c.name === "params_json"))
      this.db.exec("ALTER TABLE restorations ADD COLUMN params_json TEXT");
    // The image workshop: each version's own operations and the SHA-256 of its file and of the original.
    {
      const columns = new Set((this.db.prepare("PRAGMA table_info(restorations)").all() as { name: string }[]).map((c) => c.name));
      for (const column of ["operations_json", "sha256", "source_sha256"])
        if (!columns.has(column)) this.db.exec(`ALTER TABLE restorations ADD COLUMN ${column} TEXT`);
    }
    // The chat reads filtered views and keeps a system prompt per conversation.
    {
      const columns = new Set((this.db.prepare("PRAGMA table_info(chat_conversations)").all() as { name: string }[]).map((c) => c.name));
      if (!columns.has("view_ids_json")) this.db.exec("ALTER TABLE chat_conversations ADD COLUMN view_ids_json TEXT NOT NULL DEFAULT '[]'");
      if (!columns.has("system_prompt_id")) this.db.exec("ALTER TABLE chat_conversations ADD COLUMN system_prompt_id TEXT");
    }
    // Heritage elements placed from OpenStreetMap keep the object they come from.
    if (!(this.db.prepare("PRAGMA table_info(heritage_elements)").all() as { name: string }[]).some((c) => c.name === "osm_ref"))
      this.db.exec("ALTER TABLE heritage_elements ADD COLUMN osm_ref TEXT");
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS history_batch ON history(batch_id); CREATE INDEX IF NOT EXISTS history_undone ON history(undone_seq) WHERE undone_seq IS NOT NULL;",
    );
    // The full-text index used to be kept in step by row_id, an unindexed
    // FTS column, so every record edit scanned the whole index (25 ms per
    // record in a 7,000-record catalogue: minutes for a rename or a type
    // change). It now shares search_documents' rowid; older collections are
    // migrated once.
    const trigger = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='search_delete'")
      .get() as { sql: string } | undefined;
    if (trigger && !trigger.sql.includes("rowid=old.rowid"))
      this.db.transaction(() => {
        this.db.exec(
          "DROP TRIGGER search_insert; DROP TRIGGER search_delete; DROP TRIGGER search_update; DELETE FROM records_fts;",
        );
        this.db.exec(schema);
        this.db.exec(
          "INSERT INTO records_fts(rowid,row_id,database_id,body) SELECT rowid,row_id,database_id,body FROM search_documents",
        );
      })();
    // Interrupted work resumes at its last committed item. Cancellation remains final.
    // Searches that send names to outside services wait for the researcher instead.
    this.db
      .prepare(
        "UPDATE jobs SET state='paused',message='Pausada al cerrar Imago: reanúdala cuando quieras, sigue donde se quedó.' WHERE kind='heritage' AND state IN ('running','queued')",
      )
      .run();
    this.db
      .prepare("UPDATE jobs SET state='queued' WHERE state='running'")
      .run();
    this.learnRecordValues();
  }
  /**
   * Text vectors made before values were kept (value_hash NULL) learn them
   * once, while their text is still the record's, so the next rename or
   * conversion does not send every older record back to indexing.
   */
  private learnRecordValues() {
    const done = "migration.recordValues";
    if (this.db.prepare("SELECT 1 FROM settings WHERE key=?").get(done)) return;
    const legacy = this.db
      .prepare(
        "SELECT row_id,contract,text_hash FROM record_embeddings WHERE value_hash IS NULL",
      )
      .all() as { row_id: string; contract: string; text_hash: string }[];
    const byRow = new Map<string, typeof legacy>();
    for (const e of legacy)
      (byRow.get(e.row_id) ?? byRow.set(e.row_id, []).get(e.row_id)!).push(e);
    const ids = [...byRow.keys()],
      columns = new Map<string, DatabaseColumn[]>(),
      learn = this.db.prepare(
        "UPDATE record_embeddings SET value_hash=?,stale=0 WHERE row_id=? AND contract=?",
      );
    this.db.transaction(() => {
      for (let i = 0; i < ids.length; i += 200)
        for (const row of this.hydrate(ids.slice(i, i + 200))) {
          if (!columns.has(row.databaseId))
            columns.set(row.databaseId, this.detail(row.databaseId).columns);
          const own = columns.get(row.databaseId)!,
            text = recordTextHash(recordEmbeddingText(own, row)),
            values = recordTextHash(recordEmbeddingValues(own, row));
          for (const e of byRow.get(row.id)!)
            if (e.text_hash === text) learn.run(values, row.id, e.contract);
        }
      this.db.prepare("INSERT INTO settings VALUES(?,'1')").run(done);
    })();
  }
  close() {
    this.db.close();
  }
  touchRows(ids: string[]) {
    if (!ids.length) return;
    const at = now(),
      serialized = JSON.stringify([...new Set(ids)]);
    this.db
      .prepare(
        "UPDATE db_rows SET updated_at=? WHERE id IN(SELECT value FROM json_each(?))",
      )
      .run(at, serialized);
    this.db
      .prepare(
        "UPDATE db_databases SET updated_at=? WHERE id IN(SELECT database_id FROM db_rows WHERE id IN(SELECT value FROM json_each(?)))",
      )
      .run(at, serialized);
  }
  /** The methodological decisions written down for a database. */
  decisions(databaseId: string): { markdown: string; updatedAt: string | null } {
    this.detail(databaseId);
    const row = this.db
      .prepare("SELECT markdown,updated_at updatedAt FROM db_decisions WHERE database_id=?")
      .get(databaseId) as { markdown: string; updatedAt: string } | undefined;
    return row ?? { markdown: "", updatedAt: null };
  }
  saveDecisions(databaseId: string, markdown: string): { updatedAt: string | null } {
    this.detail(databaseId);
    if (!markdown.trim()) {
      this.db.prepare("DELETE FROM db_decisions WHERE database_id=?").run(databaseId);
      return { updatedAt: null };
    }
    const at = now();
    this.db
      .prepare(
        "INSERT INTO db_decisions(database_id,markdown,updated_at) VALUES(?,?,?) ON CONFLICT(database_id) DO UPDATE SET markdown=excluded.markdown,updated_at=excluded.updated_at",
      )
      .run(databaseId, markdown, at);
    return { updatedAt: at };
  }
  list(): DatabaseSummary[] {
    return this.db
      .prepare(
        `SELECT d.id,d.short_id shortId,d.name,d.icon,d.kind,d.position,d.created_at createdAt,d.updated_at updatedAt,
      (SELECT count(*) FROM db_rows r WHERE r.database_id=d.id) rowCount FROM db_databases d ORDER BY d.position,d.id`,
      )
      .all() as DatabaseSummary[];
  }
  detail(id: string): DatabaseDetail {
    const database = this.db
      .prepare(
        `SELECT d.id,d.short_id shortId,d.name,d.icon,d.kind,d.position,d.created_at createdAt,d.updated_at updatedAt,
      (SELECT count(*) FROM db_rows r WHERE r.database_id=d.id) rowCount FROM db_databases d WHERE d.id=?`,
      )
      .get(id) as DatabaseSummary | undefined;
    if (!database) throw new Error("Base de datos no encontrada.");
    const columns = this.db
      .prepare(
        "SELECT id,database_id databaseId,name,type,position,config_json FROM db_columns WHERE database_id=? ORDER BY position,id",
      )
      .all(id) as any[];
    const options = this.db
      .prepare(
        "SELECT id,column_id columnId,label,color,position FROM db_select_options WHERE database_id=? ORDER BY position,id",
      )
      .all(id) as any[];
    return {
      database,
      columns: columns.map((c) => ({
        ...c,
        config: parse(c.config_json),
        options: options.filter((o) => o.columnId === c.id),
      })),
    };
  }
  column(id: string): DatabaseColumn {
    const row = this.db
      .prepare("SELECT database_id FROM db_columns WHERE id=?")
      .get(id) as { database_id: string } | undefined;
    if (!row) throw new Error("Propiedad no encontrada.");
    return this.detail(row.database_id).columns.find((c) => c.id === id)!;
  }
  create(
    name: string,
    defaults = true,
    identity?: { id: string; shortId: string },
    kind: DatabaseKind | null = null,
  ): DatabaseDetail {
    return this.db.transaction(() => {
      const id = identity?.id ?? uuid(),
        at = now();
      this.db
        .prepare("INSERT INTO db_databases(id,short_id,name,icon,kind,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(
          id,
          identity?.shortId ?? newDatabaseShortId(),
          name,
          null,
          kind,
          this.list().length,
          at,
          at,
        );
      if (kind)
        // The kind's starting properties; every one can be renamed or removed.
        for (const p of DATABASE_TEMPLATES[kind]) {
          const c = this.addColumn(id, p.name, p.type);
          if (p.options)
            this.saveOptions(
              c.id,
              p.options.map((label, i) => ({ label, color: importedOptionColor(i) })),
            );
        }
      else if (defaults) {
        this.addColumn(id, "Título", "title");
        this.addColumn(id, "Imágenes", "attachment");
      }
      return this.detail(id);
    })();
  }
  /** Changes what a database is for; its properties stay as they are. */
  /** The database's drawn icon («Name» or «Name:colour»), or null for its kind's. */
  setIcon(id: string, icon: string | null) {
    this.detail(id);
    this.db.prepare("UPDATE db_databases SET icon=?,updated_at=? WHERE id=?").run(icon, now(), id);
  }
  /** Puts the databases in this order; any left out keep their order after them. */
  reorderDatabases(ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new Error("El nuevo orden repite una base de datos.");
    const current = this.list().map((d) => d.id),
      known = new Set(current);
    if (ids.some((id) => !known.has(id))) throw new Error("Base de datos no encontrada.");
    const placed = new Set(ids),
      order = [...ids, ...current.filter((id) => !placed.has(id))];
    const update = this.db.prepare("UPDATE db_databases SET position=? WHERE id=?");
    this.db.transaction(() => order.forEach((id, position) => update.run(position, id)))();
  }
  setKind(id: string, kind: DatabaseKind | null) {
    this.detail(id);
    this.db.prepare("UPDATE db_databases SET kind=?,updated_at=? WHERE id=?").run(kind, now(), id);
  }
  addColumn(
    databaseId: string,
    name: string,
    type: DatabaseColumnType,
    config: DatabaseColumnConfig = {},
  ): DatabaseColumn {
    if (!isDatabaseColumnType(type)) throw new Error("Tipo desconocido.");
    const detail = this.detail(databaseId);
    if (type === "rollup") validateRollup(this, databaseId, config);
    if (type === "title" && detail.columns.some((c) => c.type === "title"))
      throw new Error("La base ya tiene una propiedad de título.");
    // «Also show in the other database as …»: an instruction, not stored.
    const inverseName =
      type === "relation" && typeof config.relationInverseName === "string" ? config.relationInverseName.trim() : "";
    if (type === "relation") {
      config = { ...config };
      delete config.relationInverseName;
      delete config.relationInverseColumnId;
    }
    const id = uuid(),
      at = now();
    this.db.transaction(() => {
      this.db
        .prepare("INSERT INTO db_columns VALUES(?,?,?,?,?,?,?,?)")
        .run(
          id,
          databaseId,
          name,
          type,
          detail.columns.length,
          JSON.stringify(config),
          at,
          at,
        );
      // A new formula column must show results for rows that already exist.
      if (type === "formula" || type === "rollup") {
        this.recompute(databaseId);
        this.rebuildText(databaseId);
      }
      if (inverseName) this.pairRelation(id, inverseName);
    })();
    return this.column(id);
  }
  /** The records a relation cell links to, in order. */
  private relationIds(rowId: string, columnId: string): string[] {
    const value = (
      this.db.prepare("SELECT value_text v FROM db_cells WHERE row_id=? AND column_id=?").get(rowId, columnId) as
        | { v: string | null }
        | undefined
    )?.v;
    try {
      const ids = value ? JSON.parse(value) : [];
      return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  /**
   * Makes a relation two-way: a twin property on the target database (or the
   * same one) that lists, for each record there, the records linking to it.
   * Existing links are copied to the twin.
   */
  pairRelation(columnId: string, inverseName: string): DatabaseColumn {
    const c = this.column(columnId);
    if (c.type !== "relation" || (c.config.relationTargetKind && c.config.relationTargetKind !== "db_row"))
      throw new Error("Solo una relación entre registros puede verse en las dos bases.");
    const target = c.config.relationTargetDatabaseId;
    if (!target) throw new Error("Elige primero la base de datos relacionada.");
    if (c.config.relationInverseColumnId) {
      try {
        return this.column(c.config.relationInverseColumnId as string);
      } catch {
        /* The twin is gone: a new one is made. */
      }
    }
    const name = inverseName.trim() || this.detail(c.databaseId).database.name;
    return this.db.transaction(() => {
      const inverse = this.addColumn(target, name, "relation", {
        relationTargetKind: "db_row",
        relationTargetDatabaseId: c.databaseId,
      });
      this.db
        .prepare("UPDATE db_columns SET config_json=?,updated_at=? WHERE id=?")
        .run(JSON.stringify({ ...inverse.config, relationInverseColumnId: columnId }), now(), inverse.id);
      this.db
        .prepare("UPDATE db_columns SET config_json=?,updated_at=? WHERE id=?")
        .run(JSON.stringify({ ...c.config, relationInverseColumnId: inverse.id }), now(), columnId);
      // The links that exist already, seen from the other side.
      const back = new Map<string, string[]>();
      for (const link of this.db
        .prepare(
          "SELECT r.row_id,r.target_id FROM db_relations r JOIN db_rows w ON w.id=r.row_id WHERE r.column_id=? AND r.target_kind='db_row' ORDER BY w.position,w.id,r.position",
        )
        .all(columnId) as { row_id: string; target_id: string }[])
        if (this.db.prepare("SELECT 1 FROM db_rows WHERE id=?").get(link.target_id))
          (back.get(link.target_id) ?? back.set(link.target_id, []).get(link.target_id)!).push(link.row_id);
      const titles = new Map(
        this.hydrate([...new Set([...back.values()].flat())]).map((r) => [r.id, r.title]),
      );
      const insert = this.db.prepare("INSERT INTO db_relations VALUES(?,?,?,?,?,?,?,?,?,?)");
      for (const [rowId, sources] of back) {
        sources.forEach((source, i) =>
          insert.run(uuid(), target, rowId, inverse.id, "db_row", source, null, titles.get(source) ?? "", i, now()),
        );
        this.rawCell(rowId, inverse.id, JSON.stringify(sources), "relation");
      }
      this.recompute(target);
      this.rebuildText(target);
      return this.column(inverse.id);
    })();
  }
  /**
   * Linked records ordered by their identifier (the record's title), in
   * natural order so FG002 precedes FG010, like table sorts. Links with the
   * same title keep the relation's order.
   */
  private linkedItemsByTitle(ids: string[], includePhotos: boolean): RecordStripItem[] {
    if (!ids.length) return [];
    const imageJoin = includePhotos
      ? `LEFT JOIN image_assets a ON a.id=(
           SELECT id FROM image_assets WHERE database_id=r.database_id AND row_id=r.id ORDER BY position,created_at LIMIT 1
         )`
      : "";
    const title = "coalesce(NULLIF(t.value_text,''),substr(r.id,1,8))";
    const items = this.db.prepare(
      `SELECT r.id,${title} title${includePhotos ? ",a.id imageId,a.metadata_json metadata" : ""}
       FROM json_each(?) linked JOIN db_rows r ON r.id=linked.value
       LEFT JOIN db_columns k ON k.database_id=r.database_id AND k.type='title'
       LEFT JOIN db_cells t ON t.row_id=r.id AND t.column_id=k.id
       ${imageJoin}
       ORDER BY imago_sort_text(${title}), linked.key`,
    ).all(JSON.stringify([...new Set(ids)])) as {
      id: string; title: string; imageId?: string | null; metadata?: string | null;
    }[];
    return items.map(({ id, title, imageId, metadata }) => ({
      id,
      title,
      image: imageId ? { id: imageId, revision: assetRevision(metadata) } : null,
    }));
  }
  /**
   * The records linked with one record, by property: those its relations
   * point at, and those that point at it from other properties (a book's
   * photographs when only the photographs hold the relation). The twin of a
   * two-way relation is not listed twice, and each group is ordered by the
   * linked records' identifier.
   */
  linkedRecords(rowId: string, limit = 200, includePhotos = false) {
    const row = this.getRow(rowId),
      columns = this.detail(row.databaseId).columns.filter((c) => c.type === "relation");
    const groups: {
      columnId: string;
      name: string;
      databaseName: string;
      direction: "out" | "in";
      total: number;
      rows: RecordRow[];
      photoIds?: string[];
      stripItems?: RecordStripItem[];
      /** Whether the links record page, figure and caption. */
      place: boolean;
      /** What each link records, by the other record's id. */
      details: Record<string, LinkDetails>;
    }[] = [];
    const detailsOf = (others: RecordRow[]) =>
      Object.fromEntries(others.flatMap((r) => {
        const d = this.linkDetails(rowId, r.id);
        return d ? [[r.id, d]] : [];
      }));
    const groupRecords = (items: RecordStripItem[]) => {
      const rows = this.hydrate(items.slice(0, limit).map((item) => item.id));
      return {
        total: items.length,
        rows,
        details: detailsOf(rows),
        ...(includePhotos && {
          stripItems: items,
          photoIds: items.filter((item) => item.image).map((item) => item.id),
        }),
      };
    };
    const ownTwins = new Set(columns.map((c) => c.config.relationInverseColumnId).filter(Boolean));
    for (const c of columns) {
      const items = this.linkedItemsByTitle(this.relationIds(rowId, c.id), includePhotos);
      if (!items.length) continue;
      const target = c.config.relationTargetDatabaseId as string | undefined;
      groups.push({
        columnId: c.id,
        name: c.name,
        databaseName: target ? this.detail(target).database.name : "",
        direction: "out",
        ...groupRecords(items),
        place: this.relationPlace(c),
      });
    }
    const incoming = this.db
      .prepare(
        "SELECT r.column_id,r.row_id FROM db_relations r WHERE r.target_kind='db_row' AND r.target_id=? ORDER BY r.column_id,r.created_at",
      )
      .all(rowId) as { column_id: string; row_id: string }[];
    const byColumn = new Map<string, string[]>();
    for (const link of incoming)
      if (!ownTwins.has(link.column_id)) (byColumn.get(link.column_id) ?? byColumn.set(link.column_id, []).get(link.column_id)!).push(link.row_id);
    for (const [columnId, links] of byColumn) {
      const c = this.column(columnId),
        items = this.linkedItemsByTitle(links, includePhotos);
      groups.push({
        columnId,
        name: c.name,
        databaseName: this.detail(c.databaseId).database.name,
        direction: "in",
        ...groupRecords(items),
        place: this.relationPlace(c),
      });
    }
    return groups;
  }
  /** Makes a two-way relation one-way again; both properties and their links stay. */
  unpairRelation(columnId: string) {
    const c = this.column(columnId),
      twin = c.config.relationInverseColumnId as string | undefined;
    this.db.transaction(() => {
      for (const id of [columnId, twin])
        if (id && this.db.prepare("SELECT 1 FROM db_columns WHERE id=?").get(id)) {
          const config = { ...this.column(id).config };
          delete config.relationInverseColumnId;
          this.db.prepare("UPDATE db_columns SET config_json=?,updated_at=? WHERE id=?").run(JSON.stringify(config), now(), id);
        }
    })();
  }
  /** Whether a relation's links record page, figure and caption (see relationHasPlace). */
  relationPlace(column: DatabaseColumn): boolean {
    const kind = (id: string | undefined) =>
      id ? ((this.db.prepare("SELECT kind FROM db_databases WHERE id=?").get(id) as { kind: DatabaseKind | null } | undefined)?.kind ?? null) : null;
    return relationHasPlace(column, kind(column.databaseId), kind(column.config.relationTargetDatabaseId as string | undefined));
  }
  /** Turns page, figure and caption on or off for a relation and its twin. */
  setRelationPlace(columnId: string, place: boolean) {
    const c = this.column(columnId);
    if (c.type !== "relation") throw new Error("La propiedad no es una relación.");
    const twinId = c.config.relationInverseColumnId as string | undefined;
    this.db.transaction(() => {
      for (const id of [columnId, twinId])
        if (id && this.db.prepare("SELECT 1 FROM db_columns WHERE id=?").get(id))
          this.db
            .prepare("UPDATE db_columns SET config_json=?,updated_at=? WHERE id=?")
            .run(JSON.stringify({ ...this.column(id).config, relationLinkDetails: place }), now(), id);
    })();
  }
  /** What the link between two records records; null when nothing. */
  linkDetails(a: string, b: string): LinkDetails | null {
    const [x, y] = a < b ? [a, b] : [b, a];
    const row = this.db.prepare("SELECT page,figure,caption,note FROM relation_details WHERE a=? AND b=?").get(x, y) as LinkDetails | undefined;
    return cleanLinkDetails(row);
  }
  /**
   * Records where a linked record shows this one (page, figure, caption) and
   * a note. The details belong to the pair of records, so both sides of a
   * two-way relation see them. One step of the history.
   */
  setLinkDetails(rowId: string, columnId: string, targetId: string, details: LinkDetails | null, history = true, batch?: string) {
    const column = this.column(columnId),
      row = this.getRow(rowId);
    if (column.type !== "relation" || column.databaseId !== row.databaseId)
      throw new Error("La propiedad no es una relación de este registro.");
    if (!this.relationIds(rowId, columnId).includes(targetId))
      throw new Error("Este registro no está enlazado por esa relación.");
    const target = this.getRow(targetId);
    const next = cleanLinkDetails(details),
      before = this.linkDetails(rowId, targetId);
    if (JSON.stringify(before) === JSON.stringify(next)) return before;
    const [a, b] = rowId < targetId ? [rowId, targetId] : [targetId, rowId],
      at = now();
    this.db.transaction(() => {
      if (next)
        this.db
          .prepare(
            "INSERT INTO relation_details(a,b,page,figure,caption,note,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET page=excluded.page,figure=excluded.figure,caption=excluded.caption,note=excluded.note,updated_at=excluded.updated_at",
          )
          .run(a, b, ...LINK_FIELDS.map((f) => next[f] ?? null), at);
      else this.db.prepare("DELETE FROM relation_details WHERE a=? AND b=?").run(a, b);
      if (history)
        this.db
          .prepare(
            "INSERT INTO history(batch_id,row_id,column_id,before_value,after_value,created_at,kind) VALUES(?,?,?,?,?,?,'link')",
          )
          .run(batch ?? uuid(), rowId, columnId, JSON.stringify({ target: targetId, details: before }), JSON.stringify({ target: targetId, details: next }), at);
      const update = this.db.prepare("UPDATE db_rows SET updated_at=? WHERE id=?");
      update.run(at, rowId);
      update.run(at, targetId);
      // Rollups showing a field of the links, on either side.
      this.recompute(row.databaseId);
      if (target.databaseId !== row.databaseId) this.recompute(target.databaseId);
      this.indexRow(rowId);
      this.indexRow(targetId);
    })();
    return next;
  }
  private relationTwin(column: DatabaseColumn) {
    const twinId = column.config.relationInverseColumnId as string | undefined;
    if (!twinId) return;
    try {
      const twin = this.column(twinId);
      if (twin.type === "relation" && twin.config.relationInverseColumnId === column.id) return twin;
    } catch {
      return;
    }
  }
  /** Keeps the twin of a two-way relation in step with a change on one side. */
  private mirrorRelation(rowId: string, column: DatabaseColumn, before: string[], after: string[]) {
    const twin = this.relationTwin(column);
    if (!twin) return;
    for (const t of before.filter((x) => !after.includes(x))) {
      if (!this.db.prepare("SELECT 1 FROM db_rows WHERE id=?").get(t)) continue;
      const ids = this.relationIds(t, twin.id);
      if (ids.includes(rowId)) this.setCell(t, twin.id, JSON.stringify(ids.filter((x) => x !== rowId)), false);
    }
    for (const t of after.filter((x) => !before.includes(x))) {
      const ids = this.relationIds(t, twin.id);
      if (!ids.includes(rowId))
        this.setCell(t, twin.id, JSON.stringify(twin.config.relationCardinality === "one" ? [rowId] : [...ids, rowId]), false);
    }
  }
  updateColumn(id: string, name?: string, config?: DatabaseColumnConfig) {
    const c = this.column(id);
    // Only how the options look changed (their order, their icons): nothing
    // to recompute.
    const { optionSort: sortBefore, optionIcons: iconsBefore, visualTagsDictionary: dictionaryBefore, ...kept } = c.config;
    const { optionSort: sortAfter, optionIcons: iconsAfter, visualTagsDictionary: dictionaryAfter, ...next } = config ?? c.config;
    const layoutOnly =
      !!config &&
      (sortBefore !== sortAfter ||
        JSON.stringify(iconsBefore ?? {}) !== JSON.stringify(iconsAfter ?? {}) ||
        (dictionaryBefore ?? null) !== (dictionaryAfter ?? null)) &&
      (name == null || name === c.name) &&
      JSON.stringify(kept) === JSON.stringify(next);
    if (c.type === "rollup" && config)
      validateRollup(this, c.databaseId, config);
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE db_columns SET name=?,config_json=?,updated_at=? WHERE id=?",
        )
        .run(name ?? c.name, JSON.stringify(config ?? c.config), now(), id);
      if (layoutOnly) return;
      // Formulas may name the property; the search text holds values only,
      // so a rename alone leaves it as it is. Record vectors that include the
      // old name are refreshed as their records change.
      this.recompute(c.databaseId);
      if (config) this.rebuildText(c.databaseId);
    })();
  }
  pruneEquivalences(removedColumnIds: string[]) {
    if (!removedColumnIds.length) return;
    const removed = new Set(removedColumnIds),
      settings = this.getSettings(),
      groups = settings.fieldEquivalences
        .map((group) => ({
          ...group,
          columnIds: group.columnIds.filter((id) => !removed.has(id)),
        }))
        .filter((group) => group.columnIds.length >= 2);
    if (JSON.stringify(groups) !== JSON.stringify(settings.fieldEquivalences))
      this.updateSettings({ fieldEquivalences: groups });
  }
  deleteColumn(id: string) {
    const c = this.column(id);
    if (c.type === "title")
      throw new Error("La propiedad de título es obligatoria.");
    this.db.transaction(() => {
      // The twin of a two-way relation stays, as a one-way relation.
      if (c.type === "relation" && c.config.relationInverseColumnId) this.unpairRelation(id);
      // «Etiquetas visuales» gone: so are the regions of its tags.
      if (c.config.visualTags)
        this.db.prepare("DELETE FROM image_tags WHERE id IN (SELECT t.region_id FROM image_tag_options t JOIN db_select_options o ON o.id=t.option_id WHERE o.column_id=?)").run(id);
      this.db.prepare("DELETE FROM history WHERE column_id=?").run(id);
      this.db.prepare("DELETE FROM db_columns WHERE id=?").run(id);
      this.pruneEquivalences([id]);
      this.recompute(c.databaseId);
      this.rebuildText(c.databaseId);
      this.db
        .prepare(
          "DELETE FROM embeddings WHERE content_hash NOT IN (SELECT content_hash FROM image_assets)",
        )
        .run();
    })();
  }
  /**
   * Convert a property to another type, as Notion's "Change type": each value
   * is read as text and written in the new type. With `apply` false nothing
   * changes and the result says how many values the new type cannot hold, so
   * the interface can ask before losing them. Options are kept when moving
   * between select, status and multi-select.
   */
  convertColumn(id: string, type: DatabaseColumnType, apply: boolean) {
    const column = this.column(id);
    const convertible = new Set<DatabaseColumnType>([
      "text", "rich_text", "number", "date", "historical_date", "time", "select", "status",
      "multi_select", "checkbox", "url", "email", "phone", "location",
    ]);
    if (!convertible.has(column.type) || !convertible.has(type))
      throw new Error("Este tipo de propiedad no se puede convertir.");
    if (column.type === type) return { total: 0, lost: 0 };
    const ids = (
      this.db
        .prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position")
        .all(column.databaseId) as { id: string }[]
    ).map((r) => r.id);
    const optionTypes = (t: DatabaseColumnType) => columnTypeHasOptions(t);
    const keepOptions = optionTypes(column.type) && optionTypes(type);
    const labels = new Map(column.options.map((o) => [optionKey(o.label), o.id]));
    const created: { id: string; label: string }[] = [];
    const optionFor = (label: string) => {
      const key = optionKey(label);
      let found = labels.get(key);
      if (!found) {
        found = uuid();
        labels.set(key, found);
        created.push({ id: found, label: label.replace(/\s+/g, " ") });
      }
      return found;
    };
    let total = 0,
      lost = 0;
    const values: [string, string | null][] = [];
    for (let i = 0; i < ids.length; i += 500)
      for (const row of this.hydrate(ids.slice(i, i + 500))) {
        const text = exportCellText(column, row).trim();
        if (!text) {
          values.push([row.id, null]);
          continue;
        }
        total++;
        let value: string | null;
        if (optionTypes(type)) {
          const parts =
            type === "multi_select" ? splitMultiValue(text) : [text];
          if (keepOptions && column.type === "multi_select" && type !== "multi_select") {
            const selected = decodeMultiSelect(row.cells[column.id] ?? null);
            if (selected.length > 1) lost++;
            value = selected[0] ?? null;
          } else if (keepOptions && type === "multi_select") {
            value = encodeMultiSelect(
              column.type === "multi_select"
                ? decodeMultiSelect(row.cells[column.id] ?? null)
                : [row.cells[column.id]!],
            );
          } else if (keepOptions) value = row.cells[column.id] ?? null;
          else {
            const ids = [...new Set(parts.filter(Boolean).map(optionFor))];
            value = type === "multi_select" ? encodeMultiSelect(ids) : (ids[0] ?? null);
          }
        } else {
          value = normalizeCsvValue(type, text);
          if (value == null) lost++;
        }
        values.push([row.id, value]);
      }
    // A heritage property loses its element records and marks with its options.
    const heritage =
      isHeritageColumn(column) && !optionTypes(type)
        ? {
            elements: (this.db.prepare("SELECT count(*) n FROM heritage_elements WHERE column_id=?").get(id) as { n: number }).n,
            marks: (
              this.db
                .prepare("SELECT count(*) n FROM image_annotations WHERE option_id IN (SELECT id FROM db_select_options WHERE column_id=?)")
                .get(id) as { n: number }
            ).n,
          }
        : null;
    if (!apply) return heritage ? { total, lost, heritage } : { total, lost };
    const at = now();
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE db_columns SET type=?,updated_at=? WHERE id=?")
        .run(type, at, id);
      if (!optionTypes(type)) {
        if (heritage) {
          this.db
            .prepare("DELETE FROM image_annotations WHERE option_id IN (SELECT id FROM db_select_options WHERE column_id=?)")
            .run(id);
          this.db.prepare("DELETE FROM heritage_elements WHERE column_id=?").run(id);
        }
        this.db.prepare("DELETE FROM db_select_options WHERE column_id=?").run(id);
      }
      const insert = this.db.prepare(
        "INSERT INTO db_select_options(id,database_id,column_id,label,color,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
      );
      const start = keepOptions ? column.options.length : 0;
      if (!keepOptions && optionTypes(type))
        this.db.prepare("DELETE FROM db_select_options WHERE column_id=?").run(id);
      created.forEach((o, i) =>
        insert.run(o.id, column.databaseId, id, o.label, importedOptionColor(start + i), start + i, at, at),
      );
      if (column.type === "rich_text")
        this.db.prepare("DELETE FROM page_documents WHERE column_id=?").run(id);
      for (const [rowId, value] of values) this.rawCell(rowId, id, value, type);
      this.recompute(column.databaseId);
      this.rebuildText(column.databaseId);
    })();
    return { total, lost };
  }
  /**
   * Turns a property that names records of another database (a book id, a
   * title…) into a relation to those records, as Notion's "Convert to
   * relation": each value is matched against a property of the target (its
   * title by default), ignoring case, accents of width and extra spaces. With
   * `apply` false nothing changes and the result says what would be linked
   * and which values find no record. Saved views that filtered by the
   * property are rewritten to filter by the linked records.
   */
  convertToRelation(
    id: string,
    options: {
      targetDatabaseId: string;
      /** The target property that holds the same values; null: its title. */
      matchColumnId?: string | null;
      /** Keep the original values in a copy of the property. */
      keepCopy?: boolean;
      /** Create, in the target database, a record for each value with none. */
      createMissing?: boolean;
      /** Also show the relation in the target database, under this name. */
      inverseName?: string | null;
      apply: boolean;
    },
  ) {
    const column = this.column(id);
    if (!["text", "select", "multi_select", "status", "number", "url"].includes(column.type))
      throw new Error("Solo se puede convertir en relación una propiedad de texto, número o selección.");
    if (isHeritageColumn(column)) throw new Error("Una propiedad de patrimonio no se puede convertir en relación.");
    const target = this.detail(options.targetDatabaseId);
    const match = options.matchColumnId
      ? target.columns.find((c) => c.id === options.matchColumnId)
      : target.columns.find((c) => c.type === "title");
    if (!match || ["attachment", "files", "documents", "relation", "ai_image"].includes(match.type))
      throw new Error("Elige una propiedad de la base relacionada con los mismos valores.");
    const key = (value: string) => optionKey(value);
    // The target's records by their value of the matching property.
    const index = new Map<string, string[]>();
    const targetIds = (
      this.db.prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position").all(target.database.id) as { id: string }[]
    ).map((r) => r.id);
    for (let i = 0; i < targetIds.length; i += 500)
      for (const row of this.hydrate(targetIds.slice(i, i + 500))) {
        const text = (match.type === "title" ? row.title : exportCellText(match, row)).trim();
        if (text) (index.get(key(text)) ?? index.set(key(text), []).get(key(text))!).push(row.id);
      }
    const sourceIds = (
      this.db.prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position").all(column.databaseId) as { id: string }[]
    ).map((r) => r.id);
    const links = new Map<string, string[]>(),
      missing = new Map<string, { value: string; rows: number }>();
    let total = 0,
      linked = 0,
      ambiguous = 0;
    for (let i = 0; i < sourceIds.length; i += 500)
      for (const row of this.hydrate(sourceIds.slice(i, i + 500))) {
        const parts =
          column.type === "multi_select"
            ? decodeMultiSelect(row.cells[column.id] ?? null).flatMap((o) => column.options.find((x) => x.id === o)?.label ?? [])
            : [exportCellText(column, row).trim()].filter(Boolean);
        if (!parts.length) continue;
        total++;
        const ids: string[] = [];
        for (const part of parts) {
          const hits = index.get(key(part));
          if (hits?.length) {
            if (hits.length > 1) ambiguous++;
            if (!ids.includes(hits[0])) ids.push(hits[0]);
          } else {
            const m = missing.get(key(part)) ?? { value: part, rows: 0 };
            m.rows++;
            missing.set(key(part), m);
            ids.push(`missing:${key(part)}`);
          }
        }
        if (ids.some((x) => !x.startsWith("missing:"))) linked++;
        links.set(row.id, ids);
      }
    const preview = {
      total,
      linked,
      ambiguous,
      unmatchedRows: [...links.values()].filter((ids) => ids.every((x) => x.startsWith("missing:"))).length,
      unmatched: [...missing.values()].sort((a, b) => b.rows - a.rows || a.value.localeCompare(b.value, "es", { numeric: true })),
      matchColumnId: match.id,
    };
    if (!options.apply) return { ...preview, unmatched: preview.unmatched.slice(0, 50) };
    const at = now();
    this.db.transaction(() => {
      if (options.keepCopy !== false) this.duplicateColumn(id, "texto original");
      // Records for the values that have none, when asked.
      const created = new Map<string, string>();
      if (options.createMissing)
        for (const [k, m] of missing) {
          const row = this.createRow(target.database.id, false);
          this.setCell(row.id, match.id, m.value, false);
          created.set(k, row.id);
        }
      const resolve = (ids: string[]) =>
        ids.flatMap((x) => (x.startsWith("missing:") ? (created.has(x.slice(8)) ? [created.get(x.slice(8))!] : []) : [x]));
      // Saved views that filtered by the property now filter by the records.
      const optionTargets = new Map(column.options.map((o) => [o.id, index.get(key(o.label))?.[0] ?? created.get(key(o.label)) ?? null]));
      const remap = (filter: PropertyFilter): PropertyFilter | null => {
        if (filter.columnId !== id) return filter;
        if (filter.op === "empty" || filter.op === "not_empty") return filter;
        const values = Array.isArray(filter.value) ? filter.value : [filter.value];
        const targets = values.flatMap((v) => {
          const viaOption = optionTargets.get(v);
          if (viaOption) return [viaOption];
          const hit = index.get(key(String(v)))?.[0] ?? created.get(key(String(v)));
          return hit ? [hit] : [];
        });
        if (!targets.length) return null;
        const op = filter.op === "none" || filter.op === "not_equals" || filter.op === "not_contains" ? "none" : filter.op === "all" ? "all" : "any";
        return { ...filter, op, value: [...new Set(targets)] };
      };
      const remapGroup = (group: PropertyFilterGroup): PropertyFilterGroup => ({
        ...group,
        filters: group.filters.map(remap).filter((f): f is PropertyFilter => !!f),
        groups: (group.groups ?? []).map(remapGroup),
      });
      for (const view of this.db.prepare("SELECT id,criteria_json FROM db_views WHERE database_id=?").all(column.databaseId) as {
        id: string;
        criteria_json: string;
      }[]) {
        if (!view.criteria_json.includes(id)) continue;
        const criteria = JSON.parse(view.criteria_json);
        criteria.filters = (criteria.filters ?? []).map(remap).filter(Boolean);
        criteria.filterGroups = (criteria.filterGroups ?? []).map(remapGroup);
        criteria.sorts = (criteria.sorts ?? []).filter((s: { columnId: string }) => s.columnId !== id);
        this.db.prepare("UPDATE db_views SET criteria_json=?,updated_at=? WHERE id=?").run(JSON.stringify(criteria), at, view.id);
      }
      this.db
        .prepare("UPDATE db_columns SET type='relation',config_json=?,updated_at=? WHERE id=?")
        .run(JSON.stringify({ relationTargetKind: "db_row", relationTargetDatabaseId: target.database.id }), at, id);
      this.db.prepare("DELETE FROM db_select_options WHERE column_id=?").run(id);
      // Old undo steps hold values of the old type.
      this.db.prepare("DELETE FROM history WHERE column_id=?").run(id);
      this.db.prepare("DELETE FROM db_relations WHERE column_id=?").run(id);
      const titles = new Map<string, string>();
      const allTargets = [...new Set([...links.values()].flatMap(resolve))];
      for (let i = 0; i < allTargets.length; i += 500)
        for (const r of this.hydrate(allTargets.slice(i, i + 500))) titles.set(r.id, r.title);
      const insert = this.db.prepare("INSERT INTO db_relations VALUES(?,?,?,?,?,?,?,?,?,?)");
      for (const rowId of sourceIds) {
        const ids = resolve(links.get(rowId) ?? []);
        ids.forEach((t, i) => insert.run(uuid(), column.databaseId, rowId, id, "db_row", t, null, titles.get(t) ?? "", i, at));
        this.rawCell(rowId, id, ids.length ? JSON.stringify(ids) : null, "relation");
      }
      this.recompute(column.databaseId);
      this.rebuildText(column.databaseId);
      if (options.createMissing && created.size) {
        this.recompute(target.database.id);
        this.rebuildText(target.database.id);
      }
      if (options.inverseName?.trim()) this.pairRelation(id, options.inverseName);
    })();
    return { ...preview, unmatched: preview.unmatched.slice(0, 50), applied: true };
  }
  /** Copy a property, its options and its values, right after the original. */
  /** `copy` is the word for "copy" in the interface language. */
  duplicateColumn(id: string, copy = "copia") {
    const column = this.column(id);
    if (["title", "attachment", "files", "documents", "relation", "ai_image"].includes(column.type))
      throw new Error("Esta propiedad no se puede duplicar.");
    const detail = this.detail(column.databaseId),
      copyId = uuid(),
      at = now();
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE db_columns SET position=position+1 WHERE database_id=? AND position>?")
        .run(column.databaseId, column.position);
      const names = new Set(detail.columns.map((c) => c.name));
      let name = `${column.name} (${copy})`;
      for (let n = 2; names.has(name); n++) name = `${column.name} (${copy} ${n})`;
      const map = new Map(column.options.map((o) => [o.id, uuid()]));
      // Option icons follow their options to the new ids.
      const config = column.config.optionIcons
        ? {
            ...column.config,
            optionIcons: Object.fromEntries(
              Object.entries(column.config.optionIcons).flatMap(([oid, icon]) =>
                map.has(oid) ? [[map.get(oid)!, icon]] : [],
              ),
            ),
          }
        : column.config;
      this.db
        .prepare("INSERT INTO db_columns VALUES(?,?,?,?,?,?,?,?)")
        .run(copyId, column.databaseId, name, column.type, column.position + 1, JSON.stringify(config), at, at);
      for (const o of column.options) {
        const optionId = map.get(o.id)!;
        this.db
          .prepare("INSERT INTO db_select_options(id,database_id,column_id,label,color,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
          .run(optionId, column.databaseId, copyId, o.label, o.color, o.position, at, at);
      }
      const cells = this.db
        .prepare("SELECT * FROM db_cells WHERE column_id=?")
        .all(id) as Record<string, unknown>[];
      const insert = this.db.prepare(
        "INSERT INTO db_cells(row_id,column_id,value_text,value_type,value_number,value_integer,value_date,value_json,value_reference) VALUES(?,?,?,?,?,?,?,?,?)",
      );
      for (const cell of cells) {
        let text = cell.value_text as string | null;
        if (column.type === "select" || column.type === "status")
          text = text ? (map.get(text) ?? null) : null;
        if (column.type === "multi_select")
          text = encodeMultiSelect(decodeMultiSelect(text).map((o) => map.get(o)!).filter(Boolean));
        insert.run(cell.row_id, copyId, text, cell.value_type, cell.value_number, cell.value_integer, cell.value_date, cell.value_json, cell.value_reference);
      }
      if (column.type === "rich_text")
        this.db
          .prepare(
            "INSERT INTO page_documents(row_id,column_id,format,source_markdown,imported_markdown,tree_json) SELECT row_id,?,format,source_markdown,imported_markdown,tree_json FROM page_documents WHERE column_id=?",
          )
          .run(copyId, id);
      this.recompute(column.databaseId);
      this.rebuildText(column.databaseId);
    })();
    return this.column(copyId);
  }
  /**
   * A column summary for the table footer (Notion's "Calculate"), over every
   * record that matches the current search and filters, not only the page.
   */
  columnSummary(input: SearchInput, columnId: string, fn: RollupFunction, selected?: string[]) {
    const column = this.column(columnId);
    // `selected` comes from a semantic search; otherwise the filters decide.
    const ids =
      selected ??
      this.literalIds({ ...input, databaseIds: [column.databaseId], sorts: undefined, sortColumn: undefined });
    const values: (string | null)[] = [];
    for (let i = 0; i < ids.length; i += 500)
      for (const row of this.hydrate(ids.slice(i, i + 500))) {
        const raw = row.cells[column.id] ?? null;
        values.push(
          ["number", "date", "checkbox"].includes(column.type)
            ? raw
            : exportCellText(column, row) || null,
        );
      }
    // Multi-select counts its labels as one value per record; unique counts labels.
    if (fn === "count_unique" && column.type === "multi_select")
      return {
        value: String(new Set(values.flatMap((v) => (v ? v.split(", ") : []))).size),
        records: ids.length,
      };
    return { value: aggregateRollup(fn, values), records: ids.length };
  }
  /** New property order for a database: exactly its columns, each once. */
  reorderColumns(databaseId: string, columnIds: string[]) {
    const current = this.detail(databaseId).columns.map((c) => c.id);
    if (
      columnIds.length !== current.length ||
      new Set(columnIds).size !== columnIds.length ||
      columnIds.some((id) => !current.includes(id))
    )
      throw new Error(
        "El nuevo orden debe incluir cada propiedad de la base una sola vez.",
      );
    const at = now(),
      update = this.db.prepare(
        "UPDATE db_columns SET position=?,updated_at=? WHERE id=? AND database_id=?",
      );
    this.db.transaction(() =>
      columnIds.forEach((id, position) =>
        update.run(position, at, id, databaseId),
      ),
    )();
    return this.detail(databaseId);
  }
  saveOptions(
    columnId: string,
    input: { id?: string; label: string; color: string | null }[],
    { dropFromCells = false }: { dropFromCells?: boolean } = {},
  ) {
    const column = this.column(columnId);
    if (!columnTypeHasOptions(column.type))
      throw new Error("Esta propiedad no tiene opciones.");
    const visualTags = column.type === "multi_select" && column.config.visualTags;
    const dictionaries = new Map(visualTags
      ? (this.db.prepare("SELECT id,visual_tag_dictionary_id dictionaryId FROM db_select_options WHERE column_id=?")
        .all(columnId) as { id: string; dictionaryId: string | null }[]).map(({ id, dictionaryId }) => [id, dictionaryId] as const)
      : []);
    const labels = input.map((o) => JSON.stringify([
      (o.id && dictionaries.get(o.id)) || null,
      o.label.normalize("NFKC").trim().toLowerCase(),
    ]));
    if (new Set(labels).size !== labels.length)
      throw new Error("Hay opciones duplicadas.");
    const current = new Map(column.options.map((o) => [o.id, o]));
    const retained = input.flatMap((o) => o.id ? [o.id] : []);
    const retainedIds = new Set(retained);
    if (retained.some((id) => !current.has(id)))
      throw new Error("Identificador de opción ajeno a la propiedad.");
    if (retainedIds.size !== retained.length)
      throw new Error("ID de opción duplicado.");
    const removed = column.options.filter((o) => !retainedIds.has(o.id));
    const gone = new Set(removed.map((o) => o.id));
    const labelsChanged = input.some((o) => !o.id || current.get(o.id)?.label !== o.label.trim());
    const holding = (value: string) =>
      column.type === "multi_select"
        ? decodeMultiSelect(value).some((id) => gone.has(id))
        : gone.has(value);
    // Cells holding a removed option: refused, unless the user confirmed that
    // the option is to be taken out of those records.
    const inUse = gone.size
      ? (
          this.db
            .prepare("SELECT row_id,value_text FROM db_cells WHERE column_id=?")
            .all(columnId) as { row_id: string; value_text: string }[]
        ).filter((r) => holding(r.value_text))
      : [];
    if (inUse.length && !dropFromCells) {
      const option = removed.find((o) =>
        inUse.some((r) => r.value_text === o.id || decodeMultiSelect(r.value_text).includes(o.id)),
      )!;
      throw new Error(
        `La opción «${option.label}» está en uso. Reasigna sus registros antes de eliminarla.`,
      );
    }
    this.db.transaction(() => {
      const affected = new Set(inUse.map((r) => r.row_id));
      for (const r of visualTags ? [] : inUse) {
        const kept =
          column.type === "multi_select"
            ? decodeMultiSelect(r.value_text).filter((id) => !gone.has(id))
            : [];
        this.rawCell(
          r.row_id,
          columnId,
          kept.length ? encodeMultiSelect(kept) : null,
          column.type,
        );
      }
      this.db
        .prepare("DELETE FROM db_select_options WHERE column_id=?")
        .run(columnId);
      const insert = this.statement("INSERT INTO db_select_options(id,database_id,column_id,label,color,position,created_at,updated_at,visual_tag_dictionary_id) VALUES(?,?,?,?,?,?,?,?,?)");
      input.forEach((o, i) =>
        insert.run(
          o.id ?? uuid(),
          column.databaseId,
          columnId,
          o.label.trim(),
          o.color,
          i,
          now(),
          now(),
          (o.id && dictionaries.get(o.id)) || null,
        ),
      );
      if (visualTags && gone.size) {
        const reordered = column.options.filter((o) => retainedIds.has(o.id)).some((o, i) => o.id !== retained[i]);
        this.removeVisualTagOptions(column, [...gone], affected, reordered);
      }
      if (!labelsChanged && !affected.size) return;
      this.recompute(column.databaseId);
      if (labelsChanged) this.rebuildText(column.databaseId);
      else this.indexRows([...affected]);
    })();
  }
  createRow(databaseId: string, index = true): RecordRow {
    this.detail(databaseId);
    const id = uuid(),
      at = now();
    this.db
      .prepare("INSERT INTO db_rows VALUES(?,?,?,?,?)")
      .run(
        id,
        databaseId,
        (
          this.db
            .prepare(
              "SELECT coalesce(max(position),-1)+1 n FROM db_rows WHERE database_id=?",
            )
            .get(databaseId) as any
        ).n,
        at,
        at,
      );
    if (index) {
      this.recompute(databaseId);
      this.indexRow(id);
    }
    return this.getRow(id);
  }
  createRows(databaseId: string, count: number): string[] {
    if (!Number.isInteger(count) || count < 1 || count > 1000)
      throw new Error("Indica entre 1 y 1.000 registros.");
    this.detail(databaseId);
    const at = now(),
      start = (
        this.db
          .prepare(
            "SELECT coalesce(max(position),-1)+1 n FROM db_rows WHERE database_id=?",
          )
          .get(databaseId) as any
      ).n as number,
      ids = Array.from({ length: count }, () => uuid()),
      insert = this.db.prepare("INSERT INTO db_rows VALUES(?,?,?,?,?)");
    this.db.transaction(() => {
      ids.forEach((id, index) =>
        insert.run(id, databaseId, start + index, at, at),
      );
      this.recompute(databaseId);
      for (const id of ids) this.indexRow(id);
    })();
    return ids;
  }
  private statements = new Map<string, Database.Statement>();
  /** Prepared once per connection: rawCell runs for every cell of an import. */
  private statement(sql: string) {
    let prepared = this.statements.get(sql);
    if (!prepared) {
      prepared = this.db.prepare(sql);
      this.statements.set(sql, prepared);
    }
    return prepared;
  }
  rawCell(
    rowId: string,
    columnId: string,
    value: string | null,
    type: DatabaseColumnType,
  ) {
    if (type === "rich_text") {
      if (value == null)
        this.statement(
          "DELETE FROM page_documents WHERE row_id=? AND column_id=?",
        ).run(rowId, columnId);
      else
        this.statement(
          "INSERT INTO page_documents(row_id,column_id,format,source_markdown,tree_json) VALUES(?,?,?,?,?) ON CONFLICT(row_id,column_id) DO UPDATE SET source_markdown=excluded.source_markdown,tree_json=excluded.tree_json",
        ).run(
          rowId,
          columnId,
          "imago.blocks/1",
          value,
          JSON.stringify(markdownBlocks(value)),
        );
    }
    if (value == null)
      this.statement("DELETE FROM db_cells WHERE row_id=? AND column_id=?").run(
        rowId,
        columnId,
      );
    else {
      const v = databaseCellStorage(type, value);
      this.statement(
        `INSERT INTO db_cells(row_id,column_id,value_text,value_type,value_number,value_integer,value_date,value_json,value_reference) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(row_id,column_id) DO UPDATE SET value_text=excluded.value_text,value_type=excluded.value_type,value_number=excluded.value_number,value_integer=excluded.value_integer,value_date=excluded.value_date,value_json=excluded.value_json,value_reference=excluded.value_reference`,
      ).run(
        rowId,
        columnId,
        v.value_text,
        v.value_type,
        v.value_number,
        v.value_integer,
        v.value_date,
        v.value_json,
        v.value_reference,
      );
    }
  }
  /** `batch` groups several cells into one Undo step (a change made through MCP). */
  setCell(
    rowId: string,
    columnId: string,
    raw: string | null,
    history = true,
    batch?: string,
    /** Who wrote it, when not the researcher: an AI property's model and instructions. */
    origin?: { kind: HistoryKind; source?: string },
    /** A table clear records the original values and the affected inverse cells explicitly. */
    replayClear = false,
  ) {
    const c = this.column(columnId),
      row = this.getRow(rowId);
    if (c.databaseId !== row.databaseId)
      throw new Error("La propiedad pertenece a otra base de datos.");
    if (
      [
        "formula",
        "rollup",
        "unique_id",
        "created_time",
        "last_edited_time",
        "attachment",
        "files",
      ].includes(c.type)
    )
      throw new Error(
        "Propiedad calculada o de archivo: utiliza su editor específico.",
      );
    if (c.config.visualTags)
      throw new Error("Las etiquetas visuales se asignan dibujando regiones sobre la imagen.");
    if (history && legacyNotionImagePaths(c, row.databaseName, row.cells[columnId]).length)
      throw new Error("Las referencias de importación son de solo lectura.");
    const value = replayClear ? raw : normalizeCellValue(c.type, raw);
    const optionIds =
      c.type === "multi_select"
        ? decodeMultiSelect(value)
        : columnTypeHasOptions(c.type) && value
          ? [value]
          : [];
    if (optionIds.some((v) => !c.options.some((o) => o.id === v)))
      throw new Error("Opción no válida para esta propiedad.");
    if (c.type === "number" && raw?.trim() && value == null)
      throw new Error("Número no válido.");
    this.db.transaction(() => {
      if (c.type === "relation") {
        const targets = value ? JSON.parse(value) : [];
        if (
          !Array.isArray(targets) ||
          targets.some((t) => typeof t !== "string")
        )
          throw new Error("Selecciona los registros relacionados.");
        if (c.config.relationCardinality === "one" && targets.length > 1)
          throw new Error("Solo se permite una relación.");
        for (const t of targets) {
          const target = this.getRow(t);
          if (
            c.config.relationTargetDatabaseId &&
            c.config.relationTargetDatabaseId !== target.databaseId
          )
            throw new Error("Base relacionada incompatible.");
        }
        this.db
          .prepare("DELETE FROM db_relations WHERE row_id=? AND column_id=?")
          .run(rowId, columnId);
        targets.forEach((t, i) =>
          this.db
            .prepare("INSERT INTO db_relations VALUES(?,?,?,?,?,?,?,?,?,?)")
            .run(
              uuid(),
              row.databaseId,
              rowId,
              columnId,
              "db_row",
              t,
              null,
              this.getRow(t).title,
              i,
              now(),
            ),
        );
      }
      const linkedBefore = c.type === "relation" && !replayClear ? this.relationIds(rowId, columnId) : [];
      if (history && (row.cells[columnId] ?? null) !== value)
        this.db
          .prepare(
            "INSERT INTO history(batch_id,row_id,column_id,before_value,after_value,created_at,kind,source) VALUES(?,?,?,?,?,?,?,?)",
          )
          .run(
            batch ?? uuid(),
            rowId,
            columnId,
            row.cells[columnId] ?? null,
            value,
            now(),
            origin?.kind ?? null,
            origin?.source ?? null,
          );
      this.rawCell(rowId, columnId, value, c.type);
      this.db
        .prepare("UPDATE db_rows SET updated_at=? WHERE id=?")
        .run(now(), rowId);
      this.db
        .prepare("UPDATE db_databases SET updated_at=? WHERE id=?")
        .run(now(), row.databaseId);
      this.recompute(row.databaseId);
      this.indexRow(rowId);
      // A two-way relation: the records on the other side follow. Undo and
      // redo come through here too, so both sides go back together.
      if (c.type === "relation" && !replayClear) this.mirrorRelation(rowId, c, linkedBefore, this.relationIds(rowId, columnId));
    })();
  }
  clearTableCells({ databaseId, cells }: { databaseId: string; cells: { rowId: string; columnId: string }[] }) {
    return this.db.transaction(() => {
      const batchId = uuid();
      const selected = new Set<string>();
      const snapshots = new Map<string, { rowId: string; columnId: string; before: string | null }>();
      const importedPages = new Map<string, string>();
      const readCell = this.db.prepare("SELECT value_text FROM db_cells WHERE row_id=? AND column_id=?").pluck();
      const readImportedPage = this.db.prepare("SELECT imported_markdown FROM page_documents WHERE row_id=? AND column_id=?").pluck();
      const rowDatabase = this.db.prepare("SELECT database_id FROM db_rows WHERE id=?").pluck();
      const databaseName = this.db.prepare("SELECT name FROM db_databases WHERE id=?").pluck().get(databaseId) as string | undefined;
      const snapshot = (rowId: string, columnId: string) => {
        const key = JSON.stringify([rowId, columnId]);
        if (!snapshots.has(key)) {
          const before = (readCell.get(rowId, columnId) as string | undefined) ?? null;
          snapshots.set(key, { rowId, columnId, before });
        }
        return key;
      };
      for (const { rowId, columnId } of cells) {
        const column = this.column(columnId);
        if (column.databaseId !== databaseId || rowDatabase.get(rowId) !== databaseId || !cellIsWritable(column))
          throw new Error("Hay celdas que no se pueden vaciar en esta base de datos.");
        const key = snapshot(rowId, columnId);
        if (legacyNotionImagePaths(column, databaseName, snapshots.get(key)!.before).length)
          throw new Error("Las referencias de importación son de solo lectura.");
        selected.add(key);
        if (column.type === "rich_text") {
          const importedMarkdown = readImportedPage.get(rowId, columnId);
          if (typeof importedMarkdown === "string") importedPages.set(key, importedMarkdown);
        }
        if (column.type !== "relation") continue;
        const twin = this.relationTwin(column);
        if (twin) for (const target of this.relationIds(rowId, columnId)) snapshot(target, twin.id);
      }
      for (const key of selected) {
        const { rowId, columnId, before } = snapshots.get(key)!;
        if (before !== null) this.setCell(rowId, columnId, null, false);
      }
      const insert = this.db.prepare(
        "INSERT INTO history(batch_id,row_id,column_id,before_value,after_value,created_at,kind,source) VALUES(?,?,?,?,?,?,'clear',?)",
      );
      const at = now();
      let changes = 0;
      for (const [key, { rowId, columnId, before }] of snapshots) {
        const after = (readCell.get(rowId, columnId) as string | undefined) ?? null;
        if (after === before) continue;
        insert.run(batchId, rowId, columnId, before, after, at, JSON.stringify({ databaseId, importedMarkdown: importedPages.get(key) }));
        if (selected.has(key)) changes++;
      }
      return { batchId: changes ? batchId : null, changes };
    })();
  }
  pageDocument(rowId: string, columnId: string): PageDocument {
    const row = this.getRow(rowId),
      column = this.column(columnId);
    if (column.databaseId !== row.databaseId || column.type !== "rich_text")
      throw Error("Documento incompatible.");
    const saved = this.db
      .prepare(
        "SELECT source_markdown,imported_markdown,tree_json FROM page_documents WHERE row_id=? AND column_id=?",
      )
      .get(rowId, columnId) as any;
    const sourceMarkdown = row.cells[columnId] ?? "";
    return {
      format: "imago.blocks/1",
      sourceMarkdown,
      importedMarkdown: saved?.imported_markdown ?? null,
      blocks:
        saved && saved.source_markdown === sourceMarkdown
          ? JSON.parse(saved.tree_json)
          : markdownBlocks(sourceMarkdown),
    };
  }
  recompute(databaseId: string) {
    if (
      this.db
        .prepare("SELECT 1 FROM db_columns WHERE type='rollup' LIMIT 1")
        .get()
    ) {
      recomputeRollups(this, databaseId);
      return;
    }
    const columns = this.detail(databaseId).columns;
    const formulas = columns.filter((c) => c.type === "formula");
    if (!formulas.length) return;
    const ids = (
      this.db
        .prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position")
        .all(databaseId) as { id: string }[]
    ).map((x) => x.id);
    const rows: RecordRow[] = [];
    for (let i = 0; i < ids.length; i += 200)
      rows.push(...this.hydrate(ids.slice(i, i + 200)));
    computeFormulas(rows, columns);
    for (const row of rows)
      for (const c of formulas)
        this.rawCell(row.id, c.id, row.cells[c.id] ?? null, c.type);
    // Formula edits may change other rows (table-wide statistics).
    for (const row of rows)
      this.indexRow(row.id, columns, row);
  }
  hydrate(ids: string[]): RecordRow[] {
    if (!ids.length) return [];
    const p = marks(ids);
    const rows = this.db
      .prepare(
        `SELECT r.id,r.database_id databaseId,r.position,r.created_at createdAt,r.updated_at updatedAt,d.name databaseName FROM db_rows r JOIN db_databases d ON d.id=r.database_id WHERE r.id IN (${p})`,
      )
      .all(...ids) as RecordRow[];
    const cells = this.db
      .prepare(
        `SELECT row_id,column_id,value_text FROM db_cells WHERE row_id IN (${p})`,
      )
      .all(...ids) as any[];
    const assets = this.db
      .prepare(
        `SELECT id,row_id rowId,column_id columnId,file_name fileName,content_hash contentHash,bytes,width,height,position,metadata_json,description FROM image_assets WHERE row_id IN (${p}) ORDER BY position,created_at`,
      )
      .all(...ids) as any[];
    const titleCols = this.db
      .prepare("SELECT id,database_id FROM db_columns WHERE type='title'")
      .all() as any[];
    // The records each relation links to, with their titles and what each
    // link records (page, figure, caption, note).
    const links = this.db
      .prepare(
        `SELECT r.row_id,r.column_id,r.target_id id,t.database_id databaseId,coalesce(NULLIF(tc.value_text,''),substr(t.id,1,8)) title,d.page,d.figure,d.caption,d.note FROM db_relations r JOIN db_rows t ON t.id=r.target_id LEFT JOIN db_columns k ON k.database_id=t.database_id AND k.type='title' LEFT JOIN db_cells tc ON tc.row_id=t.id AND tc.column_id=k.id LEFT JOIN relation_details d ON d.a=min(r.row_id,r.target_id) AND d.b=max(r.row_id,r.target_id) WHERE r.row_id IN (${p}) AND r.target_kind='db_row' ORDER BY r.position,r.id`,
      )
      .all(...ids) as (RelationLink & { row_id: string; column_id: string })[];
    // Visual tags: appearances of each tag (validated regions) and whether
    // every image was reviewed, for databases with «Etiquetas visuales».
    const tagScopes = new Map<string, string | null>();
    for (const column of this.db.prepare(
      `SELECT c.database_id databaseId, d.id dictionaryId FROM db_columns c
       LEFT JOIN db_columns d ON d.id=json_extract(c.config_json,'$.visualTagsDictionary')
         AND d.database_id=c.database_id AND d.type IN ('select','multi_select','status')
         AND coalesce(json_extract(d.config_json,'$.visualTags'),0)=0
         AND (d.type<>'multi_select' OR coalesce(json_extract(d.config_json,'$.heritage'),0)=0)
       WHERE c.type='multi_select' AND json_extract(c.config_json,'$.visualTags')=1
       ORDER BY c.position,c.id`,
    ).all() as { databaseId: string; dictionaryId: string | null }[]) {
      if (!tagScopes.has(column.databaseId)) tagScopes.set(column.databaseId, column.dictionaryId);
    }
    const visualCounts = new Map<string, Record<string, number>>(),
      visualReviewed = new Map<string, { images: number; reviewed: number }>();
    if (tagScopes.size) {
      for (const r of this.db
        .prepare(
          `SELECT a.row_id,o.option_id,count(*) n FROM image_tags t JOIN image_assets a ON a.id=t.asset_id
           JOIN image_tag_options o ON o.region_id=t.id WHERE a.row_id IN (${p}) AND t.state='validated' GROUP BY a.row_id,o.option_id`,
        )
        .all(...ids) as { row_id: string; option_id: string; n: number }[])
        (visualCounts.get(r.row_id) ?? visualCounts.set(r.row_id, {}).get(r.row_id)!)[r.option_id] = r.n;
      for (const r of this.db
        .prepare(
          `SELECT a.row_id,count(*) images,sum(EXISTS(SELECT 1 FROM image_tag_reviews v WHERE v.asset_id=a.id)) reviewed FROM image_assets a WHERE a.row_id IN (${p}) GROUP BY a.row_id`,
        )
        .all(...ids) as { row_id: string; images: number; reviewed: number }[])
        visualReviewed.set(r.row_id, r);
    }
    const linksByRow = new Map<string, Record<string, RelationLink[]>>();
    for (const { row_id, column_id, ...link } of links) {
      const byColumn = linksByRow.get(row_id) ?? linksByRow.set(row_id, {}).get(row_id)!;
      (byColumn[column_id] ??= []).push(
        Object.fromEntries(Object.entries(link).filter(([, v]) => v != null)) as unknown as RelationLink,
      );
    }
    const systemColumns = this.db
      .prepare(
        "SELECT id,database_id,type,config_json FROM db_columns WHERE type IN ('unique_id','created_time','last_edited_time')",
      )
      .all() as any[];
    const annotations = this.db
      .prepare(
        `SELECT id,asset_id assetId,row_id rowId,x,y,w,h,note,tags_json,color,created_at createdAt,updated_at updatedAt FROM image_annotations WHERE row_id IN (${p}) ORDER BY created_at`,
      )
      .all(...ids) as (Omit<ImageAnnotation, "tags"> & { tags_json: string })[];
    const annotationsByRow = new Map<string, ImageAnnotation[]>(),
      views = new Map(assets.map((a) => [a.id as string, assetView(a.metadata_json)]));
    const validatedRegionsByAsset = new Map<string, number>();
    const rowsWithTags = [...visualCounts.keys()];
    if (rowsWithTags.length) {
      // Count a region once even when it has several labels. Like the viewer,
      // only count the active dictionary and the part of the image in view.
      for (const region of this.db.prepare(
        `SELECT DISTINCT t.id,a.database_id databaseId,a.id assetId,t.x,t.y,t.w,t.h,o.visual_tag_dictionary_id dictionaryId
         FROM image_assets a JOIN image_tags t ON t.asset_id=a.id
         JOIN image_tag_options l ON l.region_id=t.id JOIN db_select_options o ON o.id=l.option_id
         WHERE a.row_id IN (${marks(rowsWithTags)}) AND t.state='validated'`,
      ).all(...rowsWithTags) as { databaseId: string; assetId: string; dictionaryId: string | null; x: number; y: number; w: number; h: number }[]) {
        const view = views.get(region.assetId);
        if (view && tagScopes.get(region.databaseId) === region.dictionaryId && toShown(region, view))
          validatedRegionsByAsset.set(region.assetId, (validatedRegionsByAsset.get(region.assetId) ?? 0) + 1);
      }
    }
    // Stored in the original's frame; listed as the image is shown, without
    // the ones a crop leaves out.
    for (const { tags_json, ...a } of annotations) {
      const view = views.get(a.assetId),
        shown = view ? toShown(a, view) : a;
      if (shown)
        (annotationsByRow.get(a.rowId) ?? annotationsByRow.set(a.rowId, []).get(a.rowId)!).push({
          ...shown,
          tags: JSON.parse(tags_json),
        });
    }
    const documentsByRow = new Map<string, RecordDocument[]>();
    for (const d of this.db
      .prepare(
        `SELECT a.id,a.row_id rowId,a.column_id columnId,a.file_name fileName,a.format,a.bytes,a.content_hash contentHash,a.position,
           coalesce(t.state,'pending') state,t.pages,coalesce(t.done_pages,0) donePages,coalesce(t.unread_pages,0) unreadPages,t.error
         FROM document_assets a LEFT JOIN document_texts t ON t.content_hash=a.content_hash
         WHERE a.row_id IN (${p}) ORDER BY a.position,a.created_at`,
      )
      .all(...ids) as RecordDocument[])
      (documentsByRow.get(d.rowId) ?? documentsByRow.set(d.rowId, []).get(d.rowId)!).push(d);
    // Grouped once: filtering every cell for every record was quadratic.
    const cellsByRow = new Map<string, Record<string, string | null>>(),
      assetsByRow = new Map<string, any[]>();
    for (const c of cells)
      (cellsByRow.get(c.row_id) ??
        cellsByRow.set(c.row_id, {}).get(c.row_id)!)[c.column_id] = c.value_text;
    for (const a of assets)
      (assetsByRow.get(a.rowId) ?? assetsByRow.set(a.rowId, []).get(a.rowId)!).push(a);
    for (const row of rows) {
      row.cells = cellsByRow.get(row.id) ?? {};
      row.annotations = annotationsByRow.get(row.id) ?? [];
      row.links = linksByRow.get(row.id) ?? {};
      if (tagScopes.has(row.databaseId)) {
        const counts = visualCounts.get(row.id) ?? {},
          seen = visualReviewed.get(row.id);
        row.visualTags = {
          counts,
          review: Object.keys(counts).length ? "tagged" : seen && seen.images > 0 && seen.reviewed >= seen.images ? "empty" : "unreviewed",
        };
      }
      for (const column of systemColumns.filter(
        (c) => c.database_id === row.databaseId,
      ))
        row.cells[column.id] ??=
          column.type === "unique_id"
            ? (parse(column.config_json).uniqueIdPrefix ?? "") + row.id
            : column.type === "created_time"
              ? row.createdAt
              : row.updatedAt;
      row.images = (assetsByRow.get(row.id) ?? [])
        .map((a) => {
          const metadata = parse(a.metadata_json);
          return {
            ...a,
            metadata,
            revision: assetRevision(metadata),
            validatedTagRegions: validatedRegionsByAsset.get(a.id) ?? 0,
            missing: false,
          };
        });
      row.documents = documentsByRow.get(row.id) ?? [];
      row.title =
        row.cells[
          titleCols.find((c) => c.database_id === row.databaseId)?.id
        ] || row.id.slice(0, 8);
      row.attachments = {};
      for (const a of row.images)
        (row.attachments[a.columnId] ??= []).push({
          id: a.id,
          rowId: a.rowId,
          columnId: a.columnId,
          fileName: a.fileName,
          mimeType: "image/*",
          bytes: a.bytes,
          hasBlob: false,
          contentHash: a.contentHash,
          extractedText: null,
          description: a.description,
          aiGenerated: false,
          aiPrompt: null,
          position: a.position,
          createdAt: row.createdAt,
        });
    }
    const map = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => (map.has(id) ? [map.get(id)!] : []));
  }
  getRow(id: string) {
    const row = this.hydrate([id])[0];
    if (!row) throw new Error("Registro no encontrado.");
    return row;
  }
  indexRow(
    id: string,
    suppliedColumns?: DatabaseColumn[],
    suppliedRow?: RecordRow,
  ) {
    const row = suppliedRow ?? this.getRow(id),
      columns = suppliedColumns ?? this.detail(row.databaseId).columns;
    // Relations add what their links record (a caption, a note), not the
    // titles of other records.
    const body = columns
      .map((c) => (c.type === "relation" ? linkSearchText(row.links?.[c.id]) : exportCellText(c, row)))
      .concat(
        row.images.map((a) =>
          [a.fileName, a.description, JSON.stringify(a.metadata)]
            .filter(Boolean)
            .join(" "),
        ),
        (row.annotations ?? []).map((a) => [a.note, ...a.tags].filter(Boolean).join(" ")),
      )
      .join("\n");
    this.statement(
      "INSERT INTO search_documents VALUES(?,?,?) ON CONFLICT(row_id) DO UPDATE SET body=excluded.body,database_id=excluded.database_id WHERE body IS NOT excluded.body OR database_id IS NOT excluded.database_id",
    ).run(id, row.databaseId, body);
    // A text vector that no longer describes the record keeps serving searches
    // but is marked for the next indexing pass (manual or automatic).
    // Undoing an edit makes the old vector current again. What counts are the
    // record's values: renaming a property, or moving its values to another,
    // leaves the vector current. A vector from before values were kept learns
    // them when its text is still exactly the record's.
    const hash = recordTextHash(recordEmbeddingText(columns, row)),
      values = recordTextHash(recordEmbeddingValues(columns, row));
    this.statement(
      "UPDATE record_embeddings SET value_hash=? WHERE row_id=? AND value_hash IS NULL AND text_hash=?",
    ).run(values, id, hash);
    this.statement(
      "UPDATE record_embeddings SET stale=(CASE WHEN value_hash IS NULL THEN text_hash<>? ELSE value_hash<>? END) WHERE row_id=? AND stale<>(CASE WHEN value_hash IS NULL THEN text_hash<>? ELSE value_hash<>? END)",
    ).run(hash, values, id, hash, values);
  }
  rebuildText(databaseId?: string) {
    return this.db.transaction(() => {
      const rows = (
        databaseId
          ? this.db
              .prepare("SELECT id FROM db_rows WHERE database_id=?")
              .all(databaseId)
          : this.db.prepare("SELECT id FROM db_rows").all()
      ) as { id: string }[];
      this.indexRows(rows.map((row) => row.id));
      // A whole rebuild (after a restore) also makes the documents' text index again.
      if (!databaseId) this.db.exec("INSERT INTO document_chunks_fts(document_chunks_fts) VALUES('rebuild')");
      return rows.length;
    })();
  }
  private indexRows(ids: string[]) {
    const columns = new Map<string, DatabaseColumn[]>();
    for (let i = 0; i < ids.length; i += 200) {
      for (const row of this.hydrate(ids.slice(i, i + 200))) {
        if (!columns.has(row.databaseId))
          columns.set(row.databaseId, this.detail(row.databaseId).columns);
        this.indexRow(row.id, columns.get(row.databaseId), row);
      }
    }
  }
  deleteRows(ids: string[]) {
    if (!ids.length) return;
    const databases = new Set(
      (
        this.db
          .prepare(
            `SELECT DISTINCT database_id FROM db_rows WHERE id IN (${marks(ids)})`,
          )
          .all(...ids) as { database_id: string }[]
      ).map((row) => row.database_id),
    );
    this.db.transaction(() => {
      // Records that link to the deleted ones lose those links.
      const gone = new Set(ids);
      const linking = this.db
        .prepare(
          `SELECT DISTINCT r.row_id,r.column_id,w.database_id FROM db_relations r JOIN db_rows w ON w.id=r.row_id WHERE r.target_kind='db_row' AND r.target_id IN (${marks(ids)}) AND r.row_id NOT IN (${marks(ids)})`,
        )
        .all(...ids, ...ids) as { row_id: string; column_id: string; database_id: string }[];
      for (const link of linking) {
        const kept = this.relationIds(link.row_id, link.column_id).filter((x) => !gone.has(x));
        this.db
          .prepare(`DELETE FROM db_relations WHERE row_id=? AND column_id=? AND target_id IN (${marks(ids)})`)
          .run(link.row_id, link.column_id, ...ids);
        this.rawCell(link.row_id, link.column_id, kept.length ? JSON.stringify(kept) : null, "relation");
        databases.add(link.database_id);
      }
      for (const id of ids) {
        this.db.prepare("DELETE FROM history WHERE row_id=?").run(id);
        this.db.prepare("DELETE FROM db_rows WHERE id=?").run(id);
      }
      // Table-wide formulas (rank, percent of total, column totals) depend on
      // the remaining rows; keep the deletion and the recomputation atomic.
      for (const databaseId of databases) this.recompute(databaseId);
      this.db
        .prepare(
          "DELETE FROM embeddings WHERE content_hash NOT IN (SELECT content_hash FROM image_assets)",
        )
        .run();
    })();
  }
  /** SQL shared by the paged literal search and the id-only lanes of semantic search. */
  private literalQuery(input: SearchInput, candidates?: string[]) {
    const where: string[] = [],
      params: unknown[] = [];
    const scope = input.databaseIds;
    if (scope?.length) {
      where.push(`r.database_id IN (${marks(scope)})`);
      params.push(...scope);
    }
    if (scope && !scope.length) return null;
    if (candidates) {
      if (!candidates.length) return null;
      where.push("r.id IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(candidates));
    }
    const query = input.query?.trim();
    // With nothing to rank by, the records of each database stay together, in
    // the order of the sidebar and then their own: positions only make sense
    // within a database, and sorting by them alone interleaved the databases.
    let order = "(SELECT d.position FROM db_databases d WHERE d.id=r.database_id),r.database_id,r.position,r.id",
      join = "";
    if (query) {
      if (input.match === "partial") {
        where.push(
          "EXISTS(SELECT 1 FROM search_documents s WHERE s.row_id=r.id AND s.body LIKE ? ESCAPE '\\')",
        );
        params.push("%" + query.replace(/[\\%_]/g, "\\$&") + "%");
      } else {
        const fts = ftsExpression(query, input.match ?? "words");
        if (!fts) return null;
        join = "JOIN records_fts ON records_fts.row_id=r.id";
        where.push("records_fts MATCH ?");
        params.push(fts);
        order = "records_fts.rank,r.id";
      }
    }
    const criteria = compileViewFilters(input, (id) => this.column(id));
    if (criteria.sql) {
      where.push(criteria.sql);
      params.push(...criteria.params);
    }
    const sorts = input.sorts?.length
      ? input.sorts
      : input.sortColumn
        ? [
            {
              columnId: input.sortColumn,
              direction: input.descending
                ? ("desc" as const)
                : ("asc" as const),
            },
          ]
        : [];
    if (sorts.length) order = compileViewSorts(sorts, (id) => this.column(id));
    const sql = `FROM db_rows r ${join} ${where.length ? "WHERE " + where.join(" AND ") : ""}`;
    return { sql, params, order };
  }
  /** Every matching record id, in result order, without loading the records. */
  literalIds(input: SearchInput, candidates?: string[]): string[] {
    const built = this.literalQuery(input, candidates);
    if (!built) return [];
    return (
      this.db
        .prepare(`SELECT r.id ${built.sql} ORDER BY ${built.order}`)
        .all(...built.params) as { id: string }[]
    ).map((r) => r.id);
  }
  literal(input: SearchInput, candidates?: string[]): Page {
    const built = this.literalQuery(input, candidates);
    if (!built) return { rows: [], total: 0 };
    const { sql, params, order } = built;
    const query = input.query?.trim();
    const total = (
      this.db.prepare(`SELECT count(*) n ${sql}`).get(...params) as any
    ).n;
    const found = this.db
      .prepare(`SELECT r.id ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...params, input.limit ?? 100, input.offset ?? 0) as {
      id: string;
    }[];
    const rows = this.hydrate(found.map((r) => r.id));
    if (query) {
      const snippetBody = this.db.prepare(
        "SELECT body FROM search_documents WHERE row_id=?",
      );
      for (const row of rows) {
        const body =
          (snippetBody.get(row.id) as { body: string } | undefined)?.body ?? "";
        row.snippet = snippetAround(body, query);
      }
    }
    return { rows, total };
  }
  propertyChoices(input: {
    columnIds: string[];
    query?: string;
    offset?: number;
    selected?: string[];
  }) {
    return propertyChoices(
      this.db,
      input.columnIds,
      input.query ?? "",
      input.offset ?? 0,
      (id) => this.column(id),
      input.selected,
    );
  }
  mapRecords(input: MapRecordsInput): { records: MapRecord[]; total: number } {
    const chosen = this.column(input.columnId);
    const heritage = isHeritageColumn(chosen) ? chosen : null;
    const column = heritage
      ? input.fallbackColumnId
        ? this.column(input.fallbackColumnId)
        : null
      : chosen;
    if (
      chosen.databaseId !== input.databaseId ||
      (!heritage && chosen.type !== "location") ||
      (column && (column.databaseId !== input.databaseId || column.type !== "location"))
    )
      throw new Error(
        "Elige una propiedad de ubicación de esta base de datos.",
      );
    // Heritage elements by option: label and where each is drawn.
    const elementPlaces = heritage ? heritagePlaces(this.db, heritage) : null;
    // Read every matching row in one consistent snapshot. A map is not a page
    // of the grid: one ordered id query, then only the title, the location and
    // the first image of each record — never every cell, annotation and
    // attachment of thousands of records, which kept the service busy.
    return this.db.transaction(() => {
      const ids = this.literalIds({
        databaseIds: [input.databaseId],
        filters: input.filters,
        filterLogic: input.filterLogic,
        filterGroups: input.filterGroups,
        sorts: input.sorts,
      });
      const titleColumn = (
        this.db
          .prepare(
            "SELECT id FROM db_columns WHERE database_id=? AND type='title'",
          )
          .get(input.databaseId) as { id: string } | undefined
      )?.id;
      const titles = new Map<string, string | null>(),
        places = new Map<string, string | null>(),
        shown = new Map<string, string | null>(),
        images = new Map<
          string,
          { first: { id: string; metadata: string | null } | null; count: number }
        >();
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500),
          p = marks(chunk);
        for (const cell of this.db
          .prepare(
            `SELECT row_id,column_id,value_text FROM db_cells WHERE row_id IN (${p}) AND column_id IN (?,?,?)`,
          )
          .all(...chunk, column?.id ?? chosen.id, titleColumn ?? chosen.id, chosen.id) as {
          row_id: string;
          column_id: string;
          value_text: string | null;
        }[]) {
          if (column && cell.column_id === column.id) places.set(cell.row_id, cell.value_text);
          if (heritage && cell.column_id === heritage.id) shown.set(cell.row_id, cell.value_text);
          if (cell.column_id === titleColumn) titles.set(cell.row_id, cell.value_text);
        }
        for (const asset of this.db
          .prepare(
            `SELECT id,row_id,width,metadata_json FROM image_assets WHERE row_id IN (${p}) ORDER BY position,created_at`,
          )
          .all(...chunk) as {
          id: string;
          row_id: string;
          width: number;
          metadata_json: string | null;
        }[]) {
          const entry =
            images.get(asset.row_id) ??
            images.set(asset.row_id, { first: null, count: 0 }).get(asset.row_id)!;
          entry.count++;
          if (!entry.first && asset.width > 0)
            entry.first = { id: asset.id, metadata: asset.metadata_json };
        }
      }
      const records = ids.flatMap((id): MapRecord[] => {
        const image = images.get(id);
        const base = {
          id,
          title: titles.get(id) || id.slice(0, 8),
          image: image?.first
            ? {
                id: image.first.id,
                revision: assetRevision(parse(image.first.metadata)),
              }
            : null,
          imageCount: image?.count ?? 0,
        };
        // A record at each of its elements (one marker per distinct place);
        // without any placed element, at its own location.
        if (elementPlaces) {
          const seen = new Set<string>();
          const placed = decodeMultiSelect(shown.get(id) ?? null).flatMap((optionId): MapRecord[] => {
            const place = elementPlaces.get(optionId);
            if (!place) return [];
            const key = `${place.latitude},${place.longitude}`;
            if (seen.has(key)) return [];
            seen.add(key);
            return [
              {
                ...base,
                location: { name: place.label, latitude: place.latitude, longitude: place.longitude },
                placement: { optionId, inherited: place.inherited },
              },
            ];
          });
          if (placed.length) return placed;
        }
        return [{ ...base, location: decodeDatabaseLocation(places.get(id) ?? null) }];
      });
      return { records, total: ids.length };
    })();
  }
  importCsv(
    name: string,
    headers: string[],
    types: DatabaseColumnType[],
    rows: string[][],
    options: CsvImportOptions = {},
  ) {
    if (
      headers.length !== types.length ||
      !headers.length ||
      types.filter((t) => t === "title").length !== 1
    )
      throw new Error("Selecciona exactamente una columna de título.");
    const empty = (raw: string) =>
      options.nullMarkersAsEmpty === true && isNullMarker(raw);
    // Never silently drop values when the user overrides detection.
    for (const row of rows)
      for (let i = 0; i < types.length; i++)
        if (
          row[i]?.trim() &&
          ["number", "date", "time", "checkbox"].includes(types[i]) &&
          normalizeCsvValue(types[i], row[i]) == null &&
          !isNullMarker(row[i])
        )
          throw new Error(
            `«${row[i]}» no se puede importar como ${types[i]} en «${headers[i]}».`,
          );
    return this.db.transaction(() => {
      const detail = this.create(name, false),
        columns = headers.map((h, i) =>
          this.addColumn(detail.database.id, h, types[i]),
        );
      const maps = new Map<string, Map<string, string>>();
      for (const c of columns.filter((c) => columnTypeHasOptions(c.type)))
        maps.set(c.id, new Map());
      const rowInsert = this.db.prepare(
          "INSERT INTO db_rows VALUES(?,?,?,?,?)",
        ),
        optionInsert = this.db.prepare(
          "INSERT INTO db_select_options(id,database_id,column_id,label,color,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        );
      for (let position = 0; position < rows.length; position++) {
        const values = rows[position],
          rowId = uuid(),
          at = now();
        rowInsert.run(rowId, detail.database.id, position, at, at);
        for (let i = 0; i < columns.length; i++) {
          const c = columns[i],
            raw = values[i] ?? "";
          let value: string | null;
          if (empty(raw)) value = null;
          else if (columnTypeHasOptions(c.type)) {
            const labels = (
              c.type === "multi_select"
                ? splitMultiValue(raw)
                : raw.trim()
                  ? [raw.trim()]
                  : []
            ).filter(
              (label) => !options.nullMarkersAsEmpty || !isNullMarker(label),
            );
            const map = maps.get(c.id)!;
            const ids = labels.map((label) => {
              const key = optionKey(label);
              if (!map.has(key)) {
                const id = uuid();
                map.set(key, id);
                optionInsert.run(
                  id,
                  c.databaseId,
                  c.id,
                  label.replace(/\s+/g, " "),
                  importedOptionColor(map.size - 1),
                  map.size - 1,
                  at,
                  at,
                );
              }
              return map.get(key)!;
            });
            value =
              c.type === "multi_select"
                ? encodeMultiSelect([...new Set(ids)])
                : (ids[0] ?? null);
          } else value = normalizeCsvValue(c.type, raw);
          // A new row has no cell to clear.
          if (value !== null) this.rawCell(rowId, c.id, value, c.type);
        }
      }
      this.rebuildText(detail.database.id);
      return this.detail(detail.database.id);
    })();
  }
  getSettings(): Settings {
    const saved = this.db
      .prepare("SELECT value FROM settings WHERE key='preferences'")
      .get() as { value: string } | undefined;
    return settingsSchema.parse({
      embeddingModel: defaultEmbeddingModel(process.platform, process.arch),
      mode: "system",
      theme: "default",
      accent: "#6366f1",
      language: "es",
      profile: os.totalmem() < 8 * 2 ** 30 ? "light" : "balanced",
      dimensions: 512,
      python: process.platform === "win32" ? "python" : "python3",
      device: "cpu",
      visionModel: "lfm3-vl-2b",
      descriptionModel: { provider: "local", model: "lfm3-vl-2b" },
      classificationModel: { provider: "local", model: "lfm3-vl-2b" },
      // On by default; turned off, nothing is sent and no key can be entered.
      remoteEnabled: true,
      apiProfiles: {},
      apiDelayMs: 1000,
      parallelJobs: os.totalmem() >= 12 * 2 ** 30 ? 2 : 1,
      apiParallel: 10,
      fieldEquivalences: [],
      ...parse(saved?.value ?? null),
    });
  }
  updateSettings(patch: Partial<Settings>) {
    const settings = settingsSchema.parse({ ...this.getSettings(), ...patch });
    this.db
      .prepare(
        "INSERT INTO settings VALUES('preferences',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(settings));
    return settings;
  }
  jobs(): Job[] {
    return this.db
      .prepare(
        // A failed job stays listed until the same work (same kind and
        // payload) completes later; then the old failure is no longer news.
        "SELECT id,kind,CASE WHEN json_valid(payload_json) THEN coalesce(json_extract(payload_json,'$.label'),'') ELSE '' END label,CASE WHEN kind='index' AND json_valid(payload_json) THEN coalesce(json_array_length(payload_json,'$.rows'),0) END indexRows,CASE WHEN kind='index' AND json_valid(payload_json) THEN coalesce(json_array_length(payload_json,'$.assets'),0) END indexAssets,CASE WHEN kind='index' AND json_valid(payload_json) THEN coalesce(json_array_length(payload_json,'$.chunks'),0) END indexChunks,state,done,total,failed,skipped,message,created_at createdAt,updated_at updatedAt FROM jobs j WHERE (state IN ('queued','running','paused') OR (state='failed' AND NOT EXISTS(SELECT 1 FROM jobs later WHERE later.kind=j.kind AND later.payload_json=j.payload_json AND later.state='completed' AND later.created_at>j.created_at))) OR id IN(SELECT id FROM jobs WHERE state IN ('completed','cancelled') ORDER BY created_at DESC LIMIT 50) ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'paused' THEN 2 WHEN 'failed' THEN 3 ELSE 4 END,created_at DESC",
      )
      .all() as Job[];
  }
  /**
   * Forget finished tasks: completed, cancelled and failed ones. A failed
   * image import is kept, because its staged files can still be retried.
   */
  clearJobs() {
    const finished =
      "state IN ('completed','cancelled') OR (state='failed' AND kind<>'images')";
    return this.db.transaction(() => {
      this.db
        .prepare(`DELETE FROM job_errors WHERE job_id IN (SELECT id FROM jobs WHERE ${finished})`)
        .run();
      return this.db.prepare(`DELETE FROM jobs WHERE ${finished}`).run().changes;
    })();
  }
  newJob(kind: string, payload: unknown, total: number) {
    const id = uuid(),
      at = now();
    this.db
      .prepare(
        "INSERT INTO jobs(id,kind,state,payload_json,total,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(id, kind, "queued", JSON.stringify(payload), total, at, at);
    return id;
  }
  proposals(): Proposal[] {
    return this.db
      .prepare(
        `SELECT p.id,p.row_id rowId,p.column_id columnId,p.before_value before,p.value,p.model,p.revision,p.prompt,p.created_at createdAt,p.state,c.name columnName,
    coalesce((SELECT ce.value_text FROM db_cells ce JOIN db_columns tc ON tc.id=ce.column_id WHERE ce.row_id=p.row_id AND tc.type='title'),'') title
    FROM proposals p JOIN db_columns c ON c.id=p.column_id WHERE p.state='pending' ORDER BY p.created_at`,
      )
      .all() as Proposal[];
  }
  provenance(rowId: string) {
    return this.db
      .prepare(
        `SELECT p.id,p.column_id columnId,c.name columnName,p.value,p.model,p.revision,p.prompt,p.state,p.created_at createdAt
         FROM proposals p JOIN db_columns c ON c.id=p.column_id
         WHERE p.row_id=? ORDER BY p.created_at DESC`,
      )
      .all(rowId) as {
      id: string;
      columnId: string;
      columnName: string;
      value: string | null;
      model: string;
      revision: string;
      prompt: string;
      state: "pending" | "accepted" | "rejected";
      createdAt: string;
    }[];
  }
  reviewProposals(ids: string[], action: "accept" | "reject") {
    return this.db.transaction(() => {
      let applied = 0,
        conflicts = 0;
      const batch = uuid();
      for (const id of ids) {
        const p = this.db
          .prepare("SELECT * FROM proposals WHERE id=? AND state='pending'")
          .get(id) as any;
        if (!p) continue;
        if (action === "reject") {
          this.db
            .prepare("UPDATE proposals SET state='rejected' WHERE id=?")
            .run(id);
          applied++;
          continue;
        }
        const row = this.getRow(p.row_id);
        if (
          (row.cells[p.column_id] ?? null) !== p.before_value ||
          (p.before_value != null && p.before_value !== "")
        ) {
          conflicts++;
          continue;
        }
        this.setCell(p.row_id, p.column_id, p.value, false);
        // Store the normalized value actually written. In particular [] for an
        // empty multi-select becomes NULL; a no-op must not poison batch undo.
        const after = this.getRow(p.row_id).cells[p.column_id] ?? null;
        if (after !== p.before_value)
          this.db
            .prepare(
              "INSERT INTO history(batch_id,row_id,column_id,before_value,after_value,created_at,kind) VALUES(?,?,?,?,?,?,'proposals')",
            )
            .run(batch, p.row_id, p.column_id, p.before_value, after, now());
        this.db
          .prepare("UPDATE proposals SET state='accepted' WHERE id=?")
          .run(id);
        applied++;
      }
      return { applied, conflicts };
    })();
  }
  /** The most recent batch Undo would revert in this scope. */
  private undoBatch(scope: HistoryScope, databaseId?: string) {
    return (
      this.db
        .prepare(
          `SELECT batch_id FROM history h WHERE undone=0${scope === "proposals" ? " AND kind='proposals'" : ""} ${HISTORY_DATABASE} ORDER BY id DESC LIMIT 1`,
        )
        .get({ databaseId: databaseId ?? null }) as { batch_id: string } | undefined
    )?.batch_id;
  }
  /**
   * The batch Redo would re-apply: the last one undone in this scope, as long
   * as nothing was changed after that undo. «Unificar valores» is not redone
   * (its options were restored, not kept), and it also stops older batches
   * from being redone over it.
   */
  private redoBatch(scope: HistoryScope, databaseId?: string) {
    const last = this.db
      .prepare(
        `SELECT batch_id,kind,undo_mark FROM history h WHERE undone=1 AND undone_seq IS NOT NULL${scope === "proposals" ? " AND kind='proposals'" : ""} ${HISTORY_DATABASE} ORDER BY undone_seq DESC, id DESC LIMIT 1`,
      )
      .get({ databaseId: databaseId ?? null }) as
      | { batch_id: string; kind: HistoryKind; undo_mark: number }
      | undefined;
    if (!last || last.kind === "cleanup") return undefined;
    const changedSince = this.db
      .prepare(`SELECT 1 FROM history h WHERE id>@mark AND undone=0 AND (@databaseId IS NULL
        OR (CASE WHEN h.kind='clear' THEN json_extract(h.source,'$.databaseId') END)=@databaseId
        OR EXISTS (SELECT 1 FROM db_rows r WHERE r.id=h.row_id AND r.database_id=@databaseId)) LIMIT 1`)
      .get({ mark: last.undo_mark, databaseId: databaseId ?? null });
    return changedSince ? undefined : last.batch_id;
  }
  private historyStep(batch: string | undefined): HistoryStep | null {
    if (!batch) return null;
    const summary = this.db
      .prepare(
        "SELECT kind,count(*) changes,max(created_at) createdAt FROM history WHERE batch_id=?",
      )
      .get(batch) as { kind: HistoryKind; changes: number; createdAt: string };
    const columns = (
      this.db
        .prepare(
          "SELECT DISTINCT c.name FROM history h JOIN db_columns c ON c.id=h.column_id WHERE h.batch_id=? ORDER BY c.position",
        )
        .all(batch) as { name: string }[]
    ).map((c) => c.name);
    return { id: batch, ...summary, columns };
  }
  /** What Undo and Redo would change in a scope, shown before they run. */
  historyState(scope: HistoryScope = "all", databaseId?: string) {
    return {
      undo: this.historyStep(this.undoBatch(scope, databaseId)),
      redo: this.historyStep(this.redoBatch(scope, databaseId)),
    };
  }
  /**
   * Reverts the last change batch. The proposals dialog passes the
   * "proposals" scope, so it never reverts a bulk edit made elsewhere.
   */
  undo(scope: HistoryScope = "all", target: HistoryTarget = {}) {
    return this.db.transaction(() => {
      const batch = this.undoBatch(scope, target.databaseId);
      if (target.batchId && target.batchId !== batch) throw new Error("El historial ha cambiado. No se ha aplicado esta acción.");
      if (!batch) return 0;
      const changes = this.db
        .prepare(
          "SELECT * FROM history WHERE batch_id=? AND undone=0 ORDER BY id DESC",
        )
        .all(batch) as any[];
      for (const c of changes)
        if (
          c.kind === "link"
            ? !this.linkMatches(c.row_id, c.after_value)
            : (this.getRow(c.row_id).cells[c.column_id] ?? null) !== c.after_value
        )
          throw new Error(
            "El valor cambió después de esta operación. No se ha deshecho ningún cambio.",
          );
      // Options removed or renamed by «Unificar valores» come back first, so
      // the cells can point to them again.
      const restores = this.db
        .prepare("SELECT option_json FROM option_restores WHERE batch_id=? ORDER BY id")
        .all(batch) as { option_json: string }[];
      const databases = new Set<string>();
      const heritage: HeritageRestore[] = [];
      for (const r of restores) {
        const o = JSON.parse(r.option_json);
        if (o.__heritage) {
          heritage.push(o);
          continue;
        }
        this.db
          .prepare(
            "INSERT OR REPLACE INTO db_select_options(id,database_id,column_id,label,color,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
          )
          .run(o.id, o.database_id, o.column_id, o.label, o.color, o.position, o.created_at, o.updated_at);
        databases.add(o.database_id);
      }
      // Then heritage records, parts and marks, last change first.
      for (const entry of heritage.reverse()) restoreHeritage(this.db, entry);
      if (restores.length)
        this.db.prepare("DELETE FROM option_restores WHERE batch_id=?").run(batch);
      const { seq, mark } = this.db
        .prepare(
          "SELECT coalesce(max(undone_seq),0)+1 seq,max(id) mark FROM history",
        )
        .get() as { seq: number; mark: number };
      for (const c of changes) {
        if (c.kind === "link") this.replayLink(c.row_id, c.column_id, c.before_value);
        else this.setCell(c.row_id, c.column_id, c.before_value, false, undefined, undefined, c.kind === "clear");
        if (c.kind === "clear") {
          const { importedMarkdown } = JSON.parse(c.source) as { importedMarkdown?: string };
          if (importedMarkdown !== undefined) this.statement("UPDATE page_documents SET imported_markdown=? WHERE row_id=? AND column_id=?")
            .run(importedMarkdown, c.row_id, c.column_id);
        }
        this.db
          .prepare(
            `UPDATE history SET undone=1,undone_seq=?,undo_mark=?${restores.length ? ",kind='cleanup'" : ""} WHERE id=?`,
          )
          .run(seq, mark, c.id);
      }
      for (const id of databases) this.rebuildText(id);
      return changes.length;
    })();
  }
  /**
   * Fills a record's «Etiquetas visuales» from the validated regions of its
   * images: its tags, most frequent first. Not a step of the history: the
   * regions are what changes, and they say it.
   */
  syncVisualTags(rowId: string) {
    const row = this.db.prepare("SELECT database_id FROM db_rows WHERE id=?").get(rowId) as { database_id: string } | undefined;
    if (!row) return;
    const column = this.db
      .prepare("SELECT id FROM db_columns WHERE database_id=? AND type='multi_select' AND json_extract(config_json,'$.visualTags')=1")
      .get(row.database_id) as { id: string } | undefined;
    if (!column) return;
    this.syncVisualTagCell(rowId, column.id, row.database_id);
    this.touchRows([rowId]);
    this.recompute(row.database_id);
    this.indexRow(rowId);
  }
  private syncVisualTagCell(rowId: string, columnId: string, databaseId: string) {
    const ids = (
      this.statement(
        `SELECT o.id FROM image_tags t JOIN image_assets a ON a.id=t.asset_id
         JOIN image_tag_options link ON link.region_id=t.id
         JOIN db_select_options o ON o.id=link.option_id AND o.column_id=?
         WHERE a.database_id=? AND a.row_id=? AND t.state='validated'
         GROUP BY o.id ORDER BY count(*) DESC,min(o.position)`,
      )
        .all(columnId, databaseId, rowId) as { id: string }[]
    ).map((r) => r.id);
    const value = encodeMultiSelect(ids);
    const current = this.statement("SELECT value_text v FROM db_cells WHERE row_id=? AND column_id=?")
      .get(rowId, columnId) as { v: string | null } | undefined;
    if ((current?.v ?? null) === value) return false;
    this.rawCell(rowId, columnId, value, "multi_select");
    return true;
  }
  private removeVisualTagOptions(column: DatabaseColumn, removed: string[], affected: Set<string>, reordered: boolean) {
    const deleted = this.statement(
      `DELETE FROM image_tag_options WHERE option_id IN (SELECT value FROM json_each(?))
       AND region_id IN (SELECT t.id FROM image_tags t JOIN image_assets a ON a.id=t.asset_id WHERE a.database_id=?)
       RETURNING region_id`,
    ).pluck().all(JSON.stringify(removed), column.databaseId) as string[];
    if (deleted.length) {
      const regions = JSON.stringify(deleted);
      const rowIds = this.statement(
        `SELECT DISTINCT a.row_id FROM image_tags t JOIN image_assets a ON a.id=t.asset_id
         WHERE t.id IN (SELECT value FROM json_each(?))`,
      ).pluck().all(regions) as string[];
      for (const id of rowIds) affected.add(id);
      this.statement(
        `DELETE FROM image_tags WHERE id IN (SELECT value FROM json_each(?))
         AND NOT EXISTS(SELECT 1 FROM image_tag_options WHERE region_id=image_tags.id)`,
      ).run(regions);
    }
    // Changing the relative order can also change the order of tags tied in frequency.
    const rows = reordered
      ? this.db.prepare("SELECT id FROM db_rows WHERE database_id=?").pluck().all(column.databaseId) as string[]
      : affected;
    for (const id of rows) {
      if (this.syncVisualTagCell(id, column.id, column.databaseId)) affected.add(id);
    }
    this.touchRows([...affected]);
  }
  /** Keeps the exact instructions an AI value was written with; returns their hash. */
  rememberPrompt(text: string): string {
    const hash = createHash("sha256").update(text).digest("hex");
    this.db.prepare("INSERT OR IGNORE INTO ai_prompts(hash,text,created_at) VALUES(?,?,?)").run(hash, text, now());
    return hash;
  }
  /** Whether a link's details are still those a history entry left. */
  private linkMatches(rowId: string, value: string | null) {
    const { target, details } = JSON.parse(value ?? "{}") as { target: string; details: LinkDetails | null };
    return JSON.stringify(this.linkDetails(rowId, target)) === JSON.stringify(cleanLinkDetails(details));
  }
  /** Puts back a link's details from history; a link removed since keeps none. */
  private replayLink(rowId: string, columnId: string, value: string | null) {
    const { target, details } = JSON.parse(value ?? "{}") as { target: string; details: LinkDetails | null };
    if (!this.db.prepare("SELECT 1 FROM db_rows WHERE id=?").get(target)) return;
    if (!this.relationIds(rowId, columnId).includes(target)) {
      const [a, b] = rowId < target ? [rowId, target] : [target, rowId];
      const clean = cleanLinkDetails(details);
      if (clean)
        this.db
          .prepare(
            "INSERT INTO relation_details(a,b,page,figure,caption,note,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET page=excluded.page,figure=excluded.figure,caption=excluded.caption,note=excluded.note,updated_at=excluded.updated_at",
          )
          .run(a, b, ...LINK_FIELDS.map((f) => clean[f] ?? null), now());
      else this.db.prepare("DELETE FROM relation_details WHERE a=? AND b=?").run(a, b);
      return;
    }
    this.setLinkDetails(rowId, columnId, target, details, false);
  }
  /** Re-applies the last undone batch in a scope (see redoBatch). */
  redo(scope: HistoryScope = "all", target: HistoryTarget = {}) {
    return this.db.transaction(() => {
      const batch = this.redoBatch(scope, target.databaseId);
      if (target.batchId && target.batchId !== batch) throw new Error("El historial ha cambiado. No se ha aplicado esta acción.");
      if (!batch) return 0;
      const changes = this.db
        .prepare(
          "SELECT * FROM history WHERE batch_id=? AND undone=1 ORDER BY id",
        )
        .all(batch) as any[];
      for (const c of changes)
        if (
          c.kind === "link"
            ? !this.linkMatches(c.row_id, c.before_value)
            : (this.getRow(c.row_id).cells[c.column_id] ?? null) !== c.before_value
        )
          throw new Error(
            "El valor cambió después de deshacer. No se ha rehecho ningún cambio.",
          );
      for (const c of changes) {
        if (c.kind === "link") this.replayLink(c.row_id, c.column_id, c.after_value);
        else this.setCell(c.row_id, c.column_id, c.after_value, false, undefined, undefined, c.kind === "clear");
        this.db
          .prepare(
            "UPDATE history SET undone=0,undone_seq=NULL,undo_mark=NULL WHERE id=?",
          )
          .run(c.id);
      }
      return changes.length;
    })();
  }
  asset(id: string) {
    const a = this.db
      .prepare("SELECT * FROM image_assets WHERE id=?")
      .get(id) as any;
    if (!a) throw new Error("Imagen no encontrada.");
    return a;
  }
  /**
   * Turns an image a quarter to the left or right as it is shown. The original
   * stays untouched: the angle is kept in the asset's metadata, width, height
   * and any crop follow it, and its vectors are dropped so the semantic index
   * embeds the image as it is now shown. Annotations keep the original's frame
   * and are translated when listed.
   */
  rotateImage(id: string, direction: RotationDirection) {
    return this.db.transaction(() => {
      const asset = this.asset(id),
        { rotation, crop } = turnView(assetView(asset.metadata_json), direction);
      this.db
        .prepare(
          "UPDATE image_assets SET width=height,height=width,metadata_json=json_set(metadata_json,'$.imagoRotation',?,'$.imagoCrop',json(?)) WHERE id=?",
        )
        .run(rotation, JSON.stringify(crop), id);
      this.forgetVectors(asset);
      return { rotation };
    })();
  }
  /**
   * Reflects an image as it is shown, left to right (horizontal) or top to
   * bottom (vertical). Like a turn, it is kept in the asset's metadata, the
   * original stays untouched and annotations are translated when listed.
   */
  flipImage(id: string, axis: FlipAxis) {
    return this.db.transaction(() => {
      const asset = this.asset(id),
        { rotation, crop, mirror } = flipView(assetView(asset.metadata_json), axis);
      this.db
        .prepare(
          "UPDATE image_assets SET metadata_json=json_set(metadata_json,'$.imagoRotation',?,'$.imagoCrop',json(?),'$.imagoMirror',json(?)) WHERE id=?",
        )
        .run(rotation, JSON.stringify(crop), JSON.stringify(!!mirror), id);
      this.forgetVectors(asset);
      return { mirror: !!mirror };
    })();
  }
  /**
   * Crops an image as it is shown (fractions of the turned image), or shows
   * it whole again with `null`. The original file is never changed.
   * `oriented` is the original's size after its EXIF orientation.
   */
  cropImage(id: string, crop: Region | null, oriented: [number, number]) {
    return this.db.transaction(() => {
      const asset = this.asset(id),
        framed = assetView(asset.metadata_json),
        // Drawn over the image as shown; kept in the frame before the mirror.
        next = crop ? validCrop(framed.mirror ? mirrorRegion(crop) : crop) : null;
      if (crop && !next) throw new Error("El recorte no es válido: elige una zona dentro de la imagen.");
      const view: ImageView = { ...framed, crop: next },
        [width, height] = shownSize(oriented[0], oriented[1], view);
      this.db
        .prepare(
          "UPDATE image_assets SET width=?,height=?,metadata_json=json_set(metadata_json,'$.imagoCrop',json(?)) WHERE id=?",
        )
        .run(width, height, JSON.stringify(next), id);
      this.forgetVectors(asset);
      return { crop: next };
    })();
  }
  /** A changed view makes the image's vectors stale: index it again. */
  private forgetVectors(asset: { content_hash: string; row_id: string }) {
    this.db.prepare("DELETE FROM embeddings WHERE content_hash=?").run(asset.content_hash);
    this.db.prepare("DELETE FROM tile_embeddings WHERE content_hash=?").run(asset.content_hash);
    this.touchRows([asset.row_id]);
  }
  normalizeImagePositions(rowId: string) {
    const images = this.db
      .prepare(
        "SELECT id FROM image_assets WHERE row_id=? ORDER BY position,created_at,id",
      )
      .all(rowId) as { id: string }[];
    images.forEach((image, position) =>
      this.db
        .prepare("UPDATE image_assets SET position=? WHERE id=?")
        .run(position, image.id),
    );
  }
  deleteImage(id: string) {
    const asset = this.asset(id);
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM image_assets WHERE id=?").run(id);
      this.normalizeImagePositions(asset.row_id);
      this.syncVisualTags(asset.row_id);
      this.indexRow(asset.row_id);
      this.db
        .prepare(
          "DELETE FROM embeddings WHERE content_hash NOT IN (SELECT content_hash FROM image_assets)",
        )
        .run();
    })();
    return asset.row_id;
  }
  deleteImages(ids: string[]) {
    if (!ids.length) return 0;
    const assets = ids.map((id) => this.asset(id));
    this.db.transaction(() => {
      for (const asset of assets)
        this.db.prepare("DELETE FROM image_assets WHERE id=?").run(asset.id);
      for (const rowId of new Set(assets.map((asset) => asset.row_id))) {
        this.normalizeImagePositions(rowId);
        this.syncVisualTags(rowId);
        this.touchRows([rowId]);
        this.indexRow(rowId);
      }
      this.db
        .prepare(
          "DELETE FROM embeddings WHERE content_hash NOT IN (SELECT content_hash FROM image_assets)",
        )
        .run();
    })();
    return assets.length;
  }
  reassignImages(ids: string[], rowId: string, columnId?: string) {
    if (!ids.length) return 0;
    const row = this.getRow(rowId),
      assets = ids.map((id) => this.asset(id));
    const column = columnId ? this.column(columnId) : null;
    if (
      column &&
      (column.databaseId !== row.databaseId ||
        !["attachment", "files"].includes(column.type))
    )
      throw new Error("Destino de imagen incompatible.");
    for (const asset of assets) {
      if (asset.database_id !== row.databaseId)
        throw new Error("Las imágenes pertenecen a otra base de datos.");
      const targetColumn = column ?? this.column(asset.column_id);
      if (
        targetColumn.databaseId !== row.databaseId ||
        !["attachment", "files"].includes(targetColumn.type)
      )
        throw new Error("Columna de imagen incompatible.");
    }
    this.db.transaction(() => {
      for (const asset of assets) {
        const targetColumn = column ?? this.column(asset.column_id);
        this.db
          .prepare(
            "UPDATE image_assets SET database_id=?,row_id=?,column_id=? WHERE id=?",
          )
          .run(row.databaseId, row.id, targetColumn.id, asset.id);
        this.normalizeImagePositions(asset.row_id);
        this.syncVisualTags(asset.row_id);
        this.touchRows([asset.row_id]);
        this.indexRow(asset.row_id);
      }
      this.normalizeImagePositions(row.id);
      this.syncVisualTags(row.id);
      this.touchRows([row.id]);
      this.indexRow(row.id);
    })();
    return assets.length;
  }
  assetPath(id: string, thumbnail = false): string {
    const a = this.asset(id);
    const key = viewKey(assetView(a.metadata_json));
    return thumbnail
      ? path.join(this.root, "thumbnails", a.content_hash + (key ? `-${key}` : "") + ".webp")
      : a.original_path;
  }
  stats() {
    const count = (table: string) =>
      (this.db.prepare(`SELECT count(*) n FROM ${table}`).get() as any)
        .n as number;
    return {
      databases: count("db_databases"),
      rows: count("db_rows"),
      images: count("image_assets"),
      indexed: count("embeddings"),
    };
  }
}
export function recordTextHash(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
/** Words that carry no meaning on their own in a Spanish, English or French query. */
const STOPWORDS = new Set(
  (
    "a al ante bajo con contra de del desde durante en entre hacia hasta mediante para por segun sin so sobre tras " +
    "el la los las lo un una unos unas y e o u ni que como cual cuando donde se su sus mas muy ya es son esta este " +
    "esto estos estas ese esa eso hay le les me mi nos the of and or in on at to for with from by an is are this that " +
    "le la les des du et ou un une en dans sur avec pour par"
  ).split(" "),
);
/**
 * FTS5 expression for a query. "words" requires every word, "phrase" the
 * exact sequence, and "any" accepts any significant word with a light
 * plural-insensitive prefix (nazarenos → nazareno*), ranked by BM25.
 */
export function ftsExpression(
  query: string,
  match: "words" | "phrase" | "any" | "partial",
): string {
  const quote = (s: string) => '"' + s.replace(/"/g, '""') + '"';
  if (match === "phrase") return quote(query);
  const words = query.split(/\s+/).filter(Boolean);
  if (match !== "any") return words.map(quote).join(" AND ");
  const terms = new Set<string>();
  for (const word of words) {
    const clean = fold(word).replace(/[^\p{L}\p{N}]+/gu, "");
    if (clean.length < 2 || STOPWORDS.has(clean)) continue;
    const stem =
      clean.length >= 6 && clean.endsWith("es")
        ? clean.slice(0, -2)
        : clean.length >= 4 && clean.endsWith("s")
          ? clean.slice(0, -1)
          : clean;
    terms.add(quote(stem) + (stem.length >= 3 ? "*" : ""));
  }
  return [...terms].join(" OR ");
}
/** A short excerpt around the first query word found in the text. */
export function snippetAround(body: string, query: string): string {
  const folded = fold(body);
  let at = folded.indexOf(fold(query));
  if (at < 0)
    for (const word of query.split(/\s+/)) {
      const w = fold(word).replace(/[^\p{L}\p{N}]+/gu, "");
      if (w.length < 3 || STOPWORDS.has(w)) continue;
      at = folded.indexOf(w.length > 5 ? w.slice(0, -1) : w);
      if (at >= 0) break;
    }
  const start = Math.max(0, at - 35);
  return body.slice(start, start + 200);
}
