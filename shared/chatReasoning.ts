// The chat's thinking level, adapted from Nodus Research's research effort
// (shared/researchReasoning.ts): which levels each model family publishes,
// which one a model starts on and how a level is asked of each provider.
// Only documented families have a ladder; any other model shows no control
// and is asked nothing, so it answers as it always did.
import type { ModelChoice } from "./aiConfig";

export const CHAT_EFFORTS = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "on"] as const;
export type ChatEffort = (typeof CHAT_EFFORTS)[number];
export const isChatEffort = (value: unknown): value is ChatEffort =>
  typeof value === "string" && (CHAT_EFFORTS as readonly string[]).includes(value);

/** How the level reaches the provider. */
type Mode =
  | "none"
  | "effort"
  | "gemini-budget"
  | "gemini-level"
  | "anthropic-adaptive"
  | "anthropic-budget"
  | "toggle"
  | "local";
export type ChatReasoningProfile = { mode: Mode; levels: ChatEffort[] };
const profile = (mode: Mode, ...levels: ChatEffort[]): ChatReasoningProfile => ({ mode, levels });
const unknown = () => profile("none");

/** Interface names of the levels; the same as Nodus. */
export const EFFORT_LABELS: Record<ChatEffort, string> = {
  none: "Desactivado",
  off: "Desactivado",
  minimal: "Mínimo",
  low: "Bajo",
  medium: "Medio",
  high: "Alto",
  xhigh: "Muy alto",
  max: "Máximo",
  on: "Thinking activado",
};

/** Lowest legal thinking mode for the Claude families that cannot switch it off. */
function anthropicOffType(model: string): "disabled" | "adaptive" {
  return /^claude-opus-5[.-]5(?:[.-]|$)|^claude-(?:mythos|fable)(?:[.-]|$)/i.test(model) ? "adaptive" : "disabled";
}

/** The levels a model publishes, from its provider and id. */
export function chatReasoningProfile(choice: ModelChoice | null | undefined): ChatReasoningProfile {
  if (!choice || choice.provider === "local") return unknown();
  const id = choice.model.toLowerCase();
  switch (choice.provider) {
    case "ollama":
      if (/gpt-oss/.test(id)) return profile("local", "low", "medium", "high");
      if (/qwen3(?!.*(?:instruct|coder))|deepseek-r1|deepseek-v3[.-][12]|magistral/.test(id)) return profile("local", "off", "on");
      return unknown();
    case "lmstudio":
      return unknown();
    case "openai":
    case "custom":
      if (/gpt-oss/.test(id)) return profile("effort", "low", "medium", "high");
      if (/^gpt-6(?:[.-]|$)/.test(id)) return profile("effort", "low", "medium", "high", "xhigh", "max");
      if (/chat|^gpt-4|^o1-(?:mini|preview)/.test(id)) return unknown();
      if (/^gpt-5.*-pro/.test(id)) return /^gpt-5-pro/.test(id) ? profile("effort", "high") : profile("effort", "medium", "high", "xhigh");
      if (/^gpt-5.*codex/.test(id))
        return profile("effort", "low", "medium", "high", ...(/^gpt-5[.-](?:codex|1-codex(?!-max))/.test(id) ? [] : ["xhigh" as const]));
      if (/^gpt-5\.6/.test(id)) return profile("effort", "none", "low", "medium", "high", "xhigh", "max");
      if (/^gpt-5\.[2-5]/.test(id)) return profile("effort", "none", "low", "medium", "high", "xhigh");
      if (/^gpt-5\.1/.test(id)) return profile("effort", "none", "low", "medium", "high");
      if (/^gpt-5(?:-|$)/.test(id)) return profile("effort", "minimal", "low", "medium", "high");
      if (/^o[134](?:-|$)/.test(id)) return /-pro/.test(id) ? profile("effort", "high") : profile("effort", "low", "medium", "high");
      return unknown();
    case "gemini":
      if (/^gemini-3/.test(id)) {
        if (/^gemini-3-pro/.test(id)) return profile("gemini-level", "low", "high");
        if (/pro|^gemini-3\.[78]-flash/.test(id)) return profile("gemini-level", "low", "medium", "high");
        return profile("gemini-level", "minimal", "low", "medium", "high");
      }
      if (/^gemini-2\.5/.test(id)) return profile("gemini-budget", ...(/pro/.test(id) ? [] : ["none" as const]), "low", "medium", "high");
      return unknown();
    case "anthropic":
      if (/mythos|fable/.test(id))
        return profile("anthropic-adaptive", "low", "medium", "high", ...(/preview/.test(id) ? [] : ["xhigh" as const]), "max");
      if (/claude-(?:opus|sonnet)-(?:4[.-][6-9]|5)/.test(id))
        return profile("anthropic-adaptive", "none", "low", "medium", "high", ...(/4[.-]6/.test(id) ? [] : ["xhigh" as const]), "max");
      if (/claude-(?:3[.-]7|(?:opus|sonnet|haiku)-4)|claude-3-7/.test(id)) return profile("anthropic-budget", "none", "low", "medium", "high");
      return unknown();
    case "deepseek":
      if (/v4|deepseek-chat|deepseek-reasoner|deepseek-(?:flash|pro)(?:-|$)/.test(id)) return profile("toggle", "none", "low", "high", "max");
      return unknown();
    case "xiaomi":
      return /mimo/.test(id) ? profile("toggle", "none", "on") : unknown();
    case "groq":
    case "cerebras":
      if (/gpt-oss/.test(id)) return profile("effort", "low", "medium", "high");
      if (/qwen[/-]?3\.8|gemma-4/.test(id)) return profile("effort", "none", "low", "medium", "high");
      if (choice.provider === "groq" && /qwen3(?:\.6)?-/.test(id)) return profile("toggle", "none", "on");
      return unknown();
    case "openrouter": {
      if (/deepseek\/deepseek-r1|kimi-k2-thinking|minimax.*(?:m2|m3)/.test(id)) return profile("effort", "low", "medium", "high");
      const [vendor, ...rest] = id.split("/");
      const native = ({ google: "gemini" } as Record<string, string>)[vendor] ?? vendor;
      if (["openai", "anthropic", "gemini", "deepseek", "xiaomi"].includes(native)) {
        const inner = chatReasoningProfile({ provider: native as ModelChoice["provider"], model: rest.join("/") });
        // OpenRouter takes one effort field for every vendor.
        if (inner.levels.length) return { mode: "effort", levels: inner.levels };
      }
      return unknown();
    }
  }
  return unknown();
}

/** How deep each level reasons, to find the one nearest the middle. */
const depth: Partial<Record<ChatEffort, number>> = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };

/** Medium when the model has it; otherwise the nearest level, the lighter on a tie. */
export function defaultChatEffort(levels: readonly ChatEffort[]): ChatEffort | undefined {
  if (levels.includes("medium")) return "medium";
  let best: ChatEffort | undefined,
    distance = Infinity;
  for (const level of levels) {
    const rank = depth[level];
    if (rank === undefined) continue;
    const d = Math.abs(rank - depth.medium!);
    if (d < distance || (d === distance && rank < (depth[best!] ?? Infinity))) {
      best = level;
      distance = d;
    }
  }
  return best ?? levels[0];
}

/** The level to use for a model: the one remembered for it if it still has it, or its default. */
export function chatEffortFor(remembered: Record<string, unknown> | undefined, choice: ModelChoice | null | undefined) {
  const levels = chatReasoningProfile(choice).levels;
  if (!choice || !levels.length) return undefined;
  const stored = remembered?.[effortKey(choice)];
  return isChatEffort(stored) && levels.includes(stored) ? stored : defaultChatEffort(levels);
}
export const effortKey = (choice: ModelChoice) => `${choice.provider}|${choice.model}`;

/** Room for the thinking on top of the visible answer. */
export function thinkingAllowance(effort: ChatEffort | undefined): number {
  return ({ minimal: 512, low: 1024, medium: 4096, high: 8192, xhigh: 16384, max: 32768, on: 8192 } as Partial<Record<ChatEffort, number>>)[
    effort ?? "none"
  ] ?? 0;
}

/** The output budget of one call: the answer plus its thinking, within what most models accept. */
export function chatOutputTokens(visible: number, choice: ModelChoice, effort: ChatEffort | undefined) {
  const native = resolveEffort(chatReasoningProfile(choice), effort);
  if (!native || native === "none" || native === "off") return visible;
  return Math.min(visible + thinkingAllowance(native), 48_000);
}

function resolveEffort(p: ChatReasoningProfile, requested: ChatEffort | undefined): ChatEffort | undefined {
  if (!p.levels.length || !requested) return undefined;
  return p.levels.includes(requested) ? requested : defaultChatEffort(p.levels);
}

/**
 * The fields that ask a provider for a thinking level, merged into the
 * request body. Nothing for a model without a published ladder.
 */
export function chatReasoningBody(choice: ModelChoice, requested: ChatEffort | undefined, maxTokens: number): Record<string, unknown> {
  const p = chatReasoningProfile(choice);
  const effort = resolveEffort(p, requested);
  if (!effort) return {};
  const off = effort === "none" || effort === "off";
  if (choice.provider === "openrouter")
    return { reasoning: off ? { enabled: false } : effort === "on" ? { enabled: true } : { effort } };
  if (p.mode === "gemini-level" || p.mode === "gemini-budget")
    return {
      extra_body: {
        google: {
          thinking_config:
            p.mode === "gemini-level"
              ? { thinking_level: effort }
              : { thinking_budget: off ? 0 : Math.min(thinkingAllowance(effort), Math.max(128, maxTokens - 1024)) },
        },
      },
    };
  if (p.mode === "anthropic-adaptive")
    return { thinking: { type: off ? anthropicOffType(choice.model) : "adaptive" }, output_config: { effort: off ? "low" : effort } };
  if (p.mode === "anthropic-budget")
    return {
      thinking: off
        ? { type: "disabled" }
        : { type: "enabled", budget_tokens: Math.min(thinkingAllowance(effort), Math.max(1024, maxTokens - 1024)) },
    };
  if (p.mode === "toggle") {
    if (choice.provider === "groq") return { reasoning_effort: off ? "none" : "default" };
    return { thinking: { type: off ? "disabled" : "enabled" }, ...(choice.provider === "deepseek" && !off ? { reasoning_effort: effort } : {}) };
  }
  if (p.mode === "local") return { think: off ? false : effort === "on" ? true : effort };
  return { reasoning_effort: effort };
}
