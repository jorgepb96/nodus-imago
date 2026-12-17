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
  | { kind: "document"; documentId: string; rowId: string; title: string; fileName: string };

/** How many rounds and tool calls one answer may use, and how much it may keep in view. */
export const RESEARCH_LIMITS: Record<ChatMode, { rounds: number; calls: number; chars: number }> = {
  fast: { rounds: 14, calls: 40, chars: 240_000 },
  extended: { rounds: 60, calls: 240, chars: 640_000 },
};
/** Tool calls one block may hold: independent searches run together. */
export const CALLS_PER_ROUND = 8;
export const LOOK_LIMIT = 6;

type TextKeep = { text: string; marks: PageMark[]; pageFrom: number | null; pageTo: number | null; labelFrom: string | null; labelTo: string | null };

/** The short references of one answer, and what each stands for. */
export class SourceRegistry {
  readonly sources: Record<string, ChatSource> = {};
  private keys = new Map<string, string>();
  private counters: Record<string, number> = { T: 0, I: 0, R: 0, D: 0 };
  /** Passages' text, kept to check quotations; not saved. */
  readonly texts = new Map<string, TextKeep>();

  private add(prefix: "T" | "I" | "R" | "D", key: string, source: ChatSource): string {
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
    this.texts.set(alias, { text: p.text, marks: p.marks, pageFrom: p.pageFrom, pageTo: p.pageTo, labelFrom: p.labelFrom, labelTo: p.labelTo });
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
  /** The id behind a reference of the given kind, or the text itself when it is not one. */
  resolve(ref: unknown, kind: ChatSource["kind"]): string | null {
    if (typeof ref !== "string" || !ref.trim()) return null;
    const source = this.sources[ref.trim().toUpperCase()];
    if (!source) return /^[\w-]{8,}$/.test(ref.trim()) ? ref.trim() : null;
    if (source.kind !== kind) {
      // A record stands for its first image or document when one is asked for.
      if (kind === "record") return source.rowId;
      if (kind === "document" && source.kind === "text") return source.documentId;
      return null;
    }
    return source.kind === "image" ? source.assetId : source.kind === "text" || source.kind === "document" ? source.documentId : source.rowId;
  }
  get(alias: string): ChatSource | undefined {
    return this.sources[alias.toUpperCase()];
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
export function toRequest(
  call: ToolCall,
  registry: SourceRegistry,
  databases: (names: string[]) => string[] | undefined,
): ResearchRequest | { error: string } | { look: string[] } {
  switch (call.tool) {
    case "search_texts": {
      const query = typeof call.query === "string" ? call.query.trim() : "";
      if (!query) return { error: "search_texts needs a query." };
      const rowIds = asList(call.in ?? call.records).map((r) => registry.resolve(r, "record")).filter((r): r is string => !!r);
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
      return {
        tool: "search_images",
        args: {
          query: query || undefined,
          similarTo: similarTo ?? undefined,
          databaseIds: call.databases ? databases(asList(call.databases)) : undefined,
          mode: pick(call.mode, ["semantic", "hybrid", "literal"] as const),
          sources: pick(call.sources, ["both", "images", "text"] as const),
          limit: asInt(call.limit, 1, 30),
          offset: asInt(call.offset, 0, 10000),
        },
      };
    }
    case "records": {
      const ids = asList(call.ids ?? call.records).map((r) => registry.resolve(r, "record")).filter((r): r is string => !!r);
      if (!ids.length) return { error: "records needs ids (R…)." };
      return { tool: "records", args: { ids: ids.slice(0, 30), full: call.full === true } };
    }
    case "look": {
      const ids = asList(call.images ?? call.ids).map((r) => registry.resolve(r, "image")).filter((r): r is string => !!r);
      if (!ids.length) return { error: "look needs images (I…)." };
      return { look: ids.slice(0, LOOK_LIMIT) };
    }
    default:
      return { error: `Unknown tool «${call.tool}». Tools: search_texts, read, search_images, look, records.` };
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

const CITE_RE = /\[\[([TIRD]\d+)\]\]/gi;
const OPEN_QUOTES: Record<string, string> = { "»": "«", "”": "“", '"': '"', "’": "‘" };

/** Letters and digits only, folded, with each position's place in the original. */
function folded(text: string): { text: string; map: number[] } {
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
      } else if (!space) {
        out += " ";
        map.push(i);
        space = true;
      }
    }
  }
  return { text: out, map };
}

/** Where the quoted words sit in a passage: every piece between ellipses, in order. */
export function findQuote(passage: string, quote: string): { from: number; to: number } | null {
  const pieces = quote
    .split(/\s*(?:\[\s*(?:\.\.\.|…)\s*\]|\(\s*(?:\.\.\.|…)\s*\)|\.\.\.|…)\s*/)
    .map((piece) => folded(piece).text.trim())
    .filter((piece) => piece.length >= 3);
  if (!pieces.length || pieces.join(" ").length < 8) return null;
  const haystack = folded(passage);
  let at = 0,
    from = -1,
    to = -1;
  for (const piece of pieces) {
    const found = haystack.text.indexOf(piece, at);
    if (found < 0) return null;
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
  const text = answer.replace(CITE_RE, (token, raw: string, offset: number) => {
    const alias = raw.toUpperCase();
    const source = registry.get(alias);
    if (!source) return "";
    if (source.kind !== "text") {
      sources[alias] = source;
      return `[[${alias}]]`;
    }
    const quote = quoteBefore(answer, offset);
    const kept = registry.texts.get(alias);
    if (!quote || !kept) {
      sources[alias] = source;
      return `[[${alias}]]`;
    }
    const found = findQuote(kept.text, quote);
    const n = (derived.get(alias) ?? 0) + 1;
    derived.set(alias, n);
    const exact = found ? pagesOfSpan(kept, found.from, found.to) : null;
    const id = `${alias}.${n}`;
    sources[id] = {
      ...source,
      quote: quote.slice(0, 2000),
      verified: !!found,
      pages: exact ? chunkPages(exact) : source.pages,
      page: exact?.pageFrom ?? source.page,
    };
    return `[[${id}]]`;
  });
  return { text, sources };
}

/** Citations as readable text, for an earlier answer read again as history. */
export function citationsAsText(text: string, sources: Record<string, ChatSource> | undefined): string {
  return text.replace(/\[\[([TIRD]\d+(?:\.\d+)?)\]\]/g, (_token, alias: string) => {
    const source = sources?.[alias];
    if (!source) return "";
    if (source.kind === "text") return `(${source.title}${source.pages ? `, ${source.pages}` : ""})`;
    if (source.kind === "image") return `(image of «${source.title}»)`;
    return `(«${source.title}»)`;
  });
}

// --- Keeping the context within bounds -----------------------------------------------

/**
 * Tool results the model has read are replaced, oldest first, by their short
 * form until the conversation fits again. What the model noted in its own
 * messages stays.
 */
export function compact(
  messages: { role: "user" | "assistant"; content: unknown; digest?: string }[],
  limit: number,
): number {
  const size = (m: { content: unknown }) =>
    typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length;
  let total = messages.reduce((n, m) => n + size(m), 0),
    replaced = 0;
  if (total <= limit) return 0;
  // The last result is the one the model is about to read: never shortened.
  for (let i = 1; i < messages.length - 1 && total > limit * 0.7; i++) {
    const message = messages[i];
    if (message.digest === undefined) continue;
    const before = size(message);
    message.content = message.digest;
    delete message.digest;
    total -= before - size(message);
    replaced++;
  }
  return replaced;
}

// --- What the model is told ------------------------------------------------------------

const PROMPT: Record<"es" | "en" | "fr", string> = {
  es: `INVESTIGACIÓN. Además de calc, tienes herramientas para investigar en la colección: el texto de los documentos adjuntos (libros y otros textos convertidos), las imágenes y las fichas. Para usarlas, escribe un bloque de código con el lenguaje "tool" que contenga un objeto JSON, o una lista de hasta ${CALLS_PER_ROUND} objetos para lanzar varias a la vez, y termina el mensaje: recibirás los resultados y seguirás.
- {"tool":"search_texts","query":"…"} busca pasajes en los documentos. "mode": "hybrid" (por defecto: palabras y sentido), "semantic" (por sentido: ideas, paráfrasis, otros idiomas) o "literal" (las palabras exactas; con "match":"phrase", la frase exacta). "in": ["R3"] busca solo en los documentos de esas fichas (una obra concreta). "limit" (hasta 20) y "offset" para ver más.
- {"tool":"read","passage":"T4","around":1} lee un pasaje con los de alrededor; {"tool":"read","document":"D2","page":47,"pages":2} lee páginas de un documento.
- {"tool":"search_images","query":"…"} busca imágenes por lo que se ve y por lo que dice su ficha; "similar_to":"I3" busca parecidas; "databases": ["nombre"]; "limit" (hasta 30).
- {"tool":"look","images":["I1","I2"]} te muestra las imágenes (hasta ${LOOK_LIMIT} por llamada) para que las analices tú. No describas ninguna imagen que no hayas mirado.
- {"tool":"records","ids":["R2"]} lee fichas: propiedades, imágenes, documentos y relaciones (por ejemplo, la foto enlazada al libro que la publica, con la página y el pie).
Los resultados traen referencias cortas: T (pasajes), I (imágenes), R (fichas), D (documentos). Úsalas en las herramientas y en las citas.

MÉTODO DE INVESTIGACIÓN. Ante una pregunta de investigación:
1. Si es ambigua o enorme, pregunta antes al usuario (una pregunta breve, con opciones). Si no, planifica: divide el tema en aspectos y prepara búsquedas variadas: sinónimos, conceptos cercanos y la forma en que lo dirían los propios autores, en los idiomas de los textos.
2. Busca mucho y de forma variada: varias búsquedas semánticas y literales por aspecto, y búsquedas dentro de cada obra relevante ("in"), para que no quede ninguna fuera. Lanza a la vez las que no dependan unas de otras. Sigue hasta que las búsquedas nuevas solo devuelvan pasajes ya vistos.
3. Lee el contexto de los pasajes importantes y mira las imágenes: no te fíes solo de un pie o de una ficha.
4. Relaciona: imágenes con textos (la relación de una foto con su libro da la página), obras con sus datos (fecha de publicación, autor, procedencia) y, cuando se pida, la evolución en el tiempo (usa calc para contar).
5. Razona con conjeturas explícitas: formula cada explicación posible, busca pruebas a favor y en contra, y distingue lo bien apoyado de lo que es solo un indicio.
6. Ve anotando en un bloque "notes" las citas y los hallazgos clave: cuando la investigación es larga, los resultados antiguos se resumen y solo quedan tus notas.

CITAS. Justifica cada afirmación con las fuentes:
- Cita fragmentos LITERALES entre comillas «…», en su idioma original, seguidos de la referencia del pasaje: «…» [[T4]]. Puedes añadir tu traducción después. La app comprueba cada cita contra el texto y pone su página exacta: no parafrasees entre comillas.
- Cita imágenes con [[I2]] y fichas con [[R1]]: el usuario verá una miniatura y podrá abrir la ficha.
- Usa solo referencias que te hayan devuelto las herramientas.`,
  en: `RESEARCH. Besides calc, you have tools to research the collection: the text of attached documents (books and other converted texts), the images and the records. To use them, write a code block with the language "tool" holding one JSON object, or a list of up to ${CALLS_PER_ROUND} objects to run several at once, and end the message: you will receive the results and go on.
- {"tool":"search_texts","query":"…"} searches passages of the documents. "mode": "hybrid" (default: words and meaning), "semantic" (by meaning: ideas, paraphrases, other languages) or "literal" (the exact words; with "match":"phrase", the exact phrase). "in": ["R3"] searches only the documents of those records (one work). "limit" (up to 20) and "offset" to see more.
- {"tool":"read","passage":"T4","around":1} reads a passage with its neighbours; {"tool":"read","document":"D2","page":47,"pages":2} reads pages of a document.
- {"tool":"search_images","query":"…"} searches images by what they show and what their record says; "similar_to":"I3" finds similar ones; "databases": ["name"]; "limit" (up to 30).
- {"tool":"look","images":["I1","I2"]} shows you the images (up to ${LOOK_LIMIT} per call) so you analyse them yourself. Never describe an image you have not looked at.
- {"tool":"records","ids":["R2"]} reads records: properties, images, documents and links (for example, the photograph linked to the book that prints it, with page and caption).
Results carry short references: T (passages), I (images), R (records), D (documents). Use them in tools and in citations.

RESEARCH METHOD. Faced with a research question:
1. If it is ambiguous or huge, ask the user first (one short question with options). Otherwise plan: split the topic into aspects and prepare varied searches: synonyms, nearby concepts and the way the authors themselves would put it, in the languages of the texts.
2. Search a lot and in varied ways: several semantic and literal searches per aspect, and searches inside each relevant work ("in"), so none is left out. Run together those that do not depend on each other. Go on until new searches only return passages already seen.
3. Read the context of important passages and look at the images: do not rely on a caption or a record alone.
4. Relate: images with texts (a photograph's link to its book gives the page), works with their data (publication date, author, origin) and, when asked, the evolution over time (use calc to count).
5. Reason with hypotheses: state them, look for evidence for and against, and tell what is well supported from what is only a hint.
6. Keep noting in a "notes" block the key quotations and findings: when research is long, older results are summarised and only your notes remain.

CITATIONS. Support every claim with the sources:
- Quote LITERAL fragments in quotation marks «…» in their original language, followed by the passage reference: «…» [[T4]]. You may add your translation after it. The app checks each quotation against the text and gives its exact page: never paraphrase inside quotation marks.
- Cite images with [[I2]] and records with [[R1]]: the user will see a thumbnail and can open the record.
- Only use references the tools returned.`,
  fr: `RECHERCHE. Outre calc, vous disposez d'outils pour explorer la collection : le texte des documents joints (livres et autres textes convertis), les images et les fiches. Pour les utiliser, écrivez un bloc de code de langage "tool" contenant un objet JSON, ou une liste de ${CALLS_PER_ROUND} objets au plus pour en lancer plusieurs à la fois, et terminez le message : vous recevrez les résultats et continuerez.
- {"tool":"search_texts","query":"…"} cherche des passages dans les documents. "mode" : "hybrid" (par défaut : mots et sens), "semantic" (par le sens : idées, paraphrases, autres langues) ou "literal" (les mots exacts ; avec "match":"phrase", la phrase exacte). "in" : ["R3"] cherche seulement dans les documents de ces fiches (une œuvre). "limit" (jusqu'à 20) et "offset" pour en voir davantage.
- {"tool":"read","passage":"T4","around":1} lit un passage avec ses voisins ; {"tool":"read","document":"D2","page":47,"pages":2} lit des pages d'un document.
- {"tool":"search_images","query":"…"} cherche des images par ce qu'elles montrent et ce que dit leur fiche ; "similar_to":"I3" trouve les semblables ; "databases" : ["nom"] ; "limit" (jusqu'à 30).
- {"tool":"look","images":["I1","I2"]} vous montre les images (${LOOK_LIMIT} par appel au plus) pour que vous les analysiez vous-même. Ne décrivez jamais une image que vous n'avez pas regardée.
- {"tool":"records","ids":["R2"]} lit des fiches : propriétés, images, documents et liens (par exemple, la photographie liée au livre qui la publie, avec la page et la légende).
Les résultats portent des références courtes : T (passages), I (images), R (fiches), D (documents). Utilisez-les dans les outils et dans les citations.

MÉTHODE DE RECHERCHE. Face à une question de recherche :
1. Si elle est ambiguë ou immense, interrogez d'abord l'utilisateur (une question brève, avec des options). Sinon, planifiez : découpez le sujet en aspects et préparez des recherches variées : synonymes, notions voisines et la manière dont les auteurs eux-mêmes le diraient, dans les langues des textes.
2. Cherchez beaucoup et de façon variée : plusieurs recherches sémantiques et littérales par aspect, et des recherches dans chaque œuvre pertinente ("in"), pour n'en laisser aucune de côté. Lancez ensemble celles qui ne dépendent pas les unes des autres. Continuez jusqu'à ce que les nouvelles recherches ne renvoient que des passages déjà vus.
3. Lisez le contexte des passages importants et regardez les images : ne vous fiez pas à une légende ou à une fiche seules.
4. Reliez : images et textes (le lien d'une photographie à son livre donne la page), œuvres et leurs données (date de publication, auteur, origine) et, si on le demande, l'évolution dans le temps (utilisez calc pour compter).
5. Raisonnez par conjectures explicites : formulez chaque explication possible, cherchez des preuves pour et contre, et distinguez ce qui est bien établi de ce qui n'est qu'un indice.
6. Notez au fur et à mesure dans un bloc "notes" les citations et les découvertes clés : quand la recherche est longue, les anciens résultats sont résumés et seules vos notes restent.

CITATIONS. Appuyez chaque affirmation sur les sources :
- Citez des fragments LITTÉRAUX entre guillemets «…», dans leur langue d'origine, suivis de la référence du passage : «…» [[T4]]. Vous pouvez ajouter votre traduction ensuite. L'application vérifie chaque citation dans le texte et donne sa page exacte : ne paraphrasez jamais entre guillemets.
- Citez les images avec [[I2]] et les fiches avec [[R1]] : l'utilisateur verra une vignette et pourra ouvrir la fiche.
- N'utilisez que des références renvoyées par les outils.`,
};

export function researchPrompt(language: string): string {
  return PROMPT[language as keyof typeof PROMPT] ?? PROMPT.es;
}

/** How a tool's work is kept in the answer, for the reader to follow. */
export type ToolTrace = { tool: string; label: string; count?: number; refs?: string[]; error?: string };
export function toolResultBlock(trace: ToolTrace): string {
  return `\n\`\`\`tool-result\n${JSON.stringify(trace)}\n\`\`\`\n`;
}
