// Concilium, adapted from Nodus' ResearchConcilium: 2 to 5 models answer the
// same question on their own, each with its own plan and calculations, and
// the chairman weighs their answers into one. The control lives in the header
// balloon; the council's answers open from chips above the final answer.
import { useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { PROVIDERS, type ModelChoice } from "../../../shared/aiConfig";
import type { ConciliumConfig, ConciliumResult } from "../../../shared/chat";
import { useT } from "../../i18n";
import { CriteriaPopover, CriteriaSelect } from "../CriteriaSelect";
import { HeaderBalloon } from "./HeaderBalloon";

/** A round table with three seats: collective judgment, distinct from chat. */
export function ConciliumIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="3" r="1.75" />
      <circle cx="4.2" cy="16.5" r="1.75" />
      <circle cx="19.8" cy="16.5" r="1.75" />
      <path d="M5.6 6A9 9 0 0 0 3 11M18.4 6a9 9 0 0 1 2.6 5M9 20.5a9 9 0 0 0 6 0" />
    </svg>
  );
}

const key = (model: ModelChoice) => `${model.provider}|${model.model}`;
const decode = (value: string): ModelChoice => {
  const [provider, ...rest] = value.split("|");
  return { provider: provider as ModelChoice["provider"], model: rest.join("|") };
};
const providerLabel = (model: ModelChoice) => (model.provider === "local" ? "Local" : PROVIDERS[model.provider].label);

export function ConciliumControl({
  value,
  onChange,
  models,
  selectedModel,
  disabled,
  compact,
}: {
  value: ConciliumConfig | null;
  onChange: (value: ConciliumConfig | null) => void;
  models: ModelChoice[];
  selectedModel: ModelChoice | null;
  disabled: boolean;
  compact: boolean;
}) {
  const t = useT();
  const [draft, setDraft] = useState<ConciliumConfig | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const initial = selectedModel ? [selectedModel, ...models.filter((m) => key(m) !== key(selectedModel))].slice(0, 2) : models.slice(0, 2);
  const config = value ?? draft ?? { models: initial, chairman: 0 };
  const change = (next: ConciliumConfig) => {
    setDraft(next);
    if (value) onChange(next);
  };
  const remaining = models.filter((m) => !config.models.some((chosen) => key(chosen) === key(m)));
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`chat-tool-trigger ${value ? "is-active" : ""}`}
        data-testid="chat-concilium-trigger"
        aria-label="Concilium"
        data-tooltip="Concilium"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ConciliumIcon size={15} />
        {!compact && <span>Concilium</span>}
        {value && <span className="chat-context-count">{value.models.length}</span>}
      </button>
      <HeaderBalloon
        open={open}
        anchor={trigger}
        onClose={() => setOpen(false)}
        width={440}
        icon={<ConciliumIcon size={18} />}
        title="Concilium"
        meta={value ? t("{n} modelos").replace("{n}", String(value.models.length)) : t("Desactivado")}
        testId="chat-concilium-panel"
        className="concilium-balloon"
      >
        <p className="concilium-intro">{t("Varias perspectivas. Una respuesta compartida.")}</p>
        <div className="concilium-toggle">
          <div>
            <strong>{t("Activar Concilium")}</strong>
            <span>{t("De 2 a 5 modelos, incluido el chairman.")}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={t("Activar Concilium")}
            aria-checked={!!value}
            disabled={disabled || config.models.length < 2}
            onClick={() => {
              setDraft(config);
              onChange(value ? null : config);
            }}
          >
            <span />
          </button>
        </div>
        <div className="concilium-roster">
          {config.models.map((model, index) => (
            <div className="concilium-seat" key={index}>
              <div className="concilium-seat-label">
                <span className="concilium-seat-number">{String(index + 1).padStart(2, "0")}</span>
                <strong>{index === config.chairman ? t("Chairman") : t("Miembro {n}").replace("{n}", String(index + 1))}</strong>
                {index === config.chairman ? (
                  <span className="concilium-role">{t("Redacta el consenso")}</span>
                ) : (
                  <button type="button" className="concilium-link" disabled={disabled} onClick={() => change({ ...config, chairman: index })}>
                    {t("Hacer chairman")}
                  </button>
                )}
                {config.models.length > 2 && (
                  <button
                    type="button"
                    className="concilium-remove"
                    disabled={disabled}
                    aria-label={t("Eliminar miembro {n}").replace("{n}", String(index + 1))}
                    onClick={() =>
                      change({
                        models: config.models.filter((_, i) => i !== index),
                        chairman: config.chairman === index ? 0 : config.chairman > index ? config.chairman - 1 : config.chairman,
                      })
                    }
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <CriteriaSelect
                label={t("Modelo del miembro {n}").replace("{n}", String(index + 1))}
                options={models
                  .filter((choice) => key(choice) === key(model) || !config.models.some((chosen) => key(chosen) === key(choice)))
                  .map((choice) => ({ value: key(choice), label: choice.model, description: providerLabel(choice) }))}
                values={[key(model)]}
                disabled={disabled}
                onChange={(values) => {
                  if (!values[0]) return;
                  const next = decode(values[0]);
                  change({ ...config, models: config.models.map((current, i) => (i === index ? next : current)) });
                }}
              />
            </div>
          ))}
        </div>
        <button
          type="button"
          className="concilium-add"
          disabled={disabled || config.models.length >= 5 || !remaining.length}
          onClick={() => change({ ...config, models: [...config.models, remaining[0]] })}
        >
          <Plus size={14} />
          {t("Añadir miembro")}
          <span>{config.models.length}/5</span>
        </button>
        <p className="concilium-footnote">
          {t("Cada modelo responde por separado, con su propio plan y sus cálculos. El chairman contrasta las respuestas y entrega el consenso.")}
        </p>
        {models.length < 2 && (
          <p role="status" className="concilium-footnote">
            {t("Añade al menos dos modelos a tus favoritos en Ajustes › Proveedores de IA.")}
          </p>
        )}
      </HeaderBalloon>
    </>
  );
}

/** A chip that opens one member's answer. */
function MemberChip({ label, className, trigger, children }: { label: string; className: string; trigger: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className={`concilium-member ${className}`} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <CriteriaPopover anchor={anchor} onClose={() => setOpen(false)} width={520} label={label} className="concilium-member-popover">
          {children}
        </CriteriaPopover>
      )}
    </>
  );
}

export function ConciliumResponses({ result, renderAnswer }: { result: ConciliumResult; renderAnswer: (text: string) => ReactNode }) {
  const t = useT();
  const status = (value: string) =>
    ({ waiting: t("En espera"), thinking: t("Analizando"), complete: t("Listo"), error: t("Error"), cancelled: t("Detenido") })[value] ?? value;
  const completed = result.members.filter((member) => member.status === "complete").length;
  return (
    <div className="concilium-responses" data-testid="concilium-responses">
      <div className="concilium-progress" role="status">
        <ConciliumIcon />
        <strong>Concilium</strong>
        <span>
          {completed}/{result.members.length}
        </span>
        <span className="concilium-phase">
          {result.status === "deliberating"
            ? t("El consejo está analizando…")
            : result.status === "synthesizing"
              ? t("El chairman está sintetizando…")
              : result.status === "cancelled"
                ? t("Detenido")
                : result.status === "error"
                  ? t("No se pudo completar el consenso.")
                  : t("Consenso del chairman")}
        </span>
      </div>
      <div className="concilium-members">
        {result.members.map((member, index) => (
          <MemberChip
            key={index}
            label={`${providerLabel(member.model)} · ${member.model.model}`}
            className={`is-${member.status}`}
            trigger={
              <>
                <span className="concilium-status-dot" />
                <span>{member.model.model}</span>
                {index === result.chairman && <span className="concilium-member-chair">{t("Chairman")}</span>}
              </>
            }
          >
            <div className="concilium-member-body">
              <div className="concilium-response-meta">
                <span>{providerLabel(member.model)}</span>
                <span>{status(member.status)}</span>
              </div>
              {member.answer ? renderAnswer(member.answer) : <p className="concilium-intro">{status(member.status)}</p>}
              {member.error && (
                <p role="alert" className="concilium-member-error">
                  {t(member.error)}
                </p>
              )}
            </div>
          </MemberChip>
        ))}
      </div>
    </div>
  );
}
