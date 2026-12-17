// Turns a document into Markdown. Each format has its own reader; all of them
// end in the same clean Markdown, with page anchors where the original has
// pages.
import fsp from "node:fs/promises";
import type { Repository } from "../db/repository";
import type { DocumentFormat } from "../../shared/documents";
import { cleanPlainText } from "../../shared/documentMarkdown";
import { htmlToMarkdown } from "../../shared/htmlMarkdown";
import { convertPdf } from "./pdf";
import { docxToMarkdown, epubToMarkdown } from "./packages";

/** Pages read so far, of how many, and how many held text this computer could not read. */
export type ConvertProgress = (done: number, total: number, unread: number) => void;

export type ConvertedDocument = {
  markdown: string;
  pages: number;
  unreadPages: number;
  /** What produced the text, for the record of the method. */
  engine: string;
};

type Source = { content_hash: string; original_path: string; format: DocumentFormat; file_name: string };

/** Plain text and Markdown files larger than this are refused (a book is a few MB). */
const MAX_TEXT_BYTES = 64 * 1024 * 1024;

export async function convertDocument(
  repo: Repository,
  source: Source,
  signal: AbortSignal,
  progress: ConvertProgress,
): Promise<ConvertedDocument> {
  signal.throwIfAborted();
  switch (source.format) {
    case "txt":
    case "md": {
      const text = await readText(source.original_path);
      progress(1, 1, 0);
      return {
        markdown: source.format === "md" ? text.replace(/\r\n?/g, "\n").trim() + "\n" : cleanPlainText(text),
        pages: 1,
        unreadPages: 0,
        engine: source.format === "md" ? "markdown" : "text",
      };
    }
    case "html": {
      const markdown = htmlToMarkdown(await readText(source.original_path));
      progress(1, 1, 0);
      return { markdown, pages: 1, unreadPages: 0, engine: "html" };
    }
    case "epub": {
      const { markdown, sections } = epubToMarkdown(source.original_path);
      progress(sections, sections, 0);
      return { markdown, pages: sections, unreadPages: 0, engine: "epub" };
    }
    case "docx": {
      const markdown = docxToMarkdown(source.original_path);
      progress(1, 1, 0);
      return { markdown, pages: 1, unreadPages: 0, engine: "docx" };
    }
    case "pdf":
      return convertPdf(repo, source, signal, progress);
    default:
      throw new Error("Este formato todavía no se puede convertir.");
  }
}

async function readText(file: string) {
  const stat = await fsp.stat(file);
  if (stat.size > MAX_TEXT_BYTES) throw new Error("El archivo de texto es demasiado grande.");
  const bytes = await fsp.readFile(file);
  // UTF-8 when it decodes cleanly; otherwise the Latin-1 of older files.
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return utf8.includes("�") ? new TextDecoder("latin1").decode(bytes) : utf8;
}
