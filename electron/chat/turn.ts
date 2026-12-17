// One turn of the database chat, run in the main process because it holds
// the provider keys. The model works as an agent: it writes a ```plan, then
// as many ```calc blocks as it needs, one at a time; each runs in the
// isolated process and its result goes back to the model, until it writes
// the answer. In Concilium mode every member does the same on its own and
// the chairman weighs their answers into one. The conversation is saved also
// when the user has moved to another chat.
import { randomUUID as uuid } from "node:crypto";
import type { ApiProviders } from "../ai/apiProviders";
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
  citationsAsText,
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
} from "../../shared/research";
import { anthropicVisionContent, openAiVisionContent } from "../../shared/visionContent";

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
};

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
    const info = effort
      ? await this.providers.reasoningInfo(choice, input.settings.apiProfiles, input.settings.remoteEnabled, signal)
      : undefined;
    const maxTokens = chatOutputTokens(mode === "extended" ? 8192 : 4096, choice, effort, info);
    const extra = chatReasoningBody(choice, effort, maxTokens, info);
    const shown = new Set<string>();
    let content = "",
      reasoning = "",
      rounds = 0,
      calls = 0,
      calcs = 0,
      vision = true;
    for (;;) {
      let live = "";
      // Each round thinks again: its thinking follows the previous one's.
      if (reasoning) reasoning += "\n\n";
      const thoughtBefore = reasoning;
      const stream = (messages: ApiMessage[]) =>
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
      const found = extractSteps(text);
      if (!found) {
        content += text;
        break;
      }
      // Past the limit the model was told to answer; steps it still asks for
      // are not run, and what it wrote before them is the answer.
      if (rounds >= limits.rounds || calls >= limits.calls) {
        content += text.slice(0, text.search(/```(?:calc|tool)[^\S\n]*\n/)).trimEnd();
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
          const outcome = await runCalc(this.sandbox, step.code, await input.dataset(), signal, {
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
      compact(api, limits.chars);
    }
    return content.trim();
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
    let names: { id: string; name: string }[] = [];
    if (call.databases) names = await input.databases();
    const request = toRequest(call, registry, (wanted) => {
      const ids = wanted
        .map((w) => names.find((d) => d.id === w || d.name.toLowerCase() === w.trim().toLowerCase())?.id)
        .filter((id): id is string => !!id);
      return ids.length ? ids : undefined;
    });
    const label = typeof call.query === "string" ? call.query.slice(0, 120) : "";
    if ("error" in request) return fail(request.error, label);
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
          const { records, total, indexed } = result as { records: ResearchRecord[]; total: number; indexed?: number };
          const lines = records.map((record) => recordText(registry, record));
          const header =
            `search_images «${request.args.query ?? request.args.similarTo ?? ""}»: ${total} record(s); showing ${records.length}.` +
            (indexed === 0 ? " Note: no image is indexed yet, so only the records' text was compared." : "");
          return {
            full: [header, ...lines.map((l) => l.full)].join("\n\n"),
            digest: [header, ...lines.map((l) => l.head)].join("\n"),
            trace: { tool: "search_images", label: request.args.query ?? "", count: total, refs: lines.map((l) => l.alias) },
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
      const system = composeChatSystemPrompt(`${chatSystem(language)}\n\n${researchPrompt(language)}`, custom);
      // Earlier answers are read with their citations as plain words: their
      // short references belonged to their own turn.
      const history = messages.slice(0, -1).map((m) => (m.sources ? { ...m, content: citationsAsText(m.content, m.sources) } : m));
      const user = buildChatUser(buildChatContext(parts, language), question, history, language, scope);
      let data: Promise<string> | null = null;
      const dataset = () =>
        (data ??= this.call("_chatDataset", { databaseIds: request.databaseIds, viewIds, criteria: request.criteria ?? null }).then((d) => JSON.stringify(d)));
      let names: Promise<{ id: string; name: string }[]> | null = null;
      const databases = () =>
        (names ??= this.call("listDatabases").then((list: { id: string; name: string }[]) => list.map(({ id, name }) => ({ id, name }))));
      const base = { system, mode: request.mode, settings, language, dataset, signal, registry, databases, onSources: () => emit() };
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
    if (reasoning.trim()) answer.reasoning = reasoning.trim();
    messages.push(answer);
    await this.call("_chatSaveMessages", { id: conversation.id, messages });
    return { message: answer, title: title ?? conversation.title };
  }
}
