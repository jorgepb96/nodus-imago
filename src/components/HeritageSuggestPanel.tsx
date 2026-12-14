import { useRef, useState, type ReactNode } from "react";
import { ExternalLink, Loader2, Pencil, Sparkles, Square, Trash2 } from "lucide-react";
import type { DatabaseColumn } from "../../shared/databases";
import type { ImageAnnotation } from "../../shared/imago";
import type { Region } from "../../shared/imageRotation";
import { foldText, type HeritageCandidate, type HeritageRegionSuggestion } from "../../shared/heritage";
import { regionOverlap } from "../../shared/visualTags";
import { uiLocale, useT } from "../i18n";
import { refreshHeritage } from "../heritageStore";
import { CriteriaSelect } from "./CriteriaSelect";
import { Button } from "./ui";
import { VisionModelPicker, type useVisionModels } from "./VisionModelPicker";
import { VisionProposalBoxes, type ProposalGeometry } from "./VisionProposalBoxes";

type Item = HeritageRegionSuggestion & {
  id: number;
  checked: boolean;
  editedLabel?: string;
  candidates?: HeritageCandidate[];
  chosen?: number;
};
const proposalLabel = ({ name, place, editedLabel }: Item) =>
  editedLabel ?? (place ? `${name} - ${place}` : name);
const sameElement = (a: HeritageRegionSuggestion, b: HeritageRegionSuggestion) =>
  a.optionId || b.optionId ? a.optionId === b.optionId : foldText(`${a.name} ${a.place ?? ""}`) === foldText(`${b.name} ${b.place ?? ""}`);

function WikidataCandidates({ candidates, chosen, onChange, disabled, open, onOpenChange }: {
  candidates: HeritageCandidate[];
  chosen: number | undefined;
  onChange: (choice: number) => void;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const number = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 4 });
  const details = candidates.map(({ link, location }) => {
    if (location?.length) return location.join(" · ");
    const at = link.coordinates;
    return at && Number.isFinite(at.latitude) && Number.isFinite(at.longitude)
      ? `${t("Coordenadas")} · ${number.format(at.latitude)} / ${number.format(at.longitude)}`
      : "";
  });
  const link = chosen === undefined ? null : candidates[chosen]?.link;
  return (
    <>
      <CriteriaSelect
        label={t("Candidato de Wikidata")}
        disabled={disabled}
        open={open}
        onOpenChange={onOpenChange}
        placeholder={t("Elegir candidato…")}
        values={chosen === undefined ? [] : [String(chosen)]}
        options={[
          ...candidates.map(({ link }, index) => ({
            value: String(index),
            label: `${link.label} (${link.id})`,
            description: [details[index], link.description].filter(Boolean).join("\n"),
          })),
          { value: "-1", label: t("Sin enlace a Wikidata") },
        ]}
        onChange={([value]) => onChange(Number(value))}
      />
      {link && (
        <Button type="button" icon aria-label={t("Abrir en el navegador")}
          onClick={() => void window.imago.call("openExternalLink", { url: link.uri })}>
          <ExternalLink size={12} />
        </Button>
      )}
      {chosen !== undefined && details[chosen] && <small className="heritage-candidate-location muted">{details[chosen]}</small>}
    </>
  );
}

export function HeritageSuggestPanel({
  column, assetId, dictionarySize, inCell, marks, active, catalogue, onModelChange, allowNew, onAllowNewChange,
  zones, drawing, onDraw, onRemoveZone, onAdded, onPreview, thumbnail, ...geometry
}: {
  column: DatabaseColumn;
  assetId: string;
  dictionarySize: number;
  inCell: string[];
  marks: ImageAnnotation[];
  active: boolean;
  catalogue: ReturnType<typeof useVisionModels>;
  onModelChange: (model: string) => void;
  allowNew: boolean;
  onAllowNewChange: (allow: boolean) => void;
  zones: Region[];
  drawing: boolean;
  onDraw: (on: boolean) => void;
  onRemoveZone: (index: number) => void;
  onAdded: () => Promise<void> | void;
  onPreview: (region: Region) => void;
  thumbnail: (region: Region) => ReactNode;
} & ProposalGeometry) {
  const t = useT();
  const [whole, setWhole] = useState(true);
  const [review, setReview] = useState<{ imageVersion: string; items: Item[]; searched: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<"suggest" | "save" | number | null>(null);
  const [openCandidates, setOpenCandidates] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const [saveMarks, setSaveMarks] = useState(true);
  const [editing, setEditing] = useState<{ id: number; label: string } | null>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const editedLabel = editing?.label.replace(/\s*[\r\n]+\s*/g, " ").trim();
  const items = review?.items.filter((item) => allowNew || item.optionId) ?? [];
  const chosen = items.filter((item) => item.checked);
  const update = (id: number, change: Partial<Item>) => {
    setReview((current) => current && { ...current, items: current.items.map((item) => item.id === id ? { ...item, ...change } : item) });
  };
  const closeEditor = () => {
    setEditing(null);
    editButton.current?.focus();
  };
  const saveLabel = (item: Item) => {
    if (!editedLabel) return;
    if (editedLabel !== proposalLabel(item)) {
      update(item.id, { editedLabel, candidates: undefined, chosen: undefined });
      setError(null);
    }
    closeEditor();
  };
  const feedback = error ?? catalogue.error;

  const analyze = async () => {
    const choice = catalogue.selected?.choice;
    if (!choice || busy || editing || (!whole && !zones.length) || (!dictionarySize && !allowNew)) return;
    onDraw(false);
    setBusy("suggest");
    setError(null);
    setAdded(null);
    try {
      const answer = await window.imago.call("heritageSuggest", { assetId, columnId: column.id, whole, zones, choice, allowNew });
      const results: Item[] = [];
      const previous = review?.imageVersion === answer.imageVersion ? review.items : [];
      const consumed = new Set<number>();
      let nextId = Math.max(0, ...previous.map((item) => item.id));
      const suggestions = answer.targets.flatMap((target) => target.suggestions)
        .sort((a, b) => Number(!a.box) - Number(!b.box));
      for (const suggestion of suggestions) {
        const box = suggestion.box;
        if (results.some((item) => sameElement(item, suggestion) &&
          (!box || !item.box || regionOverlap(item.box, box) >= 0.65))) continue;
        if (suggestion.optionId && inCell.includes(suggestion.optionId) &&
          (!box || marks.some((mark) => mark.optionId === suggestion.optionId && mark.kind !== "point" && regionOverlap(mark, box) >= 0.8))) continue;
        const prior = previous.find((item) => !consumed.has(item.id) && sameElement(item, suggestion) &&
          (!box || !item.box || regionOverlap(item.box, box) >= 0.6));
        if (prior) consumed.add(prior.id);
        results.push(prior ?? { ...suggestion, id: ++nextId, checked: !!suggestion.optionId && suggestion.confidence !== "low" });
      }
      results.sort((a, b) => Number(!a.box) - Number(!b.box));
      setReview({ imageVersion: answer.imageVersion, searched: answer.known, items: results.slice(0, 100) });
      setSelected(results.find((item) => item.box)?.id ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const lookup = async (item: Item) => {
    if (busy || editing) return;
    setBusy(item.id);
    setError(null);
    try {
      const [answer] = await window.imago.call("heritageCandidates", {
        items: [{ optionId: String(item.id), label: proposalLabel(item) }],
      });
      if (answer?.error) {
        setError(answer.error);
        return;
      }
      const candidates = answer?.candidates ?? [];
      update(item.id, { candidates });
      if (candidates.length) setOpenCandidates(item.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!review || !chosen.length || busy || editing) return;
    setBusy("save");
    setError(null);
    try {
      const count = await window.imago.call("heritageApplySuggestions", {
        columnId: column.id, assetId, imageVersion: review.imageVersion, allowNew,
        items: chosen.map(({ optionId, name, place, editedLabel, box, candidates, chosen: candidate }) => ({
          optionId, name: editedLabel ?? name, place: editedLabel === undefined ? place : null,
          box: saveMarks ? box : null, link: candidates?.[candidate ?? -1]?.link ?? null,
        })),
      });
      const saved = new Set(chosen.map((item) => item.id));
      setReview({ ...review, items: review.items.filter((item) => !saved.has(item.id)) });
      setAdded(count);
      refreshHeritage(column.id);
      await onAdded();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="viewer-tag-suggestions" data-testid="heritage-suggest">
      <VisionModelPicker catalogue={catalogue} disabled={!!busy} onChange={onModelChange} />
      <Button type="button" disabled={!!busy || !!editing || !catalogue.selected || (!whole && !zones.length) || (!allowNew && !dictionarySize)}
        onClick={() => void analyze()} data-testid="heritage-suggest-run">
        {busy === "suggest" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
        {t(busy === "suggest" ? "Analizando imagen…" : review ? "Volver a sugerir" : "Sugerir patrimonio")}
      </Button>
      <label className="check-label">
        <input type="checkbox" checked={allowNew} disabled={!!busy || !!editing} onChange={(event) => onAllowNewChange(event.target.checked)} />
        {t("Sugerir elementos fuera del diccionario")}
      </label>
      {!catalogue.loading && !catalogue.options.length && !catalogue.error && <p className="viewer-empty">{t("No hay modelos de visión disponibles. Comprueba los modelos instalados o tus proveedores de IA en Ajustes.")}</p>}
      {!dictionarySize && !allowNew && <p className="viewer-empty">{t("Añade elementos al diccionario o permite sugerencias fuera de él.")}</p>}
      {catalogue.selected?.remote && <small className="muted">{t("Al sugerir, se envían la imagen, el diccionario y el contexto de la ficha al proveedor del modelo.")}</small>}
      <div className="heritage-suggest-zones">
        <label className="check-label">
          <input type="checkbox" checked={whole} disabled={!!busy} onChange={(event) => setWhole(event.target.checked)} />
          {t("Imagen completa")}
        </label>
        {zones.map((_, i) => (
          <span className="heritage-zone-chip" key={i}>
            <Square size={11} /> {t("Zona")} {i + 1}
            <button type="button" aria-label={t("Quitar la zona")} disabled={!!busy} onClick={() => onRemoveZone(i)}><Trash2 size={11} /></button>
          </span>
        ))}
        <button type="button" className={`heritage-zone-draw${drawing ? " is-on" : ""}`} aria-pressed={drawing}
          disabled={!!busy || zones.length >= 6} onClick={() => onDraw(!drawing)}>
          <Square size={12} /> {t(drawing ? "Arrastra sobre la imagen…" : "Dibujar zona")}
        </button>
      </div>
      {feedback && <p className="annotation-error" role="alert">{t(feedback)}</p>}
      {review && review.searched < dictionarySize && <small className="muted">{t("Entradas consultadas del diccionario")} {review.searched}/{dictionarySize}</small>}
      {added !== null && <p className="viewer-empty" role="status">{t("Elementos añadidos: {n}").replace("{n}", String(added))}</p>}
      {review && !items.length && added === null && <p className="viewer-empty">{t("No hay propuestas nuevas para esta foto.")}</p>}
      {!!items.length && (
        <>
          <label className="check-label">
            <input type="checkbox" checked={items.length === chosen.length} disabled={!!busy} onChange={(event) => {
              const checked = event.target.checked;
              const shown = new Set(items.map((item) => item.id));
              setReview((current) => current && { ...current, items: current.items.map((item) => shown.has(item.id) ? { ...item, checked } : item) });
            }} />
            {t("Seleccionar todas")}
          </label>
          <ul className="viewer-tag-proposals">
            {items.map((item) => (
              <li className={item.id === selected ? "is-active" : ""} key={item.id}>
                {item.box && (
                  <button type="button" className="viewer-tag-proposal-crop" aria-label={t("Ver en la imagen")} onClick={() => {
                    setSelected(item.id);
                    onPreview(item.box!);
                  }}>{thumbnail(item.box)}</button>
                )}
                <div className="viewer-tag-proposal-choices heritage-proposal-content">
                  <label className="check-label heritage-proposal-title">
                    <input type="checkbox" checked={item.checked} disabled={!!busy} onChange={(event) => update(item.id, { checked: event.target.checked })} />
                    <span>{proposalLabel(item)}</span>
                  </label>
                  <div className="heritage-proposal-meta">
                    {!item.optionId && <small className="badge">{t("Nuevo")}</small>}
                    <small className="muted">{t(item.confidence === "high" ? "el modelo está seguro" : item.confidence === "low" ? "el modelo duda" : "probable")}</small>
                    {!item.optionId && (
                      <button type="button" className="heritage-proposal-edit"
                        aria-label={t("Editar nombre propuesto")} data-tooltip={t("Editar nombre propuesto")}
                        aria-expanded={editing?.id === item.id}
                        disabled={!!busy || (!!editing && editing.id !== item.id)}
                        onClick={(event) => {
                          if (editing?.id === item.id) return closeEditor();
                          editButton.current = event.currentTarget;
                          setEditing({ id: item.id, label: proposalLabel(item) });
                        }}>
                        <Pencil size={14} />
                      </button>
                    )}
                  </div>
                  {editing?.id === item.id && (
                    <form className="heritage-proposal-editor" onSubmit={(event) => {
                      event.preventDefault();
                      saveLabel(item);
                    }} onKeyDown={(event) => {
                      if (event.key !== "Escape") return;
                      event.preventDefault();
                      event.stopPropagation();
                      closeEditor();
                    }}>
                      <textarea aria-label={t("Nombre propuesto")} autoFocus rows={2} maxLength={500}
                        value={editing.label} onChange={(event) => setEditing({ id: item.id, label: event.target.value })} />
                      <div>
                        <Button type="button" onClick={closeEditor}>{t("Cancelar")}</Button>
                        <Button type="submit" primary disabled={!editedLabel}>{t("Guardar")}</Button>
                      </div>
                    </form>
                  )}
                  {!item.optionId && editing?.id !== item.id && (
                    <div className="heritage-suggestion-link">
                      {item.candidates ? (
                        item.candidates.length ? (
                          <WikidataCandidates candidates={item.candidates} disabled={!!busy || !!editing} chosen={item.chosen}
                            open={active && openCandidates === item.id} onOpenChange={(open) => setOpenCandidates(open ? item.id : null)}
                            onChange={(chosen) => update(item.id, { chosen })} />
                        ) : <small className="muted" role="status">{t("Sin candidatos en Wikidata: se creará sin enlace.")}</small>
                      ) : (
                        <button type="button" className="heritage-zone-draw" disabled={!!busy || !!editing}
                          aria-busy={busy === item.id} onClick={() => void lookup(item)}>
                          {busy === item.id && <Loader2 className="spin" size={13} aria-hidden="true" />}
                          {t(busy === item.id ? "Buscando en Wikidata…" : "Buscar en Wikidata")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {items.some((item) => item.box) && (
            <>
              {geometry.showBoxes && <small className="muted">{t("Arrastra el recuadro sugerido o sus bordes para ajustarlo.")}</small>}
              <label className="check-label">
                <input type="checkbox" checked={saveMarks} disabled={!!busy} onChange={(event) => setSaveMarks(event.target.checked)} />
                {t("Guardar cada zona como marca del elemento")}
              </label>
            </>
          )}
          <Button type="button" primary disabled={!chosen.length || !!busy || !!editing} onClick={() => void apply()} data-testid="heritage-suggest-apply">
            {busy === "save" && <Loader2 size={14} className="spin" />}
            {t("Añadir seleccionados")} ({chosen.length})
          </Button>
        </>
      )}
      {active && (
        <VisionProposalBoxes {...geometry} busy={!!busy} testId="viewer-heritage-proposal-box"
          boxes={items.flatMap((item) => item.box ? [{ id: item.id, region: item.box }] : [])}
          selected={selected} onSelect={setSelected} onChange={(id, box) => update(id, { box })} />
      )}
    </div>
  );
}
