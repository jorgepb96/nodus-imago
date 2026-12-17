// The research chat's optional web search engine (SearXNG): a card in
// Settings › Local models, and a short notice in the chat when the globe is
// on and the engine is not installed. Off until the user downloads it; the
// download shows its progress and ends with «Listo para usar».
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  Globe,
  Pause,
  Play,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { WebSearchStatus } from "../../../shared/websearch";
import { useT } from "../../i18n";
import { Button, Modal } from "../ui";

const mb = (bytes: number) => Math.round(bytes / 1e6);

/** How far the installation is: the steps done, and the phase of the last one. */
function progressOf(
  installing: NonNullable<WebSearchStatus["installing"]>,
): number {
  const phase = installing.message ?? "";
  const within = /Listo/.test(phase)
    ? 1
    : /dependencias/.test(phase)
      ? 0.75
      : /Python/.test(phase)
        ? 0.4
        : /SearXNG/.test(phase)
          ? 0.15
          : 0;
  // The last step (the environment) is most of the work.
  const steps = Math.max(1, installing.total);
  const before =
    steps > 1 ? 0.25 * (Math.min(installing.done, steps - 1) / (steps - 1)) : 0;
  const last =
    installing.done >= steps - 1 ? within * (steps > 1 ? 0.75 : 1) : 0;
  return Math.min(1, before + last);
}

export function useWebSearchStatus() {
  const [status, setStatus] = useState<WebSearchStatus | null>(null);
  const load = useCallback(
    () =>
      window.imago
        .call("webSearchStatus")
        .then(setStatus)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    void load();
    return window.imago.onChange((scope) => {
      if (scope === "jobs") void load();
    });
  }, [load]);
  // While it installs, the progress is also read every second and a half:
  // the queue's notices are throttled and the last one may be missed.
  const busy = !!status?.installing && status.installing.state !== "failed";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [busy, load]);
  return [status, load] as const;
}

export function WebSearchEngine({
  variant,
  onDismiss,
}: {
  variant: "settings" | "chat";
  onDismiss?: () => void;
}) {
  const t = useT();
  const [status, load] = useWebSearchStatus();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justReady, setJustReady] = useState(false);
  const installing = status?.installing ?? null;
  useEffect(() => {
    if (installing) setJustReady(false);
  }, [installing]);
  const [wasInstalling, setWasInstalling] = useState(false);
  useEffect(() => {
    if (installing && installing.state !== "failed") setWasInstalling(true);
    else if (wasInstalling && status?.ready) {
      setWasInstalling(false);
      setJustReady(true);
    }
  }, [installing, status?.ready, wasInstalling]);
  if (!status || !status.available) return null;
  // In the chat the notice says only what is missing, and «Listo para usar» once.
  if (variant === "chat" && status.ready && !justReady) return null;
  const act = (run: () => Promise<unknown>) => {
    setError(null);
    void run()
      .then(load)
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      );
  };
  const install = () => act(() => window.imago.call("webSearchInstall"));
  const failed = installing?.state === "failed";
  const paused = installing?.state === "paused";
  const percent =
    installing && !failed ? Math.round(progressOf(installing) * 100) : 0;
  const progress = installing && !failed && (
    <div
      className="upscale-install-progress websearch-progress"
      data-testid="websearch-progress"
    >
      <span className="upscale-bar">
        <i style={{ width: `${Math.max(3, percent)}%` }} />
      </span>
      <small>
        {`${percent} % · `}
        {paused
          ? t("En pausa")
          : t(installing.message?.replace(/ · .*/, "") || "En cola")}
      </small>
    </div>
  );
  const controls = installing && !failed && (
    <Button
      onClick={() =>
        act(() =>
          paused
            ? window.imago.call("webSearchInstall")
            : window.imago.call("controlJob", {
                id: installing.id,
                action: "pause",
              }),
        )
      }
    >
      {paused ? <Play size={14} /> : <Pause size={14} />}
      {t(paused ? "Reanudar" : "Pausar")}
    </Button>
  );

  if (variant === "chat")
    return (
      <div
        className={`chat-websearch-notice${status.ready ? " is-ready" : ""}`}
        data-testid="websearch-notice"
        role="status"
      >
        {status.ready ? <CheckCircle2 size={16} /> : <Search size={16} />}
        <div>
          {status.ready ? (
            <strong>{t("Buscador web listo para usar")}</strong>
          ) : (
            <>
              <strong>
                {t(
                  "Para buscar también en la web general hay que descargar antes el buscador",
                )}
              </strong>
              <small>
                {t(
                  "Sin él, el chat busca en OpenAlex y Crossref y lee páginas. SearXNG se instala en este equipo (~{mb} MB) y solo se usa desde el chat.",
                ).replace("{mb}", String(mb(status.downloadBytes)))}
              </small>
            </>
          )}
          {progress}
          {(error || failed) && (
            <small className="citation-warning">
              {error ?? installing?.message}
            </small>
          )}
        </div>
        {!status.ready && !installing && (
          <Button primary onClick={install} data-testid="websearch-download">
            <Download size={14} />
            {t("Descargar")}
          </Button>
        )}
        {failed && (
          <Button primary onClick={install}>
            <Download size={14} />
            {t("Reintentar")}
          </Button>
        )}
        {controls}
        <button
          type="button"
          className="chat-websearch-close"
          aria-label={t("Cerrar")}
          onClick={() => (status.ready ? setJustReady(false) : onDismiss?.())}
        >
          <X size={14} />
        </button>
      </div>
    );

  return (
    <article className="model-card websearch-card" data-testid="websearch-card">
      <div className="row">
        <div className="model-icon">
          <Globe size={21} />
        </div>
        <div>
          <h3>{t("Buscador web · SearXNG")}</h3>
          <span className="muted">
            {t(
              "Para que el chat de investigación busque también en la web general (Dialnet, Google Scholar y otros) · AGPL-3.0",
            )}
          </span>
        </div>
        <span className="spacer" />
        <span className={"badge " + (status.ready ? "safe" : "")}>
          {t(
            status.ready
              ? "Listo para usar"
              : installing && !failed
                ? "Instalando…"
                : "No instalado",
          )}
        </span>
      </div>
      <p className="hint">
        {t(
          "Se instala en este equipo y solo responde a Imago. Se usa cuando activas «Buscar también en internet» en el chat; solo se envían las consultas del agente.",
        )}
      </p>
      <div className="model-details">
        <span>
          {t("Descarga")}: ~{mb(status.downloadBytes)} MB ·{" "}
          {t("Espacio necesario")}: ~{mb(status.diskBytes)} MB
        </span>
        {status.usedBytes > 0 && (
          <span>
            {t("Ocupa ahora")}: {mb(status.usedBytes)} MB
          </span>
        )}
      </div>
      {progress}
      {(error || failed) && (
        <p className="citation-warning">{error ?? installing?.message}</p>
      )}
      <div className="row wrap">
        {!status.ready && (!installing || failed) && (
          <Button primary onClick={install} data-testid="websearch-install">
            <Download size={14} />
            {t(failed ? "Reintentar" : "Descargar")}
          </Button>
        )}
        {controls}
        {(status.ready || status.usedBytes > 0) && (
          <Button className="danger" onClick={() => setConfirm(true)}>
            <Trash2 size={14} />
            {t("Eliminar")}
          </Button>
        )}
      </div>
      {confirm && (
        <Modal
          icon={Trash2}
          title={t("Eliminar el buscador web")}
          onClose={() => setConfirm(false)}
        >
          <div className="modal-body">
            <p>
              {t(
                "Se eliminará el buscador web de este equipo ({mb} MB). Podrás instalarlo de nuevo.",
              ).replace("{mb}", String(mb(status.usedBytes)))}
            </p>
          </div>
          <footer>
            <Button onClick={() => setConfirm(false)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              onClick={() => {
                setConfirm(false);
                act(() => window.imago.call("webSearchUninstall"));
              }}
            >
              <Trash2 size={14} />
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
    </article>
  );
}
