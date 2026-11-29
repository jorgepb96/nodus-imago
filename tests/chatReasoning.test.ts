// The chat's thinking level, the same system as Nodus Research: the levels
// offered are the ones each provider's catalogue publishes; the family says
// how a level is sent and stands in only when the catalogue cannot be read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiProviders } from "../electron/ai/apiProviders";
import {
  advertisedEfforts,
  chatEffortChoices,
  chatEffortFor,
  chatOutputTokens,
  chatReasoningBody,
  chatReasoningProfile,
  defaultChatEffort,
  effortKey,
} from "../shared/chatReasoning";
import type { ModelChoice } from "../shared/aiConfig";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

/** A provider catalogue served from memory, read with the app's own listing. */
async function catalogue(provider: ModelChoice["provider"], rows: unknown[]) {
  const fetcher = (async () => json({ data: rows })) as unknown as typeof fetch;
  const providers = new ApiProviders({ get: () => "key" } as any, fetcher, async () => true);
  return providers.list(provider as any, {}, true, new AbortController().signal);
}

test("the levels are read from each catalogue as Nodus reads them", async () => {
  const [anthropic] = await catalogue("anthropic", [
    { id: "claude-x", capabilities: { effort: { supported: true, low: { supported: true }, high: { supported: true }, max: { supported: false } } } },
  ]);
  assert.deepEqual(anthropic.reasoningLevels, ["low", "high"]);
  // DeepSeek lists its levels but not the switch that turns thinking off, which it accepts.
  const [deepseek] = await catalogue("deepseek", [{ id: "deepseek-flash", effort: { supported_levels: ["low", "high", "max"] } }]);
  assert.deepEqual(deepseek.reasoningLevels, ["none", "low", "high", "max"]);
  // OpenRouter publishes highest first; a mandatory model has no off stop.
  const [open, plain] = await catalogue("openrouter", [
    { id: "a/think", reasoning: { mandatory: true, supported_efforts: ["high", "medium", "low", "none"] } },
    { id: "b/plain" },
  ]);
  assert.deepEqual([open.reasoningLevels, open.reasoningMandatory], [["low", "medium", "high"], true]);
  assert.equal(plain.reasoningLevels, undefined);
  // Unknown words in a catalogue are not levels.
  assert.deepEqual(advertisedEfforts(["low", "turbo", "low", 3, "max"]), ["low", "max"]);
});

test("the picker offers only published levels; a model's name never adds any", () => {
  const gemini: ModelChoice = { provider: "gemini", model: "gemini-3.5-flash" };
  assert.deepEqual(chatEffortChoices(undefined), []);
  assert.equal(chatEffortFor({}, gemini, undefined), undefined, "no catalogue levels, no control");
  // The family still says how to send a level if the catalogue cannot be read at answer time.
  assert.deepEqual(chatReasoningProfile(gemini).levels, ["minimal", "low", "medium", "high"]);
  assert.equal(chatReasoningProfile(gemini).mode, "gemini-level");
});

test("each model starts on medium, or the level nearest to it, and remembers the user's choice", () => {
  assert.equal(defaultChatEffort(["none", "low", "medium", "high"]), "medium");
  assert.equal(defaultChatEffort(["none", "low", "high", "max"]), "low", "the lighter level on a tie");
  assert.equal(defaultChatEffort(["on"]), "on");
  const flash: ModelChoice = { provider: "deepseek", model: "deepseek-flash" };
  const info = { reasoningLevels: ["none", "low", "high", "max"] };
  assert.equal(chatEffortFor({}, flash, info), "low");
  assert.equal(chatEffortFor({ [effortKey(flash)]: "max" }, flash, info), "max");
  // A remembered level the model no longer publishes falls back to its default.
  assert.equal(chatEffortFor({ [effortKey(flash)]: "xhigh" }, flash, info), "low");
});

test("a level is sent with each provider's own fields", () => {
  const body = (provider: ModelChoice["provider"], model: string, effort: any, levels?: string[], maxTokens = 8192) =>
    chatReasoningBody({ provider, model }, effort, maxTokens, levels ? { reasoningLevels: levels } : undefined);
  assert.deepEqual(body("deepseek", "deepseek-flash", "high", ["none", "low", "high", "max"]), { thinking: { type: "enabled" }, reasoning_effort: "high" });
  assert.deepEqual(body("deepseek", "deepseek-flash", "none", ["none", "low", "high", "max"]), { thinking: { type: "disabled" } });
  assert.deepEqual(body("openrouter", "meta/muse-ember", "high", ["minimal", "high"]), { reasoning: { effort: "high" } });
  assert.deepEqual(body("openrouter", "openai/gpt-5.5", "none", ["none", "low"]), { reasoning: { enabled: false } });
  assert.deepEqual(body("openai", "gpt-5.5", "medium", ["none", "medium"]), { reasoning_effort: "medium" });
  // Claude: an unknown family with published levels uses the effort setting alone.
  assert.deepEqual(body("anthropic", "claude-new", "high", ["low", "high"]), { output_config: { effort: "high" } });
  assert.deepEqual(body("anthropic", "claude-opus-4-7", "max"), { thinking: { type: "adaptive" }, output_config: { effort: "max" } });
  assert.deepEqual(body("anthropic", "claude-opus-4-7", "none"), { thinking: { type: "disabled" }, output_config: { effort: "low" } });
  assert.deepEqual(body("anthropic", "claude-sonnet-4-0", "high"), { thinking: { type: "enabled", budget_tokens: 7168 } });
  assert.deepEqual(body("gemini", "gemini-3.5-flash", "low"), { extra_body: { google: { thinking_config: { thinking_level: "low" } } } });
  assert.deepEqual(body("gemini", "gemini-2.5-flash", "none"), { extra_body: { google: { thinking_config: { thinking_budget: 0 } } } });
  assert.deepEqual(body("ollama", "qwen3:8b", "on"), { think: true });
  // A model with no levels anywhere is asked nothing.
  assert.deepEqual(body("custom", "my-model", "high"), {});
  assert.deepEqual(body("deepseek", "deepseek-flash", undefined, ["none", "low"]), {});
});

test("thinking gets room on top of the answer, within what models accept", () => {
  const flash: ModelChoice = { provider: "deepseek", model: "deepseek-flash" };
  const info = { reasoningLevels: ["none", "low", "high", "max"] };
  assert.equal(chatOutputTokens(4096, flash, "none", info), 4096);
  assert.equal(chatOutputTokens(4096, flash, "low", info), 4096 + 1024);
  assert.equal(chatOutputTokens(8192, flash, "max", info), 8192 + 32768);
  assert.equal(chatOutputTokens(30000, flash, "max", info), 48000);
  assert.equal(chatOutputTokens(4096, { provider: "custom", model: "x" }, "high"), 4096);
});
