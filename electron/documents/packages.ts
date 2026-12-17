// Documents that are ZIP packages: EPUB books (their chapters are XHTML, read
// in the order of the spine) and Word files (paragraphs, headings by style,
// lists, emphasis, footnotes at the end).
import path from "node:path";
import AdmZip from "adm-zip";
import { htmlToMarkdown, decodeEntities } from "../../shared/htmlMarkdown";
import { escapeBlockStart, escapeInline, normalizeText } from "../../shared/documentMarkdown";

/** A package larger than this when unpacked is refused (protects memory). */
const MAX_UNPACKED = 512 * 1024 * 1024;

function open(file: string) {
  const zip = new AdmZip(file);
  const total = zip.getEntries().reduce((sum, entry) => sum + entry.header.size, 0);
  if (total > MAX_UNPACKED) throw new Error("El documento es demasiado grande una vez descomprimido.");
  const read = (name: string) => {
    const entry = zip.getEntry(name);
    return entry ? entry.getData().toString("utf8") : null;
  };
  return { zip, read };
}

const attribute = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(2).find((v) => v !== undefined) ?? null;

/** An EPUB: its chapters in reading order, as one Markdown text. */
export function epubToMarkdown(file: string): { markdown: string; sections: number } {
  const { read } = open(file);
  const container = read("META-INF/container.xml");
  const rootfile = container && /<rootfile\b[^>]*>/i.exec(container)?.[0];
  const opfPath = rootfile ? attribute(rootfile, "full-path") : null;
  const opf = opfPath ? read(opfPath) : null;
  if (!opfPath || !opf) throw new Error("El EPUB no tiene un índice de contenido legible.");
  const base = path.posix.dirname(opfPath);
  const manifest = new Map<string, { href: string; type: string }>();
  for (const [tag] of opf.matchAll(/<item\b[^>]*>/gi)) {
    const id = attribute(tag, "id"),
      href = attribute(tag, "href");
    if (id && href) manifest.set(id, { href, type: attribute(tag, "media-type") ?? "" });
  }
  const chapters: string[] = [];
  for (const [tag] of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    const item = manifest.get(attribute(tag, "idref") ?? "");
    if (!item || !/html/i.test(item.type)) continue;
    const name = path.posix.normalize(path.posix.join(base === "." ? "" : base, decodeURIComponent(item.href.split("#")[0])));
    const html = read(name);
    if (!html) continue;
    const markdown = htmlToMarkdown(html).trim();
    if (markdown) chapters.push(markdown);
  }
  if (!chapters.length) throw new Error("El EPUB no contiene texto.");
  return { markdown: chapters.join("\n\n") + "\n", sections: chapters.length };
}

/** The level of a heading style («Heading 1», «Título 2», «Title»), or 0. */
function headingLevel(styleName: string): number {
  const name = styleName.toLowerCase();
  if (name === "title" || name === "título" || name === "titre") return 1;
  const match = /(?:heading|t[íi]tulo|titre|überschrift|titolo)\s*(\d)/.exec(name);
  return match ? Math.min(6, Number(match[1])) : 0;
}

/** The text of a run of Word XML, with its emphasis. */
function runsToText(xml: string, footnotes: Map<string, number>): string {
  let out = "";
  for (const [run] of xml.matchAll(/<w:r\b[\s\S]*?<\/w:r>/g)) {
    const props = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "";
    const on = (tag: string) => new RegExp(`<w:${tag}(?:\\s+w:val="(?!0|false)[^"]*")?\\s*/>`).test(props);
    let text = "";
    for (const [piece, , value] of run.matchAll(/<w:(t|delText)\b[^>]*>([\s\S]*?)<\/w:\1>|<w:tab\/>|<w:br\b[^>]*\/>|<w:footnoteReference\b[^>]*\/>/g)) {
      if (piece.startsWith("<w:tab")) text += " ";
      else if (piece.startsWith("<w:br")) text += "\n";
      else if (piece.startsWith("<w:footnoteReference")) {
        const id = attribute(piece, "w:id");
        if (id) text += `[^${footnotes.get(id) ?? id}]`;
      } else if (!piece.startsWith("<w:delText")) text += escapeInline(decodeEntities(value ?? ""));
    }
    if (!text) continue;
    const marker = on("b") ? (on("i") ? "***" : "**") : on("i") ? "*" : "";
    if (marker && text.trim()) {
      const lead = /^\s*/.exec(text)![0],
        trail = /\s*$/.exec(text)![0];
      text = lead + marker + text.trim() + marker + trail;
    }
    out += text;
  }
  // Footnote references were escaped with the text: restore their syntax.
  return out.replace(/\\\[\^(\d+)\\\]/g, "[^$1]");
}

/** A Word document as Markdown. */
export function docxToMarkdown(file: string): string {
  const { read } = open(file);
  const document = read("word/document.xml");
  if (!document) throw new Error("El archivo de Word no tiene documento legible.");
  const styles = new Map<string, string>();
  for (const [style] of (read("word/styles.xml") ?? "").matchAll(/<w:style\b[\s\S]*?<\/w:style>/g)) {
    const id = attribute(style, "w:styleId"),
      name = /<w:name\s+w:val="([^"]*)"/.exec(style)?.[1];
    if (id && name) styles.set(id, name);
  }
  // Footnotes, numbered in the order the text cites them.
  const footnoteText = new Map<string, string>();
  for (const [note] of (read("word/footnotes.xml") ?? "").matchAll(/<w:footnote\b[\s\S]*?<\/w:footnote>/g)) {
    const id = attribute(note, "w:id");
    if (!id || Number(id) <= 0) continue;
    footnoteText.set(id, note);
  }
  const footnotes = new Map<string, number>();
  for (const [ref] of document.matchAll(/<w:footnoteReference\b[^>]*\/>/g)) {
    const id = attribute(ref, "w:id");
    if (id && !footnotes.has(id)) footnotes.set(id, footnotes.size + 1);
  }
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(document)?.[1] ?? document;
  const blocks: string[] = [];
  let previousList = false;
  for (const [paragraph] of body.matchAll(/<w:p\b[\s\S]*?<\/w:p>|<w:p\b[^>]*\/>/g)) {
    const style = /<w:pStyle\s+w:val="([^"]*)"/.exec(paragraph)?.[1] ?? "";
    const level = headingLevel(styles.get(style) ?? style);
    const list = /<w:numPr>/.test(paragraph);
    const text = runsToText(paragraph, footnotes)
      .split("\n")
      .map((line) => normalizeText(line))
      .join("\\\n")
      .trim();
    if (!text) continue;
    const block = level
      ? "#".repeat(level) + " " + text.replace(/\\\n/g, " ")
      : list
        ? "- " + text
        : escapeBlockStart(text);
    blocks.push((blocks.length ? (list && previousList ? "\n" : "\n\n") : "") + block);
    previousList = list;
  }
  if (!blocks.length) throw new Error("El archivo de Word no contiene texto.");
  const notes = [...footnotes].flatMap(([id, n]) => {
    const note = footnoteText.get(id);
    const text = note ? normalizeText(runsToText(note, footnotes).replace(/\n/g, " ")) : "";
    return text ? [`[^${n}]: ${text}`] : [];
  });
  return blocks.join("") + (notes.length ? "\n\n" + notes.join("\n") : "") + "\n";
}
