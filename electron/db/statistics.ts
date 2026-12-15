// Saved statistics, their computation and the timeline, over the records a
// database view currently selects (filters and its search box).
import { randomUUID as uuid } from "node:crypto";
import type { Repository } from "./repository";
import { decodeMultiSelect, type DatabaseColumn, type DatabaseRow } from "../../shared/databases";
import { heritageCategories, heritageScheme, isHeritageColumn } from "../../shared/heritage";
import { exportCellText } from "../../shared/databaseExport";
import { decodeHistoricalDate, periodLabel } from "../../shared/historicalDate";
import {
  categoryValues,
  cooccurrence,
  countsAppearances,
  crosstab,
  frequency,
  GROUP_TYPES,
  groupKeys,
  linkedIds,
  numeric,
  trend,
  yearCoverage,
  yearOf,
  yearSpan,
  type FrequencyResult,
  type GroupingLost,
  type SavedStatistic,
  type StatResult,
  type StatSpec,
} from "../../shared/statistics";
import { namedLikeWork, sourceRelations } from "./appearances";

const now = () => new Date().toISOString();
type Values = { raw: string | null; display: string }[];
const optionLabels = (column: DatabaseColumn) => new Map(column.options.map(({ id, label }) => [id, label]));

export class Statistics {
  constructor(private repo: Repository) {}

  list(databaseId: string): SavedStatistic[] {
    return (
      this.repo.db
        .prepare(
          "SELECT id,database_id databaseId,name,spec_json,position,created_at createdAt,updated_at updatedAt FROM db_statistics WHERE database_id=? ORDER BY position,created_at",
        )
        .all(databaseId) as (Omit<SavedStatistic, "spec"> & { spec_json: string })[]
    ).map(({ spec_json, ...rest }) => ({ ...rest, spec: JSON.parse(spec_json) as StatSpec }));
  }
  save(input: { id?: string; databaseId: string; name: string; spec: StatSpec }): SavedStatistic {
    this.columns(input.databaseId, specColumns(input.spec));
    this.groupColumn(input.databaseId, input.spec);
    const at = now();
    if (input.id) {
      const done = this.repo.db
        .prepare("UPDATE db_statistics SET name=?,spec_json=?,updated_at=? WHERE id=? AND database_id=?")
        .run(input.name, JSON.stringify(input.spec), at, input.id, input.databaseId);
      if (!done.changes) throw new Error("Estadística no encontrada.");
      return this.list(input.databaseId).find((s) => s.id === input.id)!;
    }
    const id = uuid(),
      position =
        (this.repo.db
          .prepare("SELECT coalesce(max(position),-1)+1 p FROM db_statistics WHERE database_id=?")
          .get(input.databaseId) as { p: number }).p;
    this.repo.db
      .prepare("INSERT INTO db_statistics VALUES(?,?,?,?,?,?,?)")
      .run(id, input.databaseId, input.name, JSON.stringify(input.spec), position, at, at);
    return this.list(input.databaseId).find((s) => s.id === id)!;
  }
  delete(id: string) {
    this.repo.db.prepare("DELETE FROM db_statistics WHERE id=?").run(id);
  }

  /** The properties, checked to belong to the database. */
  private columns(databaseId: string, ids: string[]): DatabaseColumn[] {
    const columns = this.repo.detail(databaseId).columns;
    return ids.map((id) => {
      const column = columns.find((c) => c.id === id);
      if (!column) throw new Error("La propiedad no pertenece a esta base de datos.");
      return column;
    });
  }
  /**
   * The property a statistic groups by, or why it cannot any more: deleted,
   * or converted to a type that does not gather records. A saved statistic
   * then counts records and says so. It is apart from `specColumns`, whose
   * order the calculation depends on.
   */
  private groupColumn(databaseId: string, spec: StatSpec): { column?: DatabaseColumn; lost?: GroupingLost } {
    if (!spec.groupColumnId) return {};
    const columns = this.repo.detail(databaseId).columns;
    if (countsAppearances(spec, columns))
      throw new Error("Las apariciones de las etiquetas visuales son regiones, no registros: no se pueden contar por grupo. Cuenta registros o quita la agrupación.");
    const column = columns.find((c) => c.id === spec.groupColumnId);
    if (column) return GROUP_TYPES.includes(column.type) ? { column } : { lost: "unsupported" };
    if (this.repo.db.prepare("SELECT 1 FROM db_columns WHERE id=?").get(spec.groupColumnId))
      throw new Error("La propiedad no pertenece a esta base de datos.");
    return { lost: "deleted" };
  }
  /** The groups of each record. */
  private groups(rows: DatabaseRow[], column: DatabaseColumn): string[][] {
    const exists = new Set<string>();
    if (column.type === "relation") {
      const targets = [...new Set(rows.flatMap((row) => linkedIds(row.cells[column.id])))];
      for (const { id } of this.repo.db
        .prepare("SELECT id FROM db_rows WHERE id IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify(targets)) as { id: string }[])
        exists.add(id);
    }
    const options = optionLabels(column);
    return rows.map((row) => groupKeys(column, row.cells[column.id], options, exists));
  }
  /**
   * The property that most likely gathers the records: a relation to a
   * Sources database, then any other relation, then a property named like a
   * work. It must really gather them, with fewer groups than records: the
   * other side of a relation (the records of each source) does not.
   */
  groupSuggestion(databaseId: string): { columnId: string } | null {
    const detail = this.repo.detail(databaseId);
    const read = this.repo.db.prepare("SELECT row_id id,value_text value FROM db_cells WHERE column_id=?");
    for (const column of [...sourceRelations(this.repo, detail), ...namedLikeWork(detail.columns, GROUP_TYPES)]) {
      const rows = (read.all(column.id) as { id: string; value: string | null }[]).map(
        ({ id, value }) => ({ id, cells: { [column.id]: value } }) as unknown as DatabaseRow,
      );
      const groups = this.groups(rows, column).filter((own) => own.length);
      if (new Set(groups.flat()).size < groups.length) return { columnId: column.id };
    }
    return null;
  }

  /** Read the cells in the analysis without preparing the full records for display. */
  private propertyRows(ids: string[], columns: DatabaseColumn[], visualDetails: boolean): DatabaseRow[] {
    const needsDetails = visualDetails || columns.some((c) => c.type === "attachment" || c.type === "files");
    const rows: DatabaseRow[] = [];
    const columnIds = JSON.stringify(columns.map((c) => c.id));
    const system = columns.filter((c) => ["created_time", "last_edited_time", "unique_id"].includes(c.type));
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      if (needsDetails) {
        rows.push(...this.repo.hydrate(chunk));
        continue;
      }
      const found = this.repo.db.prepare(
        `SELECT r.id,r.database_id databaseId,r.position,r.created_at createdAt,r.updated_at updatedAt,
                c.column_id columnId,c.value_text value
         FROM db_rows r LEFT JOIN db_cells c ON c.row_id=r.id AND c.column_id IN (SELECT value FROM json_each(?))
         WHERE r.id IN (${chunk.map(() => "?").join(",")})`,
      ).all(columnIds, ...chunk) as (Omit<DatabaseRow, "cells"> & { columnId: string | null; value: string | null })[];
      const byId = new Map<string, DatabaseRow>();
      for (const { columnId, value, ...record } of found) {
        let row = byId.get(record.id);
        if (!row) {
          row = { ...record, cells: {} };
          byId.set(record.id, row);
        }
        if (columnId !== null) row.cells[columnId] = value;
      }
      for (const row of byId.values()) {
        for (const column of system) {
          if (column.databaseId !== row.databaseId) continue;
          row.cells[column.id] ??=
            column.type === "created_time"
              ? row.createdAt
              : column.type === "last_edited_time"
                ? row.updatedAt
                : (column.config.uniqueIdPrefix ?? "") + row.id;
        }
      }
      for (const id of chunk) {
        const row = byId.get(id);
        if (row) rows.push(row);
      }
    }
    return rows;
  }

  /** Raw and shown values of some properties for these records, in order. */
  private values(
    rows: DatabaseRow[],
    columns: DatabaseColumn[],
    options: ReadonlyMap<string, string>[],
    displayMultiSelect = false,
  ): Values[] {
    const out: Values[] = columns.map(() => []);
    // A relation counts the titles of the records it links to.
    const relations = columns.filter((c) => c.type === "relation");
    const targets = new Set<string>();
    for (const column of relations)
      for (const row of rows)
        for (const id of linkedIds(row.cells[column.id])) targets.add(id);
    const titles = new Map<string, string>();
    const hydrated: ReturnType<typeof this.repo.hydrate> = [];
    const targetIds = [...targets];
    for (let i = 0; i < targetIds.length; i += 500) hydrated.push(...this.repo.hydrate(targetIds.slice(i, i + 500)));
    // Two records with the same title (two editions of a book) stay apart:
    // their identifier, or else their position, is added to the label.
    const sameTitle = new Map<string, number>();
    for (const target of hydrated) sameTitle.set(target.title, (sameTitle.get(target.title) ?? 0) + 1);
    const idColumns = new Map<string, DatabaseColumn | null>();
    const identifier = (target: (typeof hydrated)[number]) => {
      if (!idColumns.has(target.databaseId))
        idColumns.set(
          target.databaseId,
          this.repo
            .detail(target.databaseId)
            .columns.find((c) => c.type !== "title" && /^(id|identificador|identifier|c[oó]digo|code|signatura|isbn|ref(erencia)?)$/i.test(c.name.trim())) ?? null,
        );
      const column = idColumns.get(target.databaseId);
      return (column ? exportCellText(column, target).trim() : "") || `#${target.position + 1}`;
    };
    for (const target of hydrated)
      titles.set(target.id, (sameTitle.get(target.title) ?? 0) > 1 ? `${target.title} (${identifier(target)})` : target.title);
    for (const row of rows)
      columns.forEach((column, c) => {
        const raw = row.cells[column.id] ?? null;
        if (column.type === "relation") {
          const names = linkedIds(raw).flatMap((id) => (titles.has(id) ? [titles.get(id)!] : []));
          out[c].push({ raw: names.length ? JSON.stringify(names) : null, display: names.join("; ") });
        } else {
          const display = column.type === "multi_select" && !displayMultiSelect ? "" : exportCellText(column, row, options[c]);
          out[c].push({ raw, display });
        }
      });
    return out;
  }

  compute(databaseId: string, ids: string[], spec: StatSpec): StatResult {
    const { column, lost } = this.groupColumn(databaseId, spec);
    const result = this.calculate(databaseId, ids, spec, column);
    if (lost) result.groupingLost = lost;
    if (result.grouping && column) result.grouping.property = { id: column.id, name: column.name, type: column.type };
    return result;
  }
  private calculate(databaseId: string, ids: string[], spec: StatSpec, groupColumn?: DatabaseColumn): StatResult {
    const columns = this.columns(databaseId, specColumns(spec));
    const visualDetails = (spec.kind === "frequency" || spec.kind === "trend") && !!columns[0].config.visualTags;
    const rows = this.propertyRows(ids, groupColumn ? [...columns, groupColumn] : columns, visualDetails);
    const groups = groupColumn && this.groups(rows, groupColumn);
    const options = columns.map(optionLabels);
    const values = this.values(rows, columns, options, spec.kind === "trend");
    // Heritage properties can count types, groups, or parts in their wholes.
    const level = spec.heritageLevel ?? "element",
      parts = !!spec.includeParts;
    const heritage = columns.map((column, c) =>
      isHeritageColumn(column) && (level !== "element" || parts)
        ? {
            labels: options[c],
            byId: Object.fromEntries(
              (
                this.repo.db.prepare("SELECT * FROM heritage_elements WHERE column_id=?").all(column.id) as {
                  option_id: string;
                  parent_option_id: string | null;
                  group_key: string | null;
                  type_key: string | null;
                }[]
              ).map((r) => [
                r.option_id,
                { optionId: r.option_id, parentId: r.parent_option_id, group: r.group_key, type: r.type_key, latitude: null, longitude: null, coordSource: null },
              ]),
            ),
            scheme: heritageScheme(column.config),
          }
        : null,
    );
    const language = this.repo.getSettings().language;
    const labels = (c: number) =>
      values[c].map((v) => {
        const h = heritage[c];
        return h
          ? heritageCategories(decodeMultiSelect(v.raw), h.labels, h.byId, h.scheme, level, parts, language)
          : categoryValues(columns[c], v.raw, v.display, options[c]);
      });
    switch (spec.kind) {
      case "frequency": {
        const result = frequency(labels(0), spec.limit ?? 20, groups);
        return visualDetails
          ? this.visualFrequency(result, ids, rows, values[0], columns[0], options[0], spec.count ?? "records")
          : result;
      }
      case "crosstab":
        return crosstab(labels(0), labels(1), spec.limit ?? 12, groups);
      case "cooccurrence":
        return cooccurrence(labels(0), spec.limit ?? 15, groups);
      case "trend":
        return trend(
          values[0].map((v) => yearOf(columns[0], v.raw, v.display)),
          columns[1] ? labels(1) : null,
          spec.bucket ?? "year",
          spec.limit ?? 6,
          groups,
        );
      case "numeric":
        return numeric(
          values[0].map((v) => {
            if (v.raw == null || v.raw === "") return null;
            const n = Number(v.raw);
            return Number.isFinite(n) ? n : null;
          }),
          spec.bins ?? 12,
          groups,
        );
    }
  }

  /**
   * Adds to a frequency of «Etiquetas visuales» each tag's appearances and
   * the records not reviewed or reviewed with nothing to tag; counted by
   * appearances, the categories follow them.
   */
  private visualFrequency(
    result: FrequencyResult,
    ids: string[],
    rows: DatabaseRow[],
    values: Values,
    column: DatabaseColumn,
    label: ReadonlyMap<string, string>,
    by: "records" | "appearances",
  ): FrequencyResult {
    const appearances: Record<string, number> = {};
    let unreviewed = 0,
      reviewedEmpty = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500),
        marks = chunk.map(() => "?").join(",");
      for (const r of this.repo.db
        .prepare(
          `SELECT o.option_id id,count(*) n FROM image_tags t JOIN image_assets a ON a.id=t.asset_id
           JOIN image_tag_options o ON o.region_id=t.id WHERE a.row_id IN (${marks}) AND t.state='validated' GROUP BY o.option_id`,
        )
        .all(...chunk) as { id: string; n: number }[]) {
        const name = label.get(r.id);
        if (name) appearances[name] = (appearances[name] ?? 0) + r.n;
      }
    }
    for (const row of rows)
      if (row.visualTags?.review === "unreviewed") unreviewed++;
      else if (row.visualTags?.review === "empty") reviewedEmpty++;
    const total = Object.values(appearances).reduce((a, b) => a + b, 0);
    // Records per tag, from every record (not only the categories shown).
    const records: Record<string, number> = {};
    for (const value of values)
      for (const l of new Set(categoryValues(column, value.raw, value.display, label))) records[l] = (records[l] ?? 0) + 1;
    if (by === "appearances") {
      const limit = result.categories.length + (result.other ? 1 : 0) || 20;
      const sorted = Object.entries(appearances).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es"));
      const top = sorted.slice(0, Math.max(limit, result.categories.length));
      const shown = top.reduce((n, [, v]) => n + v, 0);
      return {
        ...result,
        categories: top.map(([l, v]) => ({ label: l, count: v, share: total ? Math.round((v / total) * 10000) / 10000 : 0 })),
        other: total - shown,
        visual: { appearances, records, total, unreviewed, reviewedEmpty, by },
      };
    }
    return { ...result, visual: { appearances, records, total, unreviewed, reviewedEmpty, by } };
  }

  /** Properties that can place records in time, best first. */
  yearCandidates(databaseId: string) {
    const columns = this.repo
      .detail(databaseId)
      .columns.filter((c) =>
        ["historical_date", "date", "number", "text", "select", "status", "multi_select", "created_time", "rich_text"].includes(c.type),
      );
    if (!columns.length) return [];
    // A sample is enough to rank them; the timeline itself reads every record.
    const ids = (
      this.repo.db
        .prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY random() LIMIT 1500")
        .all(databaseId) as { id: string }[]
    ).map((r) => r.id);
    const rows = this.propertyRows(ids, columns, columns.some((c) => c.config.visualTags));
    const values = this.values(rows, columns, columns.map(optionLabels), true);
    return columns
      .map((c, i) => ({ ...yearCoverage(c, values[i]), name: c.name, type: c.type }))
      .filter((c) => c.dated > 0)
      .sort((a, b) => b.score - a.score);
  }

  timeline(databaseId: string, ids: string[], columnId: string) {
    const [column] = this.columns(databaseId, [columnId]);
    const items: {
      id: string;
      title: string;
      year: number;
      /** First and last year the date covers (a period spans several). */
      start: number;
      end: number;
      imageId: string | null;
      revision?: string;
      /** For a historical date: the period and how certain it is. */
      period?: string;
      certainty?: string;
    }[] = [];
    let undated = 0;
    for (let i = 0; i < ids.length; i += 500)
      for (const row of this.repo.hydrate(ids.slice(i, i + 500))) {
        const year = yearOf(column, row.cells[column.id] ?? null, exportCellText(column, row));
        if (year === null) {
          undated++;
          continue;
        }
        const image = row.images.find((a) => a.width > 0) ?? row.images[0];
        const historical =
          column.type === "historical_date" ? decodeHistoricalDate(row.cells[column.id] ?? null) : null;
        // Whatever the form of the date, the years it covers.
        const span = yearSpan(column, row.cells[column.id] ?? null, exportCellText(column, row)) ?? { start: year, end: year };
        items.push({
          id: row.id,
          title: row.title,
          year,
          start: span.start,
          end: span.end,
          imageId: image?.id ?? null,
          revision: image?.revision,
          ...(historical
            ? { period: periodLabel(historical), certainty: historical.certainty }
            : span.end > span.start
              ? { period: periodLabel(span), certainty: "exact" }
              : {}),
        });
      }
    items.sort((a, b) => a.start - b.start || a.end - b.end || a.title.localeCompare(b.title, "es", { numeric: true }));
    return { items, undated, total: ids.length };
  }
}

export function specColumns(spec: StatSpec): string[] {
  switch (spec.kind) {
    case "crosstab":
      return [spec.rowColumnId, spec.colColumnId];
    case "trend":
      return spec.seriesColumnId ? [spec.yearColumnId, spec.seriesColumnId] : [spec.yearColumnId];
    default:
      return [spec.columnId];
  }
}
