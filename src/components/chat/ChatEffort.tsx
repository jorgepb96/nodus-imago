// The thinking level for one model, adapted from Nodus'
// ResearchEffortControl: a trigger with the current level and a balloon with
// a slider over the levels the model publishes. A model with no published
// ladder shows nothing.
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import type { ModelChoice } from "../../../shared/aiConfig";
import { EFFORT_LABELS, chatEffortChoices, type ChatEffort, type ReasoningInfo } from "../../../shared/chatReasoning";
import { useT } from "../../i18n";

export function EffortControl({
  model,
  info,
  value,
  onChange,
  disabled,
}: {
  model: ModelChoice | null;
  /** The model's catalogue entry: its published levels are the only choices. */
  info: ReasoningInfo | undefined;
  value: ChatEffort | undefined;
  onChange: (effort: ChatEffort) => void;
  disabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const id = useId();
  const choices = chatEffortChoices(info);
  const index = Math.max(0, value ? choices.indexOf(value) : 0);
  const current = choices[index];
  const description = current === "none" || current === "off" ? t("Desactivado") : t("Más esfuerzo puede mejorar tareas complejas y tardar más.");

  useEffect(() => setOpen(false), [model?.provider, model?.model]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(260, window.innerWidth - 24);
      const height = panel.current?.offsetHeight ?? 124;
      const below = rect.top - 12 < height + 12;
      setPosition({
        position: "fixed",
        zIndex: 1000,
        width,
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        ...(below ? { top: rect.bottom + 8 } : { bottom: window.innerHeight - rect.top + 12 }),
      });
    };
    place();
    slider.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  if (!choices.length || !current) return null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="chat-effort-trigger"
        data-testid="chat-effort"
        disabled={disabled || !model}
        aria-label={`${t("Esfuerzo de thinking")}: ${t(EFFORT_LABELS[current])}`}
        data-tooltip={t("Esfuerzo de thinking")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <span>{t(EFFORT_LABELS[current])}</span>
        <ChevronDown size={16} />
      </button>
      {open &&
        createPortal(
          <div
            id={id}
            ref={panel}
            role="dialog"
            aria-label={t("Esfuerzo de thinking")}
            className="chat-effort-panel"
            style={position}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node) && event.relatedTarget !== trigger.current)
                setOpen(false);
            }}
          >
            <div className="chat-effort-title" aria-live="polite">
              {t(EFFORT_LABELS[current])}
            </div>
            {choices.length > 1 && (
              <div className="chat-effort-track" style={{ "--effort-progress": `${(index / (choices.length - 1)) * 100}%` } as CSSProperties}>
                <div className="chat-effort-dots" aria-hidden="true">
                  {choices.map((choice) => (
                    <span key={choice} />
                  ))}
                </div>
                <input
                  ref={slider}
                  type="range"
                  min={0}
                  max={choices.length - 1}
                  step={1}
                  value={index}
                  aria-label={t("Esfuerzo de thinking")}
                  aria-valuetext={t(EFFORT_LABELS[current])}
                  aria-describedby={`${id}-description`}
                  onChange={(event) => onChange(choices[Number(event.target.value)])}
                />
              </div>
            )}
            <p id={`${id}-description`} className="chat-effort-description">
              {description}
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
