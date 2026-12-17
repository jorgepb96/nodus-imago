// The Markdown of a document cut into passages for search and for the
// research chat: a few paragraphs each, never across a heading, with the
// headings they sit under and the pages they span, so every passage found can
// be cited by its page — down to the page of a single sentence in it.
import { PAGE_ANCHOR } from "./documents";

/** Where the text of a passage moves to another page. */
export type PageMark = {
  /** Offset in the passage's text where the page begins. */
  at: number;
  page: number;
  label: string | null;
};

export type DocumentChunk = {
  /** Order of the passage in the document, from 0. */
  index: number;
  /** The passage, without page anchors or other comments. */
  text: string;
  /** Headings above it, outermost first. */
  headings: string[];
  /** File pages it spans (from 1), when the document has pages. */
  pageFrom: number | null;
  pageTo: number | null;
  /** Printed page numbers at its start and end, when the book shows them. */
  labelFrom: string | null;
  labelTo: string | null;
  /** Page changes inside the passage, after its start. */
  marks: PageMark[];
};

/** About 300–450 words: long enough to hold an argument, short enough to embed well. */
export const CHUNK_TARGET_CHARS = 2000;
const CHUNK_MAX_CHARS = 3200;

type Mark = { page: number; label: string | null };
type Piece = { text: string; start: Mark | null; marks: PageMark[] };

/** A block of Markdown as text, with the offsets where its pages begin. */
function strip(block: string, start: Mark | null): Piece & { end: Mark | null } {
  const found: Mark[] = [];
  // Each anchor becomes one placeholder character, so its offset survives
  // the clean-up of comments and spaces around it.
  const marked = block
    .replace(new RegExp(PAGE_ANCHOR.source, "g"), (_m, page: string, label?: string) => {
      found.push({ page: Number(page), label: label ?? null });
      return "\uE000";
    })
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\s+/g, " ");
  let text = "",
    next = 0,
    first = start,
    end = start;
  const marks: PageMark[] = [];
  for (const char of marked) {
    if (char === "\uE000") {
      const mark = found[next++];
      if (!text.trim()) first = mark;
      else marks.push({ at: text.length, ...mark });
      end = mark;
      continue;
    }
    if (char === " " && (!text || text.endsWith(" "))) continue;
    text += char;
  }
  text = text.replace(/ $/, "");
  return { text, start: first, end, marks: marks.map((m) => ({ ...m, at: Math.min(m.at, text.length) })) };
}

/** Paragraphs with the page each starts on and where it moves to the next. */
function paragraphs(markdown: string) {
  const out: (Piece & { heading: number })[] = [];
  let mark: Mark | null = null;
  for (const block of markdown.split(/\n{2,}/)) {
    // A plate is set aside after the paragraph it interrupted: its page is
    // its own, and the text goes on from the page it was on.
    if (block.includes("<!-- plate -->")) {
      const piece = strip(block, mark);
      if (piece.text) out.push({ text: piece.text, start: piece.start, marks: [], heading: 0 });
      continue;
    }
    const piece = strip(block, mark);
    mark = piece.end;
    if (!piece.text) continue;
    const heading = /^(#{1,6}) /.exec(piece.text)?.[1].length ?? 0;
    out.push({ text: piece.text, start: piece.start, marks: piece.marks, heading });
  }
  return out;
}

/** The page at an offset of a piece. */
function pageAtOffset(piece: Piece, at: number): Mark | null {
  let page = piece.start;
  for (const mark of piece.marks) if (mark.at <= at) page = mark;
  return page;
}

/** A piece from `from` to `to`, with its own start page and marks. */
function slicePiece(piece: Piece, from: number, to: number): Piece {
  const raw = piece.text.slice(from, to);
  const lead = raw.length - raw.trimStart().length;
  const text = raw.trim();
  return {
    text,
    start: pageAtOffset(piece, from + lead),
    marks: piece.marks
      .filter((m) => m.at > from + lead && m.at < to)
      .map((m) => ({ ...m, at: Math.min(text.length, m.at - from - lead) })),
  };
}

/** Splits a paragraph longer than a passage at sentence ends. */
function splitLong(piece: Piece): Piece[] {
  if (piece.text.length <= CHUNK_MAX_CHARS) return [piece];
  const bounds: number[] = [0];
  const sentence = /[^.!?…]+[.!?…]+["»”)\]]*\s*|[^.!?…]+$/g;
  let start = 0;
  for (const match of piece.text.matchAll(sentence)) {
    const end = match.index! + match[0].length;
    if (end - start > CHUNK_TARGET_CHARS && match.index! > start) {
      bounds.push(match.index!);
      start = match.index!;
    }
    // A single sentence longer than a passage is cut where it must be.
    while (end - start > CHUNK_MAX_CHARS) {
      start += CHUNK_TARGET_CHARS;
      bounds.push(start);
    }
  }
  bounds.push(piece.text.length);
  const parts: Piece[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const part = slicePiece(piece, bounds[i], bounds[i + 1]);
    if (part.text) parts.push(part);
  }
  return parts;
}

export function chunkMarkdown(markdown: string): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  const headings: string[] = [];
  let buffer: Piece[] = [];
  const emit = () => {
    if (!buffer.length) return;
    let text = "";
    const marks: PageMark[] = [];
    let end: Mark | null = buffer[0].start;
    for (const piece of buffer) {
      if (text) text += "\n\n";
      // A paragraph that starts on another page than the last one ended on.
      if (piece.start && end && (piece.start.page !== end.page || piece.start.label !== end.label) && text)
        marks.push({ at: text.length, ...piece.start });
      for (const mark of piece.marks) marks.push({ ...mark, at: text.length + mark.at });
      text += piece.text;
      end = piece.marks.length ? piece.marks[piece.marks.length - 1] : (piece.start ?? end);
    }
    const first = buffer[0].start;
    chunks.push({
      index: chunks.length,
      text,
      headings: [...headings],
      pageFrom: first?.page ?? null,
      pageTo: end?.page ?? first?.page ?? null,
      labelFrom: first?.label ?? null,
      labelTo: end?.label ?? first?.label ?? null,
      marks,
    });
    buffer = [];
  };
  let size = 0;
  for (const paragraph of paragraphs(markdown)) {
    if (paragraph.heading) {
      emit();
      size = 0;
      headings.splice(paragraph.heading - 1);
      headings[paragraph.heading - 1] = paragraph.text.replace(/^#{1,6} /, "");
      // A heading level skipped leaves no hole.
      for (let i = 0; i < headings.length; i++) headings[i] ??= "";
      continue;
    }
    for (const piece of splitLong(paragraph)) {
      if (size && size + piece.text.length > CHUNK_TARGET_CHARS) {
        emit();
        size = 0;
      }
      buffer.push(piece);
      size += piece.text.length;
    }
  }
  emit();
  return chunks;
}

type Cited = Pick<DocumentChunk, "pageFrom" | "pageTo" | "labelFrom" | "labelTo">;

/** How a passage is cited: «p. 23», «pp. 23–24», or the file page when the book shows none. */
export function chunkPages(chunk: Cited): string | null {
  if (chunk.labelFrom)
    return chunk.labelTo && chunk.labelTo !== chunk.labelFrom ? `pp. ${chunk.labelFrom}–${chunk.labelTo}` : `p. ${chunk.labelFrom}`;
  if (chunk.pageFrom === null) return null;
  return chunk.pageTo !== null && chunk.pageTo !== chunk.pageFrom
    ? `PDF ${chunk.pageFrom}–${chunk.pageTo}`
    : `PDF ${chunk.pageFrom}`;
}

/**
 * The pages of a stretch of a passage (a quotation in it): from the page its
 * first letter is on to the page of its last.
 */
export function pagesOfSpan(chunk: Cited & { marks: PageMark[] }, from: number, to: number): Cited {
  let start: Mark = { page: chunk.pageFrom ?? 0, label: chunk.labelFrom },
    end = start;
  for (const mark of chunk.marks) {
    if (mark.at <= from) start = mark;
    if (mark.at < to) end = mark;
  }
  if (end === start || end.page < start.page) end = start;
  return { pageFrom: chunk.pageFrom === null ? null : start.page, pageTo: chunk.pageFrom === null ? null : end.page, labelFrom: start.label, labelTo: end.label };
}
