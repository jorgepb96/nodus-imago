// Bibliography on the internet, for the research chat when the user lets it
// search outside: works and authors in OpenAlex and Crossref, and the text of a
// public web page. Only the agent's queries are sent; nothing of the collection.
import dns from "node:dns/promises";
import net from "node:net";

export const WEB_USER_AGENT =
  "NodusImago/0.1 (https://github.com/jorgepb96/nodus-imago)";
const OPENALEX = process.env.IMAGO_OPENALEX_BASE ?? "https://api.openalex.org";
const CROSSREF = process.env.IMAGO_CROSSREF_BASE ?? "https://api.crossref.org";

export type WebWork = {
  origin: "openalex" | "crossref";
  id: string;
  doi: string | null;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  type: string;
  language: string | null;
  cited: number | null;
  abstract: string;
  /** A page anyone may read: the open access copy or the publisher's. */
  url: string | null;
  openAccess: boolean;
};
/** Who has published most on a subject: authors of the works that best match it. */
export async function openAlexTopicAuthors(
  topic: string,
  signal?: AbortSignal,
): Promise<{ id: string; name: string; works: string[] }[]> {
  const params = new URLSearchParams({
    search: topic,
    "per-page": "100",
    select: "id,title,publication_year,authorships",
  });
  const answer = await json<{ results: OAWork[] }>(
    `${OPENALEX}/works?${params}`,
    signal,
  );
  const tally = new Map<
    string,
    { id: string; name: string; works: string[] }
  >();
  for (const work of answer.results)
    for (const a of work.authorships ?? []) {
      if (!a.author?.id || !a.author.display_name) continue;
      const id = bareId(a.author.id);
      const entry = tally.get(id) ?? {
        id,
        name: a.author.display_name,
        works: [],
      };
      entry.works.push(
        `${work.title ?? ""} (${work.publication_year ?? "n.d."})`,
      );
      tally.set(id, entry);
    }
  return [...tally.values()].sort((a, b) => b.works.length - a.works.length);
}
export type WebAuthor = {
  id: string;
  name: string;
  works: number;
  cited: number;
  institutions: string[];
  topics: string[];
  years: string;
};

async function json<T>(url: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, {
    headers: { "User-Agent": WEB_USER_AGENT, Accept: "application/json" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok)
    throw new Error(`${new URL(url).host} answered ${response.status}.`);
  return (await response.json()) as T;
}

/** OpenAlex keeps abstracts as an index of words; this puts them back in order. */
function abstractOf(
  index: Record<string, number[]> | null | undefined,
): string {
  if (!index) return "";
  const words: string[] = [];
  for (const [word, places] of Object.entries(index))
    for (const at of places) words[at] = word;
  return words.filter(Boolean).join(" ");
}
const stripTags = (text: string) =>
  text
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const bareId = (id: string) => id.replace(/^https?:\/\/openalex\.org\//, "");

type OAWork = {
  id: string;
  authorships?: { author?: { id?: string; display_name?: string } }[];
  doi?: string | null;
  title?: string | null;
  publication_year?: number | null;
  type?: string;
  language?: string | null;
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  primary_location?: {
    landing_page_url?: string | null;
    source?: { display_name?: string } | null;
  } | null;
  best_oa_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
  } | null;
  open_access?: { is_oa?: boolean; oa_url?: string | null };
};
const fromOpenAlex = (w: OAWork): WebWork => ({
  origin: "openalex",
  id: bareId(w.id),
  doi: w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//, "") : null,
  title: w.title ?? "(untitled)",
  authors: (w.authorships ?? [])
    .map((a) => a.author?.display_name ?? "")
    .filter(Boolean),
  year: w.publication_year ?? null,
  venue: w.primary_location?.source?.display_name ?? "",
  type: w.type ?? "",
  language: w.language ?? null,
  cited: w.cited_by_count ?? null,
  abstract: abstractOf(w.abstract_inverted_index),
  url:
    w.best_oa_location?.landing_page_url ??
    w.open_access?.oa_url ??
    w.primary_location?.landing_page_url ??
    (w.doi || null),
  openAccess: !!w.open_access?.is_oa,
});
const OA_FIELDS =
  "id,doi,title,publication_year,type,language,cited_by_count,abstract_inverted_index,authorships,primary_location,best_oa_location,open_access";

export type WorkSearch = {
  query?: string;
  author?: string;
  from?: number;
  to?: number;
  limit: number;
  page: number;
  sort?: "relevance" | "cited" | "date";
};

/** Works in OpenAlex: by words of their title, abstract and text, by an author, by years. */
export async function openAlexWorks(
  search: WorkSearch,
  signal?: AbortSignal,
): Promise<{ works: WebWork[]; total: number }> {
  const params = new URLSearchParams({
    "per-page": String(search.limit),
    page: String(search.page),
    select: OA_FIELDS,
  });
  if (search.query) params.set("search", search.query);
  const filters: string[] = [];
  if (search.author?.startsWith("name:"))
    filters.push(
      `raw_author_name.search:${search.author.slice(5).replace(/[,|]/g, " ")}`,
    );
  else if (search.author)
    filters.push(`authorships.author.id:${search.author}`);
  if (search.from || search.to)
    filters.push(`publication_year:${search.from ?? ""}-${search.to ?? ""}`);
  if (filters.length) params.set("filter", filters.join(","));
  if (search.sort === "cited") params.set("sort", "cited_by_count:desc");
  if (search.sort === "date") params.set("sort", "publication_year:desc");
  const answer = await json<{ meta: { count: number }; results: OAWork[] }>(
    `${OPENALEX}/works?${params}`,
    signal,
  );
  return { works: answer.results.map(fromOpenAlex), total: answer.meta.count };
}

export async function openAlexWork(
  id: string,
  signal?: AbortSignal,
): Promise<WebWork> {
  const ref = /^10\./.test(id) ? `doi:${id}` : id;
  return fromOpenAlex(
    await json<OAWork>(
      `${OPENALEX}/works/${encodeURIComponent(ref)}?select=${OA_FIELDS}`,
      signal,
    ),
  );
}

/** Who has written on a subject or by a name: their works, places and topics. */
export async function openAlexAuthors(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<WebAuthor[]> {
  type OAAuthor = {
    id: string;
    display_name: string;
    works_count: number;
    cited_by_count: number;
    last_known_institutions?: { display_name?: string }[];
    topics?: { display_name: string }[];
    counts_by_year?: { year: number }[];
  };
  const params = new URLSearchParams({
    search: query,
    "per-page": String(limit),
  });
  const answer = await json<{ results: OAAuthor[] }>(
    `${OPENALEX}/authors?${params}`,
    signal,
  );
  return answer.results.map((a) => {
    const years = (a.counts_by_year ?? []).map((c) => c.year);
    return {
      id: bareId(a.id),
      name: a.display_name,
      works: a.works_count,
      cited: a.cited_by_count,
      institutions: (a.last_known_institutions ?? [])
        .map((i) => i.display_name ?? "")
        .filter(Boolean),
      topics: (a.topics ?? []).slice(0, 6).map((t) => t.display_name),
      years: years.length ? `${Math.min(...years)}–${Math.max(...years)}` : "",
    };
  });
}

type CRWork = {
  DOI: string;
  title?: string[];
  author?: { family?: string; given?: string; name?: string }[];
  issued?: { "date-parts"?: (number | null)[][] };
  "container-title"?: string[];
  publisher?: string;
  type?: string;
  language?: string;
  abstract?: string;
  "is-referenced-by-count"?: number;
  URL?: string;
};
const fromCrossref = (w: CRWork): WebWork => ({
  origin: "crossref",
  id: w.DOI,
  doi: w.DOI,
  title: stripTags(w.title?.[0] ?? "(untitled)"),
  authors: (w.author ?? [])
    .map((a) => a.name ?? [a.given, a.family].filter(Boolean).join(" "))
    .filter(Boolean),
  year: w.issued?.["date-parts"]?.[0]?.[0] ?? null,
  venue: w["container-title"]?.[0] ?? w.publisher ?? "",
  type: w.type ?? "",
  language: w.language ?? null,
  cited: w["is-referenced-by-count"] ?? null,
  abstract: w.abstract ? stripTags(w.abstract) : "",
  url: w.URL ?? `https://doi.org/${w.DOI}`,
  openAccess: false,
});

/** Works in Crossref, where many journals and publishers register their DOIs. */
export async function crossrefWorks(
  search: WorkSearch,
  signal?: AbortSignal,
): Promise<{ works: WebWork[]; total: number }> {
  const params = new URLSearchParams({
    rows: String(search.limit),
    offset: String((search.page - 1) * search.limit),
  });
  if (search.query) params.set("query.bibliographic", search.query);
  if (search.author) params.set("query.author", search.author);
  const filters: string[] = [];
  if (search.from) filters.push(`from-pub-date:${search.from}`);
  if (search.to) filters.push(`until-pub-date:${search.to}`);
  if (filters.length) params.set("filter", filters.join(","));
  if (search.sort === "cited") params.set("sort", "is-referenced-by-count");
  if (search.sort === "date") params.set("sort", "published");
  const answer = await json<{
    message: { "total-results": number; items: CRWork[] };
  }>(`${CROSSREF}/works?${params}`, signal);
  return {
    works: answer.message.items.map(fromCrossref),
    total: answer.message["total-results"],
  };
}

// --- Reading a public page -------------------------------------------------------

/** Addresses of this computer or its network, which a page must never lead to. */
function privateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith("::ffff:")) return privateAddress(v6.slice(7));
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe80") ||
    v6.startsWith("ff")
  );
}
async function publicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("only web pages (http, https) can be read.");
  if (url.username || url.password)
    throw new Error("addresses with credentials are not read.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host)
    ? [host]
    : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(privateAddress))
    throw new Error("that address is not a public page.");
  return url;
}

function htmlText(html: string): { title: string; text: string } {
  const title = stripTags(
    /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "",
  );
  // Scholarly pages tell their work in meta tags: keep them at the top.
  const meta = [
    ...html.matchAll(
      /<meta\s+[^>]*(?:name|property)=["'](citation_[a-z_]+|dc\.[a-z.]+|description|og:description)["'][^>]*content=["']([^"']*)["'][^>]*>/gi,
    ),
  ]
    .map((m) => `${m[1]}: ${decode(m[2])}`)
    .slice(0, 60);
  const body = html
    .replace(
      /<(script|style|noscript|svg|nav|footer|header|form)[\s\S]*?<\/\1>/gi,
      " ",
    )
    // Footnote calls («[2]») would cut the sentences a quotation is checked against.
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, "")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decode(body)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return {
    title: decode(title),
    text: [...meta, meta.length ? "" : null, text]
      .filter((l) => l !== null)
      .join("\n"),
  };
}
function decode(text: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
    laquo: "«",
    raquo: "»",
    hellip: "…",
    mdash: "—",
    ndash: "–",
  };
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n =
        code[1].toLowerCase() === "x"
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000
        ? String.fromCodePoint(n)
        : whole;
    }
    return named[code.toLowerCase()] ?? whole;
  });
}

/** The text of a public page, following at most five redirections, each checked. */
export async function readPage(
  raw: string,
  signal?: AbortSignal,
): Promise<{
  url: string;
  title: string;
  text: string;
  kind: "html" | "text" | "pdf" | "other";
}> {
  let url = await publicUrl(raw);
  for (let hop = 0; hop < 6; hop++) {
    const timeout = AbortSignal.timeout(25_000);
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": WEB_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      url = await publicUrl(
        new URL(response.headers.get("location")!, url).toString(),
      );
      continue;
    }
    if (!response.ok) throw new Error(`the page answered ${response.status}.`);
    const type = response.headers.get("content-type") ?? "";
    if (/pdf/i.test(type))
      return { url: url.toString(), title: "", text: "", kind: "pdf" };
    if (!/text|html|xml|json/i.test(type))
      return { url: url.toString(), title: "", text: "", kind: "other" };
    // A page is read up to 3 MB.
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > 3_000_000) {
        await reader.cancel();
        break;
      }
    }
    const body = Buffer.concat(chunks).toString("utf8");
    if (/html|xml/i.test(type))
      return { url: url.toString(), ...htmlText(body), kind: "html" };
    return { url: url.toString(), title: "", text: body, kind: "text" };
  }
  throw new Error("too many redirections.");
}
