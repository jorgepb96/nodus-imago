// Copying, pasting and emptying table cells as a spreadsheet does: the text
// is tab-separated (rows on lines), so it goes to and from Excel, Numbers or
// Google Sheets. Cells copied inside Imago keep their exact stored value, so
// pasting them back loses nothing (dates, places, options with commas).

import { columnTypeHasOptions, type DatabaseColumn, type DatabaseRow } from "./databases";
import { exportCellText } from "./databaseExport";
import { MCP_READ_ONLY_TYPES, mcpEncodeValue } from "./mcp";
import { isVisualTagsColumn } from "./visualTags";
import { legacyNotionImagePaths } from "./notionAttachments";

export interface CopiedCell {
  columnId: string;
  type: string;
  raw: string | null;
  text: string;
}
/** What Imago copied last: the text on the clipboard and the values behind it. */
export interface CellClip {
  text: string;
  cells: CopiedCell[][];
}
export interface CellWrite {
  rowId: string;
  columnId: string;
  value: string | null;
}
/** A pasted value that does not fit its property. */
export class PasteValueError extends Error {
  constructor(
    readonly column: string,
    readonly value: string,
    detail: string,
  ) {
    super(detail);
  }
}

/** Whether the researcher can write the cell: not worked out by Imago, not files, not drawn on the image. */
export function cellIsWritable(
  column: DatabaseColumn,
  row?: Pick<DatabaseRow, "cells"> & { databaseName?: string },
): boolean {
  return !MCP_READ_ONLY_TYPES.has(column.type) && !isVisualTagsColumn(column) &&
    !legacyNotionImagePaths(column, row?.databaseName, row?.cells[column.id]).length;
}

const quote = (text: string) => (/[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

export function cellsToTsv(matrix: string[][]): string {
  return matrix.map((row) => row.map(quote).join("\t")).join("\n");
}

/** Tab-separated text, with quoted values that hold tabs, quotes or line breaks. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    i = 0;
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  while (i < source.length) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 2;
        continue;
      }
      if (ch === '"') quoted = false;
      else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
    i++;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

export function copyCells(rows: DatabaseRow[], columns: DatabaseColumn[]): CellClip {
  const cells = rows.map((row) =>
    columns.map((column) => ({
      columnId: column.id,
      type: column.type,
      raw: row.cells[column.id] ?? null,
      text: exportCellText(column, row),
    })),
  );
  return { cells, text: cellsToTsv(cells.map((r) => r.map((c) => c.text))) };
}

/**
 * The cells a paste writes, starting at the selection's first cell. One value
 * fills the whole selection; a block keeps its shape, cut at the last row or
 * column shown. Cells Imago works out are left alone (`skipped`).
 */
export function pasteCells(
  text: string,
  clip: CellClip | null,
  rows: DatabaseRow[],
  columns: DatabaseColumn[],
  selection: { rows: number; cols: number },
): { writes: CellWrite[]; skipped: number } {
  const internal = clip && clip.text === text ? clip.cells : null;
  const matrix: (CopiedCell | string)[][] = internal ?? parseTsv(text);
  const single = matrix.length === 1 && matrix[0].length === 1;
  const height = Math.min(rows.length, single ? selection.rows : matrix.length),
    width = Math.min(columns.length, single ? selection.cols : Math.max(...matrix.map((r) => r.length)));
  const writes: CellWrite[] = [];
  let skipped = 0;
  for (let r = 0; r < height; r++)
    for (let c = 0; c < width; c++) {
      const source = single ? matrix[0][0] : matrix[r]?.[c];
      if (source === undefined) continue;
      const column = columns[c],
        row = rows[r];
      if (!cellIsWritable(column, row)) {
        skipped++;
        continue;
      }
      const value = typeof source === "string" ? source : source.text;
      // The stored value travels as it is to the same property, or to one of
      // the same kind whose values do not name options or records.
      if (
        typeof source !== "string" &&
        (source.columnId === column.id ||
          (source.type === column.type && !columnTypeHasOptions(column.type) && column.type !== "relation"))
      ) {
        writes.push({ rowId: row.id, columnId: column.id, value: source.raw });
        continue;
      }
      // Relations take record ids: their titles cannot be pasted.
      if (column.type === "relation") {
        skipped++;
        continue;
      }
      try {
        writes.push({ rowId: row.id, columnId: column.id, value: mcpEncodeValue(column, value.trim() ? value : null) });
      } catch (error) {
        throw new PasteValueError(column.name, value, (error as Error).message);
      }
    }
  return { writes, skipped };
}

/** The cells emptied with Delete: every writable one that holds something. */
export function clearCells(rows: DatabaseRow[], columns: DatabaseColumn[]): { writes: CellWrite[]; skipped: number } {
  const writes: CellWrite[] = [];
  let skipped = 0;
  for (const row of rows)
    for (const column of columns) {
      if (!cellIsWritable(column, row)) {
        skipped++;
        continue;
      }
      const raw = row.cells[column.id] ?? null;
      if (column.type === "relation" ? (row.links?.[column.id]?.length ?? row.relationCounts?.[column.id] ?? 0) > 0 || !!raw : raw != null && raw !== "")
        writes.push({ rowId: row.id, columnId: column.id, value: null });
    }
  return { writes, skipped };
}
