// The conversation's system prompt, adapted from Nodus'
// ResearchSystemPromptControl: a balloon listing Default and the user's
// prompts, one active per conversation, with an editor and a confirmation
// before deleting. The app's own rules stay in force under any prompt.
import { useRef, useState } from "react";
import { Brain, Check, ChevronDown, Layers, Pencil, Plus, Trash2 } from "lucide-react";
import { CHAT_PROMPT_NAME_LIMIT, CHAT_PROMPT_TEXT_LIMIT, type ChatSystemPrompt } from "../../../shared/chat";
import { formatNumber, useT } from "../../i18n";
import { Button, Modal } from "../ui";
import { BalloonSearch, HeaderBalloon, fold } from "./HeaderBalloon";

export function SystemPromptControl({
  prompts,
  selectedId,
  disabled,
  compact,
  onSelect,
  refresh,
}: {
  prompts: ChatSystemPrompt[];
  selectedId: string | null;
  disabled: boolean;
  compact: boolean;
  onSelect: (id: string | null) => void;
  refresh: () => Promise<unknown>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ChatSystemPrompt | "new" | null>(null);
  const [deleting, setDeleting] = useState<ChatSystemPrompt | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = prompts.find((prompt) => prompt.id === selectedId);
  const listed = prompts.filter((prompt) => fold(`${prompt.name} ${prompt.instructions}`).includes(fold(query)));
  const row = (prompt: ChatSystemPrompt | null) => {
    const id = prompt?.id ?? null;
    const active = (selected?.id ?? null) === id;
    const name = prompt?.name ?? "Default";
    return (
      <div key={id ?? "default"} role="listitem" className={`header-balloon-row ${active ? "is-active" : ""}`} data-testid={`chat-prompt-${id ?? "default"}`}>
        <span className="header-balloon-row-icon">{prompt ? <Brain size={15} /> : <Layers size={15} />}</span>
        <span className="header-balloon-row-text">
          <strong>{name}</strong>
          <small>{prompt?.instructions ?? t("Prompt original de Imago")}</small>
        </span>
        <button
          type="button"
          className={`header-balloon-chip ${active ? "is-on" : ""}`}
          aria-pressed={active}
          disabled={disabled || active}
          aria-label={`${active ? t("Activo") : t("Activar")}: ${name}`}
          onClick={() => onSelect(id)}
        >
          {active && <Check size={13} />}
          {active ? t("Activo") : t("Activar")}
        </button>
        {prompt && (
          <button type="button" className="header-balloon-icon-button" aria-label={`${t("Editar")}: ${name}`} data-tooltip={t("Editar")} onClick={() => setEditing(prompt)}>
            <Pencil size={15} />
          </button>
        )}
        {prompt && (
          <button
            type="button"
            className="header-balloon-icon-button is-danger"
            aria-label={`${t("Eliminar prompt")}: ${name}`}
            data-tooltip={t("Eliminar prompt")}
            onClick={() => setDeleting(prompt)}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`chat-tool-trigger ${selected ? "is-active" : ""}`}
        data-testid="chat-prompt-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("System prompt")}: ${selected?.name ?? "Default"}`}
        data-tooltip={`${t("System prompt")}: ${selected?.name ?? "Default"}`}
        onClick={() => {
          if (!open) void refresh().catch((e) => setError(String(e?.message ?? e)));
          setOpen(!open);
        }}
      >
        <Brain size={15} />
        {!compact && <span>{t("System prompt")}</span>}
        <ChevronDown size={13} />
      </button>
      <HeaderBalloon
        open={open}
        anchor={trigger}
        onClose={() => {
          if (!editing && !deleting) setOpen(false);
        }}
        width={440}
        icon={<Brain size={18} />}
        title={t("System prompts")}
        meta={selected?.name ?? "Default"}
        testId="chat-prompt-panel"
        footer={
          <button type="button" className="header-balloon-new" onClick={() => setEditing("new")}>
            <Plus size={14} />
            {t("Nuevo prompt")}
          </button>
        }
      >
        <p className="header-balloon-intro">{t("Elige cómo quieres que te acompañe el asistente.")}</p>
        {prompts.length > 5 && <BalloonSearch value={query} onChange={setQuery} placeholder={t("Buscar prompts")} />}
        <div role="list" aria-label={t("Prompts guardados")}>
          {!query && row(null)}
          {listed.map((prompt) => row(prompt))}
          {!listed.length && query && <p className="header-balloon-empty">{t("No hay prompts que coincidan.")}</p>}
        </div>
        {!prompts.length && <p className="header-balloon-empty">{t("Crea un prompt para personalizar tus conversaciones.")}</p>}
        {error && (
          <p className="header-balloon-error" role="alert">
            {t(error)}
          </p>
        )}
      </HeaderBalloon>
      {editing && (
        <PromptEditor
          prompt={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (saved, isNew) => {
            await refresh();
            // A new prompt is what the user wants to use next.
            if (isNew && !disabled) onSelect(saved.id);
          }}
        />
      )}
      {deleting && (
        <Modal icon={Trash2} title={t("Eliminar prompt")} onClose={() => setDeleting(null)}>
          <div className="modal-body">
            <p>
              <strong>{deleting.name}</strong>
            </p>
            <p>{t("¿Eliminar este prompt? Las conversaciones que lo usan volverán a Default.")}</p>
          </div>
          <footer>
            <Button onClick={() => setDeleting(null)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              onClick={() =>
                void (async () => {
                  const id = deleting.id;
                  setDeleting(null);
                  await window.imago.call("chatPromptDelete", { id });
                  if (selectedId === id) onSelect(null);
                  await refresh();
                })().catch((e) => setError(String(e?.message ?? e)))
              }
            >
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
    </>
  );
}

/** One prompt's name and instructions, with Cancel and Save always in view. */
function PromptEditor({
  prompt,
  onClose,
  onSaved,
}: {
  prompt: ChatSystemPrompt | null;
  onClose: () => void;
  onSaved: (prompt: ChatSystemPrompt, isNew: boolean) => Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(prompt?.name ?? "");
  const [instructions, setInstructions] = useState(prompt?.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const saved = await window.imago.call("chatPromptSave", { ...(prompt ? { id: prompt.id } : {}), name, instructions });
      await onSaved(saved, !prompt);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <Modal icon={Brain} title={prompt ? t("Editar prompt") : t("Nuevo prompt")} onClose={() => !busy && onClose()} wide>
      <div className="modal-body chat-prompt-editor">
        <div className="chat-prompt-contract">
          <Check size={16} />
          <div>
            <strong>{t("Las capacidades de Imago siguen activas")}</strong>
            <p>{t("Los datos que lee, el plan, los cálculos y los gráficos conservan sus reglas. Tus instrucciones personalizan el enfoque, no sustituyen estas capacidades.")}</p>
          </div>
        </div>
        <label className="chat-prompt-field">
          {t("Nombre del prompt")}
          <input
            autoFocus
            maxLength={CHAT_PROMPT_NAME_LIMIT}
            disabled={busy}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("Por ejemplo: Revisor crítico")}
          />
        </label>
        <label className="chat-prompt-field">
          {t("Instrucciones personalizadas")}
          <textarea
            maxLength={CHAT_PROMPT_TEXT_LIMIT}
            disabled={busy}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={t("Define el rol, el tono y la estructura que prefieres para las respuestas.")}
          />
          <small>
            {formatNumber(instructions.length, 0)} / {formatNumber(CHAT_PROMPT_TEXT_LIMIT, 0)}
          </small>
        </label>
        {error && (
          <p className="header-balloon-error" role="alert">
            {t(error)}
          </p>
        )}
      </div>
      <footer>
        <Button disabled={busy} onClick={onClose}>
          {t("Cancelar")}
        </Button>
        <Button primary disabled={busy || !name.trim() || !instructions.trim()} onClick={() => void save()}>
          {busy ? t("Guardando…") : t("Guardar")}
        </Button>
      </footer>
    </Modal>
  );
}
