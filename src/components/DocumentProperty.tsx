// A «Documentos» property in the record panel: each document with where its
// conversion stands, the reader of its Markdown, the original in the system's
// own application, and «Añadir documento».
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Copy, ExternalLink, FilePlus, FileText, RotateCcw, SquareStack, X } from "lucide-react";
import type { DatabaseColumn } from "../../shared/databases";
import type { RecordRow } from "../../shared/imago";
import { PAGE_ANCHOR, type DocumentText, type RecordDocument } from "../../shared/documents";
import { Button, Modal, Spinner } from "./ui";
import { ChatMarkdown } from "./chat/ChatMarkdown";
import type { Perform } from "./Properties";
import { useT } from "../i18n";
import "./chat/chat.css";

const converting = (d: RecordDocument) => d.state === "pending" || d.state === "running";

function useLiveDocuments(row: RecordRow, columnId: string) {
  const [documents, setDocuments] = useState<RecordDocument[]>(
    () => (row.documents ?? []).filter((d) => d.columnId === columnId),
  );
  useEffect(() => {
    setDocuments((row.documents ?? []).filter((d) => d.columnId === columnId));
  }, [row, columnId]);
  const refresh = useCallback(async () => {
    const fresh = await window.imago.call("getRow", { id: row.id }).catch(() => null);
    if (fresh) setDocuments((fresh.documents ?? []).filter((d) => d.columnId === columnId));
  }, [row.id, columnId]);
  // While a document converts, its progress follows the task queue.
  const busy = documents.some(converting);
  const last = useRef(0);
  useEffect(() => {
    if (!busy) return;
    return window.imago.onChange((scope) => {
      if (scope !== "jobs" && scope !== "data") return;
      if (Date.now() - last.current < 1000) return;
      last.current = Date.now();
      void refresh();
    });
  }, [busy, refresh]);
  return { documents, refresh };
}

function DocumentStatus({ document }: { document: RecordDocument }) {
  const t = useT();
  if (document.state === "failed")
    return <small className="document-status error">{document.error ? t(document.error) : t("No se pudo convertir.")}</small>;
  if (document.state === "pending") return <small className="document-status">{t("En cola")}</small>;
  if (document.state === "running")
    return (
      <small className="document-status">
        {document.pages
          ? `${t("Leyendo")} · ${document.donePages.toLocaleString()} / ${document.pages.toLocaleString()} ${t("págs.")}`
          : t("Leyendo…")}
      </small>
    );
  return (
    <small className="document-status">
      {document.pages && document.format === "pdf" ? `${document.pages.toLocaleString()} ${t("págs.")}` : t("Texto listo")}
      {document.unreadPages > 0 && ` · ${document.unreadPages.toLocaleString()} ${t("sin leer")}`}
    </small>
  );
}

export function DocumentProperty({
  column,
  row,
  perform,
}: {
  column: DatabaseColumn;
  row: RecordRow;
  perform: Perform;
}) {
  const t = useT();
  const { documents, refresh } = useLiveDocuments(row, column.id);
  const [reading, setReading] = useState<RecordDocument | null>(null);
  return (
    <div className="record-property-documents">
      {documents.length ? (
        <ul>
          {documents.map((document) => (
            <li key={document.id}>
              <button
                type="button"
                className="record-property-document"
                disabled={document.state !== "done"}
                onClick={() => setReading(document)}
                data-tooltip={document.state === "done" ? t("Leer el texto") : undefined}
              >
                <FileText size={16} aria-hidden="true" />
                <span>
                  <span className="document-name">{document.fileName}</span>
                  <DocumentStatus document={document} />
                </span>
              </button>
              {document.state === "failed" && (
                <Button icon aria-label={t("Volver a convertir")} data-tooltip={t("Volver a convertir")}
                  onClick={() => perform(async () => {
                    await window.imago.call("convertDocumentAgain", { id: document.id });
                    await refresh();
                  })}>
                  <RotateCcw size={14} />
                </Button>
              )}
              <Button icon aria-label={`${t("Abrir el original")} · ${document.fileName}`} data-tooltip={t("Abrir el original")}
                onClick={() => perform(() => window.imago.call("openDocument", { id: document.id }))}>
                <ExternalLink size={14} />
              </Button>
              <Button icon aria-label={`${t("Quitar del registro")} · ${document.fileName}`} data-tooltip={t("Quitar del registro")}
                onClick={() => {
                  if (!window.confirm(t("¿Quitar este documento del registro? Si ningún otro registro lo usa, su texto convertido se pierde."))) return;
                  void perform(async () => {
                    await window.imago.call("deleteDocument", { id: document.id });
                    await refresh();
                  });
                }}>
                <X size={14} />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <span className="muted">—</span>
      )}
      <Button type="button" onClick={() => perform(async () => {
        const job = await window.imago.call("addDocuments", { rowId: row.id, columnId: column.id });
        if (job) await refresh();
      })}>
        <FilePlus size={14} /> {t("Añadir documento")}
      </Button>
      {reading && <DocumentReader document={reading} onClose={() => setReading(null)} />}
    </div>
  );
}

type Segment = { page: number | null; label: string | null; markdown: string; plate: boolean; unread: boolean };

/** The Markdown cut at its page anchors, each part with its page. */
function segments(markdown: string): Segment[] {
  const out: Segment[] = [];
  let cursor = 0,
    current: { page: number | null; label: string | null } = { page: null, label: null };
  const push = (text: string) => {
    const plate = text.includes("<!-- plate -->"),
      unread = text.includes("<!-- unread -->");
    const clean = text.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (clean || plate || unread || current.page !== null) out.push({ ...current, markdown: clean, plate, unread });
  };
  for (const match of markdown.matchAll(PAGE_ANCHOR)) {
    push(markdown.slice(cursor, match.index));
    current = { page: Number(match[1]), label: match[2] ?? null };
    cursor = match.index! + match[0].length;
  }
  push(markdown.slice(cursor));
  return out;
}

const PAGES_PER_STEP = 20;

/** The Markdown of a document, page by page, with its page numbers. */
export function DocumentReader({
  document,
  page,
  onClose,
  onOpenRecord,
}: {
  document: Pick<RecordDocument, "id" | "fileName">;
  /** File page to open at (a search result, a citation). */
  page?: number | null;
  onClose: () => void;
  /** Opens the record the document belongs to, when the reader was opened from elsewhere. */
  onOpenRecord?: () => void;
}) {
  const t = useT();
  const pagesRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<DocumentText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGES_PER_STEP);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    window.imago
      .call("documentText", { id: document.id })
      .then((result) => !cancelled && setText(result))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [document.id]);
  const parts = useMemo(() => (text ? segments(text.markdown) : []), [text]);
  // The first part of the page asked for, shown and scrolled to once loaded.
  const target = useMemo(
    () => (page == null ? -1 : parts.findIndex((part) => part.page !== null && part.page >= page)),
    [parts, page],
  );
  useEffect(() => {
    if (target < 0) return;
    setShown((n) => Math.max(n, target + PAGES_PER_STEP));
    requestAnimationFrame(() =>
      pagesRef.current?.querySelector(`[data-part="${target}"]`)?.scrollIntoView({ block: "start" }),
    );
  }, [target]);
  return (
    <Modal title={document.fileName} icon={BookOpen} onClose={onClose} wide>
      <div className="document-reader">
        {error ? (
          <p className="error">{t(error)}</p>
        ) : !text ? (
          <Spinner />
        ) : (
          <>
            <div className="document-reader-bar">
              <small className="muted">
                {text.pages && text.format === "pdf" ? `${text.pages.toLocaleString()} ${t("págs.")}` : ""}
              </small>
              {onOpenRecord && (
                <Button type="button" onClick={onOpenRecord}>
                  <SquareStack size={14} /> {t("Abrir la ficha")}
                </Button>
              )}
              <Button type="button" onClick={() => {
                void navigator.clipboard.writeText(text.markdown).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}>
                <Copy size={14} /> {t(copied ? "Copiado" : "Copiar Markdown")}
              </Button>
            </div>
            <div className="document-reader-pages" ref={pagesRef}>
              {parts.slice(0, shown).map((part, i) => (
                <section key={i} data-part={i} className={i === target ? "document-page target" : "document-page"}>
                  {part.page !== null && (
                    <div className="document-page-label">
                      {part.label ? `p. ${part.label}` : `${t("pág.")} ${part.page}`}
                      {part.label && <span className="muted"> · {t("PDF")} {part.page}</span>}
                    </div>
                  )}
                  {part.plate && <div className="document-page-note">{t("Lámina")}</div>}
                  {part.unread && (
                    <div className="document-page-note">{t("Página escaneada sin leer: este equipo no tiene todavía un motor de OCR para ella.")}</div>
                  )}
                  {part.markdown && <ChatMarkdown text={part.markdown} />}
                </section>
              ))}
            </div>
            {shown < parts.length && (
              <Button type="button" onClick={() => setShown((n) => n + PAGES_PER_STEP)}>
                {t("Mostrar más")} ({(parts.length - shown).toLocaleString()})
              </Button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
