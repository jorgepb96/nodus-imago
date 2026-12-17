// Read-only client for the Zotero desktop app's local API (Zotero 7 or newer,
// port 23119, «Allow other applications on this computer to communicate with
// Zotero» on). The research chat reads the user's bibliography through it:
// collections, metadata, notes, annotations and the full text Zotero keeps of
// each PDF, page by page. It never writes to Zotero and never opens its database.

const BASE = process.env.IMAGO_ZOTERO_API_BASE?.trim() || "http://127.0.0.1:23119/api";
const HEADERS: Record<string, string> = {
  // Zotero's guard against DNS rebinding: without it a browser-like client is cut off.
  "Zotero-Allowed-Request": "1",
  "Zotero-API-Version": "3",
};
/** A library as the API names it: «users/0» (the user's own) or «groups/123». */
export type ZoteroLibrary = { prefix: string; name: string };
export const PERSONAL: ZoteroLibrary = { prefix: "users/0", name: "My Library" };

export type ZoteroCreator = { creatorType?: string; firstName?: string; lastName?: string; name?: string };
export type ZoteroItemData = {
  key: string;
  itemType: string;
  title?: string;
  creators?: ZoteroCreator[];
  date?: string;
  publicationTitle?: string;
  bookTitle?: string;
  publisher?: string;
  place?: string;
  pages?: string;
  abstractNote?: string;
  DOI?: string;
  url?: string;
  extra?: string;
  tags?: { tag: string }[];
  collections?: string[];
  parentItem?: string;
  contentType?: string;
  linkMode?: string;
  filename?: string;
  note?: string;
  annotationType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationPageLabel?: string;
  [key: string]: unknown;
};
export type ZoteroRaw = { key: string; data: ZoteroItemData; meta?: { numChildren?: number; parsedDate?: string; creatorSummary?: string }; links?: Record<string, { href?: string }> };
export type ZoteroCollection = { key: string; name: string; parent: string | null; items: number; subcollections: number; library: ZoteroLibrary };

async function get(path: string, signal?: AbortSignal, timeoutMs = 15_000): Promise<Response> {
  const response = await fetch(`${BASE}/${path}`, {
    headers: HEADERS,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 404) throw new Error("Zotero does not have that.");
  if (!response.ok) throw new Error(`Zotero answered HTTP ${response.status}.`);
  return response;
}
async function json<T>(path: string, signal?: AbortSignal): Promise<{ body: T; total: number | null }> {
  const response = await get(path, signal);
  const total = response.headers.get("Total-Results");
  return { body: (await response.json()) as T, total: total === null ? null : Number(total) };
}

let lastCheck: { at: number; ok: boolean } | null = null;
/** Whether Zotero is open with its local API on; remembered half a minute. */
export async function zoteroAvailable(signal?: AbortSignal): Promise<boolean> {
  if (lastCheck && Date.now() - lastCheck.at < 30_000) return lastCheck.ok;
  let ok = false;
  try {
    const response = await fetch(`${BASE}/users/0/items?limit=1`, {
      headers: HEADERS,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1500)]) : AbortSignal.timeout(1500),
    });
    ok = response.ok;
  } catch {
    ok = false;
  }
  lastCheck = { at: Date.now(), ok };
  return ok;
}

export async function zoteroLibraries(signal?: AbortSignal): Promise<ZoteroLibrary[]> {
  try {
    const { body } = await json<{ id: number; data?: { name?: string } }[]>("users/0/groups?limit=100", signal);
    return [PERSONAL, ...body.map((group) => ({ prefix: `groups/${group.id}`, name: group.data?.name ?? `Group ${group.id}` }))];
  } catch {
    return [PERSONAL];
  }
}

/** Every collection of a library, a hundred at a time. */
export async function zoteroCollections(library: ZoteroLibrary, signal?: AbortSignal): Promise<ZoteroCollection[]> {
  const out: ZoteroCollection[] = [];
  for (let start = 0; start < 5000; start += 100) {
    const { body } = await json<{ key: string; data: { name: string; parentCollection: string | false }; meta?: { numItems?: number; numCollections?: number } }[]>(
      `${library.prefix}/collections?limit=100&start=${start}`,
      signal,
    );
    for (const c of body)
      out.push({ key: c.key, name: c.data.name, parent: c.data.parentCollection || null, items: c.meta?.numItems ?? 0, subcollections: c.meta?.numCollections ?? 0, library });
    if (body.length < 100) break;
  }
  return out;
}

export async function zoteroItemCount(library: ZoteroLibrary, signal?: AbortSignal): Promise<number> {
  const { total } = await json<unknown[]>(`${library.prefix}/items/top?limit=1&format=json`, signal);
  return total ?? 0;
}

export type ZoteroSearch = {
  query?: string;
  /** «everything» also looks in the full text of attachments and notes. */
  mode?: "everything" | "metadata";
  collection?: string;
  tag?: string;
  itemType?: string;
  limit?: number;
  start?: number;
  sort?: "relevance" | "date" | "title" | "dateAdded";
};
export async function zoteroSearch(library: ZoteroLibrary, search: ZoteroSearch, signal?: AbortSignal): Promise<{ items: ZoteroRaw[]; total: number }> {
  const params = new URLSearchParams({ format: "json", limit: String(Math.min(search.limit ?? 15, 50)), start: String(search.start ?? 0) });
  if (search.query) {
    params.set("q", search.query);
    params.set("qmode", search.mode === "metadata" ? "titleCreatorYear" : "everything");
  }
  if (search.tag) params.set("tag", search.tag);
  // Without a type, a match in a PDF's text comes back as that attachment: the
  // caller takes it to its work.
  if (search.itemType) params.set("itemType", search.itemType);
  if (search.sort && search.sort !== "relevance") params.set("sort", search.sort);
  const where = search.collection ? `${library.prefix}/collections/${encodeURIComponent(search.collection)}/items/top` : `${library.prefix}/items/top`;
  const { body, total } = await json<ZoteroRaw[]>(`${where}?${params}`, signal);
  return { items: body, total: total ?? body.length };
}

export async function zoteroItem(library: ZoteroLibrary, key: string, signal?: AbortSignal): Promise<ZoteroRaw> {
  return (await json<ZoteroRaw>(`${library.prefix}/items/${encodeURIComponent(key)}?format=json`, signal)).body;
}
export async function zoteroChildren(library: ZoteroLibrary, key: string, signal?: AbortSignal): Promise<ZoteroRaw[]> {
  return (await json<ZoteroRaw[]>(`${library.prefix}/items/${encodeURIComponent(key)}/children?format=json&limit=100`, signal)).body;
}

/** The text Zotero has indexed of an attachment, split into its pages (PDF order). */
export async function zoteroPages(library: ZoteroLibrary, attachmentKey: string, signal?: AbortSignal): Promise<string[] | null> {
  try {
    const { body } = await json<{ content?: string; indexedPages?: number; totalPages?: number }>(
      `${library.prefix}/items/${encodeURIComponent(attachmentKey)}/fulltext`,
      signal,
    );
    if (!body.content?.trim()) return null;
    // Zotero separates the pages of a PDF with a form feed.
    return body.content.split("\f").map((page) => page.replace(/[ \t]+\n/g, "\n").trim());
  } catch {
    return null;
  }
}

// --- Reading an item as a researcher would cite it ---------------------------------

const plain = (html: string) =>
  html
    .replace(/<\/(p|div|h\d|li)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
export const notePlain = plain;

export function authorsOf(data: ZoteroItemData, max = 3): string {
  const people = (data.creators ?? []).filter((c) => !c.creatorType || c.creatorType === "author" || c.creatorType === "editor");
  const names = people.map((c) => c.lastName || c.name || c.firstName || "").filter(Boolean);
  if (!names.length) return "";
  return names.length > max ? `${names.slice(0, max).join(", ")} et al.` : names.join(", ");
}
export function yearOf(data: ZoteroItemData, meta?: ZoteroRaw["meta"]): string {
  return (meta?.parsedDate ?? data.date ?? "").match(/\d{4}/)?.[0] ?? "";
}
/** «Hernández Burgos 2020»: how a citation chip names a work. */
export function shortCitation(raw: ZoteroRaw): string {
  const people = (raw.data.creators ?? []).map((c) => c.lastName || c.name || "").filter(Boolean);
  const who = people.length > 2 ? `${people[0]} et al.` : people.join(" y ");
  return [who || raw.data.title?.slice(0, 40) || raw.key, yearOf(raw.data, raw.meta)].filter(Boolean).join(" ");
}

/**
 * The printed page of a PDF page, when the item says which pages it spans and
 * the PDF has exactly that many: a chapter «45-63» in a 19-page PDF.
 */
export function printedPage(pages: string | undefined, pdfPage: number, pdfPages: number): string | null {
  const match = pages?.match(/^\s*(\d+)\s*[-–]\s*(\d+)\s*$/);
  if (!match) return null;
  const from = Number(match[1]),
    to = Number(match[2]);
  if (to - from + 1 !== pdfPages) return null;
  return String(from + pdfPage - 1);
}
