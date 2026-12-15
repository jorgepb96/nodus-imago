import { useId, useRef, useState } from "react";
import { ChevronDown, ClipboardCopy, ExternalLink, Github } from "lucide-react";
import { author } from "../../package.json";
import type { Commands } from "../../shared/imago";
import { useT } from "../i18n";
import { ImagoMark } from "./ImagoMark";
import { Button } from "./ui";

type Citation = NonNullable<Commands["latestCitation"]["result"]>;
const archivedCitation: Citation = {
  doi: "10.5281/zenodo.25202766",
  version: "0.18.0",
  year: "2026",
};
const projects = [
  {
    name: "Nodus Imago",
    url: "https://github.com/jorgepb96/nodus-imago",
    description: "Catálogo y análisis de colecciones visuales.",
  },
  {
    name: "Nodus Research",
    url: "https://github.com/jorgepb96/nodus-research",
    description: "Espacio de investigación local para conectar fuentes, notas e ideas.",
  },
  {
    name: "Nodus for Zotero",
    url: "https://github.com/jorgepb96/nodus-for-zotero",
    description: "Complemento para anotar, traducir y escuchar tus lecturas en Zotero.",
  },
];

export function ImagoAbout({ onError }: { onError: (message: string) => void }) {
  const t = useT(),
    id = useId(),
    panel = useRef<HTMLElement>(null),
    checkingCitation = useRef(false),
    [latest, setLatest] = useState<Citation | null>(null),
    [copied, setCopied] = useState(false);
  const { doi, version, year } = latest ?? archivedCitation,
    doiUrl = `https://doi.org/${doi}`,
    edition = t("Versión {version}").replace("{version}", version),
    reference = `Pérez Burgueño, J. (${year}). Nodus Imago (${edition}) [${t("Software")}]. Zenodo.`;

  const loadCitation = () => {
    if (panel.current?.matches(":popover-open")) return;
    setCopied(false);
    if (latest || checkingCitation.current) return;
    checkingCitation.current = true;
    void window.imago.call("latestCitation").then(setLatest).catch(() => {}).finally(() => {
      checkingCitation.current = false;
    });
  };
  const reportError = (error: unknown) =>
    onError(error instanceof Error ? error.message : String(error));
  const openLink = (url: string) =>
    void window.imago.call("openExternalLink", { url }).catch(reportError);
  // React 18 passes these native popover attributes through in lowercase.
  const triggerAttributes = { popovertarget: id };
  const panelAttributes = { popover: "auto" };

  return (
    <>
      <button
        {...triggerAttributes}
        type="button"
        className="nodus-vault-badge"
        aria-haspopup="dialog"
        aria-label={t("Acerca de Nodus Imago")}
        title={t("Acerca de Nodus Imago")}
        onClick={loadCitation}
      >
        <ImagoMark size={19} />
        IMAGO
        <ChevronDown className="imago-about-chevron" size={12} aria-hidden="true" />
      </button>
      <aside
        {...panelAttributes}
        ref={panel}
        id={id}
        className="imago-about"
        role="dialog"
        aria-label={t("Acerca de Nodus Imago")}
      >
        <div className="imago-about-body">
          <div className="imago-about-heading">
            <ImagoMark size={36} />
            <div>
              <h2>Nodus Imago</h2>
              <p>{author}</p>
            </div>
          </div>
          <div className="imago-about-citation">
            <div className="imago-about-doi">
              <a href={doiUrl} onClick={(event) => { event.preventDefault(); openLink(doiUrl); }}>
                <strong>DOI</strong>
                {doi}
                <ExternalLink size={12} aria-hidden="true" />
              </a>
              <span>{edition}</span>
            </div>
            <div className="imago-about-reference">
              <h3>{t("Cómo citar")}</h3>
              <p>{reference}</p>
              <Button
                type="button"
                onClick={() =>
                  void navigator.clipboard.writeText(`${reference} ${doiUrl}`)
                    .then(() => setCopied(true))
                    .catch(reportError)
                }
              >
                <ClipboardCopy size={14} aria-hidden="true" />
                <span aria-live="polite">{t(copied ? "Copiada" : "Copiar cita")}</span>
              </Button>
            </div>
          </div>
          <div className="imago-about-projects">
            <h3>{t("Repositorios")}</h3>
            {projects.map(({ name, url, description }) => (
              <a key={url} href={url} onClick={(event) => { event.preventDefault(); openLink(url); }}>
                <Github size={15} aria-hidden="true" />
                <span className="imago-about-project-copy">
                  <span>{name}</span>
                  <small>{t(description)}</small>
                </span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
      </aside>
    </>
  );
}
