// Restore points in Settings › Backups: the copies of the database taken
// automatically before operations the history cannot undo, and the way back
// to one of them when an import went to the wrong database or a property was
// deleted by mistake.
import { useCallback, useEffect, useState } from "react";
import { History, RotateCcw, Trash2 } from "lucide-react";
import { RESTORE_POINT_LABELS, type RestorePoint } from "../../shared/restorePoints";
import { formatNumber, useT } from "../i18n";
import { Button, Modal } from "./ui";
import type { Perform } from "./Properties";

/** What a point says, translated, with its database, property and count. */
export function useRestorePointLabel() {
  const t = useT();
  return (point: RestorePoint) =>
    t(RESTORE_POINT_LABELS[point.action] ?? "Punto de restauración")
      .replace("{s}", point.action === "restore" && point.subject ? new Date(point.subject).toLocaleString() : (point.subject ?? ""))
      .replace("{d}", point.database ?? "")
      .replace("{n}", formatNumber(point.count ?? 0, 0));
}

export function RestorePointsSection({ perform, busy }: { perform: Perform; busy: boolean }) {
  const t = useT();
  const label = useRestorePointLabel();
  const [points, setPoints] = useState<RestorePoint[] | null>(null);
  const [returning, setReturning] = useState<RestorePoint | null>(null);
  const load = useCallback(async () => setPoints(await window.imago.call("restorePointsList")), []);
  useEffect(() => {
    void load().catch(() => setPoints([]));
  }, [load]);
  return (
    <div className="stack restore-points" data-testid="restore-points">
      <h4>{t("Puntos de restauración")}</h4>
      <p className="hint">
        {t("Antes de eliminar una base de datos, una propiedad, registros o imágenes, cambiar el tipo de una propiedad, quitar opciones o importar imágenes, Imago guarda la base de datos tal como estaba. Si algo sale mal, vuelve a ese punto: los originales de las imágenes nunca se borran.")}
      </p>
      {points && !points.length && <p>{t("Todavía no hay puntos de restauración.")}</p>}
      {points?.map((point) => (
        <article className="settings-card restore-point" key={point.id} data-testid="restore-point">
          <History size={16} aria-hidden="true" />
          <div className="stack">
            <strong>{label(point)}</strong>
            <small>
              {new Date(point.createdAt).toLocaleString()} · {(point.bytes / 2 ** 20).toFixed(1)} MiB
            </small>
          </div>
          <div className="row">
            <Button disabled={busy} onClick={() => setReturning(point)} data-testid="restore-point-return">
              <RotateCcw size={14} />
              {t("Volver a este punto")}
            </Button>
            <Button
              icon
              disabled={busy}
              aria-label={t("Eliminar punto de restauración")}
              data-tooltip={t("Eliminar punto de restauración")}
              onClick={() =>
                void perform(async () => {
                  await window.imago.call("restorePointDelete", { id: point.id });
                  await load();
                })
              }
            >
              <Trash2 size={14} />
            </Button>
          </div>
        </article>
      ))}
      {returning && (
        <Modal icon={RotateCcw} title={t("Volver a un punto de restauración")} onClose={() => setReturning(null)}>
          <div className="modal-body">
            <h3>{label(returning)}</h3>
            <p>
              {t("La colección volverá a como estaba el {date}. Se perderán los cambios hechos desde entonces en registros, propiedades, bases de datos, etiquetas y anotaciones; tus ajustes no cambian.").replace(
                "{date}",
                new Date(returning.createdAt).toLocaleString(),
              )}
            </p>
            <p className="hint">{t("Antes se guarda un punto con el estado actual, así que también podrás deshacer esta vuelta.")}</p>
          </div>
          <footer>
            <Button onClick={() => setReturning(null)}>{t("Cancelar")}</Button>
            <Button
              primary
              data-testid="restore-point-confirm"
              onClick={() =>
                void perform(async () => {
                  const id = returning.id;
                  setReturning(null);
                  await window.imago.call("restorePointRestore", { id });
                  // Every view reads the collection again.
                  await window.imago.call("reloadInterface").catch(() => {});
                }, t("Colección devuelta al punto de restauración."))
              }
            >
              {t("Volver a este punto")}
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
