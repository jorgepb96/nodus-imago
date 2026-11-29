// The queued questions above the composer, adapted from Nodus'
// ResearchChatQueue: pause or resume, edit, delete and reorder by dragging
// or with the arrow keys.
import { useEffect, useState } from "react";
import { List, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { EFFORT_LABELS } from "../../../shared/chatReasoning";
import { useT } from "../../i18n";
import { chatQueue, type QueuedTurn } from "./chatQueueStore";

export function ChatQueue({
  queueKey,
  items,
  paused,
  editingId,
  error,
  onEdit,
}: {
  queueKey: string;
  items: QueuedTurn[];
  paused: boolean;
  editingId: string | null;
  error: string;
  onEdit: (item: QueuedTurn) => void;
}) {
  const t = useT();
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  useEffect(
    () => () => {
      chatQueue.change(queueKey, { draggingId: null });
    },
    [queueKey],
  );
  if (!items.length && !error) return null;
  return (
    <div className="chat-queue" data-testid="chat-queue">
      <div className="chat-queue-heading">
        <span>
          <List size={14} />
          {t("En cola ({n})").replace("{n}", String(items.length))}
        </span>
        <button type="button" onClick={() => chatQueue.change(queueKey, { paused: !paused, error: "" })}>
          {paused ? <Play size={13} /> : <Pause size={13} />}
          {t(paused ? "Reanudar cola" : "Pausar cola")}
        </button>
      </div>
      {error && (
        <p className="chat-error" role="alert">
          {t(error)}
        </p>
      )}
      <ol className="chat-queue-list" aria-label={t("Peticiones en cola")}>
        {items.map((item, index) => {
          const config = item.settings;
          const details = [
            config.concilium ? `Concilium (${config.concilium.models.length})` : config.model.model,
            t(config.mode === "extended" ? "Ampliado" : "Rápido"),
            !config.concilium && config.effort ? t(EFFORT_LABELS[config.effort]) : null,
            config.systemPromptName ?? "Default",
            config.viewIds.length ? t("{n} vistas").replace("{n}", String(config.viewIds.length)) : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li
              key={item.id}
              className={`${editingId === item.id ? "is-editing" : ""} ${dropTarget === item.id ? "is-drop-target" : ""}`}
              onDragOver={(event) => {
                if (!chatQueue.get(queueKey).draggingId) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget(item.id);
                const list = event.currentTarget.parentElement!;
                const bounds = list.getBoundingClientRect();
                if (event.clientY < bounds.top + 28) list.scrollTop -= 10;
                if (event.clientY > bounds.bottom - 28) list.scrollTop += 10;
              }}
              onDrop={(event) => {
                const id = chatQueue.get(queueKey).draggingId;
                if (!id) return;
                event.preventDefault();
                event.stopPropagation();
                chatQueue.move(queueKey, id, item.id);
                setDropTarget(null);
              }}
            >
              <button
                type="button"
                className="chat-queue-drag"
                draggable={!editingId}
                aria-label={`${t("Arrastrar para reordenar")} ${index + 1}`}
                data-tooltip={`${t("Arrastrar para reordenar")} · ↑/↓`}
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.setData("text/plain", item.id);
                  event.dataTransfer.effectAllowed = "move";
                  chatQueue.change(queueKey, { draggingId: item.id });
                }}
                onDragEnd={() => {
                  chatQueue.change(queueKey, { draggingId: null });
                  setDropTarget(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                  event.preventDefault();
                  const next = items[index + (event.key === "ArrowUp" ? -1 : 1)];
                  if (next) chatQueue.move(queueKey, item.id, next.id);
                }}
              >
                <span aria-hidden="true">⠿</span>
              </button>
              <span className="chat-queue-number">{index + 1}</span>
              <div className="chat-queue-copy">
                <p title={item.content}>{item.content}</p>
                <span title={details}>{details}</span>
              </div>
              <button type="button" data-tooltip={t("Editar petición")} aria-label={`${t("Editar petición")} ${index + 1}`} onClick={() => onEdit(item)}>
                <Pencil size={15} />
              </button>
              <button
                type="button"
                data-tooltip={t("Borrar petición")}
                aria-label={`${t("Borrar petición")} ${index + 1}`}
                onClick={() => chatQueue.change(queueKey, { deletingId: item.id })}
              >
                <Trash2 size={15} />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
