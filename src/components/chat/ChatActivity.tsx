// The balloon at the bottom right of the conversation, adapted from Nodus'
// ResearchActivityPanel: what the agent is doing, apart from its answers. The
// plan, one for the whole conversation, goes first; below, question by
// question, what it searched, read, looked at and calculated. It minimises to
// a radar that turns while an answer is being worked out.
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Circle, CircleCheck, ListChecks, Loader2, Minus, NotebookPen, Radar } from "lucide-react";
import { conversationPlan, parseChatSegments, type ChatMessage, type ChatSegment, type PlanStep } from "../../../shared/chat";
import { useT } from "../../i18n";
import { ChatMarkdown } from "./ChatMarkdown";
import { CalcCard, ToolStep } from "./ChatSteps";
import { CitationContext } from "./Citations";
import type { Run } from "./chatRuns";
import "./chatActivity.css";

type Step = Extract<ChatSegment, { kind: "calc" | "tool" | "notes" }>;
/** The steps of one model: the answer's own, or a council member's. */
type Group = { model: string; steps: Step[]; plan: PlanStep[] };
type Turn = { id: string; n: number; question: string; message: ChatMessage; groups: Group[]; count: number };

const stepsOf = (text: string) =>
  parseChatSegments(text).filter((segment): segment is Step => segment.kind === "calc" || segment.kind === "tool" || segment.kind === "notes");

function turnOf(message: ChatMessage, question: string, n: number): Turn {
  const groups: Group[] = (message.concilium?.members ?? []).map((member) => ({
    model: member.model.model,
    steps: stepsOf(member.answer),
    // A member plans its own share; the conversation's plan is the chairman's.
    plan: conversationPlan([{ role: "assistant", content: member.answer }], member.status === "thinking"),
  }));
  const own = message.error ? [] : stepsOf(message.content);
  const chair = message.concilium?.members[message.concilium.chairman];
  groups.push({ model: chair ? `${chair.model.model} · Chairman` : "", steps: own, plan: [] });
  const used = groups.filter((group) => group.steps.length || group.plan.length);
  return { id: message.id, n, question, message, groups: used, count: used.reduce((sum, group) => sum + group.steps.length, 0) };
}

function PlanList({ steps }: { steps: PlanStep[] }) {
  const t = useT();
  return (
    <ol className="chat-plan-steps">
      {steps.map((step, i) => (
        <li key={i} data-status={step.status}>
          {step.status === "done" ? (
            <CircleCheck size={14} aria-label={t("Hecho")} />
          ) : step.status === "doing" ? (
            <Loader2 size={14} className="spin" aria-label={t("En curso")} />
          ) : (
            <Circle size={14} aria-label={t("Pendiente")} />
          )}
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** The conversation's plan; what earlier questions finished is folded. */
function Plan({ plan, turn }: { plan: PlanStep[]; turn: number }) {
  const t = useT();
  const count = (n: number) => (n === 1 ? t("1 paso") : t("{n} pasos").replace("{n}", String(n)));
  const earlier = plan.filter((step) => step.status === "done" && step.turn < turn),
    shown = plan.filter((step) => !earlier.includes(step));
  const done = plan.filter((step) => step.status === "done").length;
  return (
    <section className="chat-plan" data-testid="chat-plan">
      <div className="chat-plan-head">
        <ListChecks size={14} />
        <span>{t("Plan")}</span>
        <small>
          {done}/{count(plan.length)}
        </small>
      </div>
      {earlier.length > 0 && (
        <details className="chat-plan-earlier">
          <summary>
            <ChevronRight size={12} />
            {t("Hecho antes")} · {count(earlier.length)}
          </summary>
          <PlanList steps={earlier} />
        </details>
      )}
      {shown.length > 0 && <PlanList steps={shown} />}
    </section>
  );
}

const TurnSteps = memo(function TurnSteps({ turn, onOpenRecord }: { turn: Turn; onOpenRecord?: (rowId: string) => void }) {
  const t = useT();
  const handlers = useMemo(() => ({ sources: turn.message.sources, onOpenRecord }), [turn.message.sources, onOpenRecord]);
  const step = (item: Step, key: number): ReactNode =>
    item.kind === "calc" ? (
      <CalcCard key={key} code={item.code} result={item.result} />
    ) : item.kind === "tool" ? (
      <ToolStep key={key} trace={item.trace} />
    ) : (
      <details key={key} className="chat-notes">
        <summary>
          <NotebookPen size={13} /> {t("Notas de investigación")}
        </summary>
        <ChatMarkdown text={item.text} />
      </details>
    );
  return (
    <CitationContext.Provider value={handlers}>
      {turn.groups.map((group, i) => (
        <div key={i} className="chat-activity-group">
          {group.model && <h4>{group.model}</h4>}
          {group.plan.length > 0 && <PlanList steps={group.plan} />}
          {group.steps.map(step)}
        </div>
      ))}
    </CitationContext.Provider>
  );
});

export function ChatActivity({
  messages,
  run,
  compact,
  onOpenRecord,
}: {
  messages: ChatMessage[];
  /** The answer being written, if any. */
  run: Run | null;
  compact: boolean;
  onOpenRecord?: (rowId: string) => void;
}) {
  const t = useT();
  const key = compact ? "imago.chat.panel.activity" : "imago.chat.activity";
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (compact ? "false" : "true")) === "true");
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const saved = useMemo(() => {
    const turns: Turn[] = [];
    let question = "",
      n = 0;
    for (const message of messages) {
      if (message.role === "user") {
        question = message.content;
        n++;
      } else turns.push(turnOf(message, question, n));
    }
    return { turns, question, n };
  }, [messages]);
  const live = useMemo<ChatMessage | null>(
    () => (run ? { id: "streaming", role: "assistant", content: run.content, concilium: run.concilium, sources: run.sources, createdAt: "" } : null),
    [run],
  );
  const turns = useMemo(
    () => [...saved.turns, ...(live ? [turnOf(live, saved.question, saved.n)] : [])].filter((turn) => turn.groups.length),
    [saved, live],
  );
  const plan = useMemo(() => conversationPlan(live ? [...messages, live] : messages, !!live), [messages, live]);

  // The newest step stays in view while it works, unless the reader scrolled up.
  useEffect(() => {
    if (open && pinned.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [open, turns]);

  if (!turns.length && !plan.length) return null;
  const last = messages.at(-1);
  const state = run ? "active" : last?.error ? "failed" : last?.interrupted ? "cancelled" : "completed";
  const status = t({ active: "Trabajando…", failed: "Error", cancelled: "Detenido", completed: "Completado" }[state]);
  const change = (next: boolean) => {
    setOpen(next);
    localStorage.setItem(key, String(next));
    requestAnimationFrame(() => toggle.current?.focus());
  };
  if (!open)
    return (
      <button
        ref={toggle}
        type="button"
        className="chat-activity-orb"
        data-testid="chat-activity"
        data-state={state}
        aria-expanded={false}
        aria-label={`${t("Ver la actividad del chat")}: ${status}`}
        data-tooltip={`${t("Ver la actividad del chat")} · ${status}`}
        onClick={() => change(true)}
      >
        <Radar size={20} />
      </button>
    );
  return (
    <section
      className="chat-activity"
      data-testid="chat-activity"
      data-state={state}
      aria-label={t("Actividad del chat")}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        change(false);
      }}
    >
      <header>
        <div>
          <h3>{t("Actividad del chat")}</h3>
          <p role="status">{status}</p>
        </div>
        <button ref={toggle} type="button" aria-expanded={true} aria-label={t("Minimizar la actividad")} data-tooltip={t("Minimizar la actividad")} onClick={() => change(false)}>
          <Minus size={16} />
        </button>
      </header>
      {plan.length > 0 && <Plan plan={plan} turn={saved.n} />}
      {turns.length > 0 && (
        <div
          ref={list}
          className="chat-activity-turns"
          onScroll={(event) => {
            const el = event.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {turns.map((turn, i) => {
            // The latest question is open until the reader says otherwise. An
            // answer keeps its place by question: its id changes once it is saved.
            const shown = chosen[turn.n] ?? i === turns.length - 1;
            return (
              <section key={turn.n} className="chat-activity-turn" data-testid="chat-activity-turn">
                <button type="button" className="chat-activity-question" aria-expanded={shown} onClick={() => setChosen({ ...chosen, [turn.n]: !shown })}>
                  <ChevronRight size={13} />
                  <span>{turn.question}</span>
                  <small>{turn.count}</small>
                </button>
                {shown && <TurnSteps turn={turn} onOpenRecord={onOpenRecord} />}
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
