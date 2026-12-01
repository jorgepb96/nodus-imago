import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CircleCheck, ListPlus, Loader2, Sparkle, Sparkles } from "lucide-react";
import type { ModelChoice } from "../../shared/aiConfig";
import type { DatabaseColumn } from "../../shared/databases";
import type { Region } from "../../shared/imageRotation";
import { mergeVisualTagReview, type VisualTagReviewItem, type VisualTagSuggestion } from "../../shared/visualTags";
import { useT } from "../i18n";
import { OptionIcon } from "./DatabaseIcon";
import { VisionModelPicker, type useVisionModels } from "./VisionModelPicker";
import { Button } from "./ui";
import { VisionProposalBoxes, type ProposalGeometry } from "./VisionProposalBoxes";

type Review = {
  imageVersion: string;
  choice: ModelChoice;
  regions: VisualTagReviewItem[];
};
export function VisualTagSuggestions({
  assetId, dictionary, catalogue, onModelChange, onApplied, onPreview, thumbnail, describe,
  active, stage, showBoxes, position, point, reshape, undoVersion, queueNext, inQueue = false,
}: {
  assetId: string;
  dictionary: DatabaseColumn | null;
  catalogue: ReturnType<typeof useVisionModels>;
  onModelChange: (model: string) => void;
  onApplied: () => Promise<void>;
  onPreview: (region: VisualTagSuggestion) => void;
  /** The region's crop, framed in the colour of its first tag. */
  thumbnail: (region: VisualTagSuggestion, color: string | undefined) => ReactNode;
  /** How each tag looks in the viewer: its label, colour and icon. */
  describe: (optionIds: string[]) => { key: string; label: string; color: string; icon: string | null }[];
  active: boolean;
  undoVersion: number;
  /** Queues the analysis of the next images not yet reviewed; how many were queued. */
  queueNext?: (count: number, choice: ModelChoice) => Promise<number>;
  /** This image is waiting in an AI tag queue or being analysed. */
  inQueue?: boolean;
} & ProposalGeometry) {
  const t = useT();
  const [busy, setBusy] = useState<"suggest" | "apply" | "queue" | "discard" | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [activeRegion, setActiveRegion] = useState<number | null>(null);
  const approvalBatches = useRef<Map<number, string[]>[]>([]);
  const handledUndo = useRef(undoVersion);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const [queueCount, setQueueCount] = useState(10);
  const [queued, setQueued] = useState<number | null>(null);
  // Suggestions kept for this image (a queued analysis, or an earlier run)
  // are ready for review on arrival, also when the queue reaches it later.
  const showReview = !!review;
  const dictionaryId = dictionary?.id;
  useEffect(() => {
    if (!active || !dictionaryId || showReview) return;
    let current = true;
    const load = () => void window.imago.call("visualTagStoredSuggestions", { assetId, dictionaryId }).then((stored) => {
      if (!current || !stored) return;
      const regions: VisualTagReviewItem[] = stored.regions.map(({ region, applied }, index) => ({
        id: index + 1, region, detected: region, choice: stored.choice, applied,
        checked: region.optionIds.filter((tag) => !applied.includes(tag)), newTags: [],
      }));
      setReview((now) => now ?? { imageVersion: stored.imageVersion, choice: stored.choice, regions });
      setActiveRegion((id) => id ?? regions.find((item) => item.applied.length < item.region.optionIds.length)?.id ?? null);
    }, () => {});
    load();
    // Notifications that arrive together keep the widest scope, so a queued
    // analysis finishing beside an edit comes as «data».
    const unsubscribe = window.imago.onChange((scope) => { if (!scope || scope === "jobs" || scope === "data") load(); });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [active, assetId, dictionaryId, showReview, inQueue]);
  const { selected } = catalogue;
  const feedback = error ?? catalogue.error;
  const look = (id: string) => describe([id])[0];
  const checkedCount = review?.regions.reduce((count, item) => count + item.checked.length, 0) ?? 0;
  const pendingCount = review?.regions.reduce((count, { region, applied }) => count + region.optionIds.length - applied.length, 0) ?? 0;
  const allChecked = pendingCount > 0 && checkedCount === pendingCount;
  const changeRegion = (id: number, update: (item: VisualTagReviewItem) => VisualTagReviewItem) =>
    setReview((current) => current && { ...current, regions: current.regions.map((item) => item.id === id ? update(item) : item) });

  useEffect(() => {
    if (undoVersion === handledUndo.current) return;
    handledUndo.current = undoVersion;
    const batch = approvalBatches.current.pop();
    if (!batch) return;
    setReview((current) => current && ({
      ...current,
      regions: current.regions.map((item) => {
        const tags = batch.get(item.id);
        return tags ? { ...item, checked: [...new Set([...item.checked, ...tags])], applied: item.applied.filter((tag) => !tags.includes(tag)) } : item;
      }),
    }));
    setAdded(null);
  }, [undoVersion]);

  const suggest = async () => {
    if (!dictionary?.options.length || !selected || busy) return;
    const { choice } = selected;
    setBusy("suggest");
    setError(null);
    setAdded(null);
    try {
      const answer = await window.imago.call("visualTagSuggest", { assetId, dictionaryId: dictionary.id, choice });
      const previous = review?.imageVersion === answer.imageVersion ? review : null;
      const regions = mergeVisualTagReview(previous?.regions ?? [], answer.regions, choice, !!previous);
      setReview({ imageVersion: answer.imageVersion, choice, regions });
      if (!previous) approvalBatches.current = [];
      setActiveRegion((id) => regions.some((item) => item.id === id && item.applied.length < item.region.optionIds.length)
        ? id : regions.find((item) => item.applied.length < item.region.optionIds.length)?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!dictionary || !review || !checkedCount || busy) return;
    setBusy("apply");
    setError(null);
    try {
      const count = await window.imago.call("visualTagApplySuggestions", {
        assetId, dictionaryId: dictionary.id, imageVersion: review.imageVersion, choice: review.choice,
        regions: review.regions.flatMap(({ region, checked, choice }) =>
          checked.length ? [{ ...region, choice, optionIds: region.optionIds.filter((id) => checked.includes(id)) }] : [],
        ),
      });
      if (count) approvalBatches.current.push(new Map(review.regions.filter((item) => item.checked.length).map((item) => [item.id, item.checked])));
      const regions = review.regions.map((item) => ({
        ...item, applied: [...item.applied, ...item.checked], checked: [],
      }));
      setReview({ ...review, regions });
      if (!regions.some((item) => item.id === activeRegion && item.applied.length < item.region.optionIds.length)) {
        setActiveRegion(regions.find((item) => item.applied.length < item.region.optionIds.length)?.id ?? null);
      }
      setAdded(count);
      if (count) await onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  /** Forgets this image's suggestions; the tags already added stay. */
  const discard = async () => {
    if (!dictionary || !review || busy) return;
    setBusy("discard");
    setError(null);
    try {
      await window.imago.call("visualTagDiscardSuggestions", { assetId, dictionaryId: dictionary.id });
      approvalBatches.current = [];
      setActiveRegion(null);
      setAdded(null);
      setReview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="viewer-tag-suggestions" data-testid="viewer-tag-suggestions">
      <VisionModelPicker catalogue={catalogue} onChange={onModelChange} disabled={!!busy} />
      <Button type="button" disabled={!selected || !dictionary?.options.length || !!busy} onClick={() => void suggest()} data-testid="viewer-tag-suggest-run">
        {busy === "suggest" ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
        {t(busy === "suggest" ? "Analizando imagen…" : review ? "Volver a sugerir" : "Sugerir etiquetas")}
      </Button>
      {!catalogue.loading && !catalogue.options.length && !catalogue.error && <p className="viewer-empty">{t("No hay modelos de visión disponibles. Comprueba los modelos instalados o tus proveedores de IA en Ajustes.")}</p>}
      {!dictionary?.options.length && <p className="viewer-empty">{t("Elige un diccionario activo que contenga etiquetas.")}</p>}
      {selected?.remote && <small className="muted">{t("Al sugerir, se envían la imagen y el diccionario al proveedor del modelo.")}</small>}
      {queueNext && selected && !!dictionary?.options.length && (
        <div className="viewer-tag-queue">
          <select
            aria-label={t("Imágenes que analizar en segundo plano")}
            value={queueCount}
            disabled={!!busy}
            onChange={(e) => setQueueCount(Number(e.target.value))}
          >
            {[5, 10, 25, 50, 100].map((n) => (
              <option key={n} value={n}>{t("Las {n} siguientes sin revisar").replace("{n}", String(n))}</option>
            ))}
          </select>
          <Button
            type="button"
            disabled={!!busy}
            data-tooltip={t("Analiza en segundo plano las siguientes imágenes sin revisar de la lista; sus sugerencias te esperarán aquí al llegar a cada una.")}
            data-testid="viewer-tag-queue"
            onClick={() => {
              setBusy("queue");
              setError(null);
              void queueNext(queueCount, selected.choice).then(setQueued, (err) => setError(err instanceof Error ? err.message : String(err)))
                .finally(() => setBusy(null));
            }}
          >
            {busy === "queue" ? <Loader2 size={14} className="spin" /> : <ListPlus size={14} />}
            {t("Encolar")}
          </Button>
        </div>
      )}
      {queued !== null && (
        <p className="viewer-empty" role="status">
          {queued
            ? t("Se analizarán {n} imágenes en segundo plano. Sigue la tarea en la cola de IA.").replace("{n}", String(queued))
            : t("No quedan imágenes sin revisar después de esta.")}
        </p>
      )}
      {inQueue && !review && busy !== "suggest" && (
        <p className="viewer-empty viewer-tag-queued" role="status" data-testid="viewer-tag-queued">
          <Loader2 size={13} className="spin" aria-hidden="true" />
          {t("En la cola de IA: las sugerencias aparecerán aquí en cuanto se analice esta imagen.")}
        </p>
      )}
      {feedback && <p className="annotation-error" role="alert">{t(feedback)}</p>}
      {added !== null && (
        <p className="viewer-empty" role="status">
          {added === 1
            ? t("Se ha guardado una región.")
            : added ? t("Se han guardado {n} regiones.").replace("{n}", String(added)) : t("Las regiones seleccionadas ya estaban etiquetadas.")}
        </p>
      )}
      {review && !review.regions.length && <p className="viewer-empty">{t("El modelo no identificó etiquetas del diccionario en esta imagen.")}</p>}
      {!!review?.regions.length && (
        <>
          <label className="check-label">
            <input
              type="checkbox"
              checked={allChecked}
              disabled={!!busy || !pendingCount}
              onChange={(e) => {
                const check = e.target.checked;
                setReview({ ...review, regions: review.regions.map((item) => ({
                  ...item, checked: check ? item.region.optionIds.filter((tag) => !item.applied.includes(tag)) : [],
                })) });
              }}
            />
            {t("Seleccionar todas")}
          </label>
          <ul className="viewer-tag-proposals">
            {review.regions.map(({ id: regionId, region, checked, applied, newTags }, index) => (
              <li key={regionId} className={regionId === activeRegion ? "is-active" : ""}>
                <button type="button" className="viewer-tag-proposal-crop" aria-label={t("Ver región sugerida {n}").replace("{n}", String(index + 1))} onClick={() => {
                  setActiveRegion(regionId);
                  onPreview(region);
                }}>
                  {thumbnail(region, look(region.optionIds[0])?.color)}
                </button>
                <div className="viewer-tag-proposal-choices">
                  {region.optionIds.map((id) => (
                    <label className="check-label" key={id}>
                      <input
                        type="checkbox"
                        checked={checked.includes(id) || applied.includes(id)}
                        disabled={!!busy || applied.includes(id)}
                        onChange={(e) => {
                          const next = e.target.checked ? [...checked, id] : checked.filter((tag) => tag !== id);
                          changeRegion(regionId, (item) => ({ ...item, checked: next }));
                        }}
                      />
                      <span className="viewer-tag-name" style={{ "--chip": look(id)?.color } as CSSProperties}>
                        <OptionIcon value={look(id)?.icon ?? null} size={11} />
                        {look(id)?.label ?? id}
                      </span>
                      {applied.includes(id) ? (
                        <span className="viewer-tag-proposal-state is-saved" role="img" aria-label={t("Ya guardada en la imagen")} data-tooltip={t("Ya guardada en la imagen")}>
                          <CircleCheck size={14} />
                        </span>
                      ) : newTags.includes(id) && (
                        <span className="viewer-tag-proposal-state is-new" role="img" aria-label={t("Nueva en el último análisis")} data-tooltip={t("Nueva en el último análisis")}>
                          <Sparkle size={13} />
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {showBoxes && review.regions.some((item) => item.id === activeRegion && item.applied.length < item.region.optionIds.length) && (
            <small className="muted">{t("Arrastra el recuadro sugerido o sus bordes para ajustarlo.")}</small>
          )}
          <div className="viewer-tag-suggest-actions">
            <Button type="button" primary disabled={!checkedCount || !!busy} onClick={() => void apply()} data-testid="viewer-tag-suggest-apply">
              {busy === "apply" && <Loader2 size={14} className="spin" />}
              {t("Añadir selección")} ({checkedCount})
            </Button>
            <Button
              type="button"
              disabled={!pendingCount || !!busy}
              data-tooltip={t("Descarta las sugerencias de la IA para esta imagen. Las etiquetas ya añadidas se mantienen.")}
              onClick={() => void discard()}
              data-testid="viewer-tag-suggest-discard"
            >
              {busy === "discard" && <Loader2 size={14} className="spin" />}
              {t("Descartar")}
            </Button>
          </div>
        </>
      )}
      {active && review && (
        <VisionProposalBoxes
          stage={stage} showBoxes={showBoxes} position={position} point={point} reshape={reshape}
          boxes={review.regions.filter(({ region, applied }) => applied.length < region.optionIds.length)
            .map((item) => ({ ...item, colors: describe(item.region.optionIds).map(({ color }) => color) }))}
          selected={activeRegion} onSelect={setActiveRegion} busy={!!busy}
          onChange={(id, region) => changeRegion(id, (item) => ({ ...item, region: { ...item.region, ...region } }))}
        />
      )}
    </div>
  );
}
