// The one balloon the chat header's buttons open — Databases, Views, System
// prompt and Concilium — adapted from Nodus' HeaderBalloon: anchored under its
// button (above it when there is no room), with the same header (icon, title,
// a short count) and the same close, Escape and click-outside behaviour.
// It portals to <body> so no clipped header can cut it. A dialog opened from
// inside (an editor, a confirmation) is a <dialog> in the top layer and does
// not close the balloon.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { useT } from "../../i18n";
import "./headerBalloon.css";

export function HeaderBalloon({
  open,
  anchor,
  onClose,
  icon,
  title,
  meta,
  children,
  footer,
  width = 420,
  testId,
  className = "",
}: {
  open: boolean;
  anchor: RefObject<HTMLElement>;
  onClose: () => void;
  icon: ReactNode;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  testId?: string;
  className?: string;
}) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({});
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const size = Math.min(width, window.innerWidth - 24);
      const below = window.innerHeight - rect.bottom - 20;
      const above = rect.top - 20;
      const upwards = below < 360 && above > below;
      setStyle({
        position: "fixed",
        width: size,
        zIndex: 1000,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - size - 12)),
        top: upwards ? "auto" : rect.bottom + 8,
        bottom: upwards ? window.innerHeight - rect.top + 8 : "auto",
        maxHeight: Math.min(720, Math.max(220, upwards ? above : below)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchor, width]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (!!panel.current?.contains(target) ||
        !!anchor.current?.contains(target) ||
        (target instanceof Element && !!target.closest("dialog[open], .criteria-popover")));
    const pointer = (event: MouseEvent) => {
      if (!inside(event.target)) close.current();
    };
    // Bubble phase: a dropdown or dialog inside answers its own Escape first.
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      event.stopPropagation();
      close.current();
      anchor.current?.focus();
    };
    document.addEventListener("mousedown", pointer);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", pointer);
      document.removeEventListener("keydown", key);
    };
  }, [open, anchor]);

  useEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div ref={panel} role="dialog" aria-label={title} tabIndex={-1} data-testid={testId} className={`header-balloon ${className}`} style={style}>
      <header className="header-balloon-head">
        <span className="header-balloon-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="header-balloon-title">{title}</span>
        {meta != null && <span className="header-balloon-meta">{meta}</span>}
        <span className="header-balloon-spacer" />
        <button
          type="button"
          className="header-balloon-close"
          aria-label={t("Cerrar")}
          data-tooltip={t("Cerrar")}
          onClick={() => {
            onClose();
            anchor.current?.focus();
          }}
        >
          <X size={16} />
        </button>
      </header>
      <div className="header-balloon-body">{children}</div>
      {footer && <footer className="header-balloon-foot">{footer}</footer>}
    </div>,
    document.body,
  );
}

/** The search box of a balloon's list. */
export function BalloonSearch({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="header-balloon-search">
      <Search size={14} />
      <input autoFocus aria-label={placeholder} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

/** Text compared without case or accents. */
export const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .trim();
