// The research agent's tools on the internet, when the user lets it search
// outside: who has written on a subject (OpenAlex authors), works by their
// words, author or years (OpenAlex and Crossref), a work's whole record, the
// text of a public page, and, when a search engine is at hand, the open web.
// Works and pages become W references, cited like any source.
import type {
  SourceRegistry,
  ToolCall,
  ToolTrace,
} from "../../shared/research";
import {
  crossrefWorks,
  openAlexAuthors,
  openAlexTopicAuthors,
  openAlexWork,
  openAlexWorks,
  readPage,
  type WebWork,
} from "./scholarly";
import { webSearchAvailable, webSearch } from "./search";

export type WebOutcome = { full: string; digest: string; trace: ToolTrace };
const clip = (text: string, n: number) =>
  text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text;
const PART = 8000;
const KEEP = 400_000;

const PARTICLES = new Set([
  "de",
  "del",
  "la",
  "las",
  "los",
  "y",
  "i",
  "da",
  "do",
  "dos",
  "das",
]);
/**
 * The surname in a full name. Works in Spanish, Catalan, Galician or Portuguese
 * keep the two surnames (with their particles: «Perdices de Blas»); others, the last word.
 */
function surname(name: string, language: string | null): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => !/^\p{L}\.?$/u.test(w) && !/^\p{L}\.$/u.test(w));
  if (words.length < 3 || !/^(es|ca|gl|pt)$/.test(language ?? ""))
    return words.at(-1) ?? name;
  let from = words.length - 2;
  while (from > 1 && PARTICLES.has(words[from - 1].toLowerCase())) from -= 2;
  if (PARTICLES.has(words[from]?.toLowerCase() ?? ""))
    from = Math.max(1, from - 1);
  return words.slice(Math.max(1, from)).join(" ");
}
export function workCitation(
  work: Pick<WebWork, "authors" | "year" | "title" | "language">,
): string {
  const people = work.authors.map((name) => surname(name, work.language));
  const who = people.length > 2 ? `${people[0]} et al.` : people.join(" y ");
  return [who || clip(work.title, 40), work.year].filter(Boolean).join(" ");
}
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export class WebTools {
  /** Pages already fetched in this answer. */
  private pages = new Map<
    string,
    Promise<{ url: string; title: string; text: string; kind: string }>
  >();
  constructor(private registry: SourceRegistry) {}

  private workRef(work: WebWork): string {
    return this.registry.web(
      `${work.origin}:${work.id}`,
      {
        url: work.url ?? (work.doi ? `https://doi.org/${work.doi}` : ""),
        title: work.title,
        citation: workCitation(work),
        origin: work.origin === "openalex" ? "OpenAlex" : "Crossref",
        ref: work.doi ?? work.id,
      },
      work.abstract || undefined,
    );
  }
  /** An author of OpenAlex, citable and usable in "author". */
  private authorRef(id: string, name: string): string {
    return this.registry.web(`openalex:${id}`, {
      url: `https://openalex.org/${id}`,
      title: name,
      citation: name,
      origin: "OpenAlex",
      ref: id,
    });
  }
  private line(work: WebWork): string {
    const alias = this.workRef(work);
    const authors =
      work.authors.length > 4
        ? `${work.authors.slice(0, 4).join(", ")} et al.`
        : work.authors.join(", ");
    return [
      `[${alias}] ${authors || "(no author)"} (${work.year ?? "n.d."}). ${clip(work.title, 220)}`,
      work.venue ? `. ${clip(work.venue, 100)}` : "",
      ` — ${work.type}${work.language ? `, ${work.language}` : ""}`,
      work.cited !== null ? `, cited ${work.cited}×` : "",
      work.doi ? `, doi ${work.doi}` : "",
      work.openAccess ? ", open access" : "",
      work.abstract ? `\n    ${clip(work.abstract, 360)}` : "",
    ].join("");
  }
  private page(url: string, signal: AbortSignal) {
    let found = this.pages.get(url);
    if (!found) this.pages.set(url, (found = readPage(url, signal)));
    return found;
  }

  async run(call: ToolCall, signal: AbortSignal): Promise<WebOutcome> {
    const fail = (error: string, label = ""): WebOutcome => ({
      full: `${call.tool}: ${error}`,
      digest: `${call.tool}: ${error}`,
      trace: { tool: call.tool, label, error },
    });
    try {
      switch (call.tool) {
        case "web_works":
          return await this.works(call, signal);
        case "web_authors":
          return await this.authors(call, signal);
        case "web_work":
          return await this.work(call, signal);
        case "web_read":
          return await this.read(call, signal);
        case "web_search":
          return await this.search(call, signal);
        default:
          return fail("unknown internet tool.");
      }
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return fail(
        /fetch failed|ENOTFOUND|ECONNREFUSED|timeout|aborted/i.test(message)
          ? `no answer from the internet (${clip(message, 120)}).`
          : clip(message, 300),
        typeof call.query === "string" ? call.query : "",
      );
    }
  }

  private async works(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<WebOutcome> {
    const query = typeof call.query === "string" ? call.query.trim() : "";
    const author = typeof call.author === "string" ? call.author.trim() : "";
    if (!query && !author)
      return {
        full: "web_works needs a query or an author.",
        digest: "",
        trace: { tool: "web_works", label: "", error: "nothing to search" },
      };
    const limit = Math.max(1, Math.min(Number(call.limit) || 12, 40));
    const page = Math.max(
      1,
      Math.floor((Number(call.offset) || 0) / limit) + 1,
    );
    const year = (value: unknown) =>
      Number.isInteger(Number(value)) && Number(value) > 0
        ? Number(value)
        : undefined;
    const sort =
      call.sort === "cited" || call.sort === "date" ? call.sort : undefined;
    const source =
      call.source === "crossref"
        ? "crossref"
        : call.source === "both"
          ? "both"
          : "openalex";
    // An OpenAlex author id (A…) narrows OpenAlex to that author; a name goes to Crossref as is.
    // An author of web_authors or an id keeps to one author; a name, to the works signed with it.
    const known = this.registry.get(author.replace(/^\[\[|\]\]$/g, ""));
    const knownId =
      known?.kind === "web" && /^A\d{4,}$/.test(known.ref ?? "")
        ? known.ref
        : undefined;
    const authorId =
      knownId ??
      (/^A\d{4,}$/i.test(author)
        ? author.toUpperCase()
        : author
          ? `name:${author}`
          : undefined);
    const search = {
      query: query || undefined,
      from: year(call.from),
      to: year(call.to),
      limit,
      page,
      sort,
    } as const;
    const lists = await Promise.all([
      source !== "crossref" && (authorId || query)
        ? openAlexWorks({ ...search, author: authorId }, signal).then((r) => ({
            ...r,
            name: "OpenAlex",
          }))
        : null,
      // Crossref knows authors by name only.
      source !== "openalex" && !(authorId && !authorId.startsWith("name:"))
        ? crossrefWorks(
            {
              ...search,
              author:
                (known?.kind === "web" ? known.title : author) || undefined,
            },
            signal,
          ).then((r) => ({ ...r, name: "Crossref" }))
        : null,
    ]);
    const seen = new Set<string>();
    const blocks: string[] = [],
      refs: string[] = [];
    let total = 0;
    for (const list of lists) {
      if (!list) continue;
      total += list.total;
      const lines: string[] = [];
      for (const work of list.works) {
        const id = work.doi?.toLowerCase() ?? `${work.origin}:${work.id}`;
        if (seen.has(id)) continue;
        seen.add(id);
        lines.push(this.line(work));
        refs.push(this.workRef(work));
      }
      blocks.push(
        `${list.name}: ${list.total} work(s)${list.total > page * limit ? " (use offset for more)" : ""}\n${lines.join("\n")}`,
      );
    }
    const header = `web_works «${query || (known?.kind === "web" ? known.title : author)}»${search.from || search.to ? ` ${search.from ?? ""}–${search.to ?? ""}` : ""}:`;
    return {
      full: [header, ...blocks].join("\n"),
      digest: [header, ...blocks].join("\n"),
      trace: {
        tool: "web_works",
        label: query || (known?.kind === "web" ? known.title : author),
        count: total,
        refs,
      },
    };
  }

  private async authors(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<WebOutcome> {
    const topic = typeof call.topic === "string" ? call.topic.trim() : "";
    if (topic) {
      const found = (await openAlexTopicAuthors(topic, signal)).slice(
        0,
        Math.max(1, Math.min(Number(call.limit) || 15, 30)),
      );
      const lines = found.map(
        (a) =>
          `[${this.authorRef(a.id, a.name)}] ${a.name}: ${a.works.length} of the 100 works that best match\n    ${a.works
            .slice(0, 3)
            .map((w) => clip(w, 110))
            .join("; ")}`,
      );
      const header = `web_authors on «${topic}» (OpenAlex, from the 100 works that best match): ${found.length} author(s). Their works: web_works with "author": the W reference.`;
      return {
        full: [header, ...lines].join("\n"),
        digest: [header, ...lines.map((l) => l.split("\n")[0])].join("\n"),
        trace: { tool: "web_authors", label: topic, count: found.length },
      };
    }
    const query = typeof call.query === "string" ? call.query.trim() : "";
    if (!query)
      return {
        full: "web_authors needs a name.",
        digest: "",
        trace: { tool: "web_authors", label: "", error: "no name" },
      };
    const found = await openAlexAuthors(
      query,
      Math.max(1, Math.min(Number(call.limit) || 6, 15)),
      signal,
    );
    const lines = found.map(
      (a) =>
        `[${this.authorRef(a.id, a.name)}] ${a.name}: ${a.works} works, cited ${a.cited}×${a.years ? `, active ${a.years}` : ""}${a.institutions.length ? `; ${a.institutions.join(", ")}` : ""}${a.topics.length ? `\n    topics: ${a.topics.join("; ")}` : ""}`,
    );
    const header = `web_authors «${query}» (OpenAlex): ${found.length} author(s). Their works: web_works with "author": the W reference.`;
    return {
      full: [header, ...lines].join("\n"),
      digest: [header, ...lines].join("\n"),
      trace: { tool: "web_authors", label: query, count: found.length },
    };
  }

  private async work(call: ToolCall, signal: AbortSignal): Promise<WebOutcome> {
    const refs = (
      Array.isArray(call.ids) ? call.ids : [call.ids ?? call.id ?? call.doi]
    ).slice(0, 6);
    const blocks: string[] = [],
      names: string[] = [];
    for (const ref of refs) {
      if (typeof ref !== "string") continue;
      const bare = ref.trim().replace(/^\[\[|\]\]$/g, "");
      const known = this.registry.get(bare);
      // A W reference of OpenAlex carries its id in its key; a DOI is asked for directly.
      const where =
        known?.kind === "web" ? `${known.ref ?? ""} ${known.url}` : bare;
      const doi = /10\.\d{4,}\/\S+/.exec(where)?.[0];
      const openalexId = /\bW\d{5,}\b/.exec(where)?.[0];
      const id = doi ?? openalexId;
      if (!id) {
        blocks.push(
          `${bare}: give a W reference of web_works, a DOI or an OpenAlex id.`,
        );
        continue;
      }
      const work = await openAlexWork(id, signal).catch(() => null);
      if (!work) {
        blocks.push(`${bare}: not in OpenAlex.`);
        continue;
      }
      names.push(workCitation(work));
      blocks.push(
        [
          this.line(work).split("\n")[0],
          `  authors: ${work.authors.join("; ")}`,
          work.abstract
            ? `  abstract: ${clip(work.abstract, 4000)}`
            : "  abstract: (none in OpenAlex)",
          work.url ? `  read at: ${work.url}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    return {
      full: blocks.join("\n\n") || "web_work: nothing to read.",
      digest: blocks.map((b) => b.split("\n")[0]).join("\n"),
      trace: {
        tool: "web_work",
        label: names.join(" · "),
        count: names.length,
      },
    };
  }

  private async read(call: ToolCall, signal: AbortSignal): Promise<WebOutcome> {
    const ref =
      typeof call.url === "string"
        ? call.url.trim()
        : typeof call.id === "string"
          ? call.id.trim()
          : "";
    const known = this.registry.get(ref.replace(/^\[\[|\]\]$/g, ""));
    const url = known?.kind === "web" ? known.url : ref;
    if (!/^https?:\/\//i.test(url))
      return {
        full: "web_read needs the address of a page (or a W reference with one).",
        digest: "",
        trace: { tool: "web_read", label: ref, error: "no address" },
      };
    const page = await this.page(url, signal);
    if (page.kind === "pdf" || page.kind === "other")
      return {
        full: `web_read: ${page.url} is ${page.kind === "pdf" ? "a PDF, which is not read here; if the user adds it to Zotero, zotero_find and zotero_read read it" : "not a text page"}.`,
        digest: "",
        trace: {
          tool: "web_read",
          label: host(page.url),
          error: page.kind === "pdf" ? "PDF" : "not text",
        },
      };
    const text = page.text.slice(0, KEEP);
    const parts = Math.max(1, Math.ceil(text.length / PART));
    const part = Math.max(1, Math.min(Number(call.part) || 1, parts));
    const alias = this.registry.web(
      page.url,
      {
        url: page.url,
        title:
          page.title || (known?.kind === "web" ? known.title : host(page.url)),
        citation: known?.kind === "web" ? known.citation : host(page.url),
        origin: host(page.url),
      },
      text,
    );
    const header = `web_read [${alias}] ${page.title || page.url} (${host(page.url)}): part ${part} of ${parts}${parts > part ? ' (use "part" for the rest)' : ""}.`;
    return {
      full: `${header}\n${text.slice((part - 1) * PART, part * PART)}`,
      digest: header,
      trace: {
        tool: "web_read",
        label: `${host(page.url)}${page.title ? ` · ${clip(page.title, 60)}` : ""}`,
        count: 1,
        refs: [alias],
      },
    };
  }

  private async search(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<WebOutcome> {
    const query = typeof call.query === "string" ? call.query.trim() : "";
    if (!query)
      return {
        full: "web_search needs a query.",
        digest: "",
        trace: { tool: "web_search", label: "", error: "no query" },
      };
    if (!(await webSearchAvailable()))
      return {
        full: "web_search: no search engine is available on this computer. Use web_works and web_authors for the bibliography, and web_read for a page you know.",
        digest: "",
        trace: { tool: "web_search", label: query, error: "no search engine" },
      };
    const results = await webSearch(
      query,
      {
        site: typeof call.site === "string" ? call.site : undefined,
        page: Number(call.page) || 1,
        scholarly: call.kind === "science",
      },
      signal,
    );
    const lines = results.map((r) => {
      const alias = this.registry.web(r.url, {
        url: r.url,
        title: r.title,
        citation: host(r.url),
        origin: host(r.url),
      });
      return `[${alias}] ${clip(r.title, 160)} — ${host(r.url)}${r.date ? `, ${r.date}` : ""}\n    ${clip(r.snippet, 300)}`;
    });
    const header = `web_search «${query}»${call.site ? ` in ${call.site}` : ""}: ${lines.length} result(s). Read a page with web_read (its W reference).`;
    return {
      full: [header, ...lines].join("\n"),
      digest: [header, ...lines.map((l) => l.split("\n")[0])].join("\n"),
      trace: { tool: "web_search", label: query, count: lines.length },
    };
  }
}
