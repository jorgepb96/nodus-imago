// The Markdown of a document cut into passages for search and for the
// research chat: a few paragraphs each, never across a heading, with the
// headings they sit under and the pages they span, so every passage found can
// be cited by its page.
import { PAGE_ANCHOR } from "./documents";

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
};

/** About 300–450 words: long enough to hold an argument, short enough to embed well. */
export const CHUNK_TARGET_CHARS = 2000;
const CHUNK_MAX_CHARS = 3200;

type Mark = { page: number; label: string | null };

/** Paragraphs with the page each starts on and the page it ends on. */
function paragraphs(markdown: string) {
  const out: { text: string; start: Mark | null; end: Mark | null; heading: number }[] = [];
  let mark: Mark | null = null;
  for (const block of markdown.split(/\n{2,}/)) {
    const anchors = [...block.matchAll(PAGE_ANCHOR)];
    const startsWithAnchor = anchors.length > 0 && block.trimStart().startsWith(anchors[0][0]);
    const start: Mark | null = startsWithAnchor ? { page: Number(anchors[0][1]), label: anchors[0][2] ?? null } : mark;
    // A plate is set aside after the paragraph it interrupted: its page is
    // its own, and the text goes on from the page it was on.
    const plate = block.includes("<!-- plate -->");
    if (plate) {
      const text = block.replace(/<!--[\s\S]*?-->/g, " ").trim();
      if (text) out.push({ text, start, end: start, heading: 0 });
      continue;
    }
    for (const anchor of anchors) mark = { page: Number(anchor[1]), label: anchor[2] ?? null };
    const text = block
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (!text) continue;
    const heading = /^(#{1,6}) /.exec(text)?.[1].length ?? 0;
    out.push({ text, start, end: mark, heading });
  }
  return out;
}

/** Splits a paragraph longer than a passage at sentence ends. */
function splitLong(text: string): string[] {
  if (text.length <= CHUNK_MAX_CHARS) return [text];
  const sentences = text.match(/[^.!?…]+[.!?…]+["»”)\]]*\s*|[^.!?…]+$/g) ?? [text];
  const parts: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > CHUNK_TARGET_CHARS) {
      parts.push(current.trim());
      current = "";
    }
    current += sentence;
    while (current.length > CHUNK_MAX_CHARS) {
      parts.push(current.slice(0, CHUNK_TARGET_CHARS).trim());
      current = current.slice(CHUNK_TARGET_CHARS);
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function chunkMarkdown(markdown: string): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  const headings: string[] = [];
  let buffer: { text: string; start: Mark | null; end: Mark | null }[] = [];
  const emit = () => {
    if (!buffer.length) return;
    const first = buffer[0].start ?? buffer[0].end,
      last = buffer[buffer.length - 1].end ?? first;
    chunks.push({
      index: chunks.length,
      text: buffer.map((b) => b.text).join("\n\n"),
      headings: [...headings],
      pageFrom: first?.page ?? null,
      pageTo: last?.page ?? null,
      labelFrom: first?.label ?? null,
      labelTo: last?.label ?? null,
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
    for (const text of splitLong(paragraph.text)) {
      if (size && size + text.length > CHUNK_TARGET_CHARS) {
        emit();
        size = 0;
      }
      buffer.push({ text, start: paragraph.start, end: paragraph.end });
      size += text.length;
    }
  }
  emit();
  return chunks;
}

/** How a passage is cited: «p. 23», «pp. 23–24», or the file page when the book shows none. */
export function chunkPages(chunk: Pick<DocumentChunk, "pageFrom" | "pageTo" | "labelFrom" | "labelTo">): string | null {
  if (chunk.labelFrom)
    return chunk.labelTo && chunk.labelTo !== chunk.labelFrom ? `pp. ${chunk.labelFrom}–${chunk.labelTo}` : `p. ${chunk.labelFrom}`;
  if (chunk.pageFrom === null) return null;
  return chunk.pageTo !== null && chunk.pageTo !== chunk.pageFrom
    ? `PDF ${chunk.pageFrom}–${chunk.pageTo}`
    : `PDF ${chunk.pageFrom}`;
}
