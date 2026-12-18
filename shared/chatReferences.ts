// The references of a chat answer, [[I2]], [[R1]], [[T4.1]]…, and the answer
// without them: as Markdown for an exported conversation, and as plain prose
// for the clipboard. The second is adapted from Nodus Research's reading copy
// (shared/readingCopy.ts). Unlike there, parentheses with a year stay: here
// «(Madrid, 1950)» is a photograph's data, not a citation.

/** A reference as the checked answer writes it. */
export const CITATION = /\[\[([TIRDZBW]\d+(?:\.\d+)?)\]\]/g;

// A character no answer holds stands for each removed reference, so what only
// wrapped it (brackets, its emphasis, the comma between two) goes too.
const MARK = "\uE000";
const RUN = `${MARK}(?:[ \\t]*(?:[,;·]|y|e|and|et)?[ \\t]*${MARK})*`;
const FILL = `(?:${MARK}|[;,.:& \\t\\d–-]|(?<!\\p{L})(?:pp?|págs?|y|e|and|et|see|cf|véase|ver|vid|voir)(?!\\p{L}))*`;
const WRAPPED = new RegExp(`[([]${FILL}${MARK}${FILL}[)\\]]`, "gu");
const EMPHASIS = new RegExp(`(\\*\\*|__|\\*|_)${RUN}\\1`, "gu");
const EMPHASIS_START = new RegExp(`(^|[\\s(«“"|])(\\*\\*|__|\\*|_)${RUN}[ \\t]+`, "gu");
const LINE_START = new RegExp(`^([ \\t]*(?:>[ \\t]*)*(?:(?:[-*+]|\\d+[.)])[ \\t]+)?)${RUN}[ \\t]*(?:[:;,.–—-](?=[ \\t]|$)[ \\t]*)?`, "u");
const DOUBLED_STOP = new RegExp(`([.!?…,;:])[ \\t]*${RUN}[ \\t]*[.,;]`, "gu");
const REST = new RegExp(`[ \\t]*${RUN}`, "gu");
const EMPTY_LINE = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])?[ \t]*$/;

/** Headings that open a list of references, without accents. */
const REFERENCE_HEADINGS = new Set([
  "referencias",
  "referencias bibliograficas",
  "referencias y fuentes",
  "bibliografia",
  "fuentes citadas",
  "fuentes consultadas",
  "obras citadas",
  "references",
  "bibliography",
  "works cited",
  "sources cited",
  "bibliographie",
  "references bibliographiques",
  "sources citees",
  "ouvrages cites",
]);
const isReferenceHeading = (text: string) =>
  REFERENCE_HEADINGS.has(
    text
      .replace(/[#*_`~]/g, "")
      .replace(/^\s*\d+[.)]\s*/, "")
      .replace(/[\s:.]+$/, "")
      .trim()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase(),
  );

/** Without the list of references an answer may end with: its heading and all under it. */
function dropReferenceSections(markdown: string): string {
  const out: string[] = [];
  let skipping = 0,
    fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      if (skipping && heading[1].length <= skipping) skipping = 0;
      if (!skipping && isReferenceHeading(heading[2])) skipping = heading[1].length;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

/** An answer without its references. Its Markdown, and every line without one, stay as they are. */
export function withoutReferences(markdown: string): string {
  return dropReferenceSections(markdown.replace(/\r\n?/g, "\n"))
    .replaceAll(MARK, "")
    .replace(CITATION, MARK)
    .split("\n")
    .flatMap((line) => {
      if (!line.includes(MARK)) return [line];
      const clean = line
        .replace(WRAPPED, MARK)
        .replace(EMPHASIS, MARK)
        .replace(LINE_START, "$1")
        .replace(EMPHASIS_START, "$1$2")
        .replace(DOUBLED_STOP, "$1")
        .replace(REST, "");
      // A line that held nothing but references.
      return EMPTY_LINE.test(clean) ? [] : [clean];
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ensureStop = (text: string) => (/[.!?:;…]$/.test(text) ? text : `${text}.`);
const plainInline = (text: string) =>
  text
    .replace(/!\[[^\]\n]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]\n]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(?=\S)(.+?)(?<=\S)\*/g, "$1")
    // Not inside a word: file names such as IMG_2031_a keep theirs.
    .replace(/(?<![\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .trim();

/**
 * An answer as plain prose, to paste in a text or in a voice reader: without
 * references or Markdown. Nothing else is lost: a table's rows become
 * sentences and code keeps its content.
 */
export function readingCopy(markdown: string): string {
  const out: string[] = [];
  let fenced = false;
  for (const raw of withoutReferences(markdown).split("\n")) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || !line) {
      out.push(raw.trimEnd());
      continue;
    }
    // Rules and the row under a table's header hold no text.
    if (/^(?:[-*_][ \t]*){3,}$/.test(line) || /^\|?[\s:|-]+\|[\s:|-]*$/.test(line)) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const body = line.replace(/^(?:>\s?)+/, "");
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(body);
    const row = /^\|.*\|$/.test(line);
    const text = row
      ? line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => plainInline(cell.replace(/\\\|/g, "|")))
          .filter(Boolean)
          .join(", ")
      : plainInline(heading?.[1] ?? item?.[1] ?? body);
    if (text) out.push(heading || item || row ? ensureStop(text) : text);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
