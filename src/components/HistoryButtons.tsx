// Undo and Redo for a scope of change batches. Each button says what it would
// change; anything larger than one value is confirmed first, so a bulk change
// made elsewhere (a merge, a whole column placed on the map) is never reverted
// by a click meant for something else.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Redo2, Undo2 } from "lucide-react";
import type { HistoryScope, HistoryStep } from "../../shared/imago";
import { formatNumber, uiLocale, useT } from "../i18n";
import { Button, Modal } from "./ui";
import { REDO_KEYS, UNDO_KEYS, useUndoKeys } from "../undoKeys";

type Direction = "undo" | "redo";

const KIND: Record<string, string> = {
  proposals: "propuestas aceptadas",
  cleanup: "Unificar valores",
  locate: "Situar los registros en el mapa",
  link: "datos del vínculo",
  ai: "relleno con IA",
  clear: "vaciado de celdas",
};

export function HistoryButtons({
  scope,
  databaseId,
  tick,
  perform,
  onDone,
}: {
  scope: HistoryScope;
  databaseId?: string;
  /** Changes whenever the collection may have changed. */
  tick: number;
  perform: (work: () => Promise<void>) => Promise<void>;
  onDone: (message: string, direction: Direction, step: HistoryStep) => void;
}) {
  const t = useT();
  const running = useRef(false);
  const [state, setState] = useState<{
    undo: HistoryStep | null;
    redo: HistoryStep | null;
  }>({ undo: null, redo: null });
  const [confirm, setConfirm] = useState<{
    direction: Direction;
    step: HistoryStep;
  } | null>(null);
  useEffect(() => {
    let live = true;
    void window.imago
      .call("historyState", { scope, databaseId })
      .then((s) => live && setState(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [scope, databaseId, tick]);

  const describe = (step: HistoryStep) => {
    const what = step.kind ? t(KIND[step.kind]) : t("edición");
    const columns = step.columns.length
      ? ` · ${step.columns.map((c) => `«${c}»`).join(", ")}`
      : "";
    const when = new Date(step.createdAt).toLocaleString(uiLocale(), {
      dateStyle: "medium",
      timeStyle: "short",
    });
    return `${formatNumber(step.changes, 0)} ${t(step.changes === 1 ? "cambio" : "cambios")}${columns} · ${what} · ${when}`;
  };
  const run = async (direction: Direction, step: HistoryStep) => {
    setConfirm(null);
    const n = await window.imago.call(direction, { scope, databaseId, batchId: step.id });
    if (n) onDone(`${formatNumber(n, 0)} ${t(direction === "undo" ? "cambios deshechos" : "cambios rehechos")}`, direction, step);
  };
  const choose = (direction: Direction, shown?: HistoryStep, confirmed = false) => {
    if (running.current) return;
    running.current = true;
    void perform(async () => {
      // The toolbar may still be fetching the new history when the shortcut is pressed.
      const step = shown ?? (await window.imago.call("historyState", { scope, databaseId }))[direction];
      if (!step) return;
      if (!confirmed && step.changes > 1 && step.kind !== "clear") setConfirm({ direction, step });
      else await run(direction, step);
    }).finally(() => { running.current = false; });
  };

  useUndoKeys({
    undo: () => { if (!confirm) choose("undo"); },
    redo: () => { if (!confirm) choose("redo"); },
  });

  return (
    <>
      <Button
        disabled={!state.undo}
        aria-keyshortcuts="Meta+Z Control+Z"
        data-tooltip={
          state.undo
            ? `${t("Deshacer")} (${UNDO_KEYS}): ${describe(state.undo)}`
            : t("No hay cambios que deshacer.")
        }
        onClick={() => state.undo && choose("undo", state.undo)}
      >
        <Undo2 size={14} />
        {t("Deshacer")}
      </Button>
      <Button
        disabled={!state.redo}
        aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
        data-tooltip={
          state.redo
            ? `${t("Rehacer")} (${REDO_KEYS}): ${describe(state.redo)}`
            : t("No hay cambios que rehacer.")
        }
        onClick={() => state.redo && choose("redo", state.redo)}
      >
        <Redo2 size={14} />
        {t("Rehacer")}
      </Button>
      {confirm &&
        // Outside the toolbar, whose button styles would otherwise reach it.
        createPortal(
          <Modal
            icon={confirm.direction === "undo" ? Undo2 : Redo2}
            title={t(confirm.direction === "undo" ? "Deshacer" : "Rehacer")}
            onClose={() => setConfirm(null)}
          >
            <div className="modal-body">
              <p>
                {t(
                  confirm.direction === "undo"
                    ? "Se devolverán los valores anteriores de este cambio:"
                    : "Se volverá a aplicar este cambio:",
                )}
              </p>
              <p>
                <strong>{describe(confirm.step)}</strong>
              </p>
            </div>
            <footer>
              <Button onClick={() => setConfirm(null)}>{t("Cancelar")}</Button>
              <Button primary onClick={() => choose(confirm.direction, confirm.step, true)}>
                {t(confirm.direction === "undo" ? "Deshacer" : "Rehacer")}
              </Button>
            </footer>
          </Modal>,
          document.body,
        )}
    </>
  );
}
