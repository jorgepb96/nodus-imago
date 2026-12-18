// One turn of the database chat, run in the main process because it holds
// the provider keys. The model works as an agent: it writes a ```plan, then
// as many ```calc blocks as it needs, one at a time; each runs in the
// isolated process and its result goes back to the model, until it writes
// the answer. In Concilium mode every member does the same on its own and
// the chairman weighs their answers into one. The conversation is saved also
// when the user has moved to another chat.
import { randomUUID as uuid } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { StreamCut, type ApiProviders } from "../ai/apiProviders";
import {
  CALC_ROUNDS,
  buildChatContext,
  buildChatUser,
  calcResultBlock,
  calcResultText,
  nextStep,
  chatSystem,
  chatTitle,
  composeChatSystemPrompt,
  conciliumBrief,
  readableAnswer,
  validateConcilium,
  type ChatConversation,
  type ChatDataPart,
  type ChatDelta,
  type ChatMessage,
  type ChatMode,
  type ChatSystemPrompt,
  type ChatTurnRequest,
  type ChatTurnResult,
  type ConciliumResult,
} from "../../shared/chat";
import { chatOutputTokens, chatReasoningBody, type ChatEffort } from "../../shared/chatReasoning";
import type { ModelChoice } from "../../shared/aiConfig";
import { runCalc } from "./sandbox";
import { asLanguage, type Language } from "../../shared/language";
import {
  CALLS_PER_ROUND,
  RESEARCH_LIMITS,
  SourceRegistry,
  checkCitations,
  compact,
  extractSteps,
  passagesText,
  recordText,
  researchPrompt,
  toRequest,
  toolResultBlock,
  type ResearchImage,
  type ResearchPassage,
  type ResearchRecord,
  type ToolCall,
  type ToolTrace,
  finalAnswerNote,
  zoteroPrompt,
  webPrompt,
  freedomPrompt,
  viewsNamed,
  condenseNote,
  contextBudget,
  contextWeight,
  resumeNote,
} from "../../shared/research";
import { anthropicVisionContent, openAiVisionContent } from "../../shared/visionContent";
import { AgentViews, calcProgram, viewProgram } from "./agentViews";
import { zoteroAvailable, zoteroPages } from "../zotero/client";
import { ZoteroTools, zoteroInventory } from "../zotero/research";
import { WebTools } from "../web/research";

type Call = (command: string, input?: unknown) => Promise<any>;

/** What one model needs to work through a question. */
type AgentInput = {
  choice: ModelChoice;
  effort?: ChatEffort;
  system: string;
  user: string;
  mode: ChatMode;
  settings: any;
  language: Language;
  /** Every record as JSON, read once per turn and only when a calculation needs it. */
  dataset: () => Promise<string>;
  signal: AbortSignal;
  /** The answer so far, each time it grows. */
  onText: (text: string) => void;
  /** The model's thinking so far, across every round. */
  onReasoning: (text: string) => void;
  /** References of this turn, shared by every model that works on it. */
  registry: SourceRegistry;
  /** Names and ids of the collection's databases, for tools that take names. */
  databases: () => Promise<{ id: string; name: string }[]>;
  /** A reference was added: citations can show. */
  onSources: () => void;
  /** The agent's own views in this conversation. */
  views: AgentViews;
  /** The user's Zotero library, when Zotero is open. */
  zotero: ZoteroTools | null;
  /** The internet, when the user lets the chat search outside. */
  web: WebTools | null;
};

/** Waits before asking again for an answer that broke off, in milliseconds. */
const CUT_RETRIES = [1000, 3000];
/** Where a calculation or tool block begins. */
const STEP_START = /```(?:calc|tool)[^\S\n]*\n/;
type ApiMessage = { role: "user" | "assistant"; content: unknown; digest?: string };
type ToolOutcome = { full: string; digest: string; trace: ToolTrace; images: ResearchImage[] };

export class ChatRunner {
  private running = new Map<string, AbortController>();
  constructor(
    private call: Call,
    private providers: ApiProviders,
    private sandbox: string,
    private send: (delta: ChatDelta) => void,
  ) {}

  isRunning(conversationId: string) {
    return this.running.has(conversationId);
  }
  cancel(conversationId: string) {
    this.running.get(conversationId)?.abort();
  }
  cancelAll() {
    for (const abort of this.running.values()) abort.abort();
  }

  async run(request: ChatTurnRequest): Promise<ChatTurnResult> {
    if (this.running.has(request.conversationId))
      throw new Error("Esta conversación ya está respondiendo.");
    const abort = new AbortController();
    this.running.set(request.conversationId, abort);
    try {
      return await this.turn(request, abort.signal);
    } finally {
      this.running.delete(request.conversationId);
    }
  }

  /**
   * The working loop of one model: each round it may write calculations and
   * tool calls (several at once); they run, their results go back to it, and
   * it goes on until it writes the answer. Returns the whole answer: its plan,
   * each step with its result, and the final text.
   */
  async agent(input: AgentInput): Promise<string> {
    const { choice, effort, mode, signal } = input;
    const api: ApiMessage[] = [{ role: "user", content: input.user }];
    const limits = RESEARCH_LIMITS[mode];
    // The levels the catalogue publishes decide how the level is sent, as in Nodus.
    const catalogue = await this.providers.reasoningInfo(choice, input.settings.apiProfiles, input.settings.remoteEnabled, signal);
    const info = effort ? catalogue : undefined;
    // What the model can keep in view; past it the investigation condenses itself.
    const budget = Math.max(24_000, contextBudget(catalogue?.contextLength, choice.provider === "local") - input.system.length);
    const maxTokens = chatOutputTokens(mode === "extended" ? 8192 : 4096, choice, effort, info);
    const extra = chatReasoningBody(choice, effort, maxTokens, info);
    const shown = new Set<string>();
    let content = "",
      reasoning = "",
      rounds = 0,
      calls = 0,
      calcs = 0,
      bare = 0,
      vision = true,
      pressed = false;
    // Asks for the answer itself, once: added to the results the model is reading.
    const answerNow = () => {
      pressed = true;
      const note = `\n\n${finalAnswerNote(input.language)}`;
      const last = api[api.length - 1];
      if (last.role !== "user") api.push({ role: "user", content: note.trim() });
      else if (Array.isArray(last.content)) {
        const parts = last.content as { type?: string; text?: string }[];
        const text = parts.find((part) => part.type === "text");
        if (text) text.text = `${text.text ?? ""}${note}`;
      } else last.content = `${String(last.content)}${note}`;
    };
    for (;;) {
      let live = "";
      // Each round thinks again: its thinking follows the previous one's.
      if (reasoning) reasoning += "\n\n";
      const thoughtBefore = reasoning;
      const ask = (messages: ApiMessage[]) =>
        this.providers.chatStream(
          {
            choice,
            profiles: input.settings.apiProfiles,
            remoteEnabled: input.settings.remoteEnabled,
            system: input.system,
            messages: messages.map(({ role, content }) => ({ role, content })),
            maxTokens,
            extra,
          },
          (piece) => {
            live += piece;
            input.onText(content + live);
          },
          signal,
          (piece) => {
            reasoning += piece;
            input.onReasoning(reasoning.trim());
          },
        );
      // An answer that breaks off is asked for again from this round: what was
      // already worked out stays, and only its half-written text is dropped.
      const stream = async (messages: ApiMessage[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await ask(messages);
          } catch (error) {
            if (signal.aborted || !(error instanceof StreamCut) || attempt >= CUT_RETRIES.length) throw error;
            await sleep(CUT_RETRIES[attempt], undefined, { signal });
            live = "";
            reasoning = thoughtBefore;
            input.onText(content);
            input.onReasoning(reasoning.trim());
          }
        }
      };
      let text: string;
      try {
        text = await stream(api);
      } catch (error) {
        // A model that cannot see images: the images become a note and it goes on.
        const last = api[api.length - 1];
        if (signal.aborted || !Array.isArray(last.content)) throw error;
        vision = false;
        last.content = `${last.digest ?? ""}\n\n(The images could not be sent: this model does not accept images. Rely on records, captions and texts, and say so.)`;
        live = "";
        text = await stream(api);
      }
      if (reasoning === thoughtBefore) reasoning = reasoning.trimEnd();
      let found = extractSteps(text);
      // Some models write the step they want inside their thinking and leave
      // the answer empty: the step is taken from there.
      if (!found && !text.trim()) {
        const thought = reasoning.slice(thoughtBefore.length);
        const at = thought.search(STEP_START);
        const inThought = at >= 0 ? extractSteps(thought.slice(at)) : null;
        if (inThought) {
          text = thought.slice(at, at + inThought.end);
          found = extractSteps(text);
        }
      }
      if (!found) {
        // An empty answer is never the end, and neither is the plan or the
        // notes alone: the model goes on from them, and is at last asked once
        // to write the answer.
        if (!readableAnswer(text) && !pressed && !signal.aborted) {
          if (text.trim()) {
            content += `${text.trim()}\n`;
            input.onText(content);
            api.push({ role: "assistant", content: text }, { role: "user", content: nextStep(input.language, false) });
          }
          if (!text.trim() || ++bare > 2) answerNow();
          continue;
        }
        content += text;
        break;
      }
      // Past the limit the model was told to answer; steps it still asks for
      // are not run, and what it wrote before them is the answer.
      if (rounds >= limits.rounds || calls >= limits.calls) {
        const said = text.slice(0, text.search(STEP_START)).trimEnd();
        if (!said && !pressed && !signal.aborted) {
          api.push({ role: "assistant", content: text }, { role: "user", content: "" });
          answerNow();
          continue;
        }
        content += said;
        break;
      }
      rounds++;
      const asked = text.slice(0, found.end);
      content += asked;
      input.onText(content);
      const full: string[] = [],
        digest: string[] = [],
        images: ResearchImage[] = [];
      for (const step of found.steps) {
        if (signal.aborted) throw new Error("Solicitud cancelada.");
        if (step.kind === "calc") {
          if (calcs >= CALC_ROUNDS[mode]) {
            full.push("Calculation not run: the limit of calculations for this answer was reached.");
            continue;
          }
          // A calculation can read the agent's views as \`views.V1\` and a database as \`db("name")\`.
          await this.workOutViews(input, input.views.known().filter((alias) => step.code.includes(alias)), signal);
          const outcome = await runCalc(this.sandbox, calcProgram(step.code, input.views.computed()), await input.dataset(), signal, {
            timeoutMs: mode === "extended" ? 15_000 : 8000,
          });
          if (signal.aborted) throw new Error("Solicitud cancelada.");
          calcs++;
          content += calcResultBlock(outcome);
          const result = calcResultText(outcome, input.language);
          full.push(result);
          digest.push(result.length > 4000 ? result.slice(0, 4000) + "…" : result);
          input.onText(content);
          continue;
        }
        if (step.error) {
          full.push(`Tool block not run: ${step.error}`);
          content += toolResultBlock({ tool: "tool", label: "", error: step.error });
          continue;
        }
        for (const call of step.calls.slice(0, CALLS_PER_ROUND)) {
          if (calls >= limits.calls) break;
          // A placeholder step («noop») asks for nothing: it is passed over quietly.
          if (/^(noop|none|tool|nothing)$/i.test(call.tool) && !call.query && !call.ids && !call.images) continue;
          calls++;
          const outcome = await this.tool(call, input, shown, vision, signal);
          full.push(outcome.full);
          digest.push(outcome.digest);
          images.push(...outcome.images);
          content += toolResultBlock(outcome.trace);
          input.onText(content);
          input.onSources();
        }
      }
      const last = rounds >= limits.rounds || calls >= limits.calls;
      const after = nextStep(input.language, last);
      const body = `${full.join("\n\n---\n\n")}\n\n${after}`;
      const caption = (image: ResearchImage) => {
        const alias = input.registry.image(image.assetId, image.rowId, image.title);
        return `${alias}: «${image.title}»`;
      };
      const message: unknown = images.length
        ? (choice.provider === "anthropic" ? anthropicVisionContent : openAiVisionContent)(
            `${body}\n\nImages, in this order: ${images.map(caption).join("; ")}`,
            images.map((image) => ({ base64: image.base64, mediaType: image.mediaType })),
          )
        : body;
      api.push(
        { role: "assistant", content: asked },
        { role: "user", content: message, digest: `${digest.join("\n\n---\n\n")}\n\n${after}` },
      );
      await this.condense(api, budget, input, { maxTokens, extra, signal }, (trace) => {
        content += toolResultBlock(trace);
        input.onText(content);
      });
    }
    return content.trim();
  }

  /**
   * Keeps a long investigation going, as Claude Code does with its context:
   * older images go first; if that is not enough, the model writes its research
   * notes and goes on from them. References stay valid, as the registry keeps them.
   */
  private async condense(
    api: ApiMessage[],
    budget: number,
    input: AgentInput,
    options: { maxTokens: number; extra: Record<string, unknown> | undefined; signal: AbortSignal },
    onCondensed: (trace: ToolTrace) => void,
  ): Promise<void> {
    const size = contextWeight(api);
    if (size <= budget * 0.75) return;
    compact(api, budget * 0.75);
    if (contextWeight(api) <= budget * 0.75) return;
    const tokens = Math.round(size / 3);
    try {
      const last = api[api.length - 1];
      const ask = `\n\n${condenseNote(input.language)}`;
      const closing =
        typeof last.content === "string"
          ? { role: last.role, content: `${last.content}${ask}` }
          : { role: last.role, content: [...(last.content as unknown[]), { type: "text", text: ask }] };
      const notes = await this.providers.chatStream(
        {
          choice: input.choice,
          profiles: input.settings.apiProfiles,
          remoteEnabled: input.settings.remoteEnabled,
          system: input.system,
          messages: [...api.slice(0, -1), closing].map(({ role, content }) => ({ role, content })),
          maxTokens: Math.max(options.maxTokens, 8192),
          extra: options.extra,
        },
        () => {},
        options.signal,
        () => {},
      );
      const kept = notes.replace(/```(?:calc|tool)[^\S\n]*\n[\s\S]*?```/g, "").trim();
      if (!kept) throw new Error("empty notes");
      api.splice(
        0,
        api.length,
        { role: "user", content: input.user },
        { role: "assistant", content: kept },
        { role: "user", content: `${resumeNote(input.language)}${input.views.known().length ? `\n\nYour views: ${input.views.describe()}.` : ""}` },
      );
      onCondensed({ tool: "condense", label: `~${tokens.toLocaleString(input.language)} tokens`, count: undefined });
    } catch (error) {
      if (options.signal.aborted) throw error;
      // Without notes, older results keep only their digest.
      compact(api, budget * 0.75, { digests: true });
    }
  }

  /** Works out the records of one view's code, over the data as it is now. */
  private async runView(
    input: AgentInput,
    code: string,
    signal: AbortSignal,
  ): Promise<{ ids: string[]; returned: number; byDatabase: [string, number][] } | { error: string }> {
    const outcome = await runCalc(this.sandbox, viewProgram(code, input.views.computed()), await input.dataset(), signal, { timeoutMs: 20_000, maxResult: 4_000_000 });
    if (signal.aborted) throw new Error("Solicitud cancelada.");
    if (!outcome.ok) return { error: outcome.error };
    try {
      const parsed = JSON.parse(outcome.result) as { ids: string[]; returned: number; byDatabase: [string, number][] };
      if (!Array.isArray(parsed.ids)) throw new Error("Missing ids");
      return parsed;
    } catch {
      return { error: "it did not return a list of records." };
    }
  }
  /** Works out the views a step names, once per answer; an error names the one that failed. */
  private async workOutViews(input: AgentInput, aliases: string[], signal: AbortSignal): Promise<string | null> {
    for (const alias of input.views.pending(aliases)) {
      const view = input.views.get(alias)!;
      const worked = await this.runView(input, view.code, signal);
      if ("error" in worked) return `view ${alias} could not be worked out again: ${worked.error}`;
      input.views.worked(alias, worked.ids);
    }
    const unknown = aliases.filter((alias) => !input.views.get(alias));
    return unknown.length ? `unknown view ${unknown.join(", ")}. Views: ${input.views.describe() || "none yet"}.` : null;
  }

  /** One tool call: run where the collection is, and read back as text. */
  private async tool(call: ToolCall, input: AgentInput, shown: Set<string>, vision: boolean, signal: AbortSignal): Promise<ToolOutcome> {
    const registry = input.registry;
    const fail = (error: string, label = ""): ToolOutcome => ({
      full: `${call.tool}: ${error}`,
      digest: `${call.tool}: ${error}`,
      trace: { tool: call.tool, label, error },
      images: [],
    });
    if (call.tool.startsWith("web_")) {
      if (!input.web) return fail("searching the internet is off for this chat: the user can turn it on.");
      return { ...(await input.web.run(call, signal)), images: [] };
    }
    if (call.tool.startsWith("zotero_")) {
      if (!input.zotero) return fail("Zotero is not open, or its local API is off.");
      return { ...(await input.zotero.run(call, signal)), images: [] };
    }
    let names: { id: string; name: string }[] = [];
    if (call.databases) names = await input.databases();
    const viewError = await this.workOutViews(input, viewsNamed(call), signal);
    if (viewError) return fail(viewError);
    const request = toRequest(
      call,
      registry,
      (wanted) => {
        const ids = wanted
          .map((w) => names.find((d) => d.id === w || d.name.toLowerCase() === w.trim().toLowerCase())?.id)
          .filter((id): id is string => !!id);
        return ids.length ? ids : undefined;
      },
      (alias) => input.views.records(alias),
    );
    const label = typeof call.query === "string" ? call.query.slice(0, 120) : "";
    if ("error" in request) return fail(request.error, label);
    if ("view" in request) {
      const { name, code } = request.view;
      const worked = await this.runView(input, code, signal);
      if ("error" in worked) return fail(`the view's code failed: ${worked.error}`, name);
      const alias = input.views.add(name, code, worked.ids);
      const where = worked.byDatabase.filter(([, n]) => n > 0).map(([db, n]) => `${n} in ${db}`).join(", ");
      const note =
        `view ${alias} «${name}»: ${worked.ids.length} record(s)${where ? ` (${where})` : ""}.` +
        (worked.returned > worked.ids.length ? ` ${worked.returned - worked.ids.length} returned value(s) were not record ids (_id) and were left out.` : "") +
        ` Use it as "in": ["${alias}"] in search_texts and search_images, {"tool":"records","ids":["${alias}"],"offset":0} to list it, and views.${alias} (a list of _id) in calc.`;
      return { full: note, digest: note, trace: { tool: "view", label: `${alias} · ${name}`, count: worked.ids.length }, images: [] };
    }
    try {
      signal.throwIfAborted();
      if ("look" in request) {
        if (!vision) return fail("this model does not accept images.");
        const result = (await this.call("_research", { tool: "images", args: { ids: request.look } })) as { images: ResearchImage[] };
        const refs = result.images.map((image) => registry.image(image.assetId, image.rowId, image.title));
        const missing = request.look.length - result.images.length;
        const text = `look: ${refs.length} image(s) attached below${missing ? `; ${missing} could not be read` : ""}.`;
        return {
          full: text,
          digest: `look: you already looked at ${refs.join(", ")}; look again if you need them.`,
          trace: { tool: "look", label: refs.join(", "), count: refs.length, refs },
          images: result.images,
        };
      }
      const result = (await this.call("_research", request)) as Record<string, unknown>;
      switch (request.tool) {
        case "search_texts": {
          const { passages, total, chunks, indexed } = result as { passages: ResearchPassage[]; total: number; chunks: number; indexed: number };
          const mode = (result as { mode: string }).mode;
          if (!chunks) return fail("there are no converted documents in this collection.", label);
          const header =
            `search_texts «${request.args.query}» (${mode}): ${total} passage(s) found` +
            (passages.length < total ? `; showing ${request.args.offset ?? 0 ? `${(request.args.offset ?? 0) + 1}–` : ""}${(request.args.offset ?? 0) + passages.length} (use offset for more)` : "") +
            (mode !== "literal" && indexed < chunks ? `. Note: ${chunks - indexed} of ${chunks} passages are not indexed yet and are only found by their words.` : ".");
          const out = passagesText(registry, shown, passages, header);
          return { full: out.full, digest: out.digest, trace: { tool: "search_texts", label: request.args.query, count: total, refs: out.refs }, images: [] };
        }
        case "read": {
          const { passages, total } = result as { passages: ResearchPassage[]; total: number };
          const first = passages[0];
          const document = first ? registry.document(first.documentId, first.rowId, first.recordTitle, first.fileName) : "";
          const header = `read ${document} «${first?.recordTitle ?? ""}» (${total} passages in the document)${passages.length ? "" : ": nothing at that place."}`;
          const out = passagesText(registry, shown, passages, header, { repeatSeen: true });
          return {
            full: out.full,
            digest: out.digest,
            trace: { tool: "read", label: `${first?.recordTitle ?? ""}${first?.pages ? ` · ${first.pages}` : ""}`, count: passages.length, refs: out.refs },
            images: [],
          };
        }
        case "search_images": {
          const { records, total, ranked, indexed } = result as { records: ResearchRecord[]; total: number; ranked?: boolean; indexed?: number };
          const lines = records.map((record) => recordText(registry, record));
          const from = request.args.offset ?? 0;
          // By meaning every record is ordered, so the total says nothing: the
          // model reads the closest ones and their similarity.
          const header =
            (ranked
              ? `search_images «${request.args.query ?? request.args.similarTo ?? ""}» (by meaning): records ${from + 1}–${from + records.length} of ${total} compared, closest first; similarity falls as the list goes on (use offset for more).`
              : `search_images «${request.args.query ?? ""}» (by words): ${total} record(s) match; showing ${records.length}.`) +
            (indexed === 0 ? " Note: no image is indexed yet, so only the records' text was compared." : "");
          return {
            full: [header, ...lines.map((l) => l.full)].join("\n\n"),
            digest: [header, ...lines.map((l) => l.head)].join("\n"),
            trace: { tool: "search_images", label: request.args.query ?? "", count: ranked ? records.length : total, refs: lines.map((l) => l.alias) },
            images: [],
          };
        }
        case "records": {
          const { records } = result as { records: ResearchRecord[] };
          const lines = records.map((record) => recordText(registry, record));
          return {
            full: lines.length ? lines.map((l) => l.full).join("\n\n") : "records: none of those records exists.",
            digest: lines.map((l) => l.head).join("\n"),
            trace: { tool: "records", label: records.map((r) => r.title).slice(0, 3).join(" · "), count: records.length, refs: lines.map((l) => l.alias) },
            images: [],
          };
        }
        default:
          return fail("unknown tool.");
      }
    } catch (error) {
      if (signal.aborted) throw new Error("Solicitud cancelada.");
      return fail(error instanceof Error ? error.message : String(error), label);
    }
  }

  private async turn(request: ChatTurnRequest, signal: AbortSignal): Promise<ChatTurnResult> {
    const settings = await this.call("_settings");
    const language: Language = asLanguage(settings.language);
    const conversation: ChatConversation = await this.call("chatGet", { id: request.conversationId });
    const messages = [...conversation.messages];
    let question = request.question.trim();
    const viewIds = request.viewIds ?? [];
    // What this question reads, kept with it so a later change is noticed.
    const parts: ChatDataPart[] = await this.call("_chatContext", {
      databaseIds: request.databaseIds,
      viewIds,
      criteria: request.criteria ?? null,
      mode: request.mode,
      language,
    });
    const scope = parts.map((part) => part.name);
    if (request.regenerate) {
      while (messages.length && messages[messages.length - 1].role === "assistant") messages.pop();
      question = messages[messages.length - 1]?.content ?? "";
      if (!question) throw new Error("No hay ninguna pregunta que repetir.");
      messages[messages.length - 1] = { ...messages[messages.length - 1], scope };
    } else {
      if (!question) throw new Error("Escribe una pregunta.");
      messages.push({ id: uuid(), role: "user", content: question, createdAt: new Date().toISOString(), scope });
    }
    const first = messages.filter((m) => m.role === "user").length === 1;
    const title = first && (conversation.title === "Chat" || !conversation.messageCount) ? chatTitle(question) : undefined;
    await this.call("chatUpdate", {
      ids: [conversation.id],
      databaseIds: request.databaseIds,
      viewIds,
      model: request.model,
      mode: request.mode,
      ...(request.systemPromptId !== undefined ? { systemPromptId: request.systemPromptId } : {}),
    });
    await this.call("_chatSaveMessages", { id: conversation.id, messages, title });

    const council = request.concilium ? validateConcilium(request.concilium) : null;
    const chair = council ? council.members[council.chairman] : null;
    const answer: ChatMessage = {
      id: uuid(),
      role: "assistant",
      content: "",
      createdAt: new Date().toISOString(),
      model: `${(chair?.model ?? request.model).provider}/${(chair?.model ?? request.model).model}`,
    };
    // The references of this answer, shared by every model that works on it.
    const registry = new SourceRegistry();
    registry.seed(messages.map((m) => m.sources));
    // The agent's views of this conversation, made in earlier answers or in this one.
    const views = new AgentViews(messages);
    let content = "",
      reasoning = "",
      concilium: ConciliumResult | undefined,
      last = 0,
      pending: ReturnType<typeof setTimeout> | undefined;
    // At most about 20 repaints a second, and never drop the last one.
    const emit = (now = false) => {
      const flush = () => {
        pending = undefined;
        last = Date.now();
        this.send({
          conversationId: conversation.id,
          messageId: answer.id,
          content,
          ...(Object.keys(registry.sources).length ? { sources: { ...registry.sources } } : {}),
          ...(reasoning ? { reasoning } : {}),
          ...(concilium ? { concilium: structuredClone(concilium) } : {}),
        });
      };
      clearTimeout(pending);
      if (now || Date.now() - last > 50) flush();
      else pending = setTimeout(flush, 50 - (Date.now() - last));
    };
    try {
      // A prompt deleted meanwhile leaves Imago's own.
      const custom: ChatSystemPrompt | null = request.systemPromptId
        ? await this.call("_chatPrompt", { id: request.systemPromptId }).catch(() => null)
        : null;
      // Zotero joins the research when it is open: its tools and the shape of the library.
      const inventory = (await zoteroAvailable(signal)) ? await zoteroInventory(signal) : null;
      const zotero = inventory ? new ZoteroTools(registry) : null;
      const web = request.web ? new WebTools(registry) : null;
      const outside = [inventory ? zoteroPrompt(language, inventory) : "", web ? webPrompt(language) : "", zotero || web ? freedomPrompt(language) : ""].filter(Boolean);
      const system = composeChatSystemPrompt(`${chatSystem(language)}\n\n${[researchPrompt(language), ...outside].join("\n\n")}`, custom);
      // Earlier answers keep their citations: their references stay valid in the conversation.
      const history = messages.slice(0, -1);
      const user = buildChatUser(buildChatContext(parts, language), question, history, language, scope);
      let data: Promise<string> | null = null;
      const dataset = () =>
        (data ??= this.call("_chatDataset", { databaseIds: request.databaseIds, viewIds, criteria: request.criteria ?? null }).then((d) => JSON.stringify(d)));
      let names: Promise<{ id: string; name: string }[]> | null = null;
      const databases = () =>
        (names ??= this.call("listDatabases").then((list: { id: string; name: string }[]) => list.map(({ id, name }) => ({ id, name }))));
      const base = { system, mode: request.mode, settings, language, dataset, signal, registry, databases, views, zotero, web, onSources: () => emit() };
      emit(true);
      if (!council || !chair) {
        content = await this.agent({
          ...base,
          choice: request.model,
          effort: request.effort,
          user,
          onText: (text) => {
            content = text;
            emit();
          },
          onReasoning: (text) => {
            reasoning = text;
            emit();
          },
        });
      } else {
        const result: ConciliumResult = {
          chairman: council.chairman,
          status: "deliberating",
          members: council.members.map((member) => ({ model: member.model, status: "waiting", answer: "" })),
        };
        concilium = result;
        emit(true);
        await Promise.all(
          council.members.map(async (config, index) => {
            const member = result.members[index];
            member.status = "thinking";
            emit();
            try {
              member.answer = await this.agent({
                ...base,
                choice: config.model,
                effort: config.effort,
                user,
                onText: (text) => {
                  member.answer = text;
                  emit();
                },
                onReasoning: (text) => {
                  member.reasoning = text;
                  emit();
                },
              });
              member.status = signal.aborted ? "cancelled" : member.answer ? "complete" : "error";
              if (member.status === "error") member.error = "El modelo no ha devuelto texto.";
            } catch (error) {
              member.status = signal.aborted ? "cancelled" : "error";
              if (!signal.aborted) member.error = error instanceof Error ? error.message : String(error);
            }
            emit(true);
          }),
        );
        if (signal.aborted) {
          result.status = "cancelled";
          throw new Error("Solicitud cancelada.");
        }
        if (!result.members.some((member) => member.status === "complete")) {
          result.status = "error";
          throw new Error("Ningún miembro del consejo ha podido responder.");
        }
        result.status = "synthesizing";
        emit(true);
        content = await this.agent({
          ...base,
          choice: chair.model,
          effort: chair.effort,
          user: `${user}\n\n${conciliumBrief(result, language)}`,
          onText: (text) => {
            content = text;
            emit();
          },
          onReasoning: (text) => {
            reasoning = text;
            emit();
          },
        });
        result.status = "complete";
      }
      // Passages cited again from an earlier answer are read, to check the quotation.
      for (const alias of registry.textsMissing(content)) {
        const source = registry.get(alias);
        if (source?.kind === "bib") {
          const pages = await zoteroPages({ prefix: source.library, name: "" }, source.attachmentKey, signal).catch(() => null);
          if (pages?.[source.page - 1]) registry.keepPage(alias, pages[source.page - 1]);
          continue;
        }
        if (source?.kind !== "text") continue;
        const read = (await this.call("_research", { tool: "read", args: { documentId: source.documentId, fromIndex: source.index, toIndex: source.index } }).catch(
          () => null,
        )) as { passages: ResearchPassage[] } | null;
        const passage = read?.passages.find((p) => p.index === source.index);
        if (passage) registry.keepText(alias, passage);
      }
      const checked = checkCitations(content.trim(), registry);
      answer.content = checked.text;
      if (Object.keys(checked.sources).length) answer.sources = checked.sources;
      if (!answer.content) throw new Error("El modelo no ha devuelto texto.");
    } catch (error) {
      clearTimeout(pending);
      if (concilium && concilium.status !== "error") concilium.status = signal.aborted ? "cancelled" : "error";
      if (signal.aborted) {
        const checked = checkCitations(content.trim(), registry);
        answer.content = checked.text;
        if (Object.keys(checked.sources).length) answer.sources = checked.sources;
        answer.interrupted = true;
      } else {
        answer.content = error instanceof Error ? error.message : String(error);
        answer.error = true;
      }
    }
    // The last state always reaches the window, whatever the repaint limit held back.
    emit(true);
    if (concilium) answer.concilium = concilium;
    if (views.made.length) answer.agentViews = views.made;
    if (reasoning.trim()) answer.reasoning = reasoning.trim();
    messages.push(answer);
    await this.call("_chatSaveMessages", { id: conversation.id, messages });
    return { message: answer, title: title ?? conversation.title };
  }
}
