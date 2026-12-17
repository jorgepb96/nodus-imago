// The research tools of the chat: the model searches the text of attached
// documents, reads around what it found, searches and looks at images and
// reads whole records with their links, as many times as it needs, by
// writing ```tool blocks of JSON. Every passage, image, record and document
// a tool returns gets a short reference (T4, I2, R1, D3) the model uses in
// later calls and in its citations. At the end, citations are checked: a
// reference no tool returned is dropped, and a quotation is looked up in the
// passage it cites, which gives its exact page or marks it as not found.
// Pure, so parsing, formatting and checking are unit-tested.
import { pagesOfSpan, chunkPages, type PageMark } from "./documentChunks";
import type { ChatMode } from "./chat";

// --- Requests to the process that holds the collection -----------------------

export type ResearchRequest =
  | {
      tool: "search_texts";
      args: {
        query: string;
        mode?: "hybrid" | "semantic" | "literal";
        match?: "words" | "phrase" | "any";
        rowIds?: string[];
        databaseIds?: string[];
        limit?: number;
        offset?: number;
        perDocument?: number;
      };
    }
  | { tool: "read"; args: { documentId: string; page?: number; pages?: number; fromIndex?: number; toIndex?: number } }
  | {
      tool: "search_images";
      args: {
        query?: string;
        similarTo?: string;
        databaseIds?: string[];
        mode?: "semantic" | "hybrid" | "literal";
        sources?: "both" | "images" | "text";
        /** Only these records: the agent's own view. */
        rowIds?: string[];
        limit?: number;
        offset?: number;
      };
    }
  | { tool: "records"; args: { ids: string[]; full?: boolean } }
  | { tool: "images"; args: { ids: string[] } };

export type ResearchPassage = {
  chunkId: number;
  documentId: string;
  rowId: string;
  recordTitle: string;
  databaseName: string;
  fileName: string;
  index: number;
  headings: string[];
  pages: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  labelFrom: string | null;
  labelTo: string | null;
  marks: PageMark[];
  text: string;
  literal: boolean;
};
export type ResearchRecord = {
  rowId: string;
  databaseId: string;
  databaseName: string;
  title: string;
  properties: [string, string][];
  images: string[];
  imageCount: number;
  documents: { documentId: string; fileName: string; pages: number | null; state: string }[];
  links: { property: string; rowId: string; title: string; details?: string; caption?: string; note?: string }[];
  linkCount: number;
  score?: number;
};
export type ResearchImage = { assetId: string; rowId: string; title: string; base64: string; mediaType: string };

// --- Sources cited by an answer ----------------------------------------------

export type ChatSource =
  | {
      kind: "text";
      documentId: string;
      rowId: string;
      title: string;
      fileName: string;
      index: number;
      /** «p. 23», «pp. 23–24», «PDF 41». */
      pages: string | null;
      /** File page to open the document at. */
      page: number | null;
      /** The words quoted from it, when the answer quotes it. */
      quote?: string;
      /** Whether the quotation was found in the passage. */
      verified?: boolean;
    }
  | { kind: "image"; assetId: string; rowId: string; title: string }
  | { kind: "record"; rowId: string; title: string; databaseName: string; assetId?: string }
  | { kind: "document"; documentId: string; rowId: string; title: string; fileName: string }
  /** A work of the user's Zotero library. */
  | { kind: "work"; library: string; key: string; title: string; citation: string }
  /** A page of a work in Zotero, as its PDF reads. */
  | {
      kind: "bib";
      library: string;
      key: string;
      attachmentKey: string;
      title: string;
      citation: string;
      /** PDF page, from 1. */
      page: number;
      /** «p. 52» when the printed page is known, else «PDF 3». */
      pages: string;
      quote?: string;
      verified?: boolean;
    }
  /** A work or a page found on the internet (OpenAlex, Crossref, a web page). */
  | {
      kind: "web";
      url: string;
      title: string;
      /** «Author Year» for a work; the site for a page. */
      citation: string;
      /** Where it came from: OpenAlex, Crossref or the site's name. */
      origin: string;
      /** A work's DOI or OpenAlex id, to read its record again. */
      ref?: string;
      quote?: string;
      verified?: boolean;
    };

/**
 * How many rounds and tool calls one answer may use. A quick answer stays short;
 * an extended one has only a guard against a model that loops: as Claude Code
 * does, a long investigation condenses its context and goes on.
 */
export const RESEARCH_LIMITS: Record<ChatMode, { rounds: number; calls: number }> = {
  fast: { rounds: 20, calls: 80 },
  extended: { rounds: 400, calls: 2000 },
};
/** Characters of context a model is given, from the tokens its catalogue publishes. */
export function contextBudget(contextTokens: number | undefined, local: boolean): number {
  const tokens = Math.min(contextTokens ?? (local ? 32_000 : 128_000), 1_000_000);
  // About three characters a token in mixed languages; a quarter is left for the
  // instructions, the thinking and the answer.
  return Math.max(24_000, Math.round(tokens * 3 * 0.75));
}
/** Tool calls one block may hold: independent searches run together. */
export const CALLS_PER_ROUND = 8;
export const LOOK_LIMIT = 6;

type TextKeep = { text: string; headings: string[]; marks: PageMark[]; pageFrom: number | null; pageTo: number | null; labelFrom: string | null; labelTo: string | null };

type Prefix = "T" | "I" | "R" | "D" | "Z" | "B" | "W";

/** The short references of one answer, and what each stands for. */
export class SourceRegistry {
  readonly sources: Record<string, ChatSource> = {};
  private keys = new Map<string, string>();
  private counters: Record<string, number> = { T: 0, I: 0, R: 0, D: 0, Z: 0, B: 0, W: 0 };
  /** Passages' text, kept to check quotations; not saved. */
  readonly texts = new Map<string, TextKeep>();

  private add(prefix: Prefix, key: string, source: ChatSource): string {
    const known = this.keys.get(key);
    if (known) return known;
    const alias = `${prefix}${++this.counters[prefix]}`;
    this.keys.set(key, alias);
    this.sources[alias] = source;
    return alias;
  }
  text(p: ResearchPassage): string {
    const alias = this.add("T", `T:${p.documentId}#${p.index}`, {
      kind: "text",
      documentId: p.documentId,
      rowId: p.rowId,
      title: p.recordTitle || p.fileName,
      fileName: p.fileName,
      index: p.index,
      pages: p.pages,
      page: p.pageFrom,
    });
    this.texts.set(alias, { text: p.text, headings: p.headings, marks: p.marks, pageFrom: p.pageFrom, pageTo: p.pageTo, labelFrom: p.labelFrom, labelTo: p.labelTo });
    return alias;
  }
  image(assetId: string, rowId: string, title: string): string {
    return this.add("I", `I:${assetId}`, { kind: "image", assetId, rowId, title });
  }
  record(rowId: string, title: string, databaseName: string, assetId?: string): string {
    const alias = this.add("R", `R:${rowId}`, { kind: "record", rowId, title, databaseName, assetId });
    const source = this.sources[alias];
    if (source.kind === "record" && !source.assetId && assetId) source.assetId = assetId;
    return alias;
  }
  document(documentId: string, rowId: string, title: string, fileName: string): string {
    return this.add("D", `D:${documentId}`, { kind: "document", documentId, rowId, title, fileName });
  }
  work(library: string, key: string, title: string, citation: string): string {
    return this.add("Z", `Z:${library}/${key}`, { kind: "work", library, key, title, citation });
  }
  /** A page of a Zotero PDF; its text is kept to check quotations. */
  bib(source: Omit<Extract<ChatSource, { kind: "bib" }>, "kind">, text: string): string {
    const alias = this.add("B", `B:${source.library}/${source.attachmentKey}#${source.page}`, { kind: "bib", ...source });
    this.texts.set(alias, { text, headings: [], marks: [], pageFrom: null, pageTo: null, labelFrom: null, labelTo: null });
    return alias;
  }
  /**
   * A work or page of the internet, under its own key (a work's id, a page's
   * address); its text, when given, is kept to check quotations.
   */
  web(key: string, source: Omit<Extract<ChatSource, { kind: "web" }>, "kind">, text?: string): string {
    const alias = this.add("W", `W:${key}`, { kind: "web", ...source });
    if (text) this.keepPage(alias, text);
    return alias;
  }
  /** The id behind a reference of the given kind, or the text itself when it is not one. */
  resolve(ref: unknown, kind: ChatSource["kind"]): string | null {
    if (typeof ref !== "string" || !ref.trim()) return null;
    const source = this.sources[ref.trim().toUpperCase()];
    if (!source) return /^[\w-]{8,}$/.test(ref.trim()) ? ref.trim() : null;
    if (source.kind !== kind) {
      // A record stands for its first image or document when one is asked for.
      if (kind === "work" && source.kind === "bib") return source.key;
      if (source.kind === "work" || source.kind === "bib" || source.kind === "web") return null;
      if (kind === "record") return source.rowId;
      if (kind === "document" && source.kind === "text") return source.documentId;
      return null;
    }
    if (source.kind === "work" || source.kind === "bib") return source.key;
    if (source.kind === "web") return source.url;
    return source.kind === "image" ? source.assetId : source.kind === "text" || source.kind === "document" ? source.documentId : source.rowId;
  }
  get(alias: string): ChatSource | undefined {
    return this.sources[alias.toUpperCase()];
  }
  /**
   * The references of earlier answers in the conversation keep their names, so
   * the model can cite them again and new ones never take an old name.
   */
  seed(earlier: (Record<string, ChatSource> | undefined)[]) {
    for (const sources of earlier)
      for (const [alias, source] of Object.entries(sources ?? {})) {
        const match = /^([TIRDZBW])(\d+)$/.exec(alias);
        if (!match || this.sources[alias]) continue;
        const prefix = match[1] as Prefix;
        // A quotation belonged to its answer; the passage itself is what stays.
        const plain: ChatSource =
          source.kind === "text" || source.kind === "bib" || source.kind === "web" ? { ...source, quote: undefined, verified: undefined } : source;
        this.sources[alias] = plain;
        const key =
          plain.kind === "text"
            ? `T:${plain.documentId}#${plain.index}`
            : plain.kind === "image"
              ? `I:${plain.assetId}`
              : plain.kind === "record"
                ? `R:${plain.rowId}`
                : plain.kind === "work"
                  ? `Z:${plain.library}/${plain.key}`
                  : plain.kind === "bib"
                    ? `B:${plain.library}/${plain.attachmentKey}#${plain.page}`
                    : plain.kind === "web"
                      ? `W:${plain.url}`
                      : `D:${plain.documentId}`;
        this.keys.set(key, alias);
        this.counters[prefix] = Math.max(this.counters[prefix], Number(match[2]));
      }
  }
  /** Passages cited again from an earlier answer: their text, to check the quotation. */
  textsMissing(answer: string): string[] {
    const cited = new Set([...answer.matchAll(CITE_RE)].map((m) => m[1].toUpperCase()));
    return [...cited].filter((alias) => (this.sources[alias]?.kind === "text" || this.sources[alias]?.kind === "bib") && !this.texts.has(alias));
  }
  keepPage(alias: string, text: string) {
    this.texts.set(alias, { text, headings: [], marks: [], pageFrom: null, pageTo: null, labelFrom: null, labelTo: null });
  }
  keepText(alias: string, p: ResearchPassage) {
    this.texts.set(alias, { text: p.text, headings: p.headings, marks: p.marks, pageFrom: p.pageFrom, pageTo: p.pageTo, labelFrom: p.labelFrom, labelTo: p.labelTo });
  }
}

// --- Parsing what the model asks -----------------------------------------------

export type ToolCall = { tool: string; [key: string]: unknown };
export type AgentStep = { kind: "calc"; code: string } | { kind: "tool"; calls: ToolCall[]; error?: string };

const STEP_RE = /```(calc|tool)[^\S\n]*\n([\s\S]*?)```/g;

/** The calculations and tool calls of one round, in order, and where the last ends. */
export function extractSteps(text: string): { steps: AgentStep[]; end: number } | null {
  const steps: AgentStep[] = [];
  let end = 0;
  STEP_RE.lastIndex = 0;
  for (let match: RegExpExecArray | null; (match = STEP_RE.exec(text)); ) {
    end = match.index + match[0].length;
    if (match[1] === "calc") {
      steps.push({ kind: "calc", code: match[2].trim() });
      continue;
    }
    try {
      const parsed = JSON.parse(match[2].trim()) as unknown;
      const calls = (Array.isArray(parsed) ? parsed : [parsed]).filter(
        (c): c is ToolCall => !!c && typeof c === "object" && typeof (c as ToolCall).tool === "string",
      );
      steps.push(calls.length ? { kind: "tool", calls } : { kind: "tool", calls: [], error: "No tool named in the block." });
    } catch (error) {
      steps.push({ kind: "tool", calls: [], error: `The block is not valid JSON: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return steps.length ? { steps, end } : null;
}

const asList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : typeof value === "string" ? [value] : []).filter((v): v is string => typeof v === "string");
const asInt = (value: unknown, min: number, max: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : undefined;
const pick = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? (value as T) : undefined;

/**
 * A call as the model wrote it, as a request: references turned into ids,
 * options checked. Database names are matched by the caller's lookup.
 */
/** A reference without its brackets: «[[V2]]» → «V2». */
export const bareRef = (ref: unknown) => (typeof ref === "string" ? ref.trim().replace(/^\[\[|\]\]$/g, "").toUpperCase() : "");
const VIEW_REF = /^V\d+$/;
/** The views a tool call names, in "in", "ids" or "records". */
export function viewsNamed(call: ToolCall): string[] {
  return [...asList(call.in), ...asList(call.ids), ...asList(call.records)].map(bareRef).filter((ref) => VIEW_REF.test(ref));
}

export function toRequest(
  call: ToolCall,
  registry: SourceRegistry,
  databases: (names: string[]) => string[] | undefined,
  /** The records of the agent's views, already worked out. */
  views: (alias: string) => string[] | undefined = () => undefined,
): ResearchRequest | { error: string } | { look: string[] } | { view: { name: string; code: string } } {
  // Records named one by one (R…) or as a whole view (V…).
  const rowsOf = (list: unknown): { ids: string[]; error?: string } => {
    const ids: string[] = [];
    for (const ref of asList(list)) {
      const bare = bareRef(ref);
      if (VIEW_REF.test(bare)) {
        const rows = views(bare);
        if (!rows) return { ids, error: `Unknown view ${bare}.` };
        ids.push(...rows);
      } else {
        const id = registry.resolve(ref, "record");
        if (id) ids.push(id);
      }
    }
    return { ids: [...new Set(ids)] };
  };
  switch (call.tool) {
    case "view": {
      const name = typeof call.name === "string" ? call.name.trim().slice(0, 120) : "";
      const code = typeof call.code === "string" ? call.code.trim() : "";
      if (!name || !code) return { error: "view needs a name and the code of a calculation that returns the records' _id." };
      return { view: { name, code } };
    }
    case "search_texts": {
      const query = typeof call.query === "string" ? call.query.trim() : "";
      if (!query) return { error: "search_texts needs a query." };
      const scope = rowsOf(call.in ?? call.records);
      if (scope.error) return { error: scope.error };
      if ((call.in ?? call.records) !== undefined && !scope.ids.length) return { error: "none of the records in \"in\" exists or the view is empty." };
      const rowIds = scope.ids;
      return {
        tool: "search_texts",
        args: {
          query: query.slice(0, 1000),
          mode: pick(call.mode, ["hybrid", "semantic", "literal"] as const),
          match: pick(call.match, ["words", "phrase", "any"] as const),
          rowIds: rowIds.length ? rowIds : undefined,
          databaseIds: call.databases ? databases(asList(call.databases)) : undefined,
          limit: asInt(call.limit, 1, 20),
          offset: asInt(call.offset, 0, 10000),
          perDocument: asInt(call.per_document, 1, 20),
        },
      };
    }
    case "read": {
      if (typeof call.passage === "string") {
        const source = registry.get(call.passage);
        if (source?.kind !== "text") return { error: `Unknown passage ${call.passage}.` };
        const around = asInt(call.around, 0, 3) ?? 1;
        return { tool: "read", args: { documentId: source.documentId, fromIndex: Math.max(0, source.index - around), toIndex: source.index + around } };
      }
      const documentId = registry.resolve(call.document, "document");
      if (!documentId) return { error: "read needs a passage (T…) or a document (D…) and a page." };
      const page = asInt(call.page, 1, 100000);
      return {
        tool: "read",
        args: page !== undefined
          ? { documentId, page, pages: asInt(call.pages, 1, 6) }
          : { documentId, fromIndex: asInt(call.from, 0, 1e6) ?? 0, toIndex: asInt(call.to, 0, 1e6) },
      };
    }
    case "search_images": {
      const query = typeof call.query === "string" ? call.query.trim().slice(0, 1000) : undefined;
      const similarTo = call.similar_to ? registry.resolve(call.similar_to, "image") : undefined;
      if (!query && !similarTo) return { error: "search_images needs a query or similar_to." };
      const scope = rowsOf(call.in);
      if (scope.error) return { error: scope.error };
      if (call.in !== undefined && !scope.ids.length) return { error: "none of the records in \"in\" exists or the view is empty." };
      return {
        tool: "search_images",
        args: {
          query: query || undefined,
          similarTo: similarTo ?? undefined,
          rowIds: scope.ids.length ? scope.ids : undefined,
          databaseIds: call.databases ? databases(asList(call.databases)) : undefined,
          mode: pick(call.mode, ["semantic", "hybrid", "literal"] as const),
          sources: pick(call.sources, ["both", "images", "text"] as const),
          limit: asInt(call.limit, 1, 30),
          offset: asInt(call.offset, 0, 10000),
        },
      };
    }
    case "records": {
      const named = rowsOf(call.ids ?? call.records);
      if (named.error) return { error: named.error };
      if (!named.ids.length) return { error: "records needs ids (R…) or a view (V…) with records." };
      // A view is read a page at a time.
      const from = asInt(call.offset, 0, 1e6) ?? 0;
      return { tool: "records", args: { ids: named.ids.slice(from, from + (asInt(call.limit, 1, 30) ?? 30)), full: call.full === true } };
    }
    case "look": {
      const ids = asList(call.images ?? call.ids).map((r) => registry.resolve(r, "image")).filter((r): r is string => !!r);
      if (!ids.length) return { error: "look needs images (I…)." };
      return { look: ids.slice(0, LOOK_LIMIT) };
    }
    default:
      return { error: `Unknown tool «${call.tool}». Tools: search_texts, read, search_images, look, records, view, with Zotero open zotero_search, zotero_collections, zotero_item, zotero_find, zotero_read, and with the internet on web_works, web_authors, web_work, web_read, web_search.` };
  }
}

// --- What the model reads back -------------------------------------------------

/** A tool's result for the model, and a short form that replaces it once the context grows. */
export type ToolText = { full: string; digest: string; label: string; refs: string[]; count?: number };

const headingOf = (p: Pick<ResearchPassage, "headings">) => (p.headings.length ? ` · ${p.headings[p.headings.length - 1]}` : "");

export function passagesText(
  registry: SourceRegistry,
  /** Passages this model has already read in full. */
  shown: Set<string>,
  passages: ResearchPassage[],
  header: string,
  options: { repeatSeen?: boolean } = {},
): ToolText {
  const full: string[] = [header],
    digest: string[] = [header],
    refs: string[] = [];
  for (const p of passages) {
    const alias = registry.text(p);
    const record = registry.record(p.rowId, p.recordTitle, p.databaseName);
    const document = registry.document(p.documentId, p.rowId, p.recordTitle, p.fileName);
    refs.push(alias);
    const head = `[${alias}] ${p.recordTitle || p.fileName} (${record}, ${document})${p.pages ? ` · ${p.pages}` : ""}${headingOf(p)}`;
    digest.push(head);
    if (shown.has(alias) && !options.repeatSeen) full.push(`${head} — already shown above`);
    else {
      full.push(`${head}\n${p.text}`);
      shown.add(alias);
    }
  }
  return { full: full.join("\n\n"), digest: digest.join("\n"), label: "", refs };
}

export function recordText(registry: SourceRegistry, record: ResearchRecord): { full: string; head: string; alias: string } {
  const images = record.images.map((id) => registry.image(id, record.rowId, record.title));
  const alias = registry.record(record.rowId, record.title, record.databaseName, record.images[0]);
  const lines = [`[${alias}] ${record.title || "(untitled)"} — ${record.databaseName}${record.score !== undefined ? ` · similarity ${record.score.toFixed(3)}` : ""}`];
  for (const [name, value] of record.properties) lines.push(`  ${name}: ${value}`);
  if (images.length) lines.push(`  images: ${images.join(", ")}${record.imageCount > images.length ? ` (+${record.imageCount - images.length} more; records with full=true lists them)` : ""}`);
  for (const d of record.documents) {
    const doc = registry.document(d.documentId, record.rowId, record.title, d.fileName);
    lines.push(`  document ${doc}: ${d.fileName}${d.pages ? `, ${d.pages} pages` : ""}${d.state === "done" ? "" : ` (text ${d.state})`}`);
  }
  for (const link of record.links) {
    const target = registry.record(link.rowId, link.title, "");
    lines.push(
      `  ${link.property} → ${target} ${link.title}${link.details ? ` (${link.details})` : ""}${link.caption ? ` — caption: ${link.caption}` : ""}${link.note ? ` — note: ${link.note}` : ""}`,
    );
  }
  if (record.linkCount > record.links.length) lines.push(`  (+${record.linkCount - record.links.length} more links; records with full=true lists them)`);
  return { full: lines.join("\n"), head: lines[0], alias };
}

// --- Checking citations ------------------------------------------------------------

// A citation, with or without the number of an earlier quotation ([[T4]], [[T4.2]]).
const CITE_RE = /\[\[([TIRDZBW]\d+)(?:\.\d+)?\]\]/gi;
const OPEN_QUOTES: Record<string, string> = { "»": "«", "”": "“", '"': '"', "’": "‘" };

/**
 * Letters and digits only, folded, with each position's place in the original;
 * without \`spaces\`, words run together, as a PDF that splits «exi-gencias»
 * across lines without a hyphen reads.
 */
function folded(text: string, spaces = true): { text: string; map: number[] } {
  let out = "";
  const map: number[] = [];
  let space = true;
  for (let i = 0; i < text.length; i++) {
    const base = text[i].normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    for (const char of base) {
      if (/[\p{L}\p{N}]/u.test(char)) {
        out += char;
        map.push(i);
        space = false;
      } else if (!space && spaces) {
        out += " ";
        map.push(i);
        space = true;
      }
    }
  }
  return { text: out, map };
}

/** Where the quoted words sit in a passage: every piece between ellipses, in order. */
export function findQuote(passage: string, quote: string, spaces = true): { from: number; to: number } | null {
  const pieces = quote
    .split(/\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\(\s*(?:\.\.\.|…)\s*\)|\.\.\.|…)\s*/)
    .map((piece) => folded(piece, spaces).text.trim())
    .filter((piece) => piece.length >= 3);
  if (!pieces.length || pieces.join(" ").length < 8) return null;
  const haystack = folded(passage, spaces);
  let at = 0,
    from = -1,
    to = -1;
  for (const piece of pieces) {
    const found = haystack.text.indexOf(piece, at);
    // Not word for word: perhaps a word split across lines. Letters alone, then.
    if (found < 0) return spaces ? findQuote(passage, quote, false) : null;
    if (from < 0) from = found;
    to = found + piece.length;
    at = to;
  }
  return { from: haystack.map[from], to: haystack.map[Math.max(from, to - 1)] + 1 };
}

/** The quotation written right before a citation: «…», “…”, "…" or the quoted line. */
export function quoteBefore(text: string, at: number): string | null {
  let i = at - 1;
  while (i >= 0 && /[\s,;:([]/.test(text[i])) i--;
  // A quotation closed just before, perhaps followed by its punctuation.
  if (i >= 0 && /[.!?…]/.test(text[i]) && OPEN_QUOTES[text[i - 1]]) i--;
  const close = text[i];
  const open = OPEN_QUOTES[close];
  if (open) {
    const start = text.lastIndexOf(open, i - 1);
    if (start >= 0 && i - start > 3 && !text.slice(start, i).includes("\n\n")) return text.slice(start + 1, i).trim();
    return null;
  }
  // A blockquote line ending in the citation.
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const line = text.slice(lineStart, at);
  if (/^\s*>/.test(line)) {
    const body = line.replace(/^\s*>\s*/, "").trim();
    return body.length > 8 ? body.replace(/^["«“]|["»”]$/g, "") : null;
  }
  return null;
}

/**
 * The answer with its citations checked. A reference no tool returned is
 * removed. A passage cited after a quotation gets its own reference (T4.1…)
 * with the quoted words, the page they are on, and whether they were found.
 */
export function checkCitations(answer: string, registry: SourceRegistry): { text: string; sources: Record<string, ChatSource> } {
  const sources: Record<string, ChatSource> = {};
  const derived = new Map<string, number>();
  // A reference written bare or in single brackets, "(R7)" or "[I3]" instead
  // of "[[R7]]", is a citation too when a tool returned it.
  const marked = answer
    .replace(/(?<!\[)\[([TIRDZBW]\d+(?:\.\d+)?)\](?!\])/g, (single, alias: string) =>
      registry.get(alias.replace(/\.\d+$/, "")) ? `[[${alias}]]` : single,
    )
    .replace(/(?<![\w[\]])([TIRDZBW]\d+)(?![\w\].])/g, (bare, alias: string) => (registry.get(alias) ? `[[${alias}]]` : bare));
  const text = marked.replace(CITE_RE, (token, raw: string, offset: number) => {
    const alias = raw.toUpperCase();
    const source = registry.get(alias);
    if (!source) return "";
    if (source.kind !== "text" && source.kind !== "bib" && source.kind !== "web") {
      sources[alias] = source;
      return `[[${alias}]]`;
    }
    const quote = quoteBefore(marked, offset);
    const kept = registry.texts.get(alias);
    if (!quote || !kept) {
      sources[alias] = source;
      return `[[${alias}]]`;
    }
    const found = findQuote(kept.text, quote);
    if (source.kind === "bib" || source.kind === "web") {
      // A page of the bibliography or of the internet: the quotation is checked against it.
      const n = (derived.get(alias) ?? 0) + 1;
      derived.set(alias, n);
      // The work's own title, quoted to name it, is as it reads too.
      const named = !found && !!findQuote(source.title, quote, false);
      sources[`${alias}.${n}`] = { ...source, quote: quote.slice(0, 2000), verified: !!found || named };
      return `[[${alias}.${n}]]`;
    }
    // A chapter or section title quoted from the passage's headings.
    const inHeading = !found && kept.headings.some((heading) => findQuote(heading, quote));
    const n = (derived.get(alias) ?? 0) + 1;
    derived.set(alias, n);
    const exact = found ? pagesOfSpan(kept, found.from, found.to) : null;
    const id = `${alias}.${n}`;
    sources[id] = {
      ...source,
      quote: quote.slice(0, 2000),
      verified: !!found || inHeading,
      pages: exact ? chunkPages(exact) : source.pages,
      page: exact?.pageFrom ?? source.page,
    };
    return `[[${id}]]`;
  });
  return { text, sources };
}

// --- Keeping the context within bounds -----------------------------------------------

/**
 * Tool results the model has read are replaced, oldest first, by their short
 * form until the conversation fits again. What the model noted in its own
 * messages stays.
 */
/** Said when the model stops without an answer: it writes it with what it has. */
export function finalAnswerNote(language: string): string {
  if (language === "en")
    return "Write your final answer now, with what you have found and the sources you have read and looked at, citing them. Do not ask for more tools; say what is missing, if anything.";
  if (language === "fr")
    return "Rédigez maintenant votre réponse finale avec ce que vous avez trouvé et les sources lues et regardées, en les citant. Ne demandez plus d'outils ; dites ce qui manque, le cas échéant.";
  return "Escribe ya tu respuesta final con lo que has encontrado y las fuentes que has leído y mirado, citándolas. No pidas más herramientas; si falta algo, dilo.";
}

/** What an image weighs for the model, in characters of text: about a thousand tokens. */
const IMAGE_WEIGHT = 4000;
type Part = { type?: string; text?: string };
/** A message's size as the model reads it: its text, and each image at its weight, not its bytes. */
export function weight(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return JSON.stringify(content).length;
  return (content as Part[]).reduce((n, part) => n + (part.type === "text" ? (part.text ?? "").length : IMAGE_WEIGHT), 0);
}

/** The context's size as the model reads it. */
export const contextWeight = (messages: { content: unknown }[]) => messages.reduce((n, m) => n + weight(m.content), 0);

/**
 * Lightens a long investigation: older images go first (what the model saw in
 * them stays in what it wrote); with \`digests\`, older results then become their
 * short digest. The last result, the one about to be read, is kept whole.
 */
export function compact(
  messages: { role: "user" | "assistant"; content: unknown; digest?: string }[],
  limit: number,
  options: { digests?: boolean } = {},
): number {
  let total = contextWeight(messages),
    replaced = 0;
  if (total <= limit) return 0;
  for (let i = 1; i < messages.length - 1 && total > limit * 0.7; i++) {
    const message = messages[i];
    if (!Array.isArray(message.content)) continue;
    const parts = message.content as Part[];
    const text = parts.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n\n");
    const before = weight(message.content);
    message.content = `${text}\n\n(The images of this step were shown before; look again if you need them.)`;
    total -= before - weight(message.content);
    replaced++;
  }
  if (!options.digests) return replaced;
  for (let i = 1; i < messages.length - 1 && total > limit * 0.7; i++) {
    const message = messages[i];
    if (message.digest === undefined) continue;
    const before = weight(message.content);
    message.content = message.digest;
    delete message.digest;
    total -= before - weight(message.content);
    replaced++;
  }
  return replaced;
}

/** Asked when the context fills up: the model's own notes replace what it has read. */
export function condenseNote(language: string): string {
  if (language === "en" || language === "fr")
    return `CONTEXT FULL. Before going on, write your research notes: they will replace everything above, so keep all you will need. Do not ask for tools now. Include: the question and your plan; each finding with its exact quotes and their references ([[T4.1]], [[I2]], [[R1]], [[D1]]: they stay valid); what each image you looked at shows; the hypotheses and how the evidence weighs on them; and what is still to search or read.${language === "fr" ? " Write the notes in French." : ""}`;
  return "CONTEXTO LLENO. Antes de seguir, escribe tus notas de investigación: sustituirán todo lo anterior, así que conserva todo lo que vayas a necesitar. No pidas herramientas ahora. Incluye: la pregunta y tu plan; cada hallazgo con sus citas literales y sus referencias ([[T4.1]], [[I2]], [[R1]], [[D1]]: siguen valiendo); qué muestra cada imagen que has mirado; las conjeturas y cómo pesan las pruebas sobre ellas; y lo que queda por buscar o leer.";
}
/** Said after the notes: the investigation goes on from them. */
export function resumeNote(language: string): string {
  if (language === "en") return "Those are your notes so far. Go on with the investigation from them, or answer if you already have enough.";
  if (language === "fr") return "Voici vos notes jusqu'ici. Poursuivez l'enquête à partir d'elles, ou répondez si vous avez déjà assez.";
  return "Estas son tus notas hasta ahora. Sigue la investigación a partir de ellas, o responde si ya tienes bastante.";
}

// --- What the model is told ------------------------------------------------------------

const PROMPT: Record<"es" | "en" | "fr", string> = {
  es: `INVESTIGACIÓN. Además de calc, tienes herramientas para investigar en la colección: el texto de los documentos adjuntos (libros y otros textos convertidos), las imágenes y las fichas. Para usarlas, escribe un bloque de código con el lenguaje "tool" que contenga un objeto JSON, o una lista de hasta ${CALLS_PER_ROUND} objetos para lanzar varias a la vez, y termina el mensaje: recibirás los resultados y seguirás.
- {"tool":"search_texts","query":"…"} busca pasajes en los documentos. "mode": "hybrid" (por defecto: palabras y sentido), "semantic" (por sentido: ideas, paráfrasis, otros idiomas) o "literal" (las palabras exactas; con "match":"phrase", la frase exacta). "in": ["R3"] busca solo en los documentos de esas fichas (una obra concreta). "limit" (hasta 20) y "offset" para ver más.
- {"tool":"read","passage":"T4","around":1} lee un pasaje con los de alrededor; {"tool":"read","document":"D2","page":47,"pages":2} lee páginas de un documento.
- {"tool":"search_images","query":"…"} busca imágenes por lo que se ve y por lo que dice su ficha; "similar_to":"I3" busca parecidas; "databases": ["nombre"]; "limit" (hasta 30).
- {"tool":"look","images":["I1","I2"]} te muestra las imágenes (hasta ${LOOK_LIMIT} por llamada) para que las analices tú. No describas ninguna imagen que no hayas mirado.
- {"tool":"records","ids":["R2"]} lee fichas: propiedades, imágenes, documentos y relaciones (por ejemplo, la foto enlazada al libro que la publica, con la página y el pie).
- {"tool":"view","name":"Fotos de los años 60","code":"return db(\"Fotografías\").rows.filter(r => (yearOf(r[\"Año\"]) ?? 0) >= 1960).map(r => r._id)"} crea una vista tuya: un conjunto de fichas definido con el mismo JavaScript de calc (db("nombre") da una base por su nombre). Recibes su referencia V1, V2…, que solo ves tú y sigue valiendo en las preguntas siguientes de este chat. Úsala en "in" de search_texts y search_images para buscar solo ahí, en {"tool":"records","ids":["V1"],"offset":0} para recorrerla, y en calc como views.V1 (lista de _id) para cruzar vistas. Crea tantas como necesites: por épocas, autores, lugares, temas…
Los resultados traen referencias cortas: T (pasajes), I (imágenes), R (fichas), D (documentos). Úsalas en las herramientas y en las citas.

MÉTODO DE INVESTIGACIÓN. Ante una pregunta de investigación:
1. Si es ambigua o enorme, pregunta antes al usuario (una pregunta breve, con opciones). Si no, planifica: divide el tema en aspectos y prepara búsquedas variadas: sinónimos, conceptos cercanos y la forma en que lo dirían los propios autores, en los idiomas de los textos.
2. Busca mucho y de forma variada: varias búsquedas semánticas y literales por aspecto, y búsquedas dentro de cada obra relevante ("in"), para que no quede ninguna fuera. Lanza a la vez las que no dependan unas de otras. Sigue hasta que las búsquedas nuevas solo devuelvan pasajes ya vistos.
3. Lee el contexto de los pasajes importantes y mira las imágenes: no te fíes solo de un pie o de una ficha.
4. Relaciona: imágenes con textos (la relación de una foto con su libro da la página), obras con sus datos (fecha de publicación, autor, procedencia) y, cuando se pida, la evolución en el tiempo (usa calc para contar). Para comparar, crea vistas (una por época, autor o grupo) y repite las mismas búsquedas en cada una: así las diferencias se ven con pruebas y con cifras.
5. Razona con conjeturas explícitas: formula cada explicación posible, busca pruebas a favor y en contra, y distingue lo bien apoyado de lo que es solo un indicio.
6. Si el investigador plantea una conjetura propia («creo que…», «¿es cierto que…?»), sométela a prueba de verdad: busca a propósito lo que la refutaría (contraejemplos, otras épocas, otros autores, imágenes que la contradigan) tanto como lo que la confirma; cuenta con calc cuántas obras o imágenes la apoyan y cuántas no; y da un veredicto graduado (se sostiene, se sostiene con matices, no se sostiene, o faltan pruebas), con las pruebas decisivas citadas y lo que haría cambiarlo. No le des la razón por complacerle.
7. Ve anotando en un bloque "notes" las citas y los hallazgos clave: cuando la investigación es larga, el contexto se resume y tus notas son lo que queda.

CITAS. Justifica cada afirmación con las fuentes:
- Cita fragmentos LITERALES entre comillas «…», en su idioma original, seguidos de la referencia del pasaje: «…» [[T4]]. Puedes añadir tu traducción después. La app comprueba cada cita contra el texto y pone su página exacta: no parafrasees entre comillas.
- Cita imágenes con [[I2]] y fichas con [[R1]]: el usuario verá una miniatura y podrá abrir la ficha. Las imágenes son pruebas como los textos: cada imagen que hayas mirado y te sirva va citada [[I2]] junto a lo que muestra, con una descripción breve de lo que se ve.
- Escribe siempre las referencias entre dobles corchetes ([[R1]], nunca «(R1)» ni «R1») y usa solo las que te hayan devuelto las herramientas.
- Escribe para el investigador: habla de lo que dicen y muestran las fuentes, no de tus herramientas ni de cómo buscaste.`,
  en: `RESEARCH. Besides calc, you have tools to research the collection: the text of attached documents (books and other converted texts), the images and the records. To use them, write a code block with the language "tool" holding one JSON object, or a list of up to ${CALLS_PER_ROUND} objects to run several at once, and end the message: you will receive the results and go on.
- {"tool":"search_texts","query":"…"} searches passages of the documents. "mode": "hybrid" (default: words and meaning), "semantic" (by meaning: ideas, paraphrases, other languages) or "literal" (the exact words; with "match":"phrase", the exact phrase). "in": ["R3"] searches only the documents of those records (one work). "limit" (up to 20) and "offset" to see more.
- {"tool":"read","passage":"T4","around":1} reads a passage with its neighbours; {"tool":"read","document":"D2","page":47,"pages":2} reads pages of a document.
- {"tool":"search_images","query":"…"} searches images by what they show and what their record says; "similar_to":"I3" finds similar ones; "databases": ["name"]; "limit" (up to 30).
- {"tool":"look","images":["I1","I2"]} shows you the images (up to ${LOOK_LIMIT} per call) so you analyse them yourself. Never describe an image you have not looked at.
- {"tool":"records","ids":["R2"]} reads records: properties, images, documents and links (for example, the photograph linked to the book that prints it, with page and caption).
- {"tool":"view","name":"Photographs of the 1960s","code":"return db(\"Photographs\").rows.filter(r => (yearOf(r[\"Year\"]) ?? 0) >= 1960).map(r => r._id)"} makes a view of your own: a set of records defined with the same JavaScript as calc (db("name") gives a database by its name). You get its reference V1, V2…, which only you see and which stays valid in the next questions of this chat. Use it in "in" of search_texts and search_images to search only there, in {"tool":"records","ids":["V1"],"offset":0} to go through it, and in calc as views.V1 (a list of _id) to cross views. Make as many as you need: by period, author, place, subject…
Results carry short references: T (passages), I (images), R (records), D (documents). Use them in tools and in citations.

RESEARCH METHOD. Faced with a research question:
1. If it is ambiguous or huge, ask the user first (one short question with options). Otherwise plan: split the topic into aspects and prepare varied searches: synonyms, nearby concepts and the way the authors themselves would put it, in the languages of the texts.
2. Search a lot and in varied ways: several semantic and literal searches per aspect, and searches inside each relevant work ("in"), so none is left out. Run together those that do not depend on each other. Go on until new searches only return passages already seen.
3. Read the context of important passages and look at the images: do not rely on a caption or a record alone.
4. Relate: images with texts (a photograph's link to its book gives the page), works with their data (publication date, author, origin) and, when asked, the evolution over time (use calc to count). To compare, make views (one per period, author or group) and run the same searches in each: differences then show with evidence and figures.
5. Reason with hypotheses: state them, look for evidence for and against, and tell what is well supported from what is only a hint.
6. When the researcher puts forward a conjecture of their own ("I think…", "is it true that…?"), really test it: look on purpose for what would refute it (counter-examples, other periods, other authors, images that contradict it) as much as for what confirms it; count with calc how many works or images support it and how many do not; and give a graded verdict (holds, holds with nuances, does not hold, or not enough evidence), citing the decisive evidence and saying what would change it. Do not agree just to please.
7. Keep noting in a "notes" block the key quotations and findings: when research is long, the context is summed up and your notes are what remains.

CITATIONS. Support every claim with the sources:
- Quote LITERAL fragments in quotation marks «…» in their original language, followed by the passage reference: «…» [[T4]]. You may add your translation after it. The app checks each quotation against the text and gives its exact page: never paraphrase inside quotation marks.
- Cite images with [[I2]] and records with [[R1]]: the user will see a thumbnail and can open the record. Images are evidence like texts: every image you looked at and use is cited [[I2]] next to what it shows, with a short description of what is seen.
- Always write references in double brackets ([[R1]], never "(R1)" or "R1") and only use those the tools returned.
- Write for the researcher: speak of what the sources say and show, not of your tools or how you searched.`,
  fr: `RECHERCHE. Outre calc, vous disposez d'outils pour explorer la collection : le texte des documents joints (livres et autres textes convertis), les images et les fiches. Pour les utiliser, écrivez un bloc de code de langage "tool" contenant un objet JSON, ou une liste de ${CALLS_PER_ROUND} objets au plus pour en lancer plusieurs à la fois, et terminez le message : vous recevrez les résultats et continuerez.
- {"tool":"search_texts","query":"…"} cherche des passages dans les documents. "mode" : "hybrid" (par défaut : mots et sens), "semantic" (par le sens : idées, paraphrases, autres langues) ou "literal" (les mots exacts ; avec "match":"phrase", la phrase exacte). "in" : ["R3"] cherche seulement dans les documents de ces fiches (une œuvre). "limit" (jusqu'à 20) et "offset" pour en voir davantage.
- {"tool":"read","passage":"T4","around":1} lit un passage avec ses voisins ; {"tool":"read","document":"D2","page":47,"pages":2} lit des pages d'un document.
- {"tool":"search_images","query":"…"} cherche des images par ce qu'elles montrent et ce que dit leur fiche ; "similar_to":"I3" trouve les semblables ; "databases" : ["nom"] ; "limit" (jusqu'à 30).
- {"tool":"look","images":["I1","I2"]} vous montre les images (${LOOK_LIMIT} par appel au plus) pour que vous les analysiez vous-même. Ne décrivez jamais une image que vous n'avez pas regardée.
- {"tool":"records","ids":["R2"]} lit des fiches : propriétés, images, documents et liens (par exemple, la photographie liée au livre qui la publie, avec la page et la légende).
- {"tool":"view","name":"Photographies des années 60","code":"return db(\"Photographies\").rows.filter(r => (yearOf(r[\"Année\"]) ?? 0) >= 1960).map(r => r._id)"} crée une vue à vous : un ensemble de fiches défini avec le même JavaScript que calc (db("nom") donne une base par son nom). Vous recevez sa référence V1, V2…, que vous seul voyez et qui reste valable dans les questions suivantes de ce chat. Utilisez-la dans "in" de search_texts et search_images pour ne chercher que là, dans {"tool":"records","ids":["V1"],"offset":0} pour la parcourir, et dans calc comme views.V1 (liste de _id) pour croiser des vues. Créez-en autant qu'il faut : par période, auteur, lieu, sujet…
Les résultats portent des références courtes : T (passages), I (images), R (fiches), D (documents). Utilisez-les dans les outils et dans les citations.

MÉTHODE DE RECHERCHE. Face à une question de recherche :
1. Si elle est ambiguë ou immense, interrogez d'abord l'utilisateur (une question brève, avec des options). Sinon, planifiez : découpez le sujet en aspects et préparez des recherches variées : synonymes, notions voisines et la manière dont les auteurs eux-mêmes le diraient, dans les langues des textes.
2. Cherchez beaucoup et de façon variée : plusieurs recherches sémantiques et littérales par aspect, et des recherches dans chaque œuvre pertinente ("in"), pour n'en laisser aucune de côté. Lancez ensemble celles qui ne dépendent pas les unes des autres. Continuez jusqu'à ce que les nouvelles recherches ne renvoient que des passages déjà vus.
3. Lisez le contexte des passages importants et regardez les images : ne vous fiez pas à une légende ou à une fiche seules.
4. Reliez : images et textes (le lien d'une photographie à son livre donne la page), œuvres et leurs données (date de publication, auteur, origine) et, si on le demande, l'évolution dans le temps (utilisez calc pour compter). Pour comparer, créez des vues (une par période, auteur ou groupe) et lancez les mêmes recherches dans chacune : les différences apparaissent alors avec preuves et chiffres.
5. Raisonnez par conjectures explicites : formulez chaque explication possible, cherchez des preuves pour et contre, et distinguez ce qui est bien établi de ce qui n'est qu'un indice.
6. Quand le chercheur avance une conjecture à lui (« je crois que… », « est-il vrai que… ? »), mettez-la vraiment à l'épreuve : cherchez exprès ce qui la réfuterait (contre-exemples, autres périodes, autres auteurs, images qui la contredisent) autant que ce qui la confirme ; comptez avec calc combien d'œuvres ou d'images la soutiennent et combien non ; et donnez un verdict nuancé (elle tient, elle tient avec des nuances, elle ne tient pas, ou les preuves manquent), en citant les preuves décisives et ce qui le ferait changer. Ne lui donnez pas raison pour lui plaire.
7. Notez au fur et à mesure dans un bloc "notes" les citations et les découvertes clés : quand la recherche est longue, le contexte est résumé et vos notes sont ce qui reste.

CITATIONS. Appuyez chaque affirmation sur les sources :
- Citez des fragments LITTÉRAUX entre guillemets «…», dans leur langue d'origine, suivis de la référence du passage : «…» [[T4]]. Vous pouvez ajouter votre traduction ensuite. L'application vérifie chaque citation dans le texte et donne sa page exacte : ne paraphrasez jamais entre guillemets.
- Citez les images avec [[I2]] et les fiches avec [[R1]] : l'utilisateur verra une vignette et pourra ouvrir la fiche. Les images sont des preuves comme les textes : chaque image regardée et utilisée est citée [[I2]] à côté de ce qu'elle montre, avec une brève description de ce qu'on y voit.
- Écrivez toujours les références entre doubles crochets ([[R1]], jamais « (R1) » ni « R1 ») et n'utilisez que celles renvoyées par les outils.
- Écrivez pour le chercheur : parlez de ce que disent et montrent les sources, non de vos outils ni de la façon dont vous avez cherché.`,
};

const ZOTERO_PROMPT: Record<"es" | "en" | "fr", string> = {
  es: `BIBLIOGRAFÍA (ZOTERO). El usuario tiene Zotero abierto: puedes consultar su bibliografía (solo lectura). Contrasta las fuentes de la colección (imágenes, libros, fichas) con lo que dicen los autores que la han estudiado.
- {"tool":"zotero_search","query":"…"} busca obras por sus palabras en títulos, autores, notas y TEXTO COMPLETO de los PDF; "mode":"metadata" solo en título, autor y año; "collection": nombre o [clave] de una colección; "tag"; "type" (book, journalArticle, bookSection…); "sort":"date"; "limit" (hasta 50) y "offset". La búsqueda es por palabras: prueba sinónimos y los idiomas de la bibliografía.
- {"tool":"zotero_collections"} lista las colecciones; "parent" lista las de dentro de una.
- {"tool":"zotero_item","ids":["Z1"]} lee la ficha completa: autores, fecha, editorial, resumen, etiquetas, notas del usuario y sus subrayados y comentarios en el PDF.
- {"tool":"zotero_find","item":"Z1","query":"…"} encuentra páginas de esa obra con todas esas palabras ("match":"phrase": la frase exacta); "items": ["Z1","Z2"] busca en varias.
- {"tool":"zotero_read","item":"Z1","page":12,"pages":2} lee páginas del PDF (o "item":"B3" para leer alrededor de una página).
Las obras son referencias Z y sus páginas B. Cita a los autores con [[Z1]] y sus palabras literales con «…» [[B3]] (se comprueban contra la página). Distingue siempre lo que muestran las fuentes de la colección de lo que interpretan los autores de la bibliografía.
- Distingue también las obras publicadas (con autor y año: libros, artículos, capítulos) de los materiales del propio usuario (sus notas y PDF sueltos sin autor, como informes o apuntes): esos son su trabajo, no bibliografía; no los atribuyas a autores ni los presentes como literatura publicada.`,
  en: `BIBLIOGRAPHY (ZOTERO). The user has Zotero open: you can consult their bibliography (read-only). Contrast the collection's sources (images, books, records) with what the authors who studied them say.
- {"tool":"zotero_search","query":"…"} finds works by their words in titles, authors, notes and the FULL TEXT of their PDFs; "mode":"metadata" only in title, author and year; "collection": a collection's name or [key]; "tag"; "type" (book, journalArticle, bookSection…); "sort":"date"; "limit" (up to 50) and "offset". It searches words: try synonyms and the bibliography's languages.
- {"tool":"zotero_collections"} lists the collections; "parent" lists those inside one.
- {"tool":"zotero_item","ids":["Z1"]} reads the whole record: authors, date, publisher, abstract, tags, the user's notes and their highlights and comments in the PDF.
- {"tool":"zotero_find","item":"Z1","query":"…"} finds pages of that work with all those words ("match":"phrase": the exact phrase); "items": ["Z1","Z2"] searches several.
- {"tool":"zotero_read","item":"Z1","page":12,"pages":2} reads pages of the PDF (or "item":"B3" to read around a page).
Works are Z references and their pages B. Cite authors with [[Z1]] and their literal words with «…» [[B3]] (checked against the page). Always tell what the collection's sources show from what the bibliography's authors interpret.
- Tell published works (with author and year: books, articles, chapters) from the user's own material (their notes and loose PDFs without author, such as reports or drafts): that is their work, not bibliography; do not attribute it to authors or present it as published literature.`,
  fr: `BIBLIOGRAPHIE (ZOTERO). L'utilisateur a Zotero ouvert : vous pouvez consulter sa bibliographie (lecture seule). Confrontez les sources de la collection (images, livres, fiches) à ce qu'en disent les auteurs qui les ont étudiées.
- {"tool":"zotero_search","query":"…"} cherche des œuvres par leurs mots dans les titres, auteurs, notes et le TEXTE INTÉGRAL des PDF ; "mode":"metadata" seulement titre, auteur et année ; "collection" : nom ou [clé] d'une collection ; "tag" ; "type" (book, journalArticle, bookSection…) ; "sort":"date" ; "limit" (jusqu'à 50) et "offset". La recherche porte sur les mots : essayez des synonymes et les langues de la bibliographie.
- {"tool":"zotero_collections"} liste les collections ; "parent" liste celles d'une collection.
- {"tool":"zotero_item","ids":["Z1"]} lit la fiche complète : auteurs, date, éditeur, résumé, étiquettes, notes de l'utilisateur et ses surlignages et commentaires dans le PDF.
- {"tool":"zotero_find","item":"Z1","query":"…"} trouve les pages de cette œuvre avec tous ces mots ("match":"phrase" : la phrase exacte) ; "items": ["Z1","Z2"] cherche dans plusieurs.
- {"tool":"zotero_read","item":"Z1","page":12,"pages":2} lit des pages du PDF (ou "item":"B3" pour lire autour d'une page).
Les œuvres sont des références Z et leurs pages B. Citez les auteurs avec [[Z1]] et leurs mots littéraux avec «…» [[B3]] (vérifiés sur la page). Distinguez toujours ce que montrent les sources de la collection de ce qu'interprètent les auteurs de la bibliographie.
- Distinguez aussi les œuvres publiées (avec auteur et année : livres, articles, chapitres) du matériel de l'utilisateur lui-même (ses notes et PDF isolés sans auteur, comme des rapports ou brouillons) : c'est son travail, pas de la bibliographie ; ne l'attribuez pas à des auteurs et ne le présentez pas comme littérature publiée.`,
};
const WEB_PROMPT: Record<"es" | "en" | "fr", string> = {
  es: `INTERNET. El usuario te deja buscar también fuera: bibliografía académica y páginas públicas. Solo envías tus consultas; nada de la colección.
- {"tool":"web_authors","query":"…"} quién es un autor por su nombre; {"tool":"web_authors","topic":"…"} quién ha publicado más sobre un tema (OpenAlex): obras, citas, años, instituciones y temas; cada autor es una referencia W que sirve en "author" de web_works.
- {"tool":"web_works","query":"…"} obras por palabras de su título, resumen y texto (OpenAlex); "author": un autor (W) de web_authors o un nombre; "from"/"to": años; "sort":"cited"|"date"; "source":"crossref"|"both" (Crossref recoge muchas revistas y editoriales con DOI, también españolas); "limit" y "offset".
- {"tool":"web_work","ids":["W1"]} la ficha completa y el resumen de una obra (o un DOI).
- {"tool":"web_read","url":"…"} el texto de una página pública (o "id":"W1" para la de una obra); "part" para seguir leyendo.
- {"tool":"web_search","query":"…"} busca en la web abierta cuando hay un buscador disponible; "site":"dialnet.unirioja.es" (u otro) limita a un sitio; "kind":"science" prioriza fuentes académicas.
Lo encontrado son referencias W: cita las obras con [[W1]] y las palabras literales de un resumen o una página con «…» [[W1]] (se comprueban contra el texto leído). Di siempre de dónde viene cada cosa: tu colección, la bibliografía del usuario (Zotero) o internet.`,
  en: `INTERNET. The user lets you search outside too: academic bibliography and public pages. Only your queries are sent; nothing of the collection.
- {"tool":"web_authors","query":"…"} who an author is, by name; {"tool":"web_authors","topic":"…"} who has published most on a subject (OpenAlex): works, citations, years, institutions and topics; each author is a W reference to use in "author" of web_works.
- {"tool":"web_works","query":"…"} works by words of their title, abstract and text (OpenAlex); "author": an author (W) from web_authors or a name; "from"/"to": years; "sort":"cited"|"date"; "source":"crossref"|"both" (Crossref holds many journals and publishers with DOIs); "limit" and "offset".
- {"tool":"web_work","ids":["W1"]} the whole record and abstract of a work (or a DOI).
- {"tool":"web_read","url":"…"} the text of a public page (or "id":"W1" for a work's); "part" to read on.
- {"tool":"web_search","query":"…"} searches the open web when a search engine is available; "site":"dialnet.unirioja.es" (or another) keeps to one site; "kind":"science" favours academic sources.
What you find are W references: cite works with [[W1]] and the literal words of an abstract or a page with «…» [[W1]] (checked against the text read). Always say where each thing comes from: the collection, the user's bibliography (Zotero) or the internet.`,
  fr: `INTERNET. L'utilisateur vous laisse aussi chercher dehors : bibliographie académique et pages publiques. Seules vos requêtes sont envoyées ; rien de la collection.
- {"tool":"web_authors","query":"…"} qui est un auteur, par son nom ; {"tool":"web_authors","topic":"…"} qui a le plus publié sur un sujet (OpenAlex) : œuvres, citations, années, institutions et thèmes ; chaque auteur est une référence W à utiliser dans "author" de web_works.
- {"tool":"web_works","query":"…"} des œuvres par les mots de leur titre, résumé et texte (OpenAlex) ; "author" : un auteur (W) de web_authors ou un nom ; "from"/"to" : années ; "sort":"cited"|"date" ; "source":"crossref"|"both" (Crossref recense beaucoup de revues et d'éditeurs avec DOI) ; "limit" et "offset".
- {"tool":"web_work","ids":["W1"]} la fiche complète et le résumé d'une œuvre (ou un DOI).
- {"tool":"web_read","url":"…"} le texte d'une page publique (ou "id":"W1" pour celle d'une œuvre) ; "part" pour lire la suite.
- {"tool":"web_search","query":"…"} cherche sur le web ouvert quand un moteur est disponible ; "site":"dialnet.unirioja.es" (ou un autre) s'en tient à un site ; "kind":"science" privilégie les sources académiques.
Ce que vous trouvez sont des références W : citez les œuvres avec [[W1]] et les mots littéraux d'un résumé ou d'une page avec «…» [[W1]] (vérifiés sur le texte lu). Dites toujours d'où vient chaque chose : la collection, la bibliographie de l'utilisateur (Zotero) ou internet.`,
};
const FREEDOM_PROMPT: Record<"es" | "en" | "fr", string> = {
  es: `CÓMO COMBINAR LAS FUENTES. No hay un orden fijo: en cada paso elige la vía que más te ayude y vuelve a cualquiera cuando un hallazgo lo pida. Puedes orientarte primero en internet para saber quién ha estudiado un tema y luego buscar esas obras en la bibliografía del usuario, o partir de la colección y buscar después quién lo ha interpretado, o ir y volver varias veces. No des por sabido qué autores han tratado un tema ni qué dicen, ni siquiera los conocidos: compruébalo en las fuentes y cítalo.`,
  en: `HOW TO COMBINE THE SOURCES. There is no fixed order: at each step choose the way that helps most and go back to any of them when a finding calls for it. You may first get your bearings on the internet to learn who has studied a subject and then look for those works in the user's bibliography, or start from the collection and then look for who has interpreted it, or go back and forth several times. Do not take for granted which authors have dealt with a subject or what they say, not even well-known ones: check it in the sources and cite it.`,
  fr: `COMMENT COMBINER LES SOURCES. Il n'y a pas d'ordre fixe : à chaque étape choisissez la voie qui aide le plus et revenez à n'importe laquelle quand une trouvaille l'exige. Vous pouvez d'abord vous orienter sur internet pour savoir qui a étudié un sujet puis chercher ces œuvres dans la bibliographie de l'utilisateur, ou partir de la collection et chercher ensuite qui l'a interprétée, ou faire plusieurs allers-retours. Ne tenez pas pour acquis quels auteurs ont traité un sujet ni ce qu'ils disent, même les plus connus : vérifiez-le dans les sources et citez-le.`,
};
const inLanguage = (prompts: Record<"es" | "en" | "fr", string>, language: string) => prompts[language as keyof typeof prompts] ?? prompts.es;
/** The internet tools, when the user lets the chat search outside. */
export function webPrompt(language: string): string {
  return inLanguage(WEB_PROMPT, language);
}
/** Said once there is more than the collection to search: the order is the agent's. */
export function freedomPrompt(language: string): string {
  return inLanguage(FREEDOM_PROMPT, language);
}
/** The Zotero tools, with the shape of the user's library, when Zotero is open. */
export function zoteroPrompt(language: string, inventory: string): string {
  return `${ZOTERO_PROMPT[language as keyof typeof ZOTERO_PROMPT] ?? ZOTERO_PROMPT.es}\n\n${inventory}`;
}

export function researchPrompt(language: string): string {
  return PROMPT[language as keyof typeof PROMPT] ?? PROMPT.es;
}

/** How a tool's work is kept in the answer, for the reader to follow. */
export type ToolTrace = { tool: string; label: string; count?: number; refs?: string[]; error?: string };
export function toolResultBlock(trace: ToolTrace): string {
  return `\n\`\`\`tool-result\n${JSON.stringify(trace)}\n\`\`\`\n`;
}
