import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import type { UpdateStatus, UpdatePreferences } from "../../shared/updates";
import type { Perform } from "./Properties";
import { Button } from "./ui";
import { useT } from "../i18n";
import { updateStatusMessage, type UpdateInstallation } from "./UpdateBanner";
export function UpdateSettings({ installation, perform, onWhatsNew }: {
  installation: UpdateInstallation;
  perform: Perform;
  onWhatsNew?: () => void;
}) {
  const t = useT(),
    [state, setState] = useState<UpdateStatus | null>(null);
  const [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState("");
  // Notices published between releases: on by default, off stops the request.
  const [notices, setNotices] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () =>
      void window.imago
        .call("announcementsList")
        .then((s) => setNotices(s.enabled))
        .catch(() => {});
    read();
    return window.imago.onChange((scope) => {
      if (scope === "announcements") read();
    });
  }, []);
  const load = useCallback(
    async () => setState(await window.imago.call("updateStatus")),
    [],
  );
  useEffect(() => {
    void load();
    return window.imago.onChange((scope) => {
      if (scope !== "mcp") void load();
    });
  }, [load]);
  const action = (work: () => Promise<unknown>) =>
    void perform(async () => {
      await work();
      await load();
    });
  const configure = (patch: Partial<UpdatePreferences>) =>
    action(() =>
      window.imago.call("updateConfigure", { ...state!.preferences, ...patch }),
    );
  if (!state) return null;
  const installing = installation.requested || state.status === "installing" || state.status === "backing-up",
    busy = installing || state.status === "checking" || state.status === "downloading";
  return (
    <section className="settings-section stack">
      <h2>{t("Actualizaciones y novedades")}</h2>
      <p className="row">
        {t("Versión instalada")}: {state.currentVersion}
        {onWhatsNew && (
          <Button onClick={onWhatsNew} data-testid="whats-new-open">
            {t("Ver novedades")}
          </Button>
        )}
      </p>
      <label className="check-label">
        <input
          type="checkbox"
          disabled={busy}
          checked={state.preferences.automaticChecks}
          onChange={(e) => configure({ automaticChecks: e.target.checked })}
        />
        {t("Buscar actualizaciones automáticamente")}
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          disabled={busy}
          checked={state.preferences.autoDownload}
          onChange={(e) => configure({ autoDownload: e.target.checked })}
        />
        {t("Descargar automáticamente las versiones compatibles")}
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          disabled={installing}
          checked={state.preferences.beta}
          onChange={(e) => configure({ beta: e.target.checked })}
        />
        {t("Recibir versiones beta")}
      </label>
      <p className="hint">
        {t(
          "Las versiones estables son el canal predeterminado. No se instalan versiones anteriores ni se instala una actualización por el simple hecho de cerrar Imago.",
        )}
      </p>
      {notices !== null && (
        <>
          <label className="check-label">
            <input
              type="checkbox"
              checked={notices}
              data-testid="toggle-announcements"
              onChange={(e) =>
                void perform(async () => setNotices((await window.imago.call("announcementsConfigure", { enabled: e.target.checked })).enabled))
              }
            />
            {t("Recibir avisos de Imago")}
          </label>
          <p className="hint">
            {t(
              "Avisos publicados entre versiones (encuestas, incidencias conocidas, cambios importantes), en la campana de la cabecera. Se consulta un archivo público cada cuatro horas, sin enviar ningún identificador ni dato de tu colección. Al desactivarlo, Imago deja de hacer esa consulta.",
            )}
          </p>
        </>
      )}
      <div role="status">{updateStatusMessage(state, t, installation.requested)}</div>
      {state.backupWarning && (
        <p className="hint">
          {t("La copia previa no pudo completarse:")} {state.backupWarning}
        </p>
      )}
      {state.progress !== null && <progress value={state.progress} max={100} />}
      <div className="row wrap">
        <Button
          disabled={busy || state.status === "disabled"}
          onClick={() => action(() => window.imago.call("updateCheck"))}
        >
          <RefreshCw size={16} />
          {t("Comprobar actualizaciones")}
        </Button>
        {state.status === "available" && (
          <Button
            onClick={() => action(() => window.imago.call("updateDownload"))}
          >
            <Download size={16} />
            {t("Descargar actualización")}
          </Button>
        )}
        {state.status === "downloaded" && (
          <>
            <label>
              {t(
                "Contraseña de la copia previa (opcional si ya está guardada)",
              )}
              <input
                type="password"
                autoComplete="off"
                disabled={installing}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label>
              {t("Confirmar contraseña")}
              <input
                type="password"
                autoComplete="off"
                disabled={installing}
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
              />
            </label>
            <Button
              primary
              disabled={
                installing ||
                (!!(password || confirmation) &&
                  (password.trim().length < 8 || password !== confirmation))
              }
              onClick={() => void installation.request(password)}
            >
              {t("Instalar y reiniciar")}
            </Button>
          </>
        )}
      </div>
      <p className="hint">
        {t(
          "Antes de instalar se pausan los trabajos. Si las copias de seguridad están configuradas (Almacenamiento y copias), se crea antes una copia cifrada y verificada; para una beta es obligatoria.",
        )}
      </p>
    </section>
  );
}
