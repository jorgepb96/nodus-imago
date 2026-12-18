// A conversation as a file of its own: Markdown, a printable page (the main
// process makes the PDF) or structured JSON, with its references or without
// them. With them, each becomes a number, the same for the same source in the
// whole conversation, and the list of what they stand for closes the file. How
// an answer was worked out (plan, searches, calculations, notes, reasoning) is
// never part of it.
// Pure: the renderer passes its translator, so the file follows the language
// of the interface.
import { Marked, type Tokens } from "marked";
import { drawChart } from "./chartSvg";
import type { ResolvedChart } from "./chartExport";
import {
  parseChatSegments,
  readableAnswer,
  sameScope,
  scopeText,
  type ChartSpec,
  type ChatConversation,
  type ChatMessage,
} from "./chat";
import { CITATION, withoutReferences } from "./chatReferences";
import { externalHttpsUrl } from "./externalLinks";
import type { ChatSource } from "./research";

export type ChatExportInput = {
  conversation: ChatConversation;
  /** Names of the databases the conversation reads. */
  databases: string[];
  references: boolean;
  t: (text: string) => string;
  locale: string;
  now?: Date;
};

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const modelName = (model: { provider: string; model: string }) => `${model.provider}/${model.model}`;

/** Numbers the sources in the order they are first cited. */
class References {
  readonly list: ChatSource[] = [];
  private numbers = new Map<string, number>();
  number(source: ChatSource): number {
    const key = JSON.stringify(source);
    let n = this.numbers.get(key);
    if (!n) {
      this.list.push(source);
      this.numbers.set(key, (n = this.list.length));
    }
    return n;
  }
  /** The number of a reference in a message; null when nothing says what it is. */
  of(message: ChatMessage, alias: string): number | null {
    const source = message.sources?.[alias] ?? message.sources?.[alias.replace(/\.\d+$/, "")];
    return source ? this.number(source) : null;
  }
  /** A text with each reference written by `mark`, close to the word before it. */
  write(message: ChatMessage, text: string, mark: (n: number) => string): string {
    return text
      .replace(/(?<=[\p{L}\p{N}»”"'’)\].,;:!?%…])[ \t]+(?=\[\[[TIRDZBW]\d+(?:\.\d+)?\]\])/gu, "")
      .replace(CITATION, (_, alias: string) => {
        const n = this.of(message, alias);
        return n ? mark(n) : "";
      });
  }
}

/** What a reference stands for, in a line. */
function sourceText(source: ChatSource, t: ChatExportInput["t"]): string {
  const title = source.title || t("Sin título");
  const quoted = "quote" in source && source.quote ? `: «${oneLine(source.quote)}»${source.verified ? "" : ` (${t("cita sin comprobar")})`}` : "";
  switch (source.kind) {
    case "image":
      return oneLine(`${t("Imagen")}: ${title}`);
    case "record":
      return oneLine(`${title}${source.databaseName ? ` · ${source.databaseName}` : ""}`);
    case "document":
      return oneLine(`${title} · ${source.fileName}`);
    case "text":
      return oneLine(`${title} · ${source.fileName}${source.pages ? `, ${source.pages}` : ""}${quoted}`);
    case "work":
      return oneLine(`${source.citation} · ${title} · Zotero`);
    case "bib":
      return oneLine(`${source.citation} · ${title}, ${source.pages} · Zotero${quoted}`);
    case "web":
      return oneLine(`${source.citation} · ${title} · ${source.origin}${quoted}`);
  }
}

/** The text of an answer as a reader sees it, with or without its references. */
const answerText = (message: ChatMessage, references: boolean) =>
  references ? readableAnswer(message.content) : withoutReferences(readableAnswer(message.content));
const label = (text: string) => oneLine(text.replace(CITATION, ""));

/** A chart as a Markdown table, where no drawing can go. */
function chartTable(spec: ChartSpec): string {
  const cell = (text: string) => label(text).replace(/\|/g, "\\|");
  return [`|  | ${cell(spec.title ?? "")} |`, "| --- | ---: |", ...spec.items.map((item) => `| ${cell(item.label)} | ${item.value} |`)].join("\n");
}
/** An answer's Markdown with its charts as tables. */
export function chartsAsTables(markdown: string): string {
  return parseChatSegments(markdown)
    .flatMap((segment) => (segment.kind === "md" ? [segment.text.trim()] : segment.kind === "chart" ? [chartTable(segment.spec)] : []))
    .join("\n\n");
}

const dated = (input: ChatExportInput) => {
  const format = (value: string | Date) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(input.locale, { dateStyle: "long", timeStyle: "short" });
  };
  return { date: format, exported: format(input.now ?? new Date()) };
};
/** The data each question was asked about, only where it changed. */
function scopeChanges(messages: ChatMessage[]): (string | null)[] {
  let before: string[] | undefined;
  return messages.map((message) => {
    if (message.role !== "user" || !message.scope?.length) return null;
    const changed = !!before && !sameScope(before, message.scope);
    before = message.scope;
    return changed ? scopeText(message.scope) : null;
  });
}
const byline = (message: ChatMessage, date: (value: string) => string) =>
  [message.concilium ? "Concilium" : "", message.model ?? "", date(message.createdAt)].filter(Boolean).join(" · ");

export function chatMarkdown(input: ChatExportInput): string {
  const { conversation, t } = input,
    { date, exported } = dated(input),
    references = new References(),
    changes = scopeChanges(conversation.messages);
  const out = [
    `# ${oneLine(conversation.title)}`,
    [
      ...(input.databases.length ? [`- ${t("Bases de datos")}: ${input.databases.join(", ")}`] : []),
      `- ${t("Exportado el")} ${exported} · Nodus Imago`,
    ].join("\n"),
  ];
  conversation.messages.forEach((message, i) => {
    if (changes[i]) out.push(`*${t("Datos cambiados: ahora se lee {now}").replace("{now}", changes[i]!)}*`);
    out.push(`## ${t(message.role === "user" ? "Pregunta" : "Respuesta")}`, `*${byline(message, date)}*`);
    if (message.role === "user") out.push(message.content.trim().replace(/^/gm, "> "));
    else if (message.error) out.push(`**${t("Error")}:** ${t(message.content)}`);
    else {
      const text = references.write(message, chartsAsTables(answerText(message, input.references)), (n) => `[^${n}]`);
      // Its headings go under the one of the answer.
      let fenced = false;
      out.push(
        text
          .split("\n")
          .map((line) => {
            if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
            return fenced ? line : line.replace(/^(#{1,6})(?=\s)/, (marks) => "#".repeat(Math.min(6, marks.length + 2)));
          })
          .join("\n"),
      );
    }
    if (message.interrupted) out.push(`*${t("Respuesta detenida.")}*`);
  });
  if (references.list.length)
    out.push(
      `## ${t("Referencias")}`,
      references.list.map((source, i) => `[^${i + 1}]: ${sourceText(source, t)}${source.kind === "web" ? ` <${source.url}>` : ""}`).join("\n"),
    );
  return out.filter(Boolean).join("\n\n") + "\n";
}

export function chatJson(input: ChatExportInput): string {
  const { conversation, t } = input,
    references = new References();
  const messages = conversation.messages.map((message) => {
    const charts: ChartSpec[] = [];
    if (message.role === "assistant" && !message.error)
      for (const segment of parseChatSegments(message.content))
        if (segment.kind === "chart")
          charts.push({
            ...segment.spec,
            ...(segment.spec.title ? { title: label(segment.spec.title) } : {}),
            items: segment.spec.items.map((item) => ({ label: label(item.label), value: item.value })),
          });
    return {
      role: message.role,
      createdAt: message.createdAt,
      ...(message.model ? { model: message.model } : {}),
      ...(message.concilium ? { council: message.concilium.members.map((member) => modelName(member.model)) } : {}),
      ...(message.scope?.length ? { scope: message.scope } : {}),
      ...(message.error ? { error: true } : {}),
      ...(message.interrupted ? { interrupted: true } : {}),
      text:
        message.role === "user" || message.error
          ? message.content
          : references.write(message, chartsAsTables(answerText(message, input.references)), (n) => `[${n}]`),
      ...(charts.length ? { charts } : {}),
    };
  });
  return (
    JSON.stringify(
      {
        format: "nodus-imago-chat",
        version: 1,
        exportedAt: (input.now ?? new Date()).toISOString(),
        conversation: {
          title: conversation.title,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
          mode: conversation.mode,
          model: conversation.model ? modelName(conversation.model) : null,
          databases: input.databases,
        },
        messages,
        ...(input.references ? { references: references.list.map((source, i) => ({ n: i + 1, text: sourceText(source, t), ...source })) } : {}),
      },
      null,
      2,
    ) + "\n"
  );
}

// --- The printable page -------------------------------------------------------------

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const ACCENT = "#4f46e5";
// Raw HTML is shown as text, pictures are not fetched and only HTTPS links are links.
const printable = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }: Tokens.HTML | Tokens.Tag) => esc(text),
    image: ({ text }: Tokens.Image) => esc(text),
    link({ href, tokens }: Tokens.Link) {
      const url = externalHttpsUrl(href),
        text = this.parser.parseInline(tokens);
      return url ? `<a href="${esc(url)}">${text}</a>` : text;
    },
  },
});

function chartFigure(spec: ChartSpec, locale: string): string {
  // Past these a drawing is unreadable on a page.
  if (spec.items.length > (spec.type === "bar" ? 40 : 60)) return printable.parse(chartTable(spec)) as string;
  const chart: ResolvedChart = {
    type: spec.type,
    unit: "number",
    diverging: false,
    ordinal: false,
    items: spec.items.map((item, i) => ({ key: String(i), label: label(item.label) })),
    itemsName: "",
    series: [{ key: "value", label: "", color: ACCENT, values: spec.items.map((item) => item.value) }],
    itemColors: null,
    ramp: [],
    title: label(spec.title ?? ""),
    subtitle: "",
    note: "",
    itemsTitle: "",
    valuesTitle: "",
    legend: "none",
    labels: spec.items.length <= 40,
    grid: true,
    decimals: spec.items.every((item) => Number.isInteger(item.value)) ? 0 : 2,
    font: "Arial",
    fontSize: 9,
    width: 16,
    height: null,
    transparent: true,
  };
  return `<figure>${drawChart(chart, locale).svg}</figure>`;
}

export function chatHtml(input: ChatExportInput): string {
  const { conversation, t, locale } = input,
    { date, exported } = dated(input),
    references = new References(),
    changes = scopeChanges(conversation.messages);
  const body = conversation.messages.map((message, i) => {
    const head = `<header><strong>${esc(t(message.role === "user" ? "Pregunta" : "Respuesta"))}</strong> <span>${esc(byline(message, date))}</span></header>`;
    const change = changes[i] ? `<p class="note">${esc(t("Datos cambiados: ahora se lee {now}").replace("{now}", changes[i]!))}</p>` : "";
    const content =
      message.role === "user"
        ? `<p class="plain">${esc(message.content.trim())}</p>`
        : message.error
          ? `<p class="note">${esc(`${t("Error")}: ${t(message.content)}`)}</p>`
          : parseChatSegments(answerText(message, input.references).replace(/[\uE000\uE001]/g, ""))
              .map((segment) =>
                segment.kind === "chart"
                  ? chartFigure(segment.spec, locale)
                  : segment.kind === "md"
                    ? (printable.parse(references.write(message, segment.text, (n) => `\uE000${n}\uE001`)) as string)
                    : "",
              )
              .join("")
              .replace(/\uE000(\d+)\uE001/g, '<sup><a href="#ref-$1">$1</a></sup>')
              .replace(/<\/sup>(?=<sup>)/g, "</sup><sup>,</sup>");
    return `${change}<section class="${message.role}">${head}${content}${message.interrupted ? `<p class="note">${esc(t("Respuesta detenida."))}</p>` : ""}</section>`;
  });
  const list = references.list.length
    ? `<section class="references"><h2>${esc(t("Referencias"))}</h2><ol>${references.list
        .map((source, i) => {
          const url = source.kind === "web" ? externalHttpsUrl(source.url) : null;
          return `<li id="ref-${i + 1}">${esc(sourceText(source, t))}${url ? ` <a href="${esc(url)}">${esc(url)}</a>` : ""}</li>`;
        })
        .join("")}</ol></section>`
    : "";
  const title = esc(oneLine(conversation.title));
  return `<!doctype html>
<html lang="${esc(locale)}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title>
<style>
@page { size: A4; margin: 20mm 18mm 20mm; @bottom-center { content: counter(page) " / " counter(pages); font: 7.5pt Arial, sans-serif; color: #7a8295; } }
* { box-sizing: border-box; }
body { margin: 0; font: 10.5pt/1.55 Georgia, "Times New Roman", serif; color: #1f2328; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6, header, .meta, .note, table { font-family: Arial, Helvetica, sans-serif; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 .4em; break-after: avoid; }
h2, section h1 { font-size: 13.5pt; } h3 { font-size: 12pt; } h4, h5, h6 { font-size: 10.5pt; }
body > h1 { margin-top: 0; font-size: 19pt; }
.meta { margin: 0 0 18px; padding-bottom: 12px; border-bottom: 2px solid ${ACCENT}; font-size: 8.5pt; color: #57606a; }
section { margin: 0 0 18px; }
header { margin-bottom: 6px; font-size: 8pt; color: #57606a; break-after: avoid; }
header strong { color: ${ACCENT}; text-transform: uppercase; letter-spacing: .06em; }
.user { padding: 10px 14px; border-left: 3px solid ${ACCENT}; background: #f3f3fd; }
.user .plain { margin: 0; white-space: pre-wrap; }
.note { font-size: 8.5pt; color: #57606a; }
p { margin: 0 0 .7em; orphans: 3; widows: 3; }
a { color: ${ACCENT}; text-decoration: none; }
sup { font: 7pt Arial, sans-serif; line-height: 0; }
blockquote { margin: 0 0 .7em; padding-left: 12px; border-left: 2px solid #cbd2e0; color: #424a53; }
table { width: 100%; margin: .6em 0 1em; border-collapse: collapse; font-size: 8.5pt; line-height: 1.4; }
th, td { padding: 5px 7px; border-bottom: 1px solid #dde1e8; text-align: left; vertical-align: top; }
th { background: #f3f3fd; } tr { break-inside: avoid; }
pre { padding: 8px 10px; background: #f6f7f9; white-space: pre-wrap; } code, pre { font: 8.5pt/1.45 Menlo, Consolas, monospace; }
figure { margin: 1em 0; break-inside: avoid; } figure svg { display: block; max-width: 100%; height: auto; }
.references { padding-top: 4px; border-top: 1px solid #cbd2e0; font-size: 9pt; } .references li { margin-bottom: .35em; }
</style></head><body><h1>${title}</h1>
<p class="meta">${input.databases.length ? `${esc(t("Bases de datos"))}: ${esc(input.databases.join(", "))}<br>` : ""}${esc(t("Exportado el"))} ${esc(exported)} · Nodus Imago</p>
${body.join("\n")}${list}</body></html>`;
}
