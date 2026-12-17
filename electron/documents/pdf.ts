// A PDF, page by page, through the native reader (native/macos/imago-docs.swift):
// born-digital pages give their own text, scanned pages are recognised with
// the system's OCR. Each page is kept as soon as it is read, so a paused or
// interrupted conversion goes on from the next page.
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Repository } from "../db/repository";
import type { LayoutLine, LayoutPage } from "../../shared/documentMarkdown";
import { pagesToMarkdown } from "../../shared/documentMarkdown";
import type { ConvertProgress, ConvertedDocument } from "./convert";

/** The native reader shipped with the app, when this system has one. */
export function pdfReaderPath(): string | null {
  if (process.platform !== "darwin") return null;
  // Scripts outside the app (benchmarks) point at a reader they built.
  if (process.env.IMAGO_DOCS_READER) return process.env.IMAGO_DOCS_READER;
  const file = path.join(__dirname, "bin", "imago-docs").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
  return fs.existsSync(file) ? file : null;
}

type Part = { kind: LayoutPage["kind"]; source: LayoutPage["source"]; lines: LayoutLine[] };

/** One running reader process, asked one question at a time. */
class Reader {
  private child: ChildProcessWithoutNullStreams;
  private answers: ((line: string) => void)[] = [];
  private failure: Error | null = null;
  constructor(file: string) {
    this.child = spawn(file, [], { stdio: ["pipe", "pipe", "pipe"] });
    createInterface({ input: this.child.stdout }).on("line", (line) => this.answers.shift()?.(line));
    const fail = (error: Error) => {
      this.failure = error;
      for (const answer of this.answers.splice(0)) answer("");
    };
    this.child.on("error", fail);
    this.child.on("exit", (code) => fail(new Error(`El lector de PDF se detuvo (${code ?? "signal"}).`)));
    this.child.stderr.resume();
  }
  ask<T>(request: object, signal: AbortSignal): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        this.close();
        reject(new Error("Conversión pausada."));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.answers.push((line) => {
        signal.removeEventListener("abort", abort);
        if (!line) return reject(this.failure ?? new Error("El lector de PDF no respondió."));
        let answer: { ok: boolean; error?: string } & T;
        try {
          answer = JSON.parse(line);
        } catch {
          return reject(new Error("Respuesta no válida del lector de PDF."));
        }
        if (!answer.ok) return reject(new Error(answer.error ?? "No se pudo leer el PDF."));
        resolve(answer);
      });
      this.child.stdin.write(JSON.stringify(request) + "\n");
    });
  }
  close() {
    if (!this.child.killed) this.child.kill();
  }
}

const STORED_LINE = (line: LayoutLine) => ({
  text: line.text,
  x: Math.round(line.x * 10000) / 10000,
  y: Math.round(line.y * 10000) / 10000,
  w: Math.round(line.w * 10000) / 10000,
  h: Math.round(line.h * 10000) / 10000,
  ...(line.conf !== undefined && line.conf !== null ? { conf: Math.round(line.conf * 1000) / 1000 } : {}),
});

export async function convertPdf(
  repo: Repository,
  source: { content_hash: string; original_path: string },
  signal: AbortSignal,
  progress: ConvertProgress,
): Promise<ConvertedDocument> {
  const file = pdfReaderPath();
  if (!file) throw new Error("La conversión de PDF todavía solo está disponible en macOS.");
  const reader = new Reader(file);
  try {
    const { pages } = await reader.ask<{ pages: number }>({ op: "open", path: source.original_path }, signal);
    if (!pages) throw new Error("El PDF no tiene páginas.");
    const stored = new Map(
      (repo.db
        .prepare("SELECT page,lines_json FROM document_pages WHERE content_hash=?")
        .all(source.content_hash) as { page: number; lines_json: string }[]).map((r) => [r.page, r.lines_json]),
    );
    const save = repo.db.prepare(
      "INSERT OR REPLACE INTO document_pages(content_hash,page,kind,source,lines_json) VALUES(?,?,?,?,?)",
    );
    let unread = 0;
    const unreadOf = (parts: Part[]) => (parts.some((p) => p.source === "none") ? 1 : 0);
    for (const json of stored.values()) unread += unreadOf(JSON.parse(json));
    progress(stored.size, pages, unread);
    for (let page = 1; page <= pages; page++) {
      if (stored.has(page)) continue;
      signal.throwIfAborted();
      const { parts } = await reader.ask<{ parts: Part[] }>({ op: "page", index: page - 1, ocr: true }, signal);
      const clean = parts.map((part) => ({ ...part, lines: part.lines.map(STORED_LINE) }));
      save.run(source.content_hash, page, clean.map((p) => p.kind).join(","), clean.map((p) => p.source).join(","), JSON.stringify(clean));
      stored.set(page, "");
      unread += unreadOf(clean);
      progress(stored.size, pages, unread);
    }
    await reader.ask({ op: "close" }, signal).catch(() => {});
    return { markdown: assemble(repo, source.content_hash), pages, unreadPages: unread, engine: ENGINE };
  } finally {
    reader.close();
  }
}

/** The engine, as the record of the method names it. */
const ENGINE = "PDFKit text layer + Apple Vision OCR (accurate) · imago-docs 1";

/** Markdown of the pages kept for a file. */
export function assemble(repo: Repository, hash: string): string {
  const pages: LayoutPage[] = [];
  for (const row of repo.db
    .prepare("SELECT page,lines_json FROM document_pages WHERE content_hash=? ORDER BY page")
    .iterate(hash) as Iterable<{ page: number; lines_json: string }>) {
    const parts = JSON.parse(row.lines_json) as Part[];
    parts.forEach((part, i) => pages.push({ page: row.page, part: parts.length > 1 ? i : undefined, ...part }));
  }
  return pagesToMarkdown(pages);
}
