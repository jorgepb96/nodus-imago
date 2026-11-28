// The pieces of «Antes y ahora»: the comparison drawn live with CSS (each
// image laid on the reference with a matrix3d), the panes where alignment
// points are marked, the Commons picker and the export window.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, ExternalLink, Globe, Pause, Play, ZoomIn, ZoomOut } from "lucide-react";
import type { CommonsPhoto } from "../../shared/commons";
import {
  chronology,
  dividerMask,
  dividerSegment,
  matrix3d,
  mul,
  scale,
  translate,
  type CompareSettings,
  type Mat3,
  type Pt,
  type Rect,
  type ThenNowLayer,
} from "../../shared/thenNow";
import { useT } from "../i18n";
import { Button, Modal } from "./ui";

/**
 * Measures an element's box as it changes. The element may appear after the
 * component that measures it (a step shown later): it is watched from the
 * moment it is attached.
 */
export function useBox<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!el) return;
    const observer = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  /** The ref to attach, the box, and the element itself (for handlers). */
  return [setEl, box, el] as const;
}
/** The largest box of this aspect that fits. */
export function fit(aspect: number, room: { w: number; h: number }) {
  if (!room.w || !room.h || !(aspect > 0)) return { w: 0, h: 0 };
  return room.w / room.h > aspect ? { w: room.h * aspect, h: room.h } : { w: room.w, h: room.w / aspect };
}

/** One layer drawn on the stage: the picture, through its transform, from its top-left corner. */
function LayerImage({ layer, url, matrix, style }: { layer: ThenNowLayer; url: string; matrix: Mat3; style?: React.CSSProperties }) {
  return (
    <div className="tn-layer" style={style}>
      <img
        src={url}
        alt=""
        draggable={false}
        style={{ width: layer.width, height: layer.height, transform: matrix3d(matrix) }}
      />
    </div>
  );
}

/**
 * The comparison, live: the area compared fills the stage and each image is
 * laid on it through its transform. The divider is a CSS mask with exactly
 * the geometry the exported image uses.
 */
export function CompareStage({
  layers,
  urls,
  transforms,
  crop,
  settings,
  onChange,
  maxHeight = "calc(100vh - 230px)",
  only,
}: {
  layers: ThenNowLayer[];
  urls: string[];
  transforms: Mat3[];
  crop: Rect;
  settings: CompareSettings;
  onChange: (patch: Partial<CompareSettings>) => void;
  maxHeight?: string;
  /** Show a single layer (lado a lado). */
  only?: number;
}) {
  const t = useT();
  const ref = layers[0];
  const [wrap, room] = useBox<HTMLDivElement>();
  const aspect = (crop.w * ref.width) / (crop.h * ref.height);
  const size = fit(aspect, room);
  const k = size.w / (crop.w * ref.width);
  const view = (i: number): Mat3 => mul(mul(scale(k), translate(-crop.x * ref.width, -crop.y * ref.height)), transforms[i]);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [blinkOn, setBlinkOn] = useState(true);
  const [blinking, setBlinking] = useState(true);
  const drag = useRef(false);
  const mode = only !== undefined ? "single" : settings.mode;
  const n = layers.length;
  const a = Math.min(settings.a, n - 1),
    b = Math.min(settings.b, n - 1);
  useEffect(() => {
    if (mode !== "blink" || !blinking) return;
    const timer = setInterval(() => setBlinkOn((v) => !v), 750);
    return () => clearInterval(timer);
  }, [mode, blinking]);
  const splitAt = (clientX: number, clientY: number, box: DOMRect) => {
    const r = (settings.angle * Math.PI) / 180,
      nx = Math.cos(r),
      ny = Math.sin(r);
    const proj = [0, box.width * nx, box.height * ny, box.width * nx + box.height * ny];
    const lo = Math.min(...proj),
      hi = Math.max(...proj);
    const p = (clientX - box.left) * nx + (clientY - box.top) * ny;
    return Math.min(1, Math.max(0, (p - lo) / (hi - lo || 1)));
  };
  const segment = mode === "divider" && settings.line ? dividerSegment({ x: 0, y: 0, w: size.w, h: size.h }, settings.angle, settings.split) : null;
  const label = (i: number) => layers[i]?.label.trim();
  const order = chronology(layers);
  let content: ReactNode;
  if (mode === "single") content = <LayerImage layer={layers[only!]} url={urls[only!]} matrix={view(only!)} />;
  else if (mode === "sequence") {
    // Through time: the position on the slider is a place in the chronology.
    const time = Math.min(n - 1, Math.max(0, settings.time));
    const k = Math.floor(time),
      f = time - k;
    const at = order[k],
      next = order[k + 1];
    content = layers.map((l, j) =>
      j === at || (j === next && f > 0) ? <LayerImage key={l.id} layer={l} url={urls[j]} matrix={view(j)} style={{ opacity: j === at ? 1 : f }} /> : null,
    );
  } else {
    const top: React.CSSProperties =
      mode === "divider"
        ? { maskImage: dividerMask(settings.angle, settings.split, settings.feather), WebkitMaskImage: dividerMask(settings.angle, settings.split, settings.feather) }
        : mode === "opacity"
          ? { opacity: settings.opacity }
          : mode === "lens"
            ? (() => {
                const r = settings.lens * size.w;
                const at = pointer ?? { x: size.w / 2, y: size.h / 2 };
                const mask = `radial-gradient(circle ${r.toFixed(1)}px at ${at.x.toFixed(1)}px ${at.y.toFixed(1)}px, black ${(r - 1.5).toFixed(1)}px, transparent ${r.toFixed(1)}px)`;
                return { maskImage: mask, WebkitMaskImage: mask };
              })()
            : mode === "blink"
              ? { opacity: blinkOn ? 1 : 0 }
              : {};
    content = (
      <>
        <LayerImage layer={layers[a]} url={urls[a]} matrix={view(a)} />
        <LayerImage layer={layers[b]} url={urls[b]} matrix={view(b)} style={top} />
      </>
    );
  }
  const shownLabel = (): [string | undefined, string | undefined] => {
    if (mode === "single") return [label(only!), undefined];
    if (mode === "sequence") return [label(order[Math.round(Math.min(n - 1, settings.time))]), undefined];
    if (mode === "blink") return [label(blinkOn ? b : a), undefined];
    return [label(a), label(b)];
  };
  const [left, right] = shownLabel();
  return (
    <div className="tn-stage-wrap" ref={wrap} style={{ height: maxHeight }}>
      <div
        className={`tn-stage is-${mode}`}
        data-testid="then-now-stage"
        tabIndex={0}
        aria-label={t("Comparación")}
        style={{ width: size.w, height: size.h }}
        onPointerDown={(e) => {
          if (mode !== "divider") return;
          drag.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          onChange({ split: splitAt(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()) });
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (mode === "lens") setPointer({ x: e.clientX - box.left, y: e.clientY - box.top });
          if (drag.current) onChange({ split: splitAt(e.clientX, e.clientY, box) });
        }}
        onPointerUp={() => (drag.current = false)}
        onPointerLeave={() => mode === "lens" && setPointer(null)}
        onKeyDown={(e) => {
          if (mode === "divider" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault();
            onChange({ split: Math.min(1, Math.max(0, settings.split + (e.key === "ArrowLeft" ? -0.01 : 0.01) * (e.shiftKey ? 5 : 1))) });
          }
          if (mode === "sequence" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault();
            onChange({ time: Math.min(n - 1, Math.max(0, Math.round(settings.time) + (e.key === "ArrowLeft" ? -1 : 1))) });
          }
        }}
      >
        {content}
        {segment && (
          <svg className="tn-divider" width={size.w} height={size.h} aria-hidden>
            <line x1={segment[0][0]} y1={segment[0][1]} x2={segment[1][0]} y2={segment[1][1]} />
            <circle cx={(segment[0][0] + segment[1][0]) / 2} cy={(segment[0][1] + segment[1][1]) / 2} r={14} />
            <path
              d={`M ${(segment[0][0] + segment[1][0]) / 2 - 5} ${(segment[0][1] + segment[1][1]) / 2 - 4} l -4 4 l 4 4 M ${(segment[0][0] + segment[1][0]) / 2 + 5} ${(segment[0][1] + segment[1][1]) / 2 - 4} l 4 4 l -4 4`}
              transform={`rotate(${settings.angle} ${(segment[0][0] + segment[1][0]) / 2} ${(segment[0][1] + segment[1][1]) / 2})`}
            />
          </svg>
        )}
        {mode === "lens" && pointer && (
          <span className="tn-lens-ring" style={{ left: pointer.x, top: pointer.y, width: settings.lens * size.w * 2, height: settings.lens * size.w * 2 }} />
        )}
        {left && <span className="tn-badge left">{left}</span>}
        {right && <span className="tn-badge right">{right}</span>}
        {mode === "blink" && (
          <button type="button" className="tn-blink-toggle" onPointerDown={(e) => e.stopPropagation()} onClick={() => setBlinking(!blinking)} aria-label={t(blinking ? "Pausar" : "Reanudar")}>
            {blinking ? <Pause size={14} /> : <Play size={14} />}
          </button>
        )}
      </div>
    </div>
  );
}

export type PanePoint = { pt: Pt; n: number; pending?: boolean; error?: number | null };
/**
 * An image where alignment points are marked: a click adds one, a point is
 * dragged to move it (with a magnifier showing where it lands). The wheel
 * zooms in for precision, and dragging the picture moves it while zoomed.
 */
export function PointPane({
  url,
  size,
  title,
  points,
  selected,
  active,
  onAdd,
  onMove,
  onSelect,
  testId,
}: {
  url: string;
  size: { w: number; h: number };
  title: string;
  points: PanePoint[];
  selected: number | null;
  /** This pane is waiting for the second point of a pair. */
  active: boolean;
  onAdd: (pt: Pt) => void;
  onMove: (index: number, pt: Pt) => void;
  onSelect: (index: number | null) => void;
  testId: string;
}) {
  const t = useT();
  const [frame, room, frameEl] = useBox<HTMLDivElement>();
  const base = fit(size.w / size.h, room);
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [loupe, setLoupe] = useState<{ pt: Pt } | null>(null);
  const action = useRef<null | { kind: "point"; index: number } | { kind: "pan"; x: number; y: number; vx: number; vy: number; moved: boolean }>(null);
  // The picture's box in the pane, zoom included.
  const left = (room.w - base.w) / 2,
    top = (room.h - base.h) / 2;
  const box = { x: left * view.zoom + view.x, y: top * view.zoom + view.y, w: base.w * view.zoom, h: base.h * view.zoom };
  const toPt = (clientX: number, clientY: number): Pt => {
    const r = frameEl!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (clientX - r.left - box.x) / box.w)), Math.min(1, Math.max(0, (clientY - r.top - box.y) / box.h))];
  };
  const clamp = (v: { zoom: number; x: number; y: number }) => {
    const zoom = Math.min(12, Math.max(1, v.zoom));
    return { zoom, x: Math.min(0, Math.max(room.w - room.w * zoom, v.x)), y: Math.min(0, Math.max(room.h - room.h * zoom, v.y)) };
  };
  const zoomAt = (factor: number, px = room.w / 2, py = room.h / 2) =>
    setView((v) => {
      const zoom = Math.min(12, Math.max(1, v.zoom * factor));
      const k = zoom / v.zoom;
      return clamp({ zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    });
  useEffect(() => setView({ zoom: 1, x: 0, y: 0 }), [url]);
  useEffect(() => {
    const el = frameEl;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const LOUPE = 132,
    MAG = 4;
  return (
    <div className={`tn-pane ${active ? "is-active" : ""}`} data-testid={testId}>
      <div className="tn-pane-head">
        <strong>{title}</strong>
        <span className="tn-pane-zoom">
          <button type="button" aria-label={t("Alejar")} data-tooltip={t("Alejar")} disabled={view.zoom <= 1} onClick={() => zoomAt(1 / 1.6)}>
            <ZoomOut size={13} />
          </button>
          <button type="button" className="tn-pane-zoom-value" onClick={() => setView({ zoom: 1, x: 0, y: 0 })} data-tooltip={t("Ver entera")}>
            {view.zoom === 1 ? t("Ajustar") : `${Math.round(view.zoom * 100)} %`}
          </button>
          <button type="button" aria-label={t("Acercar")} data-tooltip={t("Acercar")} disabled={view.zoom >= 12} onClick={() => zoomAt(1.6)}>
            <ZoomIn size={13} />
          </button>
        </span>
      </div>
      <div
        ref={frame}
        className="tn-pane-frame"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          action.current = { kind: "pan", x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
        }}
        onPointerMove={(e) => {
          const a = action.current;
          if (!a) return;
          if (a.kind === "point") {
            const pt = toPt(e.clientX, e.clientY);
            onMove(a.index, pt);
            setLoupe({ pt });
          } else {
            const dx = e.clientX - a.x,
              dy = e.clientY - a.y;
            if (!a.moved && Math.hypot(dx, dy) > 4) a.moved = true;
            if (a.moved && view.zoom > 1) setView((v) => clamp({ ...v, x: a.vx + dx, y: a.vy + dy }));
          }
        }}
        onPointerUp={(e) => {
          const a = action.current;
          action.current = null;
          setLoupe(null);
          if (a?.kind === "pan" && !a.moved) {
            const pt = toPt(e.clientX, e.clientY);
            const r = frameEl!.getBoundingClientRect();
            const x = e.clientX - r.left,
              y = e.clientY - r.top;
            if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) onAdd(pt);
          }
        }}
        onDoubleClick={(e) => {
          if (view.zoom > 1) return;
          const r = e.currentTarget.getBoundingClientRect();
          zoomAt(3, e.clientX - r.left, e.clientY - r.top);
        }}
      >
        <img
          src={url}
          alt=""
          draggable={false}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h, imageRendering: view.zoom >= 4 ? "pixelated" : undefined }}
        />
        {points.map((p, i) => (
          <button
            key={i}
            type="button"
            className={`tn-point ${p.pending ? "is-pending" : ""} ${selected === i ? "is-selected" : ""} ${p.error == null ? "" : p.error < 4 ? "is-good" : p.error < 12 ? "is-fair" : "is-poor"}`}
            style={{ left: box.x + p.pt[0] * box.w, top: box.y + p.pt[1] * box.h }}
            data-tooltip={p.error != null ? `${t("Desajuste")}: ${p.error.toFixed(1)} px` : undefined}
            onPointerDown={(e) => {
              if (p.pending) return;
              e.stopPropagation();
              frameEl!.setPointerCapture(e.pointerId);
              action.current = { kind: "point", index: i };
              onSelect(i);
              setLoupe({ pt: p.pt });
            }}
          >
            {p.n}
          </button>
        ))}
        {loupe && (
          <span
            className="tn-loupe"
            aria-hidden
            style={{
              width: LOUPE,
              height: LOUPE,
              backgroundImage: `url("${url}")`,
              backgroundSize: `${base.w * MAG}px ${base.h * MAG}px`,
              backgroundPosition: `${LOUPE / 2 - loupe.pt[0] * base.w * MAG}px ${LOUPE / 2 - loupe.pt[1] * base.h * MAG}px`,
            }}
          />
        )}
      </div>
    </div>
  );
}

/** Present-day photographs taken near the reference's place, from Wikimedia Commons. */
export function CommonsPicker({ place, onClose, onChoose }: { place: { latitude: number; longitude: number; name: string }; onClose: () => void; onChoose: (photo: CommonsPhoto) => Promise<void> }) {
  const t = useT();
  const [radius, setRadius] = useState(300);
  const [photos, setPhotos] = useState<CommonsPhoto[] | null>(null);
  const [chosen, setChosen] = useState<CommonsPhoto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void window.imago
      .call("commonsNearby", { latitude: place.latitude, longitude: place.longitude, radius })
      .then((list) => !cancelled && (setPhotos(list), setChosen((c) => c ?? list[0] ?? null)))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [place.latitude, place.longitude, radius]);
  return (
    <Modal icon={Globe} title={`${t("Fotografías actuales cerca de")} ${place.name || t("este lugar")}`} onClose={onClose} wide>
      <div className="modal-body then-now" data-testid="then-now-commons">
        <p className="hint">{t("Fotografías de Wikimedia Commons tomadas cerca de este lugar. Se envían a Wikimedia solo las coordenadas; la que elijas se descarga y se guarda con su autor y licencia.")}</p>
        <div className="then-now-controls">
          <label>
            {t("Distancia")}
            <select value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
              {[100, 300, 1000, 3000].map((r) => (
                <option key={r} value={r}>
                  {r < 1000 ? `${r} m` : `${r / 1000} km`}
                </option>
              ))}
            </select>
          </label>
          {chosen && (
            <button type="button" className="link-button" onClick={() => void window.imago.call("openExternalLink", { url: chosen.page })}>
              {t("Ver en Wikimedia Commons")} <ExternalLink size={11} />
            </button>
          )}
        </div>
        {chosen && (
          <figure className="tn-commons-chosen">
            <img src={chosen.large} alt={chosen.title} referrerPolicy="no-referrer" />
            <figcaption>{[chosen.title, chosen.date, chosen.author, chosen.license].filter(Boolean).join(" · ")}</figcaption>
          </figure>
        )}
        {loading && <p className="muted">{t("Buscando fotografías cercanas…")}</p>}
        {error && <p className="error">{t(error)}</p>}
        {photos && !photos.length && !loading && <p className="muted">{t("No hay fotografías de Wikimedia Commons a esa distancia. Prueba con una distancia mayor.")}</p>}
        <ul className="then-now-list">
          {photos?.map((p) => (
            <li key={p.page}>
              <button type="button" className={chosen?.page === p.page ? "is-selected" : ""} onClick={() => setChosen(p)}>
                <img src={p.thumbnail} alt={p.title} loading="lazy" referrerPolicy="no-referrer" />
                <small>
                  {p.distance} m{p.date ? ` · ${p.date.slice(0, 4)}` : ""}
                </small>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <footer>
        <Button onClick={onClose}>{t("Cancelar")}</Button>
        <Button
          primary
          disabled={!chosen || saving}
          data-testid="then-now-commons-use"
          onClick={() => {
            if (!chosen) return;
            setSaving(true);
            setError(null);
            void onChoose(chosen)
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setSaving(false));
          }}
        >
          {t(saving ? "Descargando…" : "Usar esta fotografía")}
        </Button>
      </footer>
    </Modal>
  );
}

export type ExportChoice = { format: "png" | "jpeg" | "webp" | "gif"; animation: "sweep" | "fade" | null };
/** How to save the finished image: a still image, or an animation to share. */
export function ExportThenNow({ preview, layers, onClose, onExport }: { preview: string | null; layers: number; onClose: () => void; onExport: (choice: ExportChoice) => Promise<void> }) {
  const t = useT();
  const [kind, setKind] = useState<"still" | "sweep" | "fade">("still");
  const [still, setStill] = useState<"png" | "jpeg" | "webp">("jpeg");
  const [moving, setMoving] = useState<"gif" | "webp">("gif");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useMemo(
    () =>
      [
        ["still", "Imagen fija", "El diseño tal como lo ves, a la resolución elegida."],
        ["sweep", "Animación: barrido", "La línea divisoria recorre la imagen de un lado a otro."],
        ["fade", "Animación: fundido", layers > 2 ? "Funde cada imagen en la siguiente, por orden." : "Funde la imagen antigua en la actual y vuelve."],
      ] as const,
    [layers],
  );
  return (
    <Modal icon={Download} title={t("Exportar")} onClose={onClose}>
      <div className="modal-body tn-export" data-testid="then-now-export">
        {preview && <img className="tn-export-preview" src={preview} alt="" />}
        <div className="tn-choice" role="radiogroup" aria-label={t("Qué exportar")}>
          {options.map(([id, title, help]) => (
            <label key={id} className={`tn-choice-item ${kind === id ? "is-selected" : ""}`}>
              <input type="radio" name="tn-export" checked={kind === id} onChange={() => setKind(id)} />
              <span>
                <strong>{t(title)}</strong>
                <small>{t(help)}</small>
              </span>
            </label>
          ))}
        </div>
        <label>
          {t("Formato")}
          {kind === "still" ? (
            <select value={still} onChange={(e) => setStill(e.target.value as typeof still)}>
              <option value="jpeg">JPEG</option>
              <option value="png">PNG</option>
              <option value="webp">WebP</option>
            </select>
          ) : (
            <select value={moving} onChange={(e) => setMoving(e.target.value as typeof moving)}>
              <option value="gif">GIF</option>
              <option value="webp">{t("WebP animado")}</option>
            </select>
          )}
        </label>
        {kind !== "still" && <p className="hint">{t("Las animaciones se guardan a 1200 px como máximo, para que pesen poco al compartirlas.")}</p>}
        {kind === "fade" && moving === "gif" && (
          <p className="hint">{t("Un fundido en GIF pesa varios megas y se guarda a 800 px; en WebP animado ocupa unas cinco veces menos y conserva la calidad.")}</p>
        )}
        {error && <p className="restoration-error">{t(error)}</p>}
      </div>
      <footer>
        <Button onClick={onClose}>{t("Cancelar")}</Button>
        <Button
          primary
          disabled={busy}
          data-testid="then-now-export-save"
          onClick={() => {
            setBusy(true);
            setError(null);
            void onExport(kind === "still" ? { format: still, animation: null } : { format: moving, animation: kind })
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false));
          }}
        >
          <Download size={14} />
          {t(busy ? "Exportando…" : "Exportar")}
        </Button>
      </footer>
    </Modal>
  );
}
