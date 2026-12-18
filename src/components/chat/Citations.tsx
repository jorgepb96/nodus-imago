// Citations of a chat answer: [[I2]], [[R1]], [[T4.1]] become small links.
// Hovering shows a thumbnail of the image or record, or the quoted words with
// their page; clicking opens the record in its panel, or the document at the
// page quoted. A quotation not found in its passage is marked.
import { createContext, useContext, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BookMarked,
  Globe,
  Image as ImageIcon,
  FileText,
  SquareStack,
} from "lucide-react";
import type { ChatSource } from "../../../shared/research";
import { CITATION } from "../../../shared/chatReferences";
import { assetUrl } from "../../assetUrl";
import { DocumentReader } from "../DocumentProperty";
import { useT } from "../../i18n";

export type CitationHandlers = {
  sources?: Record<string, ChatSource>;
  onOpenRecord?: (rowId: string) => void;
};
export const CitationContext = createContext<CitationHandlers>({});

/** A piece of answer text with its citations as links. */
export function withCitations(text: string, key: string): ReactNode[] | string {
  if (!text.includes("[[")) return text;
  const out: ReactNode[] = [];
  let last = 0,
    n = 0;
  for (const match of text.matchAll(CITATION)) {
    if (match.index! > last) out.push(text.slice(last, match.index));
    out.push(<Citation key={`${key}.c${n++}`} alias={match[1]} />);
    last = match.index! + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The images a step looked at, as small thumbnails that open their record. */
export function LookedAt({ refs }: { refs: string[] }) {
  const { sources, onOpenRecord } = useContext(CitationContext);
  const images = refs
    .map((ref) => sources?.[ref.replace(/^\[\[|\]\]$/g, "")])
    .filter(
      (source): source is Extract<ChatSource, { kind: "image" }> =>
        source?.kind === "image",
    );
  if (!images.length) return null;
  return (
    <span className="chat-looked">
      {images.map((image) => (
        <button
          key={image.assetId}
          type="button"
          className="chat-looked-thumb"
          data-tooltip={image.title}
          aria-label={image.title}
          onClick={() => onOpenRecord?.(image.rowId)}
        >
          <img
            src={assetUrl(image.assetId, undefined, "thumb")}
            alt=""
            loading="lazy"
          />
        </button>
      ))}
    </span>
  );
}

const short = (text: string, n = 34) =>
  text.length > n ? text.slice(0, n - 1).trimEnd() + "…" : text;

function Citation({ alias }: { alias: string }) {
  const t = useT();
  const { sources, onOpenRecord } = useContext(CitationContext);
  const [reading, setReading] = useState(false);
  const source = sources?.[alias] ?? sources?.[alias.replace(/\.\d+$/, "")];
  // While the answer is written, a reference may not be known yet.
  if (!source) return <span className="citation is-pending">{alias}</span>;
  const thumb =
    source.kind === "image"
      ? source.assetId
      : source.kind === "record"
        ? source.assetId
        : undefined;
  const label =
    source.kind === "text"
      ? `${short(source.title, 26)}${source.pages ? `, ${source.pages}` : ""}`
      : source.kind === "bib"
        ? `${short(source.citation, 30)}, ${source.pages}`
        : source.kind === "work" || source.kind === "web"
          ? short(source.citation, 34)
          : short(source.title || t("Sin título"));
  const Icon =
    source.kind === "image"
      ? ImageIcon
      : source.kind === "web"
        ? Globe
        : source.kind === "work" || source.kind === "bib"
          ? BookMarked
          : source.kind === "text" || source.kind === "document"
            ? FileText
            : SquareStack;
  const unverified =
    (source.kind === "text" ||
      source.kind === "bib" ||
      source.kind === "web") &&
    source.quote !== undefined &&
    !source.verified;
  const open = () => {
    if (source.kind === "text" || source.kind === "document") setReading(true);
    // The bibliography opens in Zotero, at the page quoted.
    else if (source.kind === "work")
      void window.imago.call("openZotero", {
        library: source.library,
        key: source.key,
      });
    else if (source.kind === "bib")
      void window.imago.call("openZotero", {
        library: source.library,
        key: source.attachmentKey,
        page: source.page,
      });
    // The internet opens in the browser.
    else if (source.kind === "web") {
      if (source.url.startsWith("https://"))
        void window.imago.call("openExternalLink", { url: source.url });
    } else onOpenRecord?.(source.rowId);
  };
  return (
    <span className="citation-wrap">
      <button
        type="button"
        className={`citation is-${source.kind}${unverified ? " is-unverified" : ""}`}
        onClick={open}
        aria-label={label}
      >
        {/* A photograph shows itself in the chip, so pictures stand out from texts. */}
        {thumb ? (
          <img
            className="citation-thumb"
            src={assetUrl(thumb, undefined, "thumb")}
            alt=""
            loading="lazy"
          />
        ) : (
          <Icon size={11} aria-hidden />
        )}
        {label}
        {unverified && (
          <AlertTriangle
            size={11}
            aria-label={t("Cita no encontrada en el texto")}
          />
        )}
      </button>
      <span className="citation-card" role="tooltip">
        {thumb && (
          <img
            src={assetUrl(thumb, undefined, "thumb")}
            alt=""
            loading="lazy"
          />
        )}
        <strong>{source.title || t("Sin título")}</strong>
        {source.kind === "text" && (
          <>
            <small className="muted">
              {source.fileName}
              {source.pages ? ` · ${source.pages}` : ""}
            </small>
            {source.quote && <q>{short(source.quote, 280)}</q>}
            {unverified && (
              <small className="citation-warning">
                {t(
                  "Estas palabras no aparecen tal cual en el pasaje citado: compruébalas en el documento.",
                )}
              </small>
            )}
          </>
        )}
        {source.kind === "record" && source.databaseName && (
          <small className="muted">{source.databaseName}</small>
        )}
        {(source.kind === "work" || source.kind === "bib") && (
          <>
            <small className="muted">
              {source.citation}
              {source.kind === "bib" ? ` · ${source.pages}` : ""} · Zotero
            </small>
            {source.kind === "bib" && source.quote && (
              <q>{short(source.quote, 280)}</q>
            )}
            {unverified && (
              <small className="citation-warning">
                {t(
                  "Estas palabras no aparecen tal cual en el pasaje citado: compruébalas en el documento.",
                )}
              </small>
            )}
          </>
        )}
        {source.kind === "web" && (
          <>
            <small className="muted">
              {source.citation} · {source.origin}
            </small>
            {source.quote && <q>{short(source.quote, 280)}</q>}
            {unverified && (
              <small className="citation-warning">
                {t(
                  "Estas palabras no aparecen tal cual en el pasaje citado: compruébalas en el documento.",
                )}
              </small>
            )}
          </>
        )}
        <small className="citation-hint">
          {source.kind === "web"
            ? t("Clic: abrir en el navegador")
            : source.kind === "text" || source.kind === "document"
              ? t("Clic: leer en el documento")
              : source.kind === "work" || source.kind === "bib"
                ? t("Clic: abrir en Zotero")
                : t("Clic: abrir la ficha")}
        </small>
      </span>
      {reading && (source.kind === "text" || source.kind === "document") && (
        <DocumentReader
          document={{ id: source.documentId, fileName: source.fileName }}
          page={source.kind === "text" ? source.page : null}
          onClose={() => setReading(false)}
          onOpenRecord={
            onOpenRecord
              ? () => {
                  setReading(false);
                  onOpenRecord(source.rowId);
                }
              : undefined
          }
        />
      )}
    </span>
  );
}
