// Documents attached to a record (PDF, EPUB, Word, web pages, plain text and
// Markdown) and the Markdown Imago makes of them. A file is converted once,
// by its content: the same book attached to two records shares its text.

/** Extensions a «Documentos» property accepts, by format. */
export const DOCUMENT_FORMATS = {
  pdf: ["pdf"],
  epub: ["epub"],
  docx: ["docx"],
  html: ["html", "htm", "xhtml"],
  txt: ["txt"],
  md: ["md", "markdown"],
} as const;
export type DocumentFormat = keyof typeof DOCUMENT_FORMATS;
export const DOCUMENT_EXTENSIONS: string[] = Object.values(DOCUMENT_FORMATS).flat();

export function documentFormat(fileName: string): DocumentFormat | null {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  for (const [format, extensions] of Object.entries(DOCUMENT_FORMATS))
    if ((extensions as readonly string[]).includes(extension)) return format as DocumentFormat;
  return null;
}

/**
 * Where the conversion of a file stands: waiting in the queue, being read,
 * ready, failed (with the reason), or a PDF that holds scanned pages this
 * computer cannot read (no OCR engine on this system yet).
 */
export type DocumentTextState = "pending" | "running" | "done" | "failed";

/** A document as a record lists it. */
export type RecordDocument = {
  id: string;
  rowId: string;
  columnId: string;
  fileName: string;
  format: DocumentFormat;
  bytes: number;
  contentHash: string;
  position: number;
  state: DocumentTextState;
  /** Pages of the original (PDF) or sections (other formats), once known. */
  pages: number | null;
  /** Pages already read, while it converts. */
  donePages: number;
  /** Pages that hold scanned text this computer could not read. */
  unreadPages: number;
  error: string | null;
};

/** A document as a model connected through MCP lists it. */
export type McpDocument = {
  documentId: string;
  fileName: string;
  format: DocumentFormat;
  bytes: number;
  recordId: string;
  recordTitle: string;
  databaseId: string;
  database: string;
  propertyId: string;
  state: DocumentTextState;
  pages: number | null;
  donePages: number;
  unreadPages: number;
  error: string | null;
};

/** The Markdown of a document, for the reader. */
export type DocumentText = {
  id: string;
  fileName: string;
  format: DocumentFormat;
  state: DocumentTextState;
  pages: number | null;
  markdown: string;
  /** Model and settings that produced it, for the record of the method. */
  engine: string | null;
};

/**
 * A page anchor in the Markdown: the printed page number when the book shows
 * one, and the page of the file. Written as an HTML comment so it stays out of
 * sight in any Markdown reader while search and citations can find the page.
 */
export function pageAnchor(page: number, label: string | null): string {
  return `<!-- page ${page}${label ? ` | p. ${label}` : ""} -->`;
}
export const PAGE_ANCHOR = /<!-- page (\d+)(?: \| p\. ([^ ]+?))? -->/g;

/** A search over the passages of converted documents. */
export type PassageSearchInput = {
  query: string;
  /** literal: the words themselves (FTS5); semantic: by meaning; hybrid (default): both, fused by rank. */
  mode?: "literal" | "semantic" | "hybrid";
  /** words: every word; phrase: the exact phrase; any: any significant word, ranked. */
  match?: "words" | "phrase" | "any";
  databaseIds?: string[];
  /** Only the documents of these records (the books of a selection). */
  rowIds?: string[];
  documentIds?: string[];
  limit?: number;
  offset?: number;
  /** At most this many passages of one document, so one book does not fill the page. */
  perDocument?: number;
};

export type Passage = {
  chunkId: number;
  /** The attached document (its id in the record's «Documentos»). */
  documentId: string;
  rowId: string;
  databaseId: string;
  databaseName: string;
  recordTitle: string;
  fileName: string;
  /** Order of the passage in the document, from 0. */
  index: number;
  text: string;
  headings: string[];
  pageFrom: number | null;
  pageTo: number | null;
  labelFrom: string | null;
  labelTo: string | null;
  /** How the passage is cited: «p. 23», «pp. 23–24» or «PDF 41». */
  pages: string | null;
  /** Where its text moves to another page, to cite one sentence by its own page. */
  marks: import("./documentChunks").PageMark[];
  /** Cosine similarity, when the passage was found by meaning. */
  score?: number;
  /** Whether the words of the query appear in it. */
  literal: boolean;
};

export type PassagePage = {
  passages: Passage[];
  total: number;
  /** Passages in scope, and how many of them have a vector for the current model. */
  chunks: number;
  indexed: number;
};

/** Consecutive passages of a document, to read on from a search result. */
export type DocumentReading = {
  documentId: string;
  rowId: string;
  fileName: string;
  /** Passages in the whole document. */
  passages: number;
  parts: {
    index: number;
    headings: string[];
    pages: string | null;
    pageFrom: number | null;
    pageTo: number | null;
    labelFrom: string | null;
    labelTo: string | null;
    marks: import("./documentChunks").PageMark[];
    text: string;
  }[];
};
