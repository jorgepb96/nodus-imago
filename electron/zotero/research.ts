// The research agent's tools over the user's Zotero library: find works by
// their words or full text, go through collections, read a work's record,
// notes and annotations, read its pages and find words inside it. Works become
// Z references and pages B references, which the answer cites like any source.
import type { SourceRegistry, ToolCall, ToolTrace } from "../../shared/research";
import {
  PERSONAL,
  authorsOf,
  notePlain,
  printedPage,
  shortCitation,
  yearOf,
  zoteroChildren,
  zoteroCollections,
  zoteroItem,
  zoteroItemCount,
  zoteroLibraries,
  zoteroPages,
  zoteroSearch,
  type ZoteroCollection,
  type ZoteroLibrary,
  type ZoteroRaw,
} from "./client";

export type ZoteroOutcome = { full: string; digest: string; trace: ToolTrace };
/** Lower case without accents, one character for one, so a match falls at the same place in the original. */
const normalizeForSearch = (text: string) =>
  text
    .split("")
    .map((c) => (c.normalize("NFD")[0] ?? c).toLowerCase()[0] ?? c)
    .join("");
const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);
const PAGE_LIMIT = 9000;

/** What the model is told when the chat starts: the shape of the user's bibliography. */
export async function zoteroInventory(signal?: AbortSignal): Promise<string | null> {
  try {
    const libraries = await zoteroLibraries(signal);
    const lines: string[] = [];
    for (const library of libraries.slice(0, 6)) {
      const [count, collections] = await Promise.all([zoteroItemCount(library, signal), zoteroCollections(library, signal)]);
      lines.push(`${library.prefix === PERSONAL.prefix ? "My Library" : `Group «${library.name}»`}: ${count} works, ${collections.length} collections.`);
      const byParent = new Map<string | null, ZoteroCollection[]>();
      for (const c of collections) byParent.set(c.parent, [...(byParent.get(c.parent) ?? []), c]);
      const tree = (parent: string | null, depth: number): string[] =>
        (byParent.get(parent) ?? [])
          .sort((a, b) => a.name.localeCompare(b.name))
          .flatMap((c) => [`${"  ".repeat(depth + 1)}- ${c.name} (${c.items})`, ...(depth < 1 ? tree(c.key, depth + 1) : [])]);
      lines.push(...tree(null, 0).slice(0, 80));
    }
    return lines.join("\n");
  } catch {
    return null;
  }
}

/** The tools of one answer: collections and pages are looked up once. */
export class ZoteroTools {
  private libraries: Promise<ZoteroLibrary[]> | null = null;
  private collections = new Map<string, Promise<ZoteroCollection[]>>();
  private pages = new Map<string, Promise<string[] | null>>();
  constructor(private registry: SourceRegistry) {}

  private libs(signal: AbortSignal) {
    return (this.libraries ??= zoteroLibraries(signal));
  }
  private async library(prefix: string, signal: AbortSignal) {
    return (await this.libs(signal)).find((l) => l.prefix === prefix) ?? PERSONAL;
  }
  private allCollections(library: ZoteroLibrary, signal: AbortSignal) {
    let found = this.collections.get(library.prefix);
    if (!found) this.collections.set(library.prefix, (found = zoteroCollections(library, signal)));
    return found;
  }
  /** A collection by its key, its name or a path «Parent / Child». */
  private async collection(name: string, signal: AbortSignal): Promise<ZoteroCollection | null> {
    const wanted = normalizeForSearch(name.split("/").pop()!.trim());
    for (const library of await this.libs(signal)) {
      const all = await this.allCollections(library, signal);
      const exact = all.find((c) => c.key === name.trim()) ?? all.find((c) => normalizeForSearch(c.name) === wanted);
      if (exact) return exact;
    }
    for (const library of await this.libs(signal)) {
      const near = (await this.allCollections(library, signal)).find((c) => normalizeForSearch(c.name).includes(wanted));
      if (near) return near;
    }
    return null;
  }
  private pagesOf(library: ZoteroLibrary, attachmentKey: string, signal: AbortSignal) {
    const id = `${library.prefix}/${attachmentKey}`;
    let found = this.pages.get(id);
    if (!found) this.pages.set(id, (found = zoteroPages(library, attachmentKey, signal)));
    return found;
  }
  /** The work behind a Z or B reference, or a raw Zotero key. */
  private async target(ref: unknown, signal: AbortSignal): Promise<{ library: ZoteroLibrary; key: string } | null> {
    if (typeof ref !== "string") return null;
    const bare = ref.trim().replace(/^\[\[|\]\]$/g, "").toUpperCase();
    const source = this.registry.get(bare);
    if (source?.kind === "work" || source?.kind === "bib") return { library: await this.library(source.library, signal), key: source.key };
    if (/^[A-Z0-9]{8}$/.test(bare)) return { library: PERSONAL, key: bare };
    return null;
  }
  /** The PDF of a work with text, if any. */
  private async pdf(library: ZoteroLibrary, key: string, signal: AbortSignal): Promise<{ item: ZoteroRaw; attachment: ZoteroRaw | null; pages: string[] | null }> {
    const item = await zoteroItem(library, key, signal);
    // A reference to an attachment itself is read as its work.
    if (item.data.itemType === "attachment") {
      const parent = item.data.parentItem ? await zoteroItem(library, item.data.parentItem, signal) : item;
      return { item: parent, attachment: item, pages: await this.pagesOf(library, item.key, signal) };
    }
    const children = await zoteroChildren(library, key, signal);
    const files = children.filter((c) => c.data.itemType === "attachment" && /pdf|epub|html/.test(c.data.contentType ?? ""));
    for (const file of files) {
      const pages = await this.pagesOf(library, file.key, signal);
      if (pages) return { item, attachment: file, pages };
    }
    return { item, attachment: files[0] ?? null, pages: null };
  }
  private workRef(library: ZoteroLibrary, raw: ZoteroRaw) {
    return this.registry.work(library.prefix, raw.key, raw.data.title ?? "", shortCitation(raw));
  }
  private line(library: ZoteroLibrary, raw: ZoteroRaw): string {
    const d = raw.data;
    if (d.itemType === "note" && !d.title) d.title = `Note: ${clip(notePlain(d.note ?? "").split("\n")[0] ?? "", 90)}`;
    const alias = this.workRef(library, raw);
    const container = d.publicationTitle || d.bookTitle || d.publisher || "";
    return `[${alias}] ${authorsOf(d) || "(no author)"} (${yearOf(d, raw.meta) || "n.d."}). ${clip(d.title ?? "(untitled)", 200)}${container ? `. ${clip(container, 120)}` : ""} — ${d.itemType === "attachment" ? "a PDF on its own" : d.itemType === "note" ? "a note of the user" : `${d.itemType}${raw.meta?.numChildren ? "" : ", no attachments"}`}${library.prefix === PERSONAL.prefix ? "" : ` · ${library.name}`}`;
  }
  /** A page of a work as the model reads it, citable as a B reference. */
  private pageRef(library: ZoteroLibrary, item: ZoteroRaw, attachment: ZoteroRaw, pages: string[], index: number): string {
    const printed = printedPage(item.data.pages, index + 1, pages.length);
    return this.registry.bib(
      {
        library: library.prefix,
        key: item.key,
        attachmentKey: attachment.key,
        title: item.data.title ?? "",
        citation: shortCitation(item),
        page: index + 1,
        pages: printed ? `p. ${printed}` : `PDF ${index + 1}`,
      },
      pages[index],
    );
  }

  async run(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const fail = (error: string, label = ""): ZoteroOutcome => ({ full: `${call.tool}: ${error}`, digest: `${call.tool}: ${error}`, trace: { tool: call.tool, label, error } });
    try {
      switch (call.tool) {
        case "zotero_collections":
          return await this.listCollections(call, signal);
        case "zotero_search":
          return await this.search(call, signal);
        case "zotero_item":
          return await this.items(call, signal);
        case "zotero_read":
          return await this.read(call, signal);
        case "zotero_find":
          return await this.find(call, signal);
        default:
          return fail("unknown Zotero tool.");
      }
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return fail(/fetch failed|ECONNREFUSED|timeout/i.test(message) ? "Zotero is not answering: it may have been closed." : message);
    }
  }

  private async listCollections(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const parent = typeof call.parent === "string" && call.parent.trim() ? await this.collection(call.parent, signal) : null;
    if (call.parent && !parent) return { full: `zotero_collections: no collection «${call.parent}».`, digest: "", trace: { tool: "zotero_collections", label: String(call.parent), error: "not found" } };
    const lines: string[] = [];
    for (const library of parent ? [parent.library] : await this.libs(signal)) {
      const all = await this.allCollections(library, signal);
      const children = all.filter((c) => c.parent === (parent?.key ?? null)).sort((a, b) => a.name.localeCompare(b.name));
      for (const c of children) lines.push(`- ${c.name} [${c.key}]: ${c.items} works${c.subcollections ? `, ${c.subcollections} subcollections` : ""}`);
    }
    const header = `zotero_collections${parent ? ` in «${parent.name}»` : ""}: ${lines.length} collection(s). Use the name or the [key] in "collection".`;
    return { full: [header, ...lines].join("\n"), digest: [header, ...lines.slice(0, 40)].join("\n"), trace: { tool: "zotero_collections", label: parent?.name ?? "", count: lines.length } };
  }

  private async search(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const query = typeof call.query === "string" ? call.query.trim() : "";
    const collectionName = typeof call.collection === "string" ? call.collection : "";
    const collection = collectionName ? await this.collection(collectionName, signal) : null;
    if (collectionName && !collection) return { full: `zotero_search: no collection «${collectionName}».`, digest: "", trace: { tool: "zotero_search", label: query, error: `no collection «${collectionName}»` } };
    if (!query && !collection && !call.tag) return { full: "zotero_search needs a query, a collection or a tag.", digest: "", trace: { tool: "zotero_search", label: "", error: "nothing to search" } };
    const limit = Math.max(1, Math.min(Number(call.limit) || 15, 50));
    const start = Math.max(0, Number(call.offset) || 0);
    const libraries = collection ? [collection.library] : await this.libs(signal);
    const found: { line: string; published: boolean }[] = [];
    let total = 0;
    for (const library of libraries) {
      const page = await zoteroSearch(
        library,
        {
          query: query || undefined,
          mode: call.mode === "metadata" ? "metadata" : "everything",
          collection: collection?.key,
          tag: typeof call.tag === "string" ? call.tag : undefined,
          itemType: typeof call.type === "string" ? call.type : undefined,
          sort: call.sort === "date" || call.sort === "title" ? call.sort : undefined,
          limit,
          start,
        },
        signal,
      );
      total += page.total;
      // A match in a PDF or a note stands for its work, once.
      const seen = new Set<string>();
      for (const raw of page.items) {
        let work = raw;
        if ((raw.data.itemType === "attachment" || raw.data.itemType === "note") && raw.data.parentItem)
          work = await zoteroItem(library, raw.data.parentItem, signal).catch(() => raw);
        // A PDF or a note on its own in the library is a work of the user's too.
        if (seen.has(work.key)) continue;
        seen.add(work.key);
        found.push({ line: this.line(library, work), published: !!work.data.creators?.length && !["attachment", "note"].includes(work.data.itemType) });
      }
    }
    // Published works first; the user's own notes and loose PDFs after.
    const lines = [...found.filter((f) => f.published), ...found.filter((f) => !f.published)].map((f) => f.line);
    const where = collection ? ` in «${collection.name}»` : "";
    const header = `zotero_search «${query || call.tag || ""}»${where} (${call.mode === "metadata" ? "titles, authors, years" : "also full texts and notes"}): ${total} work(s); showing ${start + 1}–${start + lines.length}${total > start + lines.length ? " (use offset for more)" : ""}.`;
    const refs = lines.map((l) => l.slice(1, l.indexOf("]")));
    return { full: [header, ...lines].join("\n"), digest: [header, ...lines].join("\n"), trace: { tool: "zotero_search", label: query || collection?.name || String(call.tag ?? ""), count: total, refs } };
  }

  private async items(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const refs = (Array.isArray(call.ids) ? call.ids : [call.ids ?? call.item]).slice(0, 8);
    const blocks: string[] = [],
      heads: string[] = [],
      names: string[] = [];
    for (const ref of refs) {
      const target = await this.target(ref, signal);
      if (!target) continue;
      const item = await zoteroItem(target.library, target.key, signal);
      const d = item.data;
      const children = await zoteroChildren(target.library, item.key, signal);
      const head = this.line(target.library, item);
      heads.push(head);
      names.push(shortCitation(item));
      const lines = [head];
      const creators = (d.creators ?? []).map((c) => `${c.lastName ?? c.name ?? ""}${c.firstName ? `, ${c.firstName}` : ""} (${c.creatorType ?? "author"})`);
      if (creators.length) lines.push(`  creators: ${creators.join("; ")}`);
      for (const field of ["date", "publicationTitle", "bookTitle", "publisher", "place", "pages", "DOI", "url", "extra"] as const)
        if (typeof d[field] === "string" && d[field]) lines.push(`  ${field}: ${clip(String(d[field]), 300)}`);
      if (d.abstractNote) lines.push(`  abstract: ${clip(d.abstractNote, 2500)}`);
      if (d.tags?.length) lines.push(`  tags: ${d.tags.map((t) => t.tag).slice(0, 40).join(", ")}`);
      if (d.collections?.length) {
        const all = await this.allCollections(target.library, signal);
        lines.push(`  collections: ${d.collections.map((key) => all.find((c) => c.key === key)?.name ?? key).join(", ")}`);
      }
      if (d.itemType === "note") lines.push(`  text: ${clip(notePlain(d.note ?? ""), 6000)}`);
      for (const note of children.filter((c) => c.data.itemType === "note").slice(0, 6)) lines.push(`  note: ${clip(notePlain(note.data.note ?? ""), 2500)}`);
      // A PDF on its own is its own attachment.
      const files = d.itemType === "attachment" ? [item] : children.filter((c) => c.data.itemType === "attachment");
      for (const file of files) {
        const pages = /pdf|epub|html/.test(file.data.contentType ?? "") ? await this.pagesOf(target.library, file.key, signal) : null;
        lines.push(`  attachment: ${file.data.contentType ?? file.data.linkMode}${pages ? `, ${pages.length} page(s) of text: read it with zotero_read or search in it with zotero_find` : ", no text indexed by Zotero"}`);
        // The user's own highlights and comments in the PDF.
        const marks = (await zoteroChildren(target.library, file.key, signal).catch(() => [])).filter((c) => c.data.itemType === "annotation");
        for (const mark of marks.slice(0, 60))
          lines.push(`    annotation${mark.data.annotationPageLabel ? ` p. ${mark.data.annotationPageLabel}` : ""}: ${mark.data.annotationText ? `«${clip(mark.data.annotationText, 600)}»` : ""}${mark.data.annotationComment ? ` — comment: ${clip(mark.data.annotationComment, 400)}` : ""}`);
      }
      blocks.push(lines.join("\n"));
    }
    if (!blocks.length) return { full: "zotero_item: none of those works exists (use Z references from zotero_search).", digest: "", trace: { tool: "zotero_item", label: "", error: "not found" } };
    return { full: blocks.join("\n\n"), digest: heads.join("\n"), trace: { tool: "zotero_item", label: names.slice(0, 3).join(" · "), count: blocks.length } };
  }

  private async read(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const target = await this.target(call.item ?? call.id ?? call.work, signal);
    if (!target) return { full: "zotero_read needs a work (Z…) or a page (B…).", digest: "", trace: { tool: "zotero_read", label: "", error: "no work" } };
    const { item, attachment, pages } = await this.pdf(target.library, target.key, signal);
    if (!attachment || !pages)
      return { full: `zotero_read: «${item.data.title}» has no text in Zotero (no PDF, or Zotero has not indexed it).`, digest: "", trace: { tool: "zotero_read", label: shortCitation(item), error: "no text" } };
    // A B reference reads its own page with the ones around it.
    const from = call.page !== undefined ? Number(call.page) : (this.registry.get(String(call.item ?? "").replace(/^\[\[|\]\]$/g, "").toUpperCase()) as { page?: number } | undefined)?.page ?? 1;
    const count = Math.max(1, Math.min(Number(call.pages) || 2, 4));
    const first = Math.max(1, Math.min(from, pages.length));
    const blocks: string[] = [],
      refs: string[] = [];
    for (let index = first - 1; index < Math.min(pages.length, first - 1 + count); index++) {
      const alias = this.pageRef(target.library, item, attachment, pages, index);
      const source = this.registry.get(alias) as { pages: string };
      refs.push(alias);
      blocks.push(`[${alias}] ${shortCitation(item)}, ${source.pages}:\n${clip(pages[index], PAGE_LIMIT)}`);
    }
    const header = `zotero_read «${item.data.title}» (${shortCitation(item)}): PDF pages ${first}–${first + blocks.length - 1} of ${pages.length}.`;
    return {
      full: [header, ...blocks].join("\n\n"),
      digest: `${header} Pages: ${refs.join(", ")}.`,
      trace: { tool: "zotero_read", label: `${shortCitation(item)} · ${(this.registry.get(refs[0]) as { pages: string }).pages}`, count: blocks.length, refs },
    };
  }

  private async find(call: ToolCall, signal: AbortSignal): Promise<ZoteroOutcome> {
    const query = typeof call.query === "string" ? call.query.trim() : "";
    if (!query) return { full: "zotero_find needs a query.", digest: "", trace: { tool: "zotero_find", label: "", error: "no query" } };
    const wanted = (Array.isArray(call.items) ? call.items : [call.item ?? call.items]).slice(0, 12);
    const phrase = call.match === "phrase";
    const words = normalizeForSearch(query).split(/\s+/).filter((w) => w.length > 1);
    const needle = normalizeForSearch(query);
    const blocks: string[] = [],
      refs: string[] = [];
    let hits = 0;
    for (const ref of wanted) {
      const target = await this.target(ref, signal);
      if (!target) continue;
      const { item, attachment, pages } = await this.pdf(target.library, target.key, signal);
      if (!attachment || !pages) {
        blocks.push(`${shortCitation(item)}: no text in Zotero.`);
        continue;
      }
      let shown = 0;
      for (let index = 0; index < pages.length && shown < 6; index++) {
        const text = normalizeForSearch(pages[index]);
        const at = phrase ? text.indexOf(needle) : words.every((w) => text.includes(w)) ? text.indexOf(words[0]) : -1;
        if (at < 0) continue;
        hits++;
        shown++;
        const alias = this.pageRef(target.library, item, attachment, pages, index);
        refs.push(alias);
        // Normalisation keeps lengths close enough to cut the original around the match.
        const window = pages[index].slice(Math.max(0, at - 700), at + 900);
        blocks.push(`[${alias}] ${shortCitation(item)}, ${(this.registry.get(alias) as { pages: string }).pages}:\n…${window}…`);
      }
      if (!shown) blocks.push(`${shortCitation(item)}: «${query}» not found in its ${pages.length} pages.`);
    }
    const header = `zotero_find «${query}» (${phrase ? "exact phrase" : "all the words on one page"}): ${hits} page(s). Read a whole page with zotero_read.`;
    return { full: [header, ...blocks].join("\n\n"), digest: `${header} ${refs.join(", ")}`, trace: { tool: "zotero_find", label: query, count: hits, refs } };
  }
}
