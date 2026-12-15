// The record's title in the panel's header: a click turns it into a field.
// Enter or leaving the field saves, Escape keeps the title as it was.
import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { useT } from "../i18n";

export function RecordTitle({ title, value, onSave }: {
  /** The title as shown. */
  title: string;
  /** The stored value of the title property. */
  value: string | null;
  onSave: (value: string | null) => void;
}) {
  const t = useT(),
    [editing, setEditing] = useState(false);
  if (editing)
    return (
      <TitleField
        value={value ?? ""}
        onDone={(next) => {
          setEditing(false);
          if (next !== null) onSave(next || null);
        }}
      />
    );
  return (
    <strong>
      <button
        type="button"
        className="record-title-button"
        data-testid="record-title"
        aria-label={`${t("Editar el título")} · ${title}`}
        data-tooltip={t("Editar el título")}
        onClick={() => setEditing(true)}
      >
        <span>{title || t("Sin título")}</span>
        <Pencil size={12} aria-hidden="true" />
      </button>
    </strong>
  );
}

function TitleField({ value, onDone }: {
  value: string;
  /** The new title, or null when nothing changed. */
  onDone: (next: string | null) => void;
}) {
  const t = useT(),
    [draft, setDraft] = useState(value),
    input = useRef<HTMLInputElement>(null),
    done = useRef(false),
    // Read when the field goes away, whatever the last render was.
    latest = useRef({ draft, value, onDone });
  useEffect(() => {
    latest.current = { draft, value, onDone };
  });
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = latest.current.draft.trim();
    latest.current.onDone(keep && next !== latest.current.value ? next : null);
  };
  useEffect(() => {
    done.current = false;
    input.current?.select();
    // A click outside closes the panel before the field loses focus.
    return () => {
      if (latest.current.draft.trim() !== latest.current.value) finish(true);
    };
  }, []);
  return (
    <input
      ref={input}
      autoFocus
      className="record-title-input"
      data-testid="record-title-input"
      aria-label={t("Título")}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
    />
  );
}
