// From the lines of a page, as a PDF's text layer or an OCR engine gives them,
// to clean Markdown with the structure of the book: headings by the size of
// their letters, paragraphs by spacing and indentation, words broken at the
// end of a line joined again, running heads and folios taken out, plates
// marked with their caption, and the printed page number kept as an anchor.
// No model is involved: the same lines always give the same Markdown.
import { pageAnchor } from "./documents";

/** One line of text, in fractions of the page (origin at the top left). */
export type LayoutLine = {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The OCR engine's confidence, 0–1, when it gives one. */
  conf?: number;
};

/**
 * One page as read. A two-page spread scanned as one image is read as two
 * pages of the same file page (`part` 0 and 1).
 */
export type LayoutPage = {
  /** Page of the file, from 1. */
  page: number;
  part?: number;
  /** text: a page of text; plate: an illustration, perhaps with a caption; blank. */
  kind: "text" | "plate" | "blank";
  /** layer: the file's own text; ocr: recognised from the image; none: not read. */
  source: "layer" | "ocr" | "none";
  lines: LayoutLine[];
};

const LIGATURES: Record<string, string> = { "\uFB00": "ff", "\uFB01": "fi", "\uFB02": "fl", "\uFB03": "ffi", "\uFB04": "ffl", "\uFB05": "st", "\uFB06": "st" };

/** Typographic noise of extracted text: ligatures, soft hyphens, odd spaces. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c)
    .replace(/\u00AD/g, "")
    .replace(/[\u00A0\u2000-\u200A\u202F]/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Characters that would turn plain text into Markdown syntax. */
export function escapeInline(text: string): string {
  return text.replace(/([\\`*_<[\]])/g, "\\$1");
}
export function escapeBlockStart(text: string): string {
  // A paragraph that starts like a heading, quote or list stays text.
  return text.replace(/^(#{1,6}\s|>|[-+]\s|\d+[.)]\s)/, (m) => "\\" + m);
}

const LOWER_START = /^[a-zà-ÿœæßçñ]/;
const SENTENCE_END = /[.!?…:;»"”)\]]$/;

/** Joins two lines of one paragraph, rejoining a word broken by a hyphen at the end of the first. */
export function joinLines(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  if (/[a-zà-ÿœæßçñ][-¬]$/i.test(a) && LOWER_START.test(b)) return a.slice(0, -1) + b;
  return a + " " + b;
}

/** Plain text (a .txt file): paragraphs at blank lines, lines inside them joined. */
export function cleanPlainText(text: string): string {
  const paragraphs = normalizeLineEnds(text)
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .map((line) => normalizeText(line))
        .filter(Boolean)
        .reduce((joined, line) => joinLines(joined, line), ""),
    )
    .filter(Boolean)
    .map((p) => escapeBlockStart(escapeInline(p)));
  return paragraphs.join("\n\n") + "\n";
}
function normalizeLineEnds(text: string) {
  return text.replace(/\r\n?/g, "\n");
}

// ── Folios and running heads ─────────────────────────────────────────────────

const ROMAN = /^(?=[ivxlcdm]+$)m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
/** The page number a line shows, when it is nothing else ("23", "— 23 —", "xiv"). */
export function folio(text: string): string | null {
  const core = text.replace(/^[\s\-–—·•.[(]+|[\s\-–—·•.\])]+$/g, "");
  if (/^\d{1,4}$/.test(core)) return String(Number(core));
  // OCR reads the 1 of an old typeface as I or l, and 0 as O: "I07" is 107.
  if (/^[\dIl|Oo]{2,4}$/.test(core) && /\d/.test(core))
    return String(Number(core.replace(/[Il|]/g, "1").replace(/[Oo]/g, "0")));
  // Front matter counts in small roman numerals (i … lxxx); a lone M, D or C is a misread letter.
  if (core.length <= 6 && ROMAN.test(core) && !/[mdc]/i.test(core)) return core.toLowerCase();
  return null;
}

/**
 * Whether a line could be a title: words, not the leftovers of a misread
 * ornament, stamp or number ("17*T", "12-10-61", a stray letter of another script).
 */
export function wordy(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  const visible = text.replace(/\s/g, "").length;
  if (letters.length < 3 || letters.length < visible * 0.6) return false;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin === 0 || latin === letters.length;
}
/** What repeats in a running head whatever the page: letters only, numbers ignored. */
function headKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036F]/g, "")
    .replace(/[^a-z]+/g, "");
}

type Lines = LayoutLine[];
const sortLines = (lines: Lines) => [...lines].sort((a, b) => a.y - b.y || a.x - b.x);

/** Lines at the top or bottom edge of a page, where heads and folios sit. */
function edgeLines(lines: Lines): LayoutLine[] {
  const sorted = sortLines(lines);
  return [...sorted.slice(0, 2), ...sorted.slice(-2)].filter(
    (line, i, all) => all.indexOf(line) === i && (line.y < 0.12 || line.y + line.h > 0.88),
  );
}

/**
 * Removes running heads and folios from every page, and returns the printed
 * page number of each page: read from its folio, or inferred between two
 * neighbours that agree.
 */
function stripEdges(pages: LayoutPage[]): { lines: Lines[]; labels: (string | null)[] } {
  const counts = new Map<string, number>();
  for (const page of pages) {
    if (page.kind !== "text") continue;
    for (const key of new Set(edgeLines(page.lines).map((l) => headKey(l.text)).filter((k) => k.length >= 3)))
      counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const textPages = pages.filter((p) => p.kind === "text").length;
  const repeated = Math.max(3, Math.ceil(textPages * 0.04));
  const labels: (string | null)[] = [];
  const lines = pages.map((page) => {
    let label: string | null = null;
    const drop = new Set<LayoutLine>();
    for (const line of edgeLines(page.lines)) {
      const number = folio(line.text);
      if (number) {
        label ??= number;
        drop.add(line);
        continue;
      }
      // A head that repeats, perhaps with its folio in the same line.
      const key = headKey(line.text);
      if (key.length >= 3 && (counts.get(key) ?? 0) >= repeated && line.text.length < 90) drop.add(line);
      else {
        const inline = /^(\d{1,4})\s+\S|\S\s+(\d{1,4})$/.exec(line.text);
        if (inline && key.length >= 3 && (counts.get(key) ?? 0) >= repeated) label ??= inline[1] ?? inline[2];
      }
    }
    labels.push(label);
    return page.lines.filter((line) => !drop.has(line));
  });
  // A page without its folio takes the number between neighbours that agree.
  for (let i = 0; i < labels.length; i++) {
    if (labels[i]) continue;
    const before = i > 0 && labels[i - 1] && /^\d+$/.test(labels[i - 1]!) ? Number(labels[i - 1]) : null;
    const after = i + 1 < labels.length && labels[i + 1] && /^\d+$/.test(labels[i + 1]!) ? Number(labels[i + 1]) : null;
    if (before !== null && (after === null || after === before + 2)) labels[i] = String(before + 1);
    else if (before === null && after !== null && after > 1) labels[i] = String(after - 1);
  }
  return { lines, labels };
}

// ── Reading order, paragraphs and headings ───────────────────────────────────

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Lines in reading order: a page set in two columns is read column by column. */
function readingOrder(lines: Lines): Lines {
  const sorted = sortLines(lines);
  const left = sorted.filter((l) => l.x + l.w < 0.52),
    right = sorted.filter((l) => l.x > 0.48);
  if (left.length >= 6 && right.length >= 6 && left.length + right.length >= sorted.length * 0.8) {
    const spanning = sorted.filter((l) => !left.includes(l) && !right.includes(l));
    const top = spanning.filter((l) => l.y < Math.min(left[0].y, right[0].y));
    const rest = spanning.filter((l) => !top.includes(l));
    return [...top, ...left, ...right, ...rest];
  }
  return sorted;
}

type Block = { kind: "heading"; size: number; text: string } | { kind: "paragraph"; text: string; open: boolean };

/**
 * The caption printed under the text of a page, for a picture on it or on the
 * facing page: a few short or small lines at the foot, apart from the text.
 */
function footCaption(ordered: Lines, body: number, pitch: number, left: number, right: number): Lines {
  if (ordered.length < 4 || body <= 0) return [];
  let start = ordered.length;
  for (let i = ordered.length - 1; i > 0 && ordered.length - i <= 4; i--) {
    if (ordered[i].y - ordered[i - 1].y > pitch * 2) {
      start = i;
      break;
    }
  }
  const caption = ordered.slice(start);
  if (!caption.length || caption[0].y < 0.6) return [];
  const narrow = caption.every((l) => l.w < (right - left) * 0.8);
  const small = median(caption.map((l) => l.h)) < body * 0.92;
  return narrow || small ? caption : [];
}

/** The blocks of one page, and its caption. `body` is the height of the text's ordinary lines. */
function pageBlocks(lines: Lines, body: number): { blocks: Block[]; caption: string } {
  let ordered = readingOrder(lines.filter((l) => normalizeText(l.text)));
  if (!ordered.length) return { blocks: [], caption: "" };
  const left = median(ordered.map((l) => l.x));
  const right = median(ordered.map((l) => l.x + l.w));
  // The distance from one line to the next. Boxes of a warped scan overlap,
  // so spacing is measured from line to line rather than between boxes.
  const pitch =
    median(ordered.slice(1).map((l, i) => l.y - ordered[i].y).filter((d) => d > 0 && d < 0.08)) || body * 1.2;
  // An indent stands out from how unevenly the lines start.
  const jitter = median(ordered.map((l) => Math.abs(l.x - left)));
  const indent = Math.max(0.01, (right - left) * 0.02, jitter * 4);
  const foot = footCaption(ordered, body, pitch, left, right);
  ordered = ordered.slice(0, ordered.length - foot.length);
  const caption = foot.map((l) => normalizeText(l.text)).reduce(joinLines, "");
  const blocks: Block[] = [];
  let paragraph: { text: string; last: LayoutLine } | null = null;
  const close = () => {
    if (paragraph) blocks.push({ kind: "paragraph", text: paragraph.text, open: false });
    paragraph = null;
  };
  for (let i = 0; i < ordered.length; i++) {
    const line = ordered[i];
    const text = normalizeText(line.text);
    // Taller letters make a heading, unless the line is one of the text's own
    // (an OCR box grown by a smudge): full width, or going on in lower case.
    const isHeading =
      body > 0 && line.h >= body * 1.35 && text.length <= 100 && !/^\d+$/.test(text) &&
      !LOWER_START.test(text) && (line.w < (right - left) * 0.85 || text === text.toUpperCase()) &&
      !(/[.,;]$/.test(text) && text !== text.toUpperCase());
    const centredCaps =
      text.length >= 3 && text.length <= 70 && text === text.toUpperCase() && /[A-ZÀ-Þ]/.test(text) &&
      Math.abs(line.x + line.w / 2 - 0.5) < 0.08 && line.w < (right - left) * 0.8;
    // A line in capitals standing alone: a chapter title set in the size of the text.
    const alone =
      text.length >= 3 && text.length <= 60 && text === text.toUpperCase() && /[A-ZÀ-Þ]{3}/.test(text) &&
      (i === 0 || line.y - ordered[i - 1].y > pitch * 2) &&
      (i === ordered.length - 1 || ordered[i + 1].y - line.y > pitch * 2);
    if ((isHeading || centredCaps || alone) && wordy(text)) {
      close();
      const previous = blocks[blocks.length - 1];
      // A heading set on two lines is one heading.
      if (previous?.kind === "heading" && i > 0 && line.y - (ordered[i - 1].y + ordered[i - 1].h) < line.h * 0.8) {
        const joined = joinLines(previous.text, text);
        if (wordy(joined)) previous.text = joined;
      }
      else blocks.push({ kind: "heading", size: isHeading ? line.h : body * 1.2, text });
      continue;
    }
    if (paragraph) {
      const last: LayoutLine = (paragraph as { last: LayoutLine }).last;
      const indented = line.x - left > indent;
      const lastShort = last.x + last.w < right - (right - left) * 0.15;
      const lastText = normalizeText(last.text);
      const breaks =
        line.y - last.y > pitch * 1.6 ||
        (indented && SENTENCE_END.test(lastText)) ||
        (lastShort && SENTENCE_END.test(lastText) && !LOWER_START.test(text));
      if (breaks) close();
    }
    if (paragraph) {
      const current = paragraph as { text: string; last: LayoutLine };
      current.text = joinLines(current.text, text);
      current.last = line;
    } else paragraph = { text, last: line };
  }
  if (paragraph) blocks.push({ kind: "paragraph", text: (paragraph as { text: string }).text, open: true });
  return { blocks, caption };
}

/**
 * A paragraph that goes on over the page: the anchor of the new page sits
 * inside it, after the word a hyphen broke, so the word stays whole.
 */
function joinAcross(before: string, after: string, anchor: string): string {
  if (/[a-zà-ÿœæßçñ][-¬]$/i.test(before) && LOWER_START.test(after)) {
    const space = after.indexOf(" ");
    const word = space < 0 ? after : after.slice(0, space);
    const rest = space < 0 ? "" : after.slice(space);
    return before.slice(0, -1) + word + " " + anchor + rest;
  }
  return before + " " + anchor + " " + after;
}

/**
 * Words scattered over the page rather than lines of text: the names on a
 * map or the labels of a diagram. Such a page is a plate.
 */
function scattered(lines: Lines): boolean {
  if (lines.length < 6) return false;
  const lengths = lines.map((l) => normalizeText(l.text).length);
  if (median(lengths) >= 20) return false;
  const starts = new Set(lines.map((l) => Math.round(l.x * 20)));
  return starts.size >= Math.max(5, lines.length * 0.5);
}

/**
 * Heading levels by the size of their letters: sizes within a few percent are
 * one level, the largest is #, then ##, then ###. A size used by one heading
 * only (a title page, a stamp) sets no level of its own.
 */
function headingLevels(sizes: number[]): (size: number) => number {
  const sorted = [...sizes].sort((a, b) => b - a);
  const groups: number[][] = [];
  for (const size of sorted) {
    const group = groups[groups.length - 1];
    if (group && group[group.length - 1] / size < 1.12) group.push(size);
    else groups.push([size]);
  }
  const shared = groups.filter((g) => g.length > 1).map((g) => g[g.length - 1]);
  if (!shared.length) return () => 2;
  // The smallest size of each level, largest level first.
  return (size) => {
    const index = shared.findIndex((floor) => size >= floor / 1.12);
    return Math.min(3, (index < 0 ? shared.length - 1 : index) + 1);
  };
}

/** Markdown of a book read page by page. */
export function pagesToMarkdown(pages: LayoutPage[]): string {
  pages = pages.map((page) =>
    page.kind === "text" && scattered(page.lines) ? { ...page, kind: "plate" as const, lines: [] } : page,
  );
  const { lines, labels } = stripEdges(pages);
  const body = median(
    pages.flatMap((page, i) => (page.kind === "text" ? lines[i].map((l) => l.h) : [])),
  );
  const read = pages.map((page, i) => (page.kind === "text" ? pageBlocks(lines[i], body) : { blocks: [], caption: "" }));
  const blocksByPage = read.map((r) => r.blocks);
  const level = headingLevels(blocksByPage.flat().flatMap((b) => (b.kind === "heading" ? [b.size] : [])));

  const out: string[] = [];
  let carry: string | null = null;
  // Plates and captions met while a paragraph goes on over the page wait
  // until it ends, so the text reads without them in the middle.
  let held: string[] = [];
  const flush = () => {
    if (carry !== null) out.push(carry);
    carry = null;
    out.push(...held);
    held = [];
  };
  const aside = (...items: string[]) => (carry !== null ? held.push(...items) : out.push(...items));
  pages.forEach((page, i) => {
    const anchor = pageAnchor(page.page, labels[i]);
    if (page.source === "none") {
      flush();
      out.push(anchor, "<!-- unread -->");
      return;
    }
    if (page.kind !== "text") {
      // Plates and blank pages interrupt no paragraph: it goes on after them.
      if (page.kind === "plate") {
        const caption = sortLines(lines[i]).map((l) => normalizeText(l.text)).filter(Boolean).reduce(joinLines, "");
        aside(anchor + "\n<!-- plate -->" + (caption ? "\n*" + escapeInline(caption) + "*" : ""));
      }
      return;
    }
    const blocks = blocksByPage[i];
    const caption = read[i].caption ? "*" + escapeInline(read[i].caption) + "*" : "";
    blocks.forEach((block, b) => {
      if (block.kind === "heading") {
        flush();
        if (b === 0) out.push(anchor);
        out.push("#".repeat(level(block.size)) + " " + escapeInline(block.text));
        return;
      }
      const text = escapeInline(block.text);
      if (b === 0 && carry !== null) {
        // The paragraph goes on from the previous page: the anchor sits inside it.
        if (LOWER_START.test(block.text) || !SENTENCE_END.test(carry)) {
          const joined = joinAcross(carry, text, anchor);
          carry = null;
          if (block.open && b === blocks.length - 1) carry = joined;
          else {
            out.push(escapeBlockStart(joined));
            flush();
          }
          return;
        }
      }
      if (b === 0) {
        flush();
        out.push(anchor);
      }
      if (block.open && b === blocks.length - 1) carry = escapeBlockStart(text);
      else out.push(escapeBlockStart(text));
    });
    if (!blocks.length) aside(anchor);
    if (caption) aside(caption);
  });
  flush();
  return out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
