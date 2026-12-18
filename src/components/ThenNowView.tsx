// «Antes y ahora»: two or more photographs of one place — an old one from a
// collection, a recent one from a collection, a file or Wikimedia Commons —
// aligned on the first, compared live, and composed into a finished image.
// The composition is saved as it changes; the images are only ever read.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Blend,
  Columns2,
  Crosshair,
  Download,
  Eye,
  Film,
  FolderOpen,
  Globe,
  History,
  ImageIcon,
  ImagePlus,
  Plus,
  Redo2,
  ScanSearch,
  SquareSplitHorizontal,
  Star,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import type { DatabaseSummary } from "../../shared/databases";
import type { Settings } from "../../shared/imago";
import type { CommonsPhoto } from "../../shared/commons";
import {
  DEFAULT_COMPARE,
  DEFAULT_DESIGN,
  MAX_LAYERS,
  OUTPUT_SIZES,
  alignKind,
  chronology,
  commonArea,
  creditsLine,
  cutoutBounds,
  cutoutPath,
  insideCutout,
  simplifyOutline,
  designArea,
  designLayout,
  layerTransforms,
  residuals,
  yearsLine,
  type CompareMode,
  type CompareSettings,
  type Cutout,
  type DesignSettings,
  type DesignTemplate,
  type FontStyle,
  type FrameStyle,
  type LayerSource,
  type PointPair,
  type Pt,
  type ThenNowComposition,
  type ThenNowImage,
  type ThenNowLayer,
  type ThenNowSummary,
} from "../../shared/thenNow";
import { useT } from "../i18n";
import { Button, Modal } from "./ui";
import { ImagePicker } from "./CompareView";
import { SectionSideResize, useSectionSideWidth } from "./SectionSide";
import { REDO_KEYS, UNDO_KEYS, useUndoKeys } from "../undoKeys";
import { CommonsPicker, CompareStage, ExportThenNow, PointPane, fit, useBox, type PanePoint } from "./ThenNowParts";

type Step = "align" | "compare" | "design";
/** Where an image goes: the old one, the recent one, one more, or in place of one. */
type Slot = "then" | "now" | "add" | `replace:${number}`;
/** A composition is named after the place, when the record has one, and the old image. */
const defaultName = (img: ThenNowImage | null | undefined) => [img?.place?.name, img?.caption].filter(Boolean).join(" · ");
/** The title of the finished image: the place, or what the old image is. */
const defaultTitle = (img: ThenNowImage | null | undefined, fallback: string) => img?.place?.name || img?.caption || fallback;
const keyOf = (s: LayerSource) => (s.kind === "asset" ? `a:${s.assetId}` : `f:${s.hash}`);
const newId = () => Math.random().toString(36).slice(2, 10);

/** The session, kept while the app is open: leaving the section and coming back finds it as it was. */
const memory: { comp: ThenNowComposition | null; step: Step } = { comp: null, step: "align" };
const session = `t${Math.random().toString(36).slice(2, 10)}`;

const MODES: { id: CompareMode; label: string; icon: React.ReactNode; many?: boolean }[] = [
  { id: "divider", label: "Divisor", icon: <SquareSplitHorizontal size={14} /> },
  { id: "opacity", label: "Transparencia", icon: <Blend size={14} /> },
  { id: "lens", label: "Lupa", icon: <ScanSearch size={14} /> },
  { id: "blink", label: "Parpadeo", icon: <Eye size={14} /> },
  { id: "side", label: "Lado a lado", icon: <Columns2 size={14} /> },
  { id: "sequence", label: "Secuencia", icon: <Film size={14} />, many: true },
];
const TEMPLATES: { id: DesignTemplate; label: string; help: string }[] = [
  { id: "divider", label: "Divisor", help: "Una imagen partida por una línea." },
  { id: "diptych", label: "Díptico", help: "Las dos, una junto a otra." },
  { id: "window", label: "Ventana al pasado", help: "La actual con una ventana a la antigua." },
  { id: "fade", label: "Fundido", help: "Un degradado suave de una a otra." },
  { id: "grid", label: "Mosaico", help: "Todas las imágenes en cuadrícula." },
  { id: "strip", label: "Tira cronológica", help: "Todas en fila, sobre una línea de tiempo." },
  { id: "cutout", label: "Recorte superpuesto", help: "Solo una parte de una imagen sobre la otra: la gente de antes en la calle de hoy." },
];
const SHAPES: { id: Cutout["shape"]; label: string }[] = [
  { id: "rect", label: "Rectángulo" },
  { id: "ellipse", label: "Óvalo" },
  { id: "lasso", label: "A mano alzada" },
];
const FRAMES: { id: FrameStyle; label: string }[] = [
  { id: "none", label: "Sin marco" },
  { id: "line", label: "Filete" },
  { id: "mat", label: "Paspartú" },
  { id: "polaroid", label: "Polaroid" },
  { id: "archive", label: "Ficha de archivo" },
  { id: "dark", label: "Oscuro" },
];
const FONTS: { id: FontStyle; label: string }[] = [
  { id: "serif", label: "Con serifa" },
  { id: "sans", label: "Sin serifa" },
  { id: "mono", label: "Máquina de escribir" },
];
const ALIGN_LABELS: Record<ReturnType<typeof alignKind>, string> = {
  none: "Sin alinear",
  move: "Solo desplazada",
  similarity: "Posición, tamaño y giro",
  affine: "Posición, tamaño, giro y estiramiento",
  perspective: "Perspectiva corregida",
};

/** A small drawing of each template, for its button. */
function TemplateIcon({ id }: { id: DesignTemplate }) {
  const old = "var(--tn-old)",
    now = "var(--tn-now)";
  return (
    <svg viewBox="0 0 48 34" aria-hidden className="tn-template-icon">
      {id === "divider" && (
        <>
          <rect x="2" y="2" width="22" height="30" fill={old} />
          <rect x="24" y="2" width="22" height="30" fill={now} />
          <line x1="24" y1="2" x2="24" y2="32" stroke="#fff" strokeWidth="1.5" />
        </>
      )}
      {id === "diptych" && (
        <>
          <rect x="2" y="6" width="21" height="22" fill={old} />
          <rect x="25" y="6" width="21" height="22" fill={now} />
        </>
      )}
      {id === "window" && (
        <>
          <rect x="2" y="2" width="44" height="30" fill={now} />
          <rect x="15" y="8" width="17" height="15" fill={old} stroke="#fff" strokeWidth="1.5" />
        </>
      )}
      {id === "fade" && (
        <>
          <defs>
            <linearGradient id="tn-fade">
              <stop offset="0.25" stopColor={old} />
              <stop offset="0.75" stopColor={now} />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="44" height="30" fill="url(#tn-fade)" />
        </>
      )}
      {id === "grid" && [0, 1, 2, 3].map((i) => <rect key={i} x={2 + (i % 2) * 23} y={2 + Math.floor(i / 2) * 16} width="21" height="14" fill={i % 2 ? now : old} />)}
      {id === "cutout" && (
        <>
          <rect x="2" y="2" width="44" height="30" fill={now} />
          <path d="M9 31 C8 22 12 16 17 15 C23 14 27 19 31 18 C35 17 38 23 37 31 Z" fill={old} opacity="0.9" stroke="#fff" strokeWidth="1" strokeDasharray="2 1.5" />
        </>
      )}
      {id === "strip" && (
        <>
          {[0, 1, 2].map((i) => (
            <rect key={i} x={2 + i * 15.3} y="4" width="13.5" height="16" fill={i === 2 ? now : old} />
          ))}
          <line x1="8" y1="27" x2="40" y2="27" stroke="currentColor" strokeWidth="1" />
          {[0, 1, 2].map((i) => (
            <circle key={i} cx={8.7 + i * 15.3} cy="27" r="1.8" fill="currentColor" />
          ))}
        </>
      )}
    </svg>
  );
}

/** The compositions kept, newest first. */
function SavedList({
  compact,
  list,
  images,
  current,
  onOpen,
  onDelete,
}: {
  compact: boolean;
  list: ThenNowSummary[];
  images: Record<string, ThenNowImage | null>;
  current: string | null;
  onOpen: (id: string) => void;
  onDelete: (c: ThenNowSummary) => void;
}) {
  const t = useT();
  if (!list.length) return null;
  return (
    <section className={`tn-saved ${compact ? "is-compact" : ""}`} data-testid="then-now-saved">
      <h2>{t("Mis composiciones")}</h2>
      <ul>
        {list.map((c) => {
          const cover = c.cover ? images[keyOf(c.cover)] : null;
          return (
            <li key={c.id} className={current === c.id ? "is-selected" : ""}>
              <button type="button" onClick={() => onOpen(c.id)}>
                {cover ? <img src={cover.url} alt="" /> : <span className="tn-saved-blank" />}
                <span>
                  <strong>{c.name || t("Sin título")}</strong>
                  <small>{c.layers === 1 ? t("1 imagen") : t("{n} imágenes").replace("{n}", String(c.layers))}</small>
                </span>
              </button>
              <button type="button" className="tn-saved-delete" aria-label={t("Eliminar")} data-tooltip={t("Eliminar")} onClick={() => onDelete(c)}>
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ThenNowView({
  settings,
  databases,
  seed,
  onSeedUsed,
  onDropTarget,
}: {
  settings: Settings;
  databases: DatabaseSummary[];
  /** Start from this record image (and, from the map, a Commons photograph). */
  seed: { assetId: string; photo?: CommonsPhoto | null } | null;
  onSeedUsed: () => void;
  /** Where dropped files go, while this section is shown. */
  onDropTarget: (target: string) => void;
}) {
  const t = useT();
  const api = window.imago;
  const [sideWidth, resizeSide] = useSectionSideWidth();
  const [comp, setComp] = useState<ThenNowComposition | null>(memory.comp);
  const [images, setImages] = useState<Record<string, ThenNowImage | null>>({});
  const [step, setStep] = useState<Step>(memory.step);
  const [list, setList] = useState<ThenNowSummary[]>([]);
  const [picking, setPicking] = useState<Slot | null>(null);
  const [commonsFor, setCommonsFor] = useState<Slot | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [alignLayer, setAlignLayer] = useState(1);
  const [pending, setPending] = useState<{ side: "ref" | "img"; pt: Pt } | null>(null);
  const [selectedPair, setSelectedPair] = useState<number | null>(null);
  const [check, setCheck] = useState<CompareSettings>({ ...DEFAULT_COMPARE, mode: "opacity", crop: false });
  const [refining, setRefining] = useState(false);
  const [past, setPast] = useState<ThenNowLayer[][]>([]);
  const [future, setFuture] = useState<ThenNowLayer[][]>([]);
  const [preview, setPreview] = useState<{ url: string; width: number; height: number } | null>(null);
  const [rendering, setRendering] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState<ThenNowSummary | null>(null);
  const [dropOver, setDropOver] = useState<Slot | null>(null);
  const saved = useRef<string>("");
  const saving = useRef<Promise<unknown> | null>(null);
  const previewSeq = useRef(0);
  useEffect(() => {
    memory.comp = comp;
    memory.step = step;
  });

  const layers = useMemo(() => comp?.layers ?? [], [comp?.layers]);
  const n = layers.length;
  const ready = n >= 2;
  const transforms = useMemo(() => layerTransforms(layers), [layers]);
  const url = (l: ThenNowLayer | undefined) => (l ? (images[keyOf(l.source)]?.url ?? "") : "");
  const urls = layers.map((l) => url(l));
  const reference = images[layers[0] ? keyOf(layers[0].source) : ""] ?? null;

  // ---------------------------------------------------------------- loading
  const loadList = useCallback(async () => {
    const all = await api.call("thenNowList");
    setList(all);
    const covers = all.flatMap((c) => (c.cover ? [c.cover] : [])).slice(0, 60);
    const found = covers.length ? await api.call("thenNowImages", { sources: covers }) : [];
    setImages((current) => {
      const next = { ...current };
      covers.forEach((s, i) => (next[keyOf(s)] = found[i] ?? null));
      return next;
    });
  }, [api]);
  useEffect(() => void loadList().catch(() => {}), [loadList]);
  // What the page needs to show each layer.
  useEffect(() => {
    const missing = layers.map((l) => l.source).filter((s) => !(keyOf(s) in images));
    if (!missing.length) return;
    void api.call("thenNowImages", { sources: missing }).then((found) =>
      setImages((current) => {
        const next = { ...current };
        missing.forEach((s, i) => (next[keyOf(s)] = found[i] ?? null));
        return next;
      }),
    );
  }, [api, layers, images]);
  // Saved a moment after each change, once it compares something (two images or more).
  useEffect(() => {
    if (!comp || comp.layers.length < 2) return;
    const body = JSON.stringify({ name: comp.name, layers: comp.layers, compare: comp.compare, design: comp.design });
    if (body === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = body;
      const { createdAt: _c, updatedAt: _u, id, ...rest } = comp;
      void _c, void _u;
      const run = (saving.current ?? Promise.resolve())
        .then(() => api.call("thenNowSave", { ...rest, id: id || memory.comp?.id || null }))
        .then((r) => {
          setComp((current) => (current && !current.id ? { ...current, id: r.id, createdAt: r.createdAt, updatedAt: r.updatedAt } : current));
          if (memory.comp && !memory.comp.id) memory.comp = { ...memory.comp, id: r.id };
          void loadList();
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      saving.current = run;
    }, 500);
    return () => clearTimeout(timer);
  }, [api, comp, loadList]);

  // Leaving the section saves what was changed a moment ago and not saved yet.
  const unsaved = useRef<ThenNowComposition | null>(null);
  useEffect(() => {
    unsaved.current = comp;
  });
  useEffect(
    () => () => {
      const c = unsaved.current;
      if (!c || c.layers.length < 2) return;
      const body = JSON.stringify({ name: c.name, layers: c.layers, compare: c.compare, design: c.design });
      if (body === saved.current) return;
      const { createdAt: _c, updatedAt: _u, id, ...rest } = c;
      void _c, void _u;
      void (saving.current ?? Promise.resolve()).then(() => api.call("thenNowSave", { ...rest, id: id || memory.comp?.id || null })).catch(() => {});
    },
    [api],
  );

  // ---------------------------------------------------------------- changes
  const update = (patch: (c: ThenNowComposition) => ThenNowComposition) => setComp((c) => (c ? patch(c) : c));
  const setCompare = (patch: Partial<CompareSettings>) => update((c) => ({ ...c, compare: { ...c.compare, ...patch } }));
  const setDesign = (patch: Partial<DesignSettings>) => update((c) => ({ ...c, design: { ...c.design, ...patch } }));
  /** Layer changes that can be undone (points, order). */
  const changeLayers = (next: ThenNowLayer[]) => {
    if (!comp) return;
    setPast((p) => [...p.slice(-60), comp.layers]);
    setFuture([]);
    update((c) => ({ ...c, layers: next }));
  };
  const undo = () => {
    if (!comp || !past.length) return;
    setFuture((f) => [comp.layers, ...f]);
    update((c) => ({ ...c, layers: past[past.length - 1] }));
    setPast(past.slice(0, -1));
    setPending(null);
  };
  const redo = () => {
    if (!comp || !future.length) return;
    setPast((p) => [...p, comp.layers]);
    update((c) => ({ ...c, layers: future[0] }));
    setFuture(future.slice(1));
  };
  useUndoKeys({ undo, redo, enabled: !!comp && step === "align" });

  /** The default name follows the reference image; one the user wrote stays. */
  const nameAfter = (c: ThenNowComposition, layersNext: ThenNowLayer[], known: typeof images) => {
    const [before, after] = [c.layers[0], layersNext[0]].map((l) => l && keyOf(l.source));
    if (!before || before === after || c.name !== defaultName(known[before])) return c.name;
    return after ? defaultName(known[after]) : "";
  };
  /** The indices compared reset to the first two when the layers change. */
  const reindex = (c: ThenNowComposition, layersNext: ThenNowLayer[], known = images): ThenNowComposition => ({
    ...c,
    name: nameAfter(c, layersNext, known),
    layers: layersNext,
    compare: { ...c.compare, a: 0, b: Math.min(1, layersNext.length - 1), time: 0 },
    design: {
      ...c.design,
      a: 0,
      b: Math.min(1, layersNext.length - 1),
      template: layersNext.length < 3 && (c.design.template === "grid" || c.design.template === "strip") ? "divider" : c.design.template,
    },
  });
  const layerFrom = (img: ThenNowImage): ThenNowLayer => ({
    id: newId(),
    source: img.source,
    width: img.width,
    height: img.height,
    label: img.label,
    caption: img.caption,
    credit: img.credit,
    points: [],
  });
  /** Adds images where they were asked for. */
  const place = async (sources: LayerSource[], slot: Slot) => {
    if (!sources.length) return;
    setError(null);
    const found = await api.call("thenNowImages", { sources });
    const arrived = Object.fromEntries(sources.map((s, i) => [keyOf(s), found[i] ?? null]));
    setImages((current) => ({ ...current, ...arrived }));
    const added = found.filter((x): x is ThenNowImage => !!x).map(layerFrom);
    if (!added.length) return;
    const base: ThenNowComposition =
      comp ?? { id: "", name: "", layers: [], compare: { ...DEFAULT_COMPARE }, design: { ...DEFAULT_DESIGN }, createdAt: "", updatedAt: "" };
    let next = [...base.layers];
    if (slot === "then") {
      // A new reference: the alignments made on the old one no longer hold.
      next = next.length ? [added[0], ...next.slice(1).map((l) => ({ ...l, points: [] }))] : [added[0]];
      if (base.layers.some((l) => l.points.length)) setNotice("Has cambiado la imagen de referencia: hay que volver a alinear las demás.");
      next.push(...added.slice(1));
    } else if (slot === "now" && next.length >= 2) next = [next[0], added[0], ...next.slice(2), ...added.slice(1)];
    else if (slot.startsWith("replace:")) {
      const i = Number(slot.slice(8));
      if (i === 0) return place(sources, "then");
      next[i] = added[0];
    } else next.push(...added);
    if (next.length > MAX_LAYERS) {
      setNotice("Una composición admite como máximo seis imágenes.");
      next = next.slice(0, MAX_LAYERS);
    }
    const renamed = reindex(base, next, { ...images, ...arrived });
    const composed = { ...renamed, name: renamed.name || defaultName(arrived[keyOf(next[0].source)]) };
    setPast([]);
    setFuture([]);
    setComp(composed);
    if (next.length >= 2) {
      const target = slot === "add" ? next.length - 1 : slot === "now" ? 1 : slot.startsWith("replace:") ? Number(slot.slice(8)) : 1;
      setAlignLayer(Math.max(1, Math.min(next.length - 1, target)));
      // A new image is not aligned yet: that is the next thing to do with it.
      setStep("align");
    }
  };
  const addFiles = async (slot: Slot) => {
    setAdding(true);
    try {
      const files = await api.call("thenNowAddFiles");
      await place(
        files.map((f) => ({ kind: "file" as const, hash: f.hash })),
        slot,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };
  const chooseCommons = async (photo: CommonsPhoto, slot: Slot) => {
    const file = await api.call("thenNowCommons", { photo });
    await place([{ kind: "file", hash: file.hash }], slot);
    setCommonsFor(null);
  };
  // Files dropped on the section.
  useEffect(
    () =>
      api.onDrop((payload) => {
        if (!payload.thenNow) return;
        setDropOver(null);
        const slot = (payload.thenNow.slot || "add") as Slot;
        void place(
          payload.thenNow.files.map((f) => ({ kind: "file" as const, hash: f.hash })),
          slot,
        ).catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, comp],
  );
  useEffect(() => onDropTarget(`thennow:${dropOver ?? (n >= 2 ? "add" : n === 1 ? "now" : "then")}`), [onDropTarget, dropOver, n]);
  // `place` reads the composition of the render it belongs to; a seed adds twice in a row.
  const latest = useRef(comp);
  useEffect(() => {
    latest.current = comp;
  });
  const placeFresh = async (sources: LayerSource[]) => {
    const found = await api.call("thenNowImages", { sources });
    const img = found[0];
    if (!img) throw new Error("Imagen no encontrada.");
    setImages((current) => ({ ...current, [keyOf(img.source)]: img }));
    const fresh: ThenNowComposition = {
      id: "",
      name: defaultName(img),
      layers: [layerFrom(img)],
      compare: { ...DEFAULT_COMPARE },
      design: { ...DEFAULT_DESIGN },
      createdAt: "",
      updatedAt: "",
    };
    latest.current = fresh;
    setComp(fresh);
    setStep("align");
  };
  const placeOnto = async (sources: LayerSource[]) => {
    const found = await api.call("thenNowImages", { sources });
    const img = found[0];
    if (!img || !latest.current) return;
    setImages((current) => ({ ...current, [keyOf(img.source)]: img }));
    const base = latest.current;
    const next = reindex(base, [...base.layers, layerFrom(img)]);
    latest.current = next;
    setComp(next);
    setAlignLayer(1);
    setStep("align");
  };

  // Opened from a record or the map.
  useEffect(() => {
    if (!seed) return;
    onSeedUsed();
    void (async () => {
      setComp(null);
      saved.current = "";
      memory.comp = null;
      await placeFresh([{ kind: "asset", assetId: seed.assetId }]);
      if (seed.photo) {
        setNotice("Descargando la fotografía de Wikimedia Commons…");
        const file = await api.call("thenNowCommons", { photo: seed.photo });
        setNotice(null);
        await placeOnto([{ kind: "file", hash: file.hash }]);
      }
    })().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);
  const open = async (id: string) => {
    try {
      const c = await api.call("thenNowGet", { id });
      saved.current = JSON.stringify({ name: c.name, layers: c.layers, compare: c.compare, design: c.design });
      setComp(c);
      setPast([]);
      setFuture([]);
      setPending(null);
      setPreview(null);
      setAlignLayer(1);
      setStep(c.layers[1]?.points.length ? "compare" : "align");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const close = () => {
    // A change made a moment ago is saved before leaving.
    if (comp && comp.layers.length >= 2) {
      const body = JSON.stringify({ name: comp.name, layers: comp.layers, compare: comp.compare, design: comp.design });
      if (body !== saved.current) {
        const { createdAt: _c, updatedAt: _u, id, ...rest } = comp;
        void _c, void _u;
        void (saving.current ?? Promise.resolve()).then(() => api.call("thenNowSave", { ...rest, id: id || null })).then(() => loadList());
      }
    }
    setComp(null);
    saved.current = "";
    setPast([]);
    setFuture([]);
    setPending(null);
    setPreview(null);
    setNotice(null);
    setError(null);
    void loadList();
  };
  const removeLayer = (i: number) => {
    if (!comp) return;
    let next = comp.layers.filter((_, j) => j !== i);
    if (i === 0 && next.length) {
      next = next.map((l) => ({ ...l, points: [] }));
      if (comp.layers.some((l) => l.points.length)) setNotice("Has cambiado la imagen de referencia: hay que volver a alinear las demás.");
    }
    setPast([]);
    setFuture([]);
    update((c) => reindex(c, next));
    setAlignLayer((a) => Math.max(1, Math.min(a, next.length - 1)));
    if (next.length < 2) setStep("align");
  };
  const makeReference = (i: number) => {
    if (!comp || i === 0) return;
    const next = [comp.layers[i], ...comp.layers.filter((_, j) => j !== i)].map((l) => ({ ...l, points: [] }));
    if (comp.layers.some((l) => l.points.length)) setNotice("Has cambiado la imagen de referencia: hay que volver a alinear las demás.");
    setPast([]);
    setFuture([]);
    update((c) => reindex(c, next));
    setAlignLayer(1);
  };
  const moveLayer = (i: number, by: number) => {
    if (!comp) return;
    const j = i + by;
    if (i < 1 || j < 1 || j >= comp.layers.length) return;
    const next = [...comp.layers];
    [next[i], next[j]] = [next[j], next[i]];
    changeLayers(next);
    update((c) => reindex(c, next));
  };
  const setLayer = (i: number, patch: Partial<ThenNowLayer>) => update((c) => ({ ...c, layers: c.layers.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));

  // ---------------------------------------------------------------- alignment
  const moving = layers[alignLayer];
  const pairs = useMemo(() => moving?.points ?? [], [moving]);
  const errors = useMemo(() => {
    if (!moving || !layers[0] || pairs.length < 3) return pairs.map(() => null);
    const r = residuals(transforms[alignLayer], pairs, { w: moving.width, h: moving.height }, { w: layers[0].width, h: layers[0].height });
    // Scaled to a 1000 px wide reference, so the colours mean the same on any image.
    return r.map((v) => (v * 1000) / layers[0].width);
  }, [moving, layers, pairs, transforms, alignLayer]);
  const setPairs = (next: PointPair[]) => changeLayers(layers.map((l, j) => (j === alignLayer ? { ...l, points: next } : l)));
  const addPoint = (side: "ref" | "img", pt: Pt) => {
    if (!moving) return;
    if (pending && pending.side !== side) {
      const pair = side === "ref" ? { ref: pt, img: pending.pt } : { ref: pending.pt, img: pt };
      setPairs([...pairs, pair]);
      setPending(null);
      setSelectedPair(pairs.length);
    } else {
      setPending({ side, pt });
      setSelectedPair(null);
    }
  };
  const movePoint = (side: "ref" | "img", i: number, pt: Pt) => {
    if (i >= pairs.length) {
      setPending((p) => (p ? { ...p, pt } : p));
      return;
    }
    // While dragging, the change replaces the last one instead of piling up undo steps.
    update((c) => ({ ...c, layers: c.layers.map((l, j) => (j === alignLayer ? { ...l, points: l.points.map((p, k) => (k === i ? { ...p, [side]: pt } : p)) } : l)) }));
  };
  const startMove = () => comp && (setPast((p) => [...p.slice(-60), comp.layers]), setFuture([]));
  const refine = async () => {
    if (!comp) return;
    setRefining(true);
    setError(null);
    try {
      const r = await api.call("thenNowRefine", { composition: { ...comp, id: comp.id || "draft" }, layer: alignLayer });
      const moved = r.moved.filter((m): m is number => m !== null);
      setPairs(r.points);
      setNotice(
        moved.length
          ? t("Se han afinado {n} de {total} parejas de puntos.").replace("{n}", String(moved.length)).replace("{total}", String(r.points.length))
          : "No se ha encontrado un ajuste más fiable, así que los puntos se quedan donde estaban. Es lo habitual entre fotografías muy distintas (una copia antigua impresa y una foto digital actual).",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefining(false);
    }
  };
  useEffect(() => {
    setPending(null);
    setSelectedPair(null);
  }, [alignLayer, comp?.id]);
  useEffect(() => {
    if (step !== "align") return;
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input,textarea,select")) return;
      if (e.key === "Escape") setPending(null);
      if ((e.key === "Delete" || e.key === "Backspace") && selectedPair !== null && selectedPair < pairs.length) {
        e.preventDefault();
        setPairs(pairs.filter((_, k) => k !== selectedPair));
        setSelectedPair(null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const panePoints = (side: "ref" | "img"): PanePoint[] => [
    ...pairs.map((p, i) => ({ pt: side === "ref" ? p.ref : p.img, n: i + 1, error: errors[i] })),
    ...(pending && pending.side === side ? [{ pt: pending.pt, n: pairs.length + 1, pending: true }] : []),
  ];

  // ---------------------------------------------------------------- compare
  const cmp = comp?.compare ?? DEFAULT_COMPARE;
  const compareCrop = useMemo(() => {
    if (!cmp.crop || n < 2) return { x: 0, y: 0, w: 1, h: 1 };
    return commonArea(layers, transforms, cmp.mode === "sequence" ? undefined : [cmp.a, cmp.b]);
  }, [cmp.crop, cmp.mode, cmp.a, cmp.b, layers, transforms, n]);

  // ---------------------------------------------------------------- design
  const design = comp?.design ?? DEFAULT_DESIGN;
  // Filled in with what the images say, the first time the design is opened.
  useEffect(() => {
    if (step !== "design" || !comp || comp.design.title || comp.design.subtitle) return;
    setDesign({ title: defaultTitle(reference, comp.name), subtitle: yearsLine(comp.layers) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, comp?.id]);
  useEffect(() => {
    if (step !== "design" || !comp || n < 2) return;
    const id = ++previewSeq.current;
    const timer = setTimeout(() => {
      setRendering(true);
      void api
        .call("thenNowPreview", { session, composition: { ...comp, id: comp.id || "draft" }, maxSide: 1200 })
        .then((r) => id === previewSeq.current && setPreview({ url: `imago://thennow/preview/${r.name}`, width: r.width, height: r.height }))
        .catch((e) => id === previewSeq.current && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => id === previewSeq.current && setRendering(false));
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, step, comp?.layers, comp?.design, comp?.compare.crop, n]);
  // The subtitle the images gave follows them (a year written, an image added), until the researcher writes their own.
  const years = yearsLine(layers);
  const lastYears = useRef(years);
  useEffect(() => {
    const before = lastYears.current;
    lastYears.current = years;
    // Only a subtitle already written by the images: an empty one is filled when the design is first opened.
    if (comp && before && before !== years && comp.design.subtitle === before) setDesign({ subtitle: years });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [years]);
  const designAspect = useMemo(() => {
    if (!comp || n < 2) return 4 / 3;
    const area = designArea(comp, transforms);
    return (area.w * layers[0].width) / (area.h * layers[0].height);
  }, [comp, transforms, layers, n]);
  const [designWrap, designRoom] = useBox<HTMLDivElement>();
  const designDrag = useRef<
    | null
    | { kind: "split" }
    | { kind: "window"; dx: number; dy: number }
    | { kind: "draw"; u: number; v: number; points: Pt[] }
    | { kind: "move"; u: number; v: number; from: Cutout }
  >(null);
  /** The cutout while it is drawn or moved; saved when the pointer is let go. */
  const [sketch, setSketch] = useState<Cutout | null>(null);
  /** Where the pointer is on the design: the panel it is over, in its fractions. */
  const designAt = (e: React.PointerEvent<HTMLElement>) => {
    if (!preview) return null;
    const box = e.currentTarget.getBoundingClientRect();
    const layout = designLayout(layers, design, designAspect, Math.max(preview.width, preview.height));
    const k = layout.width / box.width;
    const x = (e.clientX - box.left) * k,
      y = (e.clientY - box.top) * k;
    const panel = layout.items.find((it) => it.kind === "panel");
    if (!panel || panel.kind !== "panel") return null;
    return { x, y, panel: panel.box };
  };
  const designPointer = (e: React.PointerEvent<HTMLElement>, phase: "down" | "move") => {
    const at = designAt(e);
    if (!at) return;
    const { panel } = at;
    const u = (at.x - panel.x) / panel.w,
      v = (at.y - panel.y) / panel.h;
    if (design.template === "divider" || design.template === "fade") {
      if (phase === "down") designDrag.current = { kind: "split" };
      if (designDrag.current?.kind !== "split") return;
      // The split under the pointer, along the divider's normal.
      const r = (design.angle * Math.PI) / 180,
        nx = Math.cos(r),
        ny = Math.sin(r);
      const proj = [0, panel.w * nx, panel.h * ny, panel.w * nx + panel.h * ny];
      const lo = Math.min(...proj),
        hi = Math.max(...proj);
      const split = Math.min(1, Math.max(0, (u * panel.w * nx + v * panel.h * ny - lo) / (hi - lo || 1)));
      setDesign({ split });
    } else if (design.template === "cutout") {
      const cut = design.cutout;
      const cu = Math.min(1, Math.max(0, u)),
        cv = Math.min(1, Math.max(0, v));
      if (phase === "down") {
        // Inside the cutout's shape: it moves; anywhere else a new one is drawn.
        designDrag.current = insideCutout(cut, cu, cv) ? { kind: "move", u: cu, v: cv, from: cut } : { kind: "draw", u: cu, v: cv, points: [[cu, cv]] };
        return;
      }
      const d = designDrag.current;
      if (d?.kind === "move") {
        const b = cutoutBounds(d.from);
        const dx = Math.min(1 - b.x - b.w, Math.max(-b.x, cu - d.u)),
          dy = Math.min(1 - b.y - b.h, Math.max(-b.y, cv - d.v));
        setSketch({
          ...d.from,
          box: { ...d.from.box, x: d.from.box.x + dx, y: d.from.box.y + dy },
          points: d.from.points.map(([x, y]) => [x + dx, y + dy] as Pt),
        });
      } else if (d?.kind === "draw") {
        if (cut.shape === "lasso") {
          const last = d.points[d.points.length - 1];
          if (Math.hypot(cu - last[0], cv - last[1]) > 0.004) d.points.push([cu, cv]);
          setSketch({ ...cut, points: [...d.points] });
        } else setSketch({ ...cut, box: { x: Math.min(d.u, cu), y: Math.min(d.v, cv), w: Math.abs(cu - d.u), h: Math.abs(cv - d.v) } });
      }
    } else if (design.template === "window") {
      const win = design.window;
      if (phase === "down") designDrag.current = { kind: "window", dx: u - win.x, dy: v - win.y };
      const d = designDrag.current;
      if (d?.kind !== "window") return;
      const inside = phase === "move" || (u >= win.x && u <= win.x + win.w && v >= win.y && v <= win.y + win.h);
      const dx = inside ? d.dx : win.w / 2,
        dy = inside ? d.dy : win.h / 2;
      if (!inside) designDrag.current = { kind: "window", dx, dy };
      setDesign({ window: { ...win, x: Math.min(1 - win.w, Math.max(0, u - dx)), y: Math.min(1 - win.h, Math.max(0, v - dy)) } });
    }
  };

  /** The pointer let go: a drawn or moved cutout is kept (a mere click changes nothing). */
  const designRelease = () => {
    const d = designDrag.current;
    designDrag.current = null;
    if (!sketch) return;
    setSketch(null);
    if (d?.kind === "draw" && sketch.shape === "lasso") {
      const points = simplifyOutline(sketch.points);
      if (points.length >= 3) setDesign({ cutout: { ...sketch, points } });
    } else if (d?.kind === "draw") {
      if (sketch.box.w > 0.02 && sketch.box.h > 0.02) setDesign({ cutout: sketch });
    } else setDesign({ cutout: sketch });
  };
  /** The panel of the design, as shown on screen (for the outline drawn over the preview). */
  const shownPanel = useMemo(() => {
    if (!preview) return null;
    const layout = designLayout(layers, design, designAspect, Math.max(preview.width, preview.height));
    const panel = layout.items.find((it) => it.kind === "panel");
    return panel && panel.kind === "panel" ? { layoutWidth: layout.width, box: panel.box } : null;
  }, [preview, layers, design, designAspect]);

  const exportImage = async (choice: { format: "png" | "jpeg" | "webp" | "gif"; animation: "sweep" | "fade" | null }) => {
    if (!comp) return;
    const file = await api.call("thenNowExport", { composition: { ...comp, id: comp.id || "draft" }, format: choice.format, animation: choice.animation });
    if (file) {
      setExporting(false);
      setNotice(`${t("Guardado en")} ${file}`);
    }
  };

  // ---------------------------------------------------------------- views
  const shownPreview = preview ? fit(preview.width / preview.height, designRoom) : { w: 0, h: 0 };
  const slotImage = (i: number) => (layers[i] ? images[keyOf(layers[i].source)] : null);
  const slot = (which: "then" | "now") => {
    const i = which === "then" ? 0 : 1;
    const img = slotImage(i);
    const title = which === "then" ? "Imagen antigua" : "Imagen actual";
    const canCommons = which === "now" && !!reference?.place;
    return (
      <div
        className={`tn-slot ${img ? "is-filled" : ""} ${dropOver === which ? "is-over" : ""}`}
        data-testid={`then-now-slot-${which}`}
        onDragEnter={(e) => e.dataTransfer.types.includes("Files") && setDropOver(which)}
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && dropOver !== which && setDropOver(which)}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropOver(null)}
      >
        <h2>
          {which === "then" ? <History size={15} /> : <ImageIcon size={15} />}
          {t(title)}
        </h2>
        {img ? (
          <>
            <img src={img.url} alt="" />
            <p>
              <strong>{img.caption}</strong>
              <small>{[img.label, img.credit].filter(Boolean).join(" · ")}</small>
            </p>
            <div className="row">
              <Button onClick={() => setPicking(which)}>{t("Cambiar")}</Button>
              <Button onClick={() => removeLayer(i)}>{t("Quitar")}</Button>
            </div>
          </>
        ) : (
          <>
            <span className="tn-slot-drop">
              <ImagePlus size={26} />
              {t("Arrastra aquí una imagen")}
            </span>
            <div className="tn-slot-actions">
              <Button onClick={() => setPicking(which)} data-testid={`then-now-${which}-database`}>
                <ImageIcon size={14} />
                {t("Buscar en mis bases de datos")}
              </Button>
              <Button disabled={adding} onClick={() => void addFiles(which)} data-testid={`then-now-${which}-file`}>
                <FolderOpen size={14} />
                {t("Elegir un archivo…")}
              </Button>
              {which === "now" && (
                <Button
                  disabled={!canCommons}
                  onClick={() => setCommonsFor("now")}
                  data-testid="then-now-now-commons"
                  data-tooltip={t(canCommons ? "Fotografías actuales tomadas cerca del lugar de la imagen antigua." : "La imagen antigua debe venir de un registro con ubicación.")}
                >
                  <Globe size={14} />
                  {t("Buscar en Wikimedia Commons")}
                </Button>
              )}
            </div>
            {which === "now" && !layers[0] && <p className="hint">{t("Elige antes la imagen antigua: las demás se alinean con ella.")}</p>}
          </>
        )}
      </div>
    );
  };

  const slider = (label: string, value: number, min: number, max: number, stepValue: number, onChange: (v: number) => void, shown: string, testId?: string) => (
    <label className="workshop-slider">
      <span>
        {t(label)}
        <output>{shown}</output>
      </span>
      <input type="range" min={min} max={max} step={stepValue} value={value} onChange={(e) => onChange(Number(e.target.value))} data-testid={testId} />
    </label>
  );
  const pairSelect = (value: { a: number; b: number }, onChange: (v: { a: number; b: number }) => void) =>
    n > 2 && (
      <div className="tn-pair-select">
        {(["a", "b"] as const).map((k) => (
          <label key={k}>
            {t(k === "a" ? "Primera" : "Segunda")}
            <select value={value[k]} onChange={(e) => onChange({ ...value, [k]: Number(e.target.value) })}>
              {layers.map((l, i) => (
                <option key={l.id} value={i}>
                  {`${i + 1}. ${l.label || l.caption}`}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    );

  return (
    <div className="restoration-page workshop-page then-now-page" data-testid="then-now-view">
      <aside className="restoration-side workshop-side" style={{ width: sideWidth }}>
        <h1>
          <SquareSplitHorizontal size={18} />
          {t("Antes y ahora")}
        </h1>
        {!comp && (
          <p className="hint">
            {t("Compara fotografías históricas de un lugar con fotografías actuales del mismo sitio: alinéalas marcando unos pocos puntos comunes, compáralas con un divisor, transparencias o una lupa, y monta una imagen final con marco y textos para exportarla.")}
          </p>
        )}
        {comp && (
          <>
            <label className="tn-name">
              {t("Nombre")}
              <input value={comp.name} maxLength={200} onChange={(e) => update((c) => ({ ...c, name: e.target.value }))} data-testid="then-now-name" />
            </label>
            <section className="tn-layers" data-testid="then-now-layers">
              <h2>{t("Imágenes")}</h2>
              <ol>
                {layers.map((l, i) => {
                  const img = images[keyOf(l.source)];
                  const kind = alignKind(l.points.length);
                  return (
                    <li key={l.id} className={step === "align" && i === alignLayer ? "is-selected" : ""}>
                      {img ? <img src={img.url} alt="" /> : <span className="tn-saved-blank" />}
                      <span className="tn-layer-text">
                        <input
                          className="tn-layer-label"
                          value={l.label}
                          maxLength={80}
                          placeholder={t("Año")}
                          aria-label={t("Año o fecha")}
                          onChange={(e) => setLayer(i, { label: e.target.value })}
                        />
                        <small title={l.caption}>{l.caption}</small>
                        <small className={`tn-align-state ${i === 0 ? "is-reference" : kind === "none" ? "is-none" : ""}`}>
                          {i === 0 ? (
                            <>
                              <Star size={10} /> {t("Referencia")}
                            </>
                          ) : (
                            <button type="button" className="link-button" onClick={() => (setStep("align"), setAlignLayer(i))}>
                              <Crosshair size={10} /> {t(ALIGN_LABELS[kind])}
                            </button>
                          )}
                        </small>
                      </span>
                      <span className="tn-layer-actions">
                        {i > 0 && (
                          <>
                            <button type="button" aria-label={t("Subir")} data-tooltip={t("Subir")} disabled={i < 2} onClick={() => moveLayer(i, -1)}>
                              <ArrowUp size={12} />
                            </button>
                            <button type="button" aria-label={t("Bajar")} data-tooltip={t("Bajar")} disabled={i >= n - 1} onClick={() => moveLayer(i, 1)}>
                              <ArrowDown size={12} />
                            </button>
                            <button type="button" aria-label={t("Usar como referencia")} data-tooltip={t("Usar como referencia")} onClick={() => makeReference(i)}>
                              <Star size={12} />
                            </button>
                          </>
                        )}
                        <button type="button" aria-label={t("Quitar")} data-tooltip={t("Quitar")} onClick={() => removeLayer(i)}>
                          <X size={12} />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ol>
              {/* With fewer than two, the places in the main view ask for them. */}
              {n >= 2 && n < MAX_LAYERS && (
                <>
                  <h3 className="tn-add-title">{t("Añadir otra imagen")}</h3>
                  <div className="tn-add">
                    <Button onClick={() => setPicking("add")} data-testid="then-now-add-database">
                      <ImageIcon size={16} />
                      {t("Base de datos")}
                    </Button>
                    <Button disabled={adding} onClick={() => void addFiles("add")} data-testid="then-now-add-file">
                      <FolderOpen size={16} />
                      {t("Archivo")}
                    </Button>
                    <Button
                      disabled={!reference?.place}
                      onClick={() => setCommonsFor("add")}
                      data-tooltip={reference?.place ? undefined : t("La imagen antigua debe venir de un registro con ubicación.")}
                    >
                      <Globe size={16} />
                      {t("Wikimedia Commons")}
                    </Button>
                  </div>
                </>
              )}
            </section>

            {ready && step === "align" && moving && (
              <section className="workshop-editor tn-align-panel" data-testid="then-now-align-panel">
                <h2>
                  <Crosshair size={15} />
                  {t("Alinear")} · {moving.label || moving.caption}
                </h2>
                <p className="hint">
                  {t("Marca el mismo detalle en las dos imágenes (una esquina, una ventana, un remate): primero en una y luego en la otra. Con 2 parejas se ajustan posición, tamaño y giro; con 4 o más, también la perspectiva.")}
                </p>
                <p className={`tn-align-kind is-${alignKind(pairs.length)}`}>
                  <strong>{t(ALIGN_LABELS[alignKind(pairs.length)])}</strong>
                  <small>{t("{n} parejas de puntos").replace("{n}", String(pairs.length))}</small>
                </p>
                {pending && <p className="tn-pending" role="status">{t("Ahora marca el mismo punto en la otra imagen. Esc para cancelar.")}</p>}
                {pairs.length > 0 && (
                  <ul className="tn-pairs">
                    {pairs.map((_, i) => (
                      <li key={i} className={selectedPair === i ? "is-selected" : ""}>
                        <button type="button" onClick={() => setSelectedPair(i)}>
                          <span className="tn-pair-number">{i + 1}</span>
                          {errors[i] != null ? (
                            <small className={errors[i]! < 4 ? "is-good" : errors[i]! < 12 ? "is-fair" : "is-poor"}>{`${t("desajuste")} ${errors[i]!.toFixed(1)} px`}</small>
                          ) : (
                            <small>{t("pareja")}</small>
                          )}
                        </button>
                        <button type="button" aria-label={t("Quitar esta pareja")} data-tooltip={t("Quitar esta pareja")} onClick={() => setPairs(pairs.filter((__, k) => k !== i))}>
                          <X size={12} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="row tn-align-actions">
                  <Button disabled={pairs.length < 2 || refining} onClick={() => void refine()} data-testid="then-now-refine" data-tooltip={t("Busca alrededor de cada punto la posición que mejor encaja con la referencia y lo mueve unos pocos píxeles. Funciona mejor entre fotografías parecidas; si no está seguro, no mueve nada.")}>
                    <Wand2 size={14} />
                    {t(refining ? "Afinando…" : "Afinar puntos")}
                  </Button>
                  <Button icon aria-label={t("Deshacer")} data-tooltip={`${t("Deshacer")} (${UNDO_KEYS})`} disabled={!past.length} onClick={undo}>
                    <Undo2 size={14} />
                  </Button>
                  <Button icon aria-label={t("Rehacer")} data-tooltip={`${t("Rehacer")} (${REDO_KEYS})`} disabled={!future.length} onClick={redo}>
                    <Redo2 size={14} />
                  </Button>
                  <Button icon aria-label={t("Quitar todos los puntos")} data-tooltip={t("Quitar todos los puntos")} disabled={!pairs.length} onClick={() => setPairs([])}>
                    <Trash2 size={14} />
                  </Button>
                </div>
              </section>
            )}

            {ready && step === "compare" && (
              <section className="workshop-editor" data-testid="then-now-compare-panel">
                <h2>
                  <SquareSplitHorizontal size={15} />
                  {t("Comparar")}
                </h2>
                <div className="tn-modes" role="radiogroup" aria-label={t("Modo")}>
                  {MODES.filter((m) => !m.many || n > 2).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={cmp.mode === m.id}
                      className={cmp.mode === m.id ? "is-selected" : ""}
                      onClick={() => setCompare({ mode: m.id })}
                      data-testid={`then-now-mode-${m.id}`}
                    >
                      {m.icon}
                      {t(m.label)}
                    </button>
                  ))}
                </div>
                {cmp.mode !== "sequence" && pairSelect(cmp, (v) => setCompare(v))}
                {cmp.mode === "divider" && (
                  <>
                    <div className="segmented" role="group" aria-label={t("Orientación")}>
                      {[
                        [0, "Vertical"],
                        [90, "Horizontal"],
                      ].map(([deg, label]) => (
                        <button key={deg} type="button" className={cmp.angle === deg ? "active" : ""} onClick={() => setCompare({ angle: deg as number })}>
                          {t(label as string)}
                        </button>
                      ))}
                    </div>
                    {slider("Inclinación", cmp.angle, -90, 90, 1, (v) => setCompare({ angle: v }), `${Math.round(cmp.angle)}°`)}
                    {slider("Borde suave", cmp.feather, 0, 0.6, 0.01, (v) => setCompare({ feather: v }), `${Math.round(cmp.feather * 100)} %`)}
                    <label className="check-label">
                      <input type="checkbox" checked={cmp.line} onChange={(e) => setCompare({ line: e.target.checked })} />
                      {t("Mostrar la línea")}
                    </label>
                  </>
                )}
                {cmp.mode === "opacity" && slider("Transparencia de la segunda", 1 - cmp.opacity, 0, 1, 0.01, (v) => setCompare({ opacity: 1 - v }), `${Math.round((1 - cmp.opacity) * 100)} %`, "then-now-opacity")}
                {cmp.mode === "lens" && slider("Tamaño de la lupa", cmp.lens, 0.05, 0.4, 0.01, (v) => setCompare({ lens: v }), `${Math.round(cmp.lens * 100)} %`)}
                {cmp.mode === "sequence" && slider("Momento", cmp.time, 0, n - 1, 0.01, (v) => setCompare({ time: v }), layers[chronology(layers)[Math.round(cmp.time)]]?.label || String(Math.round(cmp.time) + 1), "then-now-time")}
                <label className="check-label" data-tooltip={t("Muestra solo la parte del lugar que aparece en todas las imágenes comparadas.")}>
                  <input type="checkbox" checked={cmp.crop} onChange={(e) => setCompare({ crop: e.target.checked })} />
                  {t("Recortar a la zona común")}
                </label>
                <p className="hint">
                  {t(
                    cmp.mode === "divider"
                      ? "Arrastra sobre la imagen para mover la línea; también con las flechas del teclado."
                      : cmp.mode === "lens"
                        ? "Pasa el puntero por la imagen: la lupa muestra la otra fotografía."
                        : cmp.mode === "blink"
                          ? "Las dos imágenes se alternan: lo que cambia salta a la vista."
                          : cmp.mode === "sequence"
                            ? "Mueve el control para pasar de una época a la siguiente."
                            : "Ajusta cuánto se ve la segunda imagen sobre la primera.",
                  )}
                </p>
              </section>
            )}

            {ready && step === "design" && (
              <section className="workshop-editor tn-design-panel" data-testid="then-now-design-panel">
                <h2>
                  <Download size={15} />
                  {t("Diseño")}
                </h2>
                <div className="tn-templates" role="radiogroup" aria-label={t("Plantilla")}>
                  {TEMPLATES.map((tp) => (
                    <button
                      key={tp.id}
                      type="button"
                      role="radio"
                      aria-checked={design.template === tp.id}
                      className={design.template === tp.id ? "is-selected" : ""}
                      onClick={() => setDesign({ template: tp.id })}
                      data-tooltip={t(tp.help)}
                      data-testid={`then-now-template-${tp.id}`}
                    >
                      <TemplateIcon id={tp.id} />
                      <span>{t(tp.label)}</span>
                    </button>
                  ))}
                </div>
                {design.template !== "grid" && design.template !== "strip" && design.template !== "cutout" && pairSelect(design, (v) => setDesign(v))}
                {design.template === "cutout" && (
                  <div className="tn-cutout-panel" data-testid="then-now-cutout-panel">
                    <p className="hint">{t("Dibuja sobre la vista previa la parte que quieres superponer; arrástrala para moverla.")}</p>
                    <div className="segmented" role="radiogroup" aria-label={t("Forma")}>
                      {SHAPES.map((sh) => (
                        <button
                          key={sh.id}
                          type="button"
                          role="radio"
                          aria-checked={design.cutout.shape === sh.id}
                          className={design.cutout.shape === sh.id ? "active" : ""}
                          onClick={() => setDesign({ cutout: { ...design.cutout, shape: sh.id } })}
                          data-testid={`then-now-shape-${sh.id}`}
                        >
                          {t(sh.label)}
                        </button>
                      ))}
                    </div>
                    <div className="tn-cutout-layers">
                      {(
                        [
                          ["a", "Encima"],
                          ["b", "Fondo"],
                        ] as const
                      ).map(([k, label]) => (
                        <label key={k}>
                          {t(label)}
                          <select value={design[k]} onChange={(e) => setDesign({ [k]: Number(e.target.value) })} data-testid={`then-now-cutout-${k}`}>
                            {layers.map((l, i) => (
                              <option key={l.id} value={i}>
                                {`${i + 1}. ${l.label || l.caption}`}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                      <Button icon aria-label={t("Intercambiar")} data-tooltip={t("Intercambiar")} onClick={() => setDesign({ a: design.b, b: design.a })} data-testid="then-now-cutout-swap">
                        <ArrowUpDown size={14} />
                      </Button>
                    </div>
                    {slider("Opacidad", design.cutout.opacity, 0.05, 1, 0.01, (v) => setDesign({ cutout: { ...design.cutout, opacity: v } }), `${Math.round(design.cutout.opacity * 100)} %`, "then-now-cutout-opacity")}
                    {slider("Borde suave", design.cutout.feather, 0, 0.3, 0.005, (v) => setDesign({ cutout: { ...design.cutout, feather: v } }), `${Math.round(design.cutout.feather * 100)} %`, "then-now-cutout-feather")}
                    <label className="check-label">
                      <input type="checkbox" checked={design.cutout.outline} onChange={(e) => setDesign({ cutout: { ...design.cutout, outline: e.target.checked } })} />
                      {t("Contorno")}
                    </label>
                  </div>
                )}
                {(design.template === "divider" || design.template === "fade") && (
                  <>
                    {slider("Posición", design.split, 0, 1, 0.01, (v) => setDesign({ split: v }), `${Math.round(design.split * 100)} %`)}
                    {slider("Inclinación", design.angle, -90, 90, 1, (v) => setDesign({ angle: v }), `${Math.round(design.angle)}°`)}
                    {design.template === "divider" && (
                      <label className="check-label">
                        <input type="checkbox" checked={design.line} onChange={(e) => setDesign({ line: e.target.checked })} />
                        {t("Mostrar la línea")}
                      </label>
                    )}
                  </>
                )}
                {design.template === "diptych" && (
                  <label>
                    {t("Disposición")}
                    <select value={design.orientation} onChange={(e) => setDesign({ orientation: e.target.value as DesignSettings["orientation"] })}>
                      <option value="auto">{t("Según la forma de las imágenes")}</option>
                      <option value="row">{t("Una junto a otra")}</option>
                      <option value="column">{t("Una encima de otra")}</option>
                    </select>
                  </label>
                )}
                {design.template === "window" &&
                  slider(
                    "Tamaño de la ventana",
                    design.window.w,
                    0.15,
                    0.8,
                    0.01,
                    (v) => {
                      const w = design.window;
                      const h = Math.min(0.9, (w.h / w.w) * v);
                      const cx = w.x + w.w / 2,
                        cy = w.y + w.h / 2;
                      setDesign({ window: { w: v, h, x: Math.min(1 - v, Math.max(0, cx - v / 2)), y: Math.min(1 - h, Math.max(0, cy - h / 2)) } });
                    },
                    `${Math.round(design.window.w * 100)} %`,
                  )}
                <h3>{t("Marco")}</h3>
                <div className="tn-chips" role="radiogroup" aria-label={t("Marco")}>
                  {FRAMES.map((f) => (
                    <button key={f.id} type="button" role="radio" aria-checked={design.frame === f.id} className={design.frame === f.id ? "is-selected" : ""} onClick={() => setDesign({ frame: f.id })} data-testid={`then-now-frame-${f.id}`}>
                      <span className={`tn-frame-swatch is-${f.id}`} />
                      {t(f.label)}
                    </button>
                  ))}
                </div>
                <h3>{t("Textos")}</h3>
                <label>
                  {t("Título")}
                  <input value={design.title} maxLength={300} onChange={(e) => setDesign({ title: e.target.value })} data-testid="then-now-title" />
                </label>
                <label>
                  {t("Subtítulo")}
                  <input value={design.subtitle} maxLength={300} onChange={(e) => setDesign({ subtitle: e.target.value })} />
                </label>
                <button type="button" className="link-button tn-refill" onClick={() => comp && setDesign({ title: defaultTitle(reference, comp.name), subtitle: yearsLine(layers) })}>
                  {t("Rellenar con los datos de las imágenes")}
                </button>
                <label>
                  {t("Tipografía")}
                  <select value={design.font} onChange={(e) => setDesign({ font: e.target.value as FontStyle })}>
                    {FONTS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {t(f.label)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check-label">
                  <input type="checkbox" checked={design.labels} onChange={(e) => setDesign({ labels: e.target.checked })} />
                  {t("Años sobre las imágenes")}
                </label>
                <label className="check-label" data-tooltip={creditsLine(layers) || undefined}>
                  <input type="checkbox" checked={design.credits} onChange={(e) => setDesign({ credits: e.target.checked })} />
                  {t("Créditos de las imágenes")}
                </label>
                <label className="check-label" data-tooltip={t("Muestra solo la parte del lugar que aparece en todas las imágenes comparadas.")}>
                  <input type="checkbox" checked={cmp.crop} onChange={(e) => setCompare({ crop: e.target.checked })} />
                  {t("Recortar a la zona común")}
                </label>
                <label>
                  {t("Tamaño")}
                  <select value={design.size} onChange={(e) => setDesign({ size: Number(e.target.value) })}>
                    {OUTPUT_SIZES.map((s) => (
                      <option key={s} value={s}>
                        {`${s} px`}
                      </option>
                    ))}
                  </select>
                </label>
              </section>
            )}
            {error && <p className="restoration-error">{t(error)}</p>}
            {notice && (
              <p className="workshop-notice" role="status">
                {t(notice)}
                <button type="button" className="link-button" aria-label={t("Cerrar")} onClick={() => setNotice(null)}>
                  <X size={13} />
                </button>
              </p>
            )}
            <div className="row tn-footer">
              <Button onClick={close} data-testid="then-now-new">
                <Plus size={14} />
                {t("Nueva composición")}
              </Button>
            </div>
          </>
        )}
        {!comp && error && <p className="restoration-error">{t(error)}</p>}
        {comp && <SavedList compact list={list} images={images} current={comp.id} onOpen={(id) => void open(id)} onDelete={setDeleting} />}
        {/* The next step, always in view at the foot of the panel. */}
        {comp && ready && (
          <div className="restoration-run" data-testid="then-now-run">
            {step === "align" && (
              <Button primary onClick={() => setStep("compare")} data-testid="then-now-to-compare">
                <SquareSplitHorizontal size={15} />
                {t(pairs.length ? "Comparar" : "Comparar sin alinear")}
              </Button>
            )}
            {step === "compare" && (
              <Button primary onClick={() => setStep("design")} data-testid="then-now-to-design">
                <Download size={15} />
                {t("Diseñar la imagen final")}
              </Button>
            )}
            {step === "design" && (
              <Button primary onClick={() => setExporting(true)} data-testid="then-now-export-open">
                <Download size={15} />
                {t("Exportar…")}
              </Button>
            )}
          </div>
        )}
      </aside>
      <SectionSideResize width={sideWidth} onResize={resizeSide} />
      <section className="restoration-main tn-main">
        {!ready ? (
          <div className="tn-start">
            <div className="tn-start-head">
              <h2>{t("Antes y ahora")}</h2>
              <p>{t("Elige una fotografía antigua y otra actual del mismo lugar. Pueden venir de tus bases de datos, de un archivo de tu ordenador o, si el registro tiene ubicación, de Wikimedia Commons.")}</p>
            </div>
            <div className="tn-slots">
              {slot("then")}
              {slot("now")}
            </div>
            {!comp && <SavedList compact={false} list={list} images={images} current={null} onOpen={(id) => void open(id)} onDelete={setDeleting} />}
          </div>
        ) : (
          <>
            <div className="workshop-bar">
              <strong className="workshop-title">
                {comp!.name || t("Sin título")} <span>{yearsLine(layers)}</span>
              </strong>
              <div className="restoration-view" role="tablist" aria-label={t("Paso")}>
                {(
                  [
                    ["align", "1 · Alinear"],
                    ["compare", "2 · Comparar"],
                    ["design", "3 · Diseñar y exportar"],
                  ] as const
                ).map(([s, label]) => (
                  <button key={s} type="button" role="tab" aria-selected={step === s} className={step === s ? "is-selected" : ""} onClick={() => setStep(s)} data-testid={`then-now-step-${s}`}>
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
            {step === "align" && moving && (
              <div className="tn-align" data-testid="then-now-align">
                {n > 2 && (
                  <div className="tn-align-which" role="tablist" aria-label={t("Imagen que se alinea")}>
                    {layers.slice(1).map((l, k) => (
                      <button key={l.id} type="button" role="tab" aria-selected={alignLayer === k + 1} className={alignLayer === k + 1 ? "is-selected" : ""} onClick={() => setAlignLayer(k + 1)}>
                        {`${k + 2}. ${l.label || l.caption}`}
                        <small>{t(ALIGN_LABELS[alignKind(l.points.length)])}</small>
                      </button>
                    ))}
                  </div>
                )}
                <div className="tn-panes">
                  <PointPane
                    url={urls[0]}
                    size={{ w: layers[0].width, h: layers[0].height }}
                    title={`${t("Referencia")} · ${layers[0].label || layers[0].caption}`}
                    points={panePoints("ref")}
                    selected={selectedPair}
                    active={pending?.side === "img"}
                    onAdd={(pt) => addPoint("ref", pt)}
                    onMove={(i, pt) => movePoint("ref", i, pt)}
                    onSelect={(i) => (i !== null && i < pairs.length ? (setSelectedPair(i), startMove()) : null)}
                    testId="then-now-pane-ref"
                  />
                  <PointPane
                    url={urls[alignLayer]}
                    size={{ w: moving.width, h: moving.height }}
                    title={`${t("Se alinea")} · ${moving.label || moving.caption}`}
                    points={panePoints("img")}
                    selected={selectedPair}
                    active={pending?.side === "ref"}
                    onAdd={(pt) => addPoint("img", pt)}
                    onMove={(i, pt) => movePoint("img", i, pt)}
                    onSelect={(i) => (i !== null && i < pairs.length ? (setSelectedPair(i), startMove()) : null)}
                    testId="then-now-pane-img"
                  />
                </div>
                <div className="tn-check">
                  <div className="tn-check-bar">
                    <strong>{t("Comprobación")}</strong>
                    <div className="segmented" role="group" aria-label={t("Modo")}>
                      {(
                        [
                          ["opacity", "Transparencia"],
                          ["divider", "Divisor"],
                          ["blink", "Parpadeo"],
                        ] as const
                      ).map(([m, label]) => (
                        <button key={m} type="button" className={check.mode === m ? "active" : ""} onClick={() => setCheck({ ...check, mode: m })}>
                          {t(label)}
                        </button>
                      ))}
                    </div>
                    {check.mode === "opacity" && (
                      <input type="range" min={0} max={1} step={0.01} value={check.opacity} aria-label={t("Transparencia")} onChange={(e) => setCheck({ ...check, opacity: Number(e.target.value) })} />
                    )}
                  </div>
                  <CompareStage
                    layers={layers}
                    urls={urls}
                    transforms={transforms}
                    crop={{ x: 0, y: 0, w: 1, h: 1 }}
                    settings={{ ...check, a: 0, b: alignLayer }}
                    onChange={(patch) => setCheck({ ...check, ...patch })}
                    maxHeight="42vh"
                  />
                </div>
              </div>
            )}
            {step === "compare" &&
              (cmp.mode === "side" ? (
                <div className="tn-side-by-side">
                  {[cmp.a, cmp.b].map((i, k) => (
                    <CompareStage key={k} layers={layers} urls={urls} transforms={transforms} crop={compareCrop} settings={cmp} onChange={setCompare} only={i} />
                  ))}
                </div>
              ) : (
                <CompareStage layers={layers} urls={urls} transforms={transforms} crop={compareCrop} settings={cmp} onChange={setCompare} />
              ))}
            {step === "design" && (
              <div className="tn-design" ref={designWrap} data-testid="then-now-design">
                {preview ? (
                  <div
                    className={`tn-design-canvas ${design.template === "cutout" ? "is-cutout" : design.template === "divider" || design.template === "fade" || design.template === "window" ? "is-interactive" : ""}`}
                    style={{ width: shownPreview.w, height: shownPreview.h }}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      designPointer(e, "down");
                    }}
                    onPointerMove={(e) => designDrag.current && designPointer(e, "move")}
                    onPointerUp={designRelease}
                  >
                    <img src={preview.url} alt={t("Vista previa del diseño")} draggable={false} className="tn-design-preview" data-testid="then-now-preview" />
                    {design.template === "cutout" && shownPanel && (
                      // Where the cutout is (not part of the image): dashed, and solid while drawn or moved.
                      <svg className="tn-cutout-guide" width={shownPreview.w} height={shownPreview.h} aria-hidden>
                        {(() => {
                          const k = shownPreview.w / shownPanel.layoutWidth;
                          const b = shownPanel.box;
                          const d = cutoutPath(sketch ?? design.cutout, b.w * k, b.h * k, b.x * k, b.y * k);
                          return <path d={d} className={sketch ? "is-drawing" : ""} />;
                        })()}
                      </svg>
                    )}
                  </div>
                ) : (
                  <p className="muted">{t("Preparando la vista previa…")}</p>
                )}
                {rendering && <span className="tn-rendering" role="status">{t("Actualizando…")}</span>}
              </div>
            )}
          </>
        )}
      </section>

      {picking && (
        <ImagePicker
          databases={databases}
          taken={layers.flatMap((l) => (l.source.kind === "asset" ? [l.source.assetId] : []))}
          room={picking === "add" ? Math.max(1, MAX_LAYERS - n) : 1}
          equivalences={settings.fieldEquivalences ?? []}
          title={t(picking === "then" ? "Elegir la imagen antigua" : picking === "now" ? "Elegir la imagen actual" : "Elegir imágenes")}
          action={t("Elegir")}
          takenLabel={t("Ya está en la composición")}
          onClose={() => setPicking(null)}
          onAdd={(ids) => {
            const slotNow = picking;
            setPicking(null);
            void place(
              ids.map((assetId) => ({ kind: "asset" as const, assetId })),
              slotNow,
            ).catch((e) => setError(e instanceof Error ? e.message : String(e)));
          }}
        />
      )}
      {commonsFor && reference?.place && (
        <CommonsPicker place={reference.place} onClose={() => setCommonsFor(null)} onChoose={(photo) => chooseCommons(photo, commonsFor)} />
      )}
      {exporting && comp && <ExportThenNow preview={preview?.url ?? null} layers={n} onClose={() => setExporting(false)} onExport={exportImage} />}
      {deleting && (
        <Modal icon={Trash2} title={t("Eliminar composición")} onClose={() => setDeleting(null)}>
          <div className="modal-body">
            <p>{t("Se eliminará esta composición. Las imágenes de tus bases de datos no cambian.")}</p>
          </div>
          <footer>
            <Button onClick={() => setDeleting(null)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              data-testid="then-now-delete-confirm"
              onClick={() =>
                void (async () => {
                  const c = deleting;
                  setDeleting(null);
                  await api.call("thenNowDelete", { id: c.id });
                  if (comp?.id === c.id) close();
                  await loadList();
                })().catch((e) => setError(e instanceof Error ? e.message : String(e)))
              }
            >
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
