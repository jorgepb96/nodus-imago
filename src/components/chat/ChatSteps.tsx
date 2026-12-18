// What the agent did for an answer, a line or a card each: its searches,
// readings and looks, and the calculations it ran.
import {
  Archive,
  BookMarked,
  BookOpen,
  Calculator,
  ChevronDown,
  Eye,
  Filter,
  Globe,
  Image as ImageIcon,
  Search,
  SquareStack,
} from "lucide-react";
import type { ToolTrace } from "../../../shared/research";
import { formatNumber, useT } from "../../i18n";
import { LookedAt } from "./Citations";

/** Indented JSON that keeps short lists and pairs on one line. */
function compactJson(value: unknown, indent = ""): string {
  const flat = JSON.stringify(value);
  if (flat === undefined) return "null";
  if (flat.length <= 72 || value === null || typeof value !== "object")
    return flat;
  const next = indent + "  ";
  if (Array.isArray(value))
    return `[\n${value.map((v) => next + compactJson(v, next)).join(",\n")}\n${indent}]`;
  return `{\n${Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${next}${JSON.stringify(k)}: ${compactJson(v, next)}`)
    .join(",\n")}\n${indent}}`;
}

/** Steps whose label is what was searched for, shown in quotes. */
const QUOTED_STEPS = new Set([
  "search_texts",
  "search_images",
  "zotero_search",
  "zotero_find",
  "web_works",
  "web_authors",
  "web_search",
]);

/** One search, reading or look of the research agent, as a line of its work. */
export function ToolStep({ trace }: { trace: ToolTrace }) {
  const t = useT();
  if (trace.tool === "condense")
    return (
      <div className="chat-tool-step is-condensed" data-testid="chat-tool-step">
        <Archive size={12} aria-hidden />
        <span>
          {t("Resumió lo investigado para seguir con el contexto despejado")}
        </span>
        {trace.label && <small className="muted">{trace.label}</small>}
      </div>
    );
  const Icon = trace.tool.startsWith("web_")
    ? Globe
    : trace.tool.startsWith("zotero_")
      ? BookMarked
      : trace.tool === "view"
        ? Filter
        : trace.tool === "look"
          ? Eye
          : trace.tool === "search_images"
            ? ImageIcon
            : trace.tool === "records"
              ? SquareStack
              : trace.tool === "read"
                ? BookOpen
                : Search;
  const what =
    trace.tool === "search_texts"
      ? t("Buscó en los textos")
      : trace.tool === "search_images"
        ? t("Buscó imágenes")
        : trace.tool === "read"
          ? t("Leyó")
          : trace.tool === "look"
            ? t("Miró imágenes")
            : trace.tool === "records"
              ? t("Consultó fichas")
              : trace.tool === "view"
                ? t("Creó una vista")
                : trace.tool === "zotero_search"
                  ? t("Buscó en Zotero")
                  : trace.tool === "zotero_find"
                    ? t("Buscó dentro de las obras")
                    : trace.tool === "zotero_read"
                      ? t("Leyó en Zotero")
                      : trace.tool === "zotero_item"
                        ? t("Consultó obras de Zotero")
                        : trace.tool === "zotero_collections"
                          ? t("Miró las colecciones de Zotero")
                          : trace.tool === "web_works"
                            ? t("Buscó bibliografía en internet")
                            : trace.tool === "web_authors"
                              ? t("Buscó autores")
                              : trace.tool === "web_work"
                                ? t("Consultó obras en internet")
                                : trace.tool === "web_read"
                                  ? t("Leyó una página web")
                                  : trace.tool === "web_search"
                                    ? t("Buscó en la web")
                                    : t("Herramienta");
  return (
    <div
      className={`chat-tool-step${trace.error ? " is-failed" : ""}`}
      data-testid="chat-tool-step"
    >
      <Icon size={12} aria-hidden />
      <span>{what}</span>
      {trace.tool === "look" && trace.refs ? (
        <LookedAt refs={trace.refs} />
      ) : (
        trace.label && (
          <span className="chat-tool-label">
            {QUOTED_STEPS.has(trace.tool) ? `«${trace.label}»` : trace.label}
          </span>
        )
      )}
      {trace.error ? (
        <small className="chat-tool-error">{trace.error}</small>
      ) : (
        trace.count !== undefined && (
          <small className="muted">{trace.count.toLocaleString()}</small>
        )
      )}
    </div>
  );
}

export function CalcCard({
  code,
  result,
}: {
  code: string;
  result: { ok: boolean; result?: string; error?: string; ms?: number } | null;
}) {
  const t = useT();
  let pretty = result?.result ?? "";
  try {
    if (result?.ok && pretty) pretty = compactJson(JSON.parse(pretty));
  } catch {
    /* Shown as it came. */
  }
  if (pretty.length > 6000) pretty = pretty.slice(0, 6000) + "\n…";
  return (
    <details
      className={`chat-calc ${result ? (result.ok ? "is-ok" : "is-failed") : "is-pending"}`}
      data-testid="chat-calc"
    >
      <summary>
        <Calculator size={14} />
        <span>
          {result
            ? result.ok
              ? t("Cálculo en el entorno aislado")
              : t("El cálculo ha fallado")
            : t("Calculando…")}
        </span>
        {result?.ms != null && <small>{formatNumber(result.ms, 0)} ms</small>}
        <ChevronDown size={14} className="chat-calc-chevron" />
      </summary>
      <div className="chat-calc-body">
        <span className="chat-calc-label">{t("Código")}</span>
        <pre>
          <code>{code}</code>
        </pre>
        {result && (
          <>
            <span className="chat-calc-label">
              {t(result.ok ? "Resultado" : "Error")}
            </span>
            <pre>
              <code>{result.ok ? pretty : t(result.error ?? "")}</code>
            </pre>
          </>
        )}
      </div>
    </details>
  );
}
