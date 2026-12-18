// Saves the open conversation as a file: Markdown, PDF or structured JSON,
// with its references or without them.
import { useRef, useState } from "react";
import { Braces, Download, FileText, FileType, Loader2, Quote } from "lucide-react";
import type { DatabaseSummary } from "../../../shared/databases";
import { chatHtml, chatJson, chatMarkdown } from "../../../shared/chatExport";
import { uiLocale, useT } from "../../i18n";
import { HeaderBalloon } from "./HeaderBalloon";

const FORMATS = [
  { id: "markdown", label: "Markdown", detail: "Texto con formato, para editores y notas", Icon: FileText },
  { id: "pdf", label: "PDF", detail: "Para leer, imprimir o compartir", Icon: FileType },
  { id: "json", label: "JSON", detail: "Datos estructurados, para procesarlos", Icon: Braces },
] as const;
type Format = (typeof FORMATS)[number]["id"];
const KEY = "imago.chat.exportReferences";

export function ChatExport({ conversationId, databases, disabled }: { conversationId: string | null; databases: DatabaseSummary[]; disabled: boolean }) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [references, setReferences] = useState(() => localStorage.getItem(KEY) !== "false");
  const [busy, setBusy] = useState<Format | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const save = async (format: Format) => {
    if (!conversationId) return;
    setBusy(format);
    setSaved("");
    setError("");
    try {
      const conversation = await window.imago.call("chatGet", { id: conversationId });
      const input = {
        conversation,
        databases: conversation.databaseIds.flatMap((id) => databases.find((d) => d.id === id)?.name ?? []),
        references,
        t,
        locale: uiLocale(),
      };
      const fileName = conversation.title.trim().slice(0, 120) || "Chat";
      const file =
        format === "pdf"
          ? (await window.imago.call("methodologyPdf", { html: chatHtml(input), fileName, annex: null }))?.file
          : await window.imago.call("saveText", {
              fileName,
              format: format === "json" ? "json" : "md",
              text: format === "json" ? chatJson(input) : chatMarkdown(input),
            });
      if (file) setSaved(file.split(/[\\/]/).pop()!);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="chat-tool-trigger"
        data-testid="chat-export-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tooltip={t("Exportar la conversación")}
        disabled={disabled || !conversationId}
        onClick={() => {
          setSaved("");
          setError("");
          setOpen(!open);
        }}
      >
        <Download size={15} />
        <span>{t("Exportar")}</span>
      </button>
      <HeaderBalloon
        open={open && !!conversationId}
        anchor={trigger}
        onClose={() => setOpen(false)}
        icon={<Download size={18} />}
        title={t("Exportar la conversación")}
        testId="chat-export"
        width={360}
      >
        <div className="header-balloon-checks">
          <label className={`header-balloon-check ${references ? "is-on" : ""}`}>
            <input
              type="checkbox"
              checked={references}
              data-testid="chat-export-references"
              onChange={(event) => {
                setReferences(event.target.checked);
                localStorage.setItem(KEY, String(event.target.checked));
              }}
            />
            <Quote size={14} />
            <span>
              <strong>{t("Incluir referencias")}</strong>
              <small>{t("Numeradas, con la lista de fuentes al final")}</small>
            </span>
          </label>
        </div>
        <p className="header-balloon-section-label">{t("Guardar como")}</p>
        {FORMATS.map(({ id, label, detail, Icon }) => (
          <button key={id} type="button" className="header-balloon-row chat-export-format" data-testid={`chat-export-${id}`} disabled={!!busy} onClick={() => void save(id)}>
            <span className="header-balloon-row-icon">{busy === id ? <Loader2 size={15} className="spin" /> : <Icon size={15} />}</span>
            <span className="header-balloon-row-text">
              <strong>{label}</strong>
              <small>{t(detail)}</small>
            </span>
          </button>
        ))}
        {saved && (
          <p className="chat-export-saved" role="status">
            {t("Guardado en")} {saved}
          </p>
        )}
        {error && (
          <p className="header-balloon-error" role="alert">
            {t(error)}
          </p>
        )}
      </HeaderBalloon>
    </>
  );
}
