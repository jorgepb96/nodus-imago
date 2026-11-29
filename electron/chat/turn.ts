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
  calcFeedback,
  calcResultBlock,
  chatSystem,
  chatTitle,
  composeChatSystemPrompt,
  conciliumBrief,
  extractCalc,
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
};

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
   * The plan-and-calculate loop of one model. Returns the whole answer: its
   * plan, each calculation with its result, and the final text.
   */
  async agent(input: AgentInput): Promise<string> {
    const { choice, effort, mode, signal } = input;
    const api: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: input.user }];
    const limit = CALC_ROUNDS[mode];
    // The levels the catalogue publishes decide how the level is sent, as in Nodus.
    const info = effort
      ? await this.providers.reasoningInfo(choice, input.settings.apiProfiles, input.settings.remoteEnabled, signal)
      : undefined;
    const maxTokens = chatOutputTokens(mode === "extended" ? 8192 : 4096, choice, effort, info);
    const extra = chatReasoningBody(choice, effort, maxTokens, info);
    let content = "",
      reasoning = "",
      calcs = 0;
    for (;;) {
      let live = "";
      // Each round thinks again: its thinking follows the previous one's.
      if (reasoning) reasoning += "\n\n";
      const thoughtBefore = reasoning;
      const text = await this.providers.chatStream(
        {
          choice,
          profiles: input.settings.apiProfiles,
          remoteEnabled: input.settings.remoteEnabled,
          system: input.system,
          messages: api,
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
      if (reasoning === thoughtBefore) reasoning = reasoning.trimEnd();
      const calc = extractCalc(text);
      if (!calc) {
        content += text;
        break;
      }
      // Past the limit the model was told to answer; a calculation it still
      // asks for is not run, and what it wrote before it is the answer.
      if (calcs >= limit) {
        content += text.slice(0, text.lastIndexOf("```calc", calc.end)).trimEnd();
        break;
      }
      const asked = text.slice(0, calc.end);
      content += asked;
      input.onText(content);
      const outcome = await runCalc(this.sandbox, calc.code, await input.dataset(), signal, {
        timeoutMs: mode === "extended" ? 15_000 : 8000,
      });
      if (signal.aborted) throw new Error("Solicitud cancelada.");
      calcs++;
      content += calcResultBlock(outcome);
      input.onText(content);
      api.push(
        { role: "assistant", content: asked },
        { role: "user", content: calcFeedback(outcome, input.language, calcs >= limit) },
      );
    }
    return content.trim();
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
      const system = composeChatSystemPrompt(chatSystem(language), custom);
      const user = buildChatUser(buildChatContext(parts, language), question, messages.slice(0, -1), language, scope);
      let data: Promise<string> | null = null;
      const dataset = () =>
        (data ??= this.call("_chatDataset", { databaseIds: request.databaseIds, viewIds, criteria: request.criteria ?? null }).then((d) => JSON.stringify(d)));
      const base = { system, mode: request.mode, settings, language, dataset, signal };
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
      answer.content = content.trim();
      if (!answer.content) throw new Error("El modelo no ha devuelto texto.");
    } catch (error) {
      clearTimeout(pending);
      if (concilium && concilium.status !== "error") concilium.status = signal.aborted ? "cancelled" : "error";
      if (signal.aborted) {
        answer.content = content.trim();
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
