// Adapted from Nodus electron/export/databaseExport.ts. AGPL-3.0-only.
import AdmZip from "adm-zip";
import type { ExportCell } from "../../shared/databaseExport";
function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Excel column letter for a 0-based index (0→A, 26→AA). */
function colLetter(i: number): string {
  let s = "";
  let n = i;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

function cellXml(ref: string, cell: ExportCell, percent = false): string {
  if (cell.numeric != null) return `<c r="${ref}"${percent ? ' s="1"' : ""}><v>${cell.numeric}</v></c>`;
  if (!cell.text) return `<c r="${ref}"/>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.text)}</t></is></c>`;
}

function rowXml(rowIndex: number, cells: ExportCell[], percent?: number[]): string {
  const r = rowIndex + 1;
  const inner = cells.map((c, i) => cellXml(`${colLetter(i)}${r}`, c, percent?.includes(i))).join("");
  return `<row r="${r}">${inner}</row>`;
}

export interface XlsxSheet {
  /** Already valid for Excel: ≤31 characters, none of []:*?/\, unique. */
  name: string;
  header: string[];
  body: ExportCell[][];
  /** Columns (from 0) whose figures are shares of 1, shown as percentages. */
  percentColumns?: number[];
}

export function buildXlsx(header: string[], body: ExportCell[][]): Buffer {
  return buildXlsxWorkbook([{ name: "Datos", header, body }]);
}

/** One worksheet per entry, in order. */
export function buildXlsxWorkbook(sheets: XlsxSheet[]): Buffer {
  const list = sheets.length
    ? sheets
    : [{ name: "Datos", header: [], body: [] }];
  const sheetXml = (sheet: XlsxSheet) => {
    const headerCells: ExportCell[] = sheet.header.map((h) => ({
      text: h,
      numeric: null,
    }));
    const rowsXml = [
      rowXml(0, headerCells),
      ...sheet.body.map((cells, i) => rowXml(i + 1, cells, sheet.percentColumns)),
    ].join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
  };
  // Only percentages need a style: without them the book has no style sheet.
  const styled = list.some((sheet) => sheet.percentColumns?.length);
  const overrides = list
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}${styled ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' : ""}</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const sheetEntries = list
    .map(
      (sheet, i) =>
        `<sheet name="${xmlEscape(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join("");
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries}</sheets></workbook>`;
  const sheetRels = list
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join("");
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}${styled ? `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` : ""}</Relationships>`;

  const zip = new AdmZip();
  zip.addFile("[Content_Types].xml", Buffer.from(contentTypes, "utf8"));
  zip.addFile("_rels/.rels", Buffer.from(rels, "utf8"));
  zip.addFile("xl/workbook.xml", Buffer.from(workbook, "utf8"));
  zip.addFile("xl/_rels/workbook.xml.rels", Buffer.from(workbookRels, "utf8"));
  if (styled)
    zip.addFile(
      "xl/styles.xml",
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf numFmtId="164" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
        "utf8",
      ),
    );
  list.forEach((sheet, i) =>
    zip.addFile(
      `xl/worksheets/sheet${i + 1}.xml`,
      Buffer.from(sheetXml(sheet), "utf8"),
    ),
  );
  return zip.toBuffer();
}
