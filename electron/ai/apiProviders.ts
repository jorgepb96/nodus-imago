import { Secrets } from "../secrets/store";
import {
  PROVIDERS,
  providerBase,
  isLoopbackUrl,
  type ApiProfile,
  type ApiProvider,
  type ImageCatalogModel,
  type ModelChoice,
  type ProviderModel,
  type VisionCatalogModel,
} from "../../shared/aiConfig";
import {
  anthropicVisionContent,
  openAiVisionContent,
  type VisionImagePart,
} from "../../shared/visionContent";
import {
  embeddingApiMultimodal,
  embeddingApiResizable,
  embeddingApiText,
  geminiNativeBase,
  type EmbeddingApiProvider,
} from "../../shared/embeddingApi";
import { splitSse, sseData, streamDelta } from "../../shared/chat";
import { advertisedEfforts, type ReasoningInfo } from "../../shared/chatReasoning";
import { IMAGE_API, SUGGESTED_IMAGE_MODELS } from "../../shared/restoration";
import { VISUAL_TAG_SCHEMA } from "../../shared/visualTags";
import { HERITAGE_SUGGEST_SCHEMA } from "../../shared/heritage";
export type CompletionRequest = {
  choice: ModelChoice;
  profiles: Partial<Record<ApiProvider, ApiProfile>>;
  remoteEnabled: boolean;
  prompt: string;
  system: string;
  images: VisionImagePart[];
  minIntervalMs?: number;
  maxTokens?: number;
  /** Use the provider's format and reasoning controls for dictionary regions. */
  visualTags?: boolean;
  heritage?: boolean;
  /** Stream the answer: pieces of text reach the caller as they arrive. */
  stream?: boolean;
};
/** An embedding call brokered by the main process: the worker never sees keys. */
export type EmbeddingRequest = {
  embedding: true;
  provider: EmbeddingApiProvider;
  model: string;
  dimensions: number;
  profiles: Partial<Record<ApiProvider, ApiProfile>>;
  remoteEnabled: boolean;
  minIntervalMs?: number;
  inputs: (
    | { text: string; role: "query" | "document" }
    | { image: string; mimeType: "image/jpeg" | "image/png" }
  )[];
};
export class ApiFailure extends Error {
  fatal = true;
}
/**
 * An answer that broke off while it was arriving: the provider gave up or the
 * connection dropped. Asking again usually works, unlike with a refusal.
 */
export class StreamCut extends ApiFailure {}
export class ApiProviders {
  nextRequest = new Map<string, number>();
  constructor(
    public secrets: Secrets,
    public fetcher: typeof fetch = fetch,
    public authorizeEndpoint?: (
      provider: ApiProvider,
      base: string,
    ) => Promise<boolean>,
  ) {}
  keyStatus() {
    return {
      encryptionAvailable: this.secrets.encryption.available(),
      providers: Object.fromEntries(
        Object.keys(PROVIDERS).map((p) => [
          p,
          !!this.secrets.get(p as ApiProvider),
        ]),
      ),
    };
  }
  private async request(
    provider: ApiProvider,
    base: string,
    route: string,
    body: unknown,
    signal: AbortSignal,
    expectedBase?: string,
    limits: { bytes: number; timeoutMs: number } = { bytes: 8 * 2 ** 20, timeoutMs: 120_000 },
  ) {
    const response = await this.open(provider, base, route, body, signal, expectedBase, limits.timeoutMs);
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    if (!response.body) throw new ApiFailure("Respuesta vacía.");
    for await (const chunk of response.body as any) {
      bytes += chunk.length;
      if (bytes > limits.bytes)
        throw new ApiFailure("Respuesta del proveedor demasiado grande.");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  /** Sends one request (with key checks and retries) and returns the open response. */
  private async open(
    provider: ApiProvider,
    base: string,
    route: string,
    body: unknown,
    signal: AbortSignal,
    expectedBase?: string,
    timeoutMs = 120_000,
  ): Promise<Response> {
    const key = this.secrets.get(provider);
    if (key) {
      const official = PROVIDERS[provider].baseUrl;
      const expected =
        expectedBase ?? (official ? providerBase(provider, {}) : null);
      if (
        base !== expected &&
        !(await this.authorizeEndpoint?.(provider, base))
      )
        throw new ApiFailure(
          "Autoriza el destino personalizado antes de enviarle una clave guardada.",
        );
    }
    if (!key && !isLoopbackUrl(base))
      throw new ApiFailure("Configura la clave del proveedor en Ajustes.");
    const form = typeof FormData !== "undefined" && body instanceof FormData;
    const headers: Record<string, string> = form ? {} : { "Content-Type": "application/json" };
    if (provider === "anthropic") {
      if (key) headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    } else if (provider === "gemini" && expectedBase) {
      // Gemini's native endpoints (embeddings) take the key in their own header.
      if (key) headers["x-goog-api-key"] = key;
    } else if (key) headers.Authorization = `Bearer ${key}`;
    for (let attempt = 0; attempt < 4; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs),
        combined = AbortSignal.any([signal, timeout]);
      let response: Response;
      try {
        response = await this.fetcher(base + route, {
          method: body ? "POST" : "GET",
          headers,
          body: form ? (body as FormData) : body ? JSON.stringify(body) : undefined,
          signal: combined,
          redirect: "error",
        });
      } catch (error) {
        if (signal.aborted) throw new Error("Solicitud cancelada.");
        throw new ApiFailure(
          "No se pudo conectar con el proveedor. Comprueba el endpoint y la conexión.",
        );
      }
      if (response.ok) return response;
      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < 3) {
        const delay = Math.min(
          30_000,
          Math.max(
            1000,
            Number(response.headers.get("retry-after")) * 1000 ||
              1000 * 2 ** attempt,
          ),
        );
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(new Error("Solicitud cancelada."));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
          }, delay);
          signal.addEventListener("abort", abort, { once: true });
        });
        continue;
      }
      throw new ApiFailure(
        `${PROVIDERS[provider].label}: HTTP ${response.status}. Revisa la clave, el modelo y su compatibilidad con imágenes. La tarea puede reanudarse.`,
      );
    }
    throw new ApiFailure("El proveedor no está disponible.");
  }
  /** What a provider's catalogue says a model can return at most (Infinity when unknown). */
  private outputLimit(provider: ApiProvider, base: string, model: string) {
    const catalogue = this.visionCache?.catalogues.get(provider);
    const capability = catalogue?.base === base ? catalogue.models.find((entry) => entry.id === model) : undefined;
    return capability?.maxOutputTokens ?? Infinity;
  }
  /**
   * A vision completion streamed piece by piece (AI properties). An answer is
   * never kept cut: when the model stops at the output limit (a reasoning
   * model can spend most of it thinking) it is asked again with a larger
   * budget, and the preview starts over (`onText(…, true)`); if even the
   * largest budget is not enough, the cell fails instead of saving half a text.
   */
  async completeStream(
    input: CompletionRequest,
    onText: (text: string, reset?: boolean) => void,
    signal: AbortSignal,
  ) {
    const provider = input.choice.provider as ApiProvider;
    const anthropic = provider === "anthropic";
    const base = provider === ("local" as string) ? "" : providerBase(provider, input.profiles);
    const budgets = textOutputBudgets(base ? this.outputLimit(provider, base, input.choice.model) : Infinity, input.maxTokens);
    for (const [attempt, maxTokens] of budgets.entries()) {
      let stop: string | null = null;
      if (attempt) onText("", true);
      let text: string;
      try {
        text = await this.chatStream(
          {
            choice: input.choice,
            profiles: input.profiles,
            remoteEnabled: input.remoteEnabled,
            system: input.system,
            messages: [
              {
                role: "user",
                content: anthropic
                  ? anthropicVisionContent(input.prompt, input.images)
                  : openAiVisionContent(input.prompt, input.images),
              },
            ],
            maxTokens,
            onStop: (reason) => (stop = reason),
          },
          (piece) => onText(piece),
          signal,
        );
      } catch (error) {
        // A larger budget the provider refuses: the answer stays unsaved, not cut.
        if (attempt && !signal.aborted) throw new Error(TRUNCATED_ANSWER);
        throw error;
      }
      if (!isOutputLimit(stop)) return text;
    }
    throw new Error(TRUNCATED_ANSWER);
  }
  async complete(input: CompletionRequest, signal: AbortSignal) {
    if (input.choice.provider === "local")
      throw new Error("El modelo local no usa esta conexión.");
    const provider = input.choice.provider,
      base = providerBase(provider, input.profiles);
    if (!input.remoteEnabled && !isLoopbackUrl(base))
      throw new ApiFailure(
        "Las APIs remotas están desactivadas. No se ha enviado ningún dato.",
      );
    const model = input.choice.model;
    const anthropic = provider === "anthropic";
    const structured = input.visualTags || input.heritage;
    const catalogue = structured ? this.visionCache?.catalogues.get(provider) : undefined;
    const capability = catalogue?.base === base ? catalogue.models.find((entry) => entry.id === model) : undefined;
    const options = structured
      ? structuredVisionOptions(provider, model, capability, !!PROVIDERS[provider].baseUrl && base === providerBase(provider, {}), !!input.heritage)
      : {};
    const outputLimit = structured ? (capability?.maxOutputTokens ?? Infinity) : this.outputLimit(provider, base, model);
    const maxTokens = structured ? Math.min(6144, outputLimit) : textOutputBudgets(outputLimit, input.maxTokens)[0];
    const retryTokens = Math.min(12288, outputLimit);
    const user = {
      role: "user",
      content: anthropic ? anthropicVisionContent(input.prompt, input.images) : openAiVisionContent(input.prompt, input.images),
    };
    const request = async (tokens: number) => {
      await this.waitForCompletion(provider, input.minIntervalMs, signal);
      return this.request(
        provider,
        base,
        anthropic ? "/messages" : "/chat/completions",
        anthropic
          ? { model, max_tokens: tokens, system: input.system, messages: [user], ...options }
          : {
              model,
              messages: [{ role: "system", content: input.system }, user],
              ...(provider === "openai" ? { max_completion_tokens: tokens } : { max_tokens: tokens }),
              stream: false,
              ...options,
            },
        signal,
      );
    };
    let result = await request(maxTokens);
    // Free text is never kept cut: ask again with more room, as often as the model allows.
    if (!structured)
      for (const budget of textOutputBudgets(outputLimit, input.maxTokens).slice(1)) {
        if (!hitOutputLimit(result, anthropic)) break;
        result = await request(budget).catch((error) => {
          if (signal.aborted) throw error;
          throw new Error(TRUNCATED_ANSWER);
        });
      }
    if (!structured && hitOutputLimit(result, anthropic)) throw new Error(TRUNCATED_ANSWER);
    if (structured && hitOutputLimit(result, anthropic)) {
      if (retryTokens > maxTokens) result = await request(retryTokens);
      if (hitOutputLimit(result, anthropic))
        throw new Error(input.heritage
          ? "El modelo alcanzó el límite de salida al sugerir patrimonio."
          : "El modelo alcanzó el límite de salida al generar las etiquetas.");
    }
    const text = anthropic
      ? result.content?.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
      : result.choices?.[0]?.message?.content;
    if (typeof text !== "string" || (structured && !text.trim()))
      throw new Error("El proveedor no devolvió una respuesta de texto.");
    return text;
  }
  private async waitForCompletion(provider: ApiProvider, minIntervalMs: number | undefined, signal: AbortSignal) {
    if (signal.aborted) throw new Error("Solicitud cancelada.");
    const start = Math.max(Date.now(), this.nextRequest.get(provider) ?? 0);
    this.nextRequest.set(
      provider,
      start + Math.min(60000, Math.max(0, minIntervalMs ?? 0)),
    );
    if (start > Date.now())
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(new Error("Solicitud cancelada."));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, start - Date.now());
        signal.addEventListener("abort", abort, { once: true });
      });
  }
  /**
   * A chat answer, streamed. `onText` receives each piece of text as it
   * arrives; the full text is returned at the end. Works with Anthropic and
   * with every OpenAI-compatible endpoint (OpenAI, OpenRouter, Gemini,
   * Ollama, LM Studio…).
   */
  async chatStream(
    input: {
      choice: ModelChoice;
      profiles: Partial<Record<ApiProvider, ApiProfile>>;
      remoteEnabled: boolean;
      system: string;
      /** Plain text, or a provider's vision content array. */
      messages: { role: "user" | "assistant"; content: unknown }[];
      maxTokens?: number;
      /** Provider fields merged into the request: the thinking level. */
      extra?: Record<string, unknown>;
      /** Why the answer ended («stop», «length», «max_tokens»…), when the provider says. */
      onStop?: (reason: string) => void;
    },
    onText: (text: string) => void,
    signal: AbortSignal,
    onReasoning?: (text: string) => void,
  ): Promise<string> {
    if (input.choice.provider === "local")
      throw new ApiFailure("El chat usa un modelo de un proveedor o de un servidor local (Ollama, LM Studio).");
    const provider = input.choice.provider,
      base = providerBase(provider, input.profiles);
    if (!input.remoteEnabled && !isLoopbackUrl(base))
      throw new ApiFailure(
        "Las APIs remotas están desactivadas. No se ha enviado ningún dato.",
      );
    const maxTokens = input.maxTokens ?? 4096;
    const anthropic = provider === "anthropic";
    const response = await this.open(
      provider,
      base,
      anthropic ? "/messages" : "/chat/completions",
      anthropic
        ? {
            model: input.choice.model,
            max_tokens: maxTokens,
            system: input.system,
            messages: input.messages,
            ...input.extra,
            stream: true,
          }
        : {
            model: input.choice.model,
            messages: [{ role: "system", content: input.system }, ...input.messages],
            ...(provider === "openai"
              ? { max_completion_tokens: maxTokens }
              : { max_tokens: maxTokens }),
            ...input.extra,
            stream: true,
          },
      signal,
      undefined,
      10 * 60_000,
    );
    if (!response.body) throw new ApiFailure("Respuesta vacía.");
    const decoder = new TextDecoder();
    let buffer = "",
      text = "";
    // A provider that ignores `stream` answers with plain JSON.
    if (!/event-stream/i.test(response.headers.get("content-type") ?? "")) {
      for await (const chunk of response.body as any) {
        buffer += decoder.decode(chunk, { stream: true });
        if (buffer.length > 8 * 2 ** 20)
          throw new ApiFailure("Respuesta del proveedor demasiado grande.");
      }
      const result = JSON.parse(buffer);
      const answer = anthropic
        ? result.content?.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n")
        : result.choices?.[0]?.message?.content;
      if (typeof answer !== "string")
        throw new Error("El proveedor no devolvió una respuesta de texto.");
      const reason = anthropic ? result.stop_reason : result.choices?.[0]?.finish_reason;
      if (typeof reason === "string") input.onStop?.(reason);
      const thought = anthropic
        ? result.content?.filter((p: any) => p.type === "thinking").map((p: any) => p.thinking).join("\n")
        : (result.choices?.[0]?.message?.reasoning ?? result.choices?.[0]?.message?.reasoning_content);
      if (typeof thought === "string" && thought) onReasoning?.(thought);
      onText(answer);
      return answer;
    }
    try {
      const chunks = async function* () {
        for await (const chunk of response.body as any) yield decoder.decode(chunk, { stream: true });
        // The last event may arrive without its blank line.
        yield decoder.decode() + "\n\n";
      };
      for await (const piece of chunks()) {
        buffer += piece;
        const { events, rest } = splitSse(buffer);
        buffer = rest;
        for (const event of events) {
          const data = sseData(event);
          if (data == null) continue;
          const delta = streamDelta(anthropic ? "anthropic" : "openai", data);
          if (delta.error) throw new (delta.refused ? ApiFailure : StreamCut)(`${PROVIDERS[provider].label}: ${delta.error}`);
          if (delta.stop) input.onStop?.(delta.stop);
          if (delta.reasoning) onReasoning?.(delta.reasoning);
          if (delta.text) {
            text += delta.text;
            if (text.length > 2 * 2 ** 20)
              throw new ApiFailure("Respuesta del proveedor demasiado grande.");
            onText(delta.text);
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw new Error("Solicitud cancelada.");
      // Reading fails with the network's own error when the connection drops;
      // an answer that used up its time is not asked for again.
      if (error instanceof ApiFailure || (error as Error)?.name === "TimeoutError") throw error;
      throw new StreamCut(`${PROVIDERS[provider].label}: la conexión se cortó mientras llegaba la respuesta.`);
    }
    return text;
  }
  /**
   * An edited image: OpenAI's image edits, Gemini's native image output, or
   * the chat completions with image output of OpenRouter and compatible
   * servers. Returns the image bytes.
   */
  async editImage(
    input: {
      choice: { provider: ApiProvider; model: string };
      profiles: Partial<Record<ApiProvider, ApiProfile>>;
      remoteEnabled: boolean;
      prompt: string;
      image: Buffer;
      mimeType: "image/jpeg" | "image/png";
      /** The aspect ratio closest to the image sent ("3:4"), so the answer keeps its shape. */
      aspect?: string;
    },
    signal: AbortSignal,
  ): Promise<Buffer> {
    const { provider, model } = input.choice,
      style = IMAGE_API[provider];
    if (!style) throw new ApiFailure("Este proveedor no genera imágenes. Elige OpenAI, Gemini, OpenRouter o un servidor compatible.");
    const base = providerBase(provider, input.profiles);
    if (!input.remoteEnabled && !isLoopbackUrl(base))
      throw new ApiFailure("Las APIs remotas están desactivadas. No se ha enviado ningún dato.");
    const limits = { bytes: 64 * 2 ** 20, timeoutMs: 5 * 60_000 };
    const b64 = input.image.toString("base64");
    let out: string | undefined;
    // What the model said instead of an image (a refusal, a question): shown in the error.
    let said = "";
    if (style === "openai-images") {
      const form = new FormData();
      form.append("model", model);
      form.append("prompt", input.prompt);
      form.append("n", "1");
      form.append("image", new Blob([new Uint8Array(input.image)], { type: input.mimeType }), input.mimeType === "image/png" ? "image.png" : "image.jpg");
      const result = await this.request(provider, base, "/images/edits", form, signal, undefined, limits);
      out = result.data?.[0]?.b64_json;
    } else if (style === "gemini") {
      const native = geminiNativeBase(base),
        id = model.trim().replace(/^models\//, "");
      const result = await this.request(
        provider,
        native,
        `/models/${encodeURIComponent(id)}:generateContent`,
        {
          contents: [{ role: "user", parts: [{ text: input.prompt }, { inline_data: { mime_type: input.mimeType, data: b64 } }] }],
          generationConfig: { responseModalities: ["IMAGE", "TEXT"], ...(input.aspect ? { imageConfig: { aspectRatio: input.aspect } } : {}) },
        },
        signal,
        geminiNativeBase(providerBase(provider, {})),
        limits,
      );
      const candidate = result.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        const data = part.inline_data?.data ?? part.inlineData?.data;
        if (typeof data === "string") out = data;
        else if (typeof part.text === "string" && !part.thought) said += part.text;
      }
      const reason = candidate?.finishReason ?? result.promptFeedback?.blockReason;
      if (!out && reason && reason !== "STOP") said = `${said} (${reason})`.trim();
    } else {
      const result = await this.request(
        provider,
        base,
        "/chat/completions",
        {
          model,
          modalities: ["image", "text"],
          ...(provider === "openrouter" && input.aspect ? { image_config: { aspect_ratio: input.aspect } } : {}),
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: input.prompt },
                { type: "image_url", image_url: { url: `data:${input.mimeType};base64,${b64}` } },
              ],
            },
          ],
        },
        signal,
        undefined,
        limits,
      );
      const message = result.choices?.[0]?.message;
      const url: unknown = message?.images?.[0]?.image_url?.url ?? message?.images?.[0]?.url;
      if (typeof url === "string") out = /^data:image\/[a-z+]+;base64,/.exec(url) ? url.slice(url.indexOf(",") + 1) : undefined;
      if (!out && Array.isArray(message?.content))
        for (const part of message.content) {
          const u = part?.image_url?.url;
          if (typeof u === "string" && u.startsWith("data:image/")) out = u.slice(u.indexOf(",") + 1);
          else if (typeof part?.text === "string") said += part.text;
        }
      if (typeof message?.content === "string") said += message.content;
    }
    if (!out)
      throw new ApiFailure(
        said.trim()
          ? `${PROVIDERS[provider].label}: el modelo no devolvió ninguna imagen. Respondió: «${said.trim().slice(0, 300)}»`
          : `${PROVIDERS[provider].label}: el modelo no devolvió ninguna imagen. Comprueba que el modelo genera imágenes.`,
      );
    const bytes = Buffer.from(out, "base64");
    if (bytes.length < 100) throw new ApiFailure("La imagen recibida está vacía o dañada.");
    return bytes;
  }
  async embed(
    input: EmbeddingRequest,
    signal: AbortSignal,
  ): Promise<number[][]> {
    const provider = input.provider,
      base = providerBase(provider, input.profiles);
    if (!input.remoteEnabled && !isLoopbackUrl(base))
      throw new ApiFailure(
        "Las APIs remotas están desactivadas. No se ha enviado ningún dato.",
      );
    if (!input.inputs.length) return [];
    const images = input.inputs.some((item) => "image" in item);
    if (images && !embeddingApiMultimodal(input))
      throw new ApiFailure(
        "Este modelo de embeddings solo admite texto; no se ha enviado ninguna imagen.",
      );
    const start = Math.max(Date.now(), this.nextRequest.get(provider) ?? 0);
    this.nextRequest.set(
      provider,
      start + Math.min(60000, Math.max(0, input.minIntervalMs ?? 0)),
    );
    if (start > Date.now())
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(new Error("Solicitud cancelada."));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, start - Date.now());
        signal.addEventListener("abort", abort, { once: true });
      });
    let vectors: unknown[];
    if (provider === "gemini") {
      const native = geminiNativeBase(base),
        model = input.model.trim().replace(/^models\//, ""),
        legacy = !/gemini-embedding-2/.test(model);
      const result = await this.request(
        provider,
        native,
        `/models/${encodeURIComponent(model)}:batchEmbedContents`,
        {
          requests: input.inputs.map((item) => ({
            model: `models/${model}`,
            content: {
              parts: [
                "image" in item
                  ? {
                      inline_data: {
                        mime_type: item.mimeType,
                        data: item.image,
                      },
                    }
                  : {
                      text: legacy
                        ? item.text
                        : embeddingApiText(model, item.role, item.text),
                    },
              ],
            },
            output_dimensionality: input.dimensions,
            ...(legacy && "role" in item
              ? {
                  taskType:
                    item.role === "query"
                      ? "RETRIEVAL_QUERY"
                      : "RETRIEVAL_DOCUMENT",
                }
              : {}),
          })),
        },
        signal,
        geminiNativeBase(providerBase(provider, {})),
      );
      vectors = (result.embeddings ?? []).map((e: any) => e?.values);
    } else {
      const result = await this.request(
        provider,
        base,
        "/embeddings",
        {
          model: input.model,
          input: input.inputs.map((item) =>
            embeddingApiText(
              input.model,
              (item as { role: "query" | "document" }).role,
              (item as { text: string }).text,
            ),
          ),
          encoding_format: "float",
          ...(embeddingApiResizable(input)
            ? { dimensions: input.dimensions }
            : {}),
        },
        signal,
      );
      const data = [...(result.data ?? [])].sort(
        (a: any, b: any) => (a?.index ?? 0) - (b?.index ?? 0),
      );
      vectors = data.map((e: any) => e?.embedding);
    }
    if (
      vectors.length !== input.inputs.length ||
      vectors.some(
        (v) =>
          !Array.isArray(v) ||
          !v.length ||
          !v.every((x) => typeof x === "number" && Number.isFinite(x)) ||
          !v.some((x) => x !== 0),
      )
    )
      throw new ApiFailure(
        `${PROVIDERS[provider].label}: el modelo de embeddings devolvió vectores vacíos, inválidos o en distinto número que las entradas.`,
      );
    return vectors as number[][];
  }
  /**
   * A provider's catalogue, as Nodus lists it: each model with its name,
   * context, whether it accepts images and whether it returns them. Sorted by
   * id; OpenRouter by upstream provider, then id. OpenRouter's catalogue is
   * public, so it is read without a key when none is saved.
   */
  async list(
    provider: ApiProvider,
    profiles: Partial<Record<ApiProvider, ApiProfile>>,
    remoteEnabled: boolean,
    signal: AbortSignal,
  ): Promise<ProviderModel[]> {
    const base = providerBase(provider, profiles);
    if (!remoteEnabled && !isLoopbackUrl(base))
      throw new ApiFailure(
        "Activa el uso opcional de APIs para consultar este catálogo.",
      );
    const limits = { bytes: 32 * 2 ** 20, timeoutMs: 30_000 };
    let result: any;
    if (provider === "gemini")
      result = await this.request(
        provider,
        geminiNativeBase(base),
        "/models?pageSize=1000",
        null,
        signal,
        geminiNativeBase(providerBase(provider, {})),
        limits,
      );
    else if (provider === "anthropic")
      result = await this.request(provider, base, "/models?limit=1000", null, signal, undefined, limits);
    else if (provider === "openrouter" && !this.secrets.get(provider) && base === providerBase(provider, {}))
      result = await this.publicCatalog(`${base}/models`, signal, limits);
    else result = await this.request(provider, base, "/models", null, signal, undefined, limits);
    const rows: any[] = Array.isArray(result?.data) ? result.data : Array.isArray(result?.models) ? result.models : [];
    const models = rows.map((m) => catalogModel(provider, m)).filter((m): m is ProviderModel => !!m);
    return provider === "openrouter"
      ? models.sort((a, b) => (a.group === b.group ? a.id.localeCompare(b.id) : (a.group ?? "").localeCompare(b.group ?? "")))
      : models.sort((a, b) => a.id.localeCompare(b.id));
  }
  private reasoningCache = new Map<string, { at: number; info: ReasoningInfo | undefined }>();
  /**
   * A model's thinking levels from its provider's catalogue, kept ten minutes,
   * as Nodus reads them for each answer; undefined when the catalogue cannot be
   * read in five seconds (the model's family then stands in).
   */
  async reasoningInfo(
    choice: ModelChoice,
    profiles: Partial<Record<ApiProvider, ApiProfile>>,
    remoteEnabled: boolean,
    signal: AbortSignal,
  ): Promise<ReasoningInfo | undefined> {
    if (choice.provider === "local") return undefined;
    const key = `${choice.provider}|${profiles[choice.provider]?.baseUrl ?? ""}|${choice.model}`;
    const cached = this.reasoningCache.get(key);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.info;
    try {
      const models = await this.list(choice.provider, profiles, remoteEnabled, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
      const found = models.find((m) => m.id === choice.model);
      const info = found
        ? { reasoningLevels: found.reasoningLevels, reasoningMandatory: found.reasoningMandatory, contextLength: found.contextLength }
        : undefined;
      this.reasoningCache.set(key, { at: Date.now(), info });
      return info;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }
  private visionCache: {
    signature: string;
    at: number;
    models: VisionCatalogModel[];
    catalogues: Map<ApiProvider, { base: string; models: ProviderModel[] }>;
  } | null = null;
  /** Vision models served by the user's configured providers, with favourites first when present. */
  async visionCatalog(
    profiles: Partial<Record<ApiProvider, ApiProfile>>,
    remoteEnabled: boolean,
    signal: AbortSignal,
  ): Promise<VisionCatalogModel[]> {
    const endpoints = (Object.keys(PROVIDERS) as ApiProvider[]).flatMap((provider) => {
      const key = !!this.secrets.get(provider);
      try {
        const base = providerBase(provider, profiles);
        const remote = !isLoopbackUrl(base);
        if (remote ? !remoteEnabled || !key : !key && !profiles[provider] && provider !== "ollama" && provider !== "lmstudio") return [];
        return [{ provider, base, remote, key }];
      } catch {
        return [];
      }
    });
    const signature = JSON.stringify([endpoints, profiles, remoteEnabled]);
    if (this.visionCache?.signature === signature && Date.now() - this.visionCache.at < 120_000)
      return this.visionCache.models;
    const catalogues = new Map<ApiProvider, { base: string; models: ProviderModel[] }>();
    const catalogs = await Promise.all(endpoints.map(async ({ provider, base, remote }) => {
      try {
        const models = await this.list(provider, profiles, remoteEnabled, signal);
        const confirmed = await this.localVisionInfo(provider, base, models, signal);
        catalogues.set(provider, { base, models: confirmed });
        return confirmed.filter((model) => model.vision === true).map((model) => ({
          choice: { provider, model: model.id }, name: model.name || model.id, remote,
        }));
      } catch {
        return [];
      }
    }));
    const all = catalogs.flat();
    const favorites = all.filter(({ choice }) => profiles[choice.provider]?.models.includes(choice.model));
    const models = favorites.length ? favorites : all;
    this.visionCache = { signature, at: Date.now(), models, catalogues };
    return models;
  }

  private async localVisionInfo(provider: ApiProvider, base: string, models: ProviderModel[], signal: AbortSignal) {
    if (provider !== "ollama" && provider !== "lmstudio") return models;
    const native = base.replace(/\/v1$/, "");
    const expected = providerBase(provider, {}).replace(/\/v1$/, "");
    const limits = { bytes: 8 * 2 ** 20, timeoutMs: 8_000 };
    const details = new Map<string, boolean>();
    if (provider === "lmstudio") {
      try {
        const answer = await this.request(provider, native, "/api/v1/models", null, signal, expected, limits);
        for (const model of Array.isArray(answer.models) ? answer.models : []) {
          if (model.type !== "llm" || typeof model.capabilities?.vision !== "boolean") continue;
          if (typeof model.key === "string") details.set(model.key, model.capabilities.vision);
          for (const instance of Array.isArray(model.loaded_instances) ? model.loaded_instances : [])
            if (typeof instance.id === "string") details.set(instance.id, model.capabilities.vision);
        }
      } catch {
        signal.throwIfAborted();
      }
    } else {
      const unknown = models.filter((model) => model.vision === undefined);
      for (let i = 0; i < unknown.length; i += 6)
        await Promise.all(unknown.slice(i, i + 6).map(async ({ id }) => {
          try {
            const answer = await this.request(provider, native, "/api/show", { model: id }, signal, expected, limits);
            if (Array.isArray(answer.capabilities))
              details.set(id, answer.capabilities.includes("vision") && answer.capabilities.includes("completion"));
          } catch {
            signal.throwIfAborted();
          }
        }));
    }
    return models.map((model) => ({ ...model, vision: model.vision ?? details.get(model.id) }));
  }
  /** A public catalogue (OpenRouter's), read without any key. */
  private async publicCatalog(url: string, signal: AbortSignal, limits: { bytes: number; timeoutMs: number }) {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]),
        redirect: "error",
      });
    } catch {
      if (signal.aborted) throw new Error("Solicitud cancelada.");
      throw new ApiFailure("No se pudo conectar con el proveedor. Comprueba el endpoint y la conexión.");
    }
    if (!response.ok) throw new ApiFailure(`HTTP ${response.status} al consultar el catálogo.`);
    const text = await response.text();
    if (text.length > limits.bytes) throw new ApiFailure("Respuesta del proveedor demasiado grande.");
    return JSON.parse(text);
  }
  private imageCache: { signature: string; at: number; models: ImageCatalogModel[] } | null = null;
  /**
   * The image models of the providers that can edit images and have a saved
   * key, read from their catalogues (kept for ten minutes). A provider whose
   * catalogue cannot be read offers its suggested models instead.
   */
  async imageCatalog(
    profiles: Partial<Record<ApiProvider, ApiProfile>>,
    remoteEnabled: boolean,
    refresh: boolean,
    signal: AbortSignal,
  ): Promise<ImageCatalogModel[]> {
    const candidates = (["openai", "gemini", "openrouter"] as const).filter((p) => IMAGE_API[p] && this.secrets.get(p));
    const signature = JSON.stringify([candidates, candidates.map((p) => profiles[p]?.baseUrl ?? ""), remoteEnabled]);
    if (!refresh && this.imageCache?.signature === signature && Date.now() - this.imageCache.at < 10 * 60_000)
      return this.imageCache.models;
    const groups = await Promise.all(
      candidates.map(async (provider) => {
        try {
          const found = (await this.list(provider, profiles, remoteEnabled, signal))
            .filter((m) => m.imageOutput)
            .map((m) => ({ provider, model: m.id, ...(m.name && m.name !== m.id ? { name: m.name } : {}) }));
          if (found.length) return found;
        } catch {
          if (signal.aborted) throw new Error("Solicitud cancelada.");
        }
        return (SUGGESTED_IMAGE_MODELS[provider] ?? []).map((model) => ({ provider, model }));
      }),
    );
    const models = groups.flat();
    this.imageCache = { signature, at: Date.now(), models };
    return models;
  }
}

const contextOf = (...values: unknown[]) =>
  values.find((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1024);
const outputLimitOf = (...values: unknown[]) =>
  values.find((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0);

function hitOutputLimit(result: any, anthropic: boolean) {
  return isOutputLimit(anthropic ? result.stop_reason : result.choices?.[0]?.finish_reason);
}
/** A stop reason that means the model ran out of room, not that it finished. */
export function isOutputLimit(reason: unknown) {
  return typeof reason === "string" && ["length", "max_tokens", "max_output_tokens"].includes(reason.toLowerCase());
}
/**
 * Output budgets for a free-text answer (AI properties), in order: generous
 * from the first try, because a reasoning model spends part of the budget
 * thinking, then larger on each retry; never above what the model can return.
 */
export function textOutputBudgets(outputLimit = Infinity, first?: number) {
  const steps = [Math.max(first ?? 0, 4096), 8192, 16384, 32768].map((n) => Math.min(n, outputLimit));
  return steps.filter((n, i) => i === 0 || n > steps[i - 1]);
}
export const TRUNCATED_ANSWER =
  "El modelo se quedó sin espacio de respuesta (su razonamiento consumió el límite) incluso con el máximo que admite. No se ha guardado nada para no dejar la celda cortada: prueba otro modelo o un nivel de razonamiento menor.";

function structuredVisionOptions(provider: ApiProvider, model: string, capability: ProviderModel | undefined, official: boolean, heritage: boolean) {
  const nativeGemini = official && provider === "gemini" && /^gemini-(?:2\.0|2\.5|[3-9])(?:[.-]|$)/i.test(model);
  const nativeOpenAiReasoning = official && provider === "openai" && /^(?:gpt-[56](?:[.-]|$)|o(?:1|3|4)(?:[.-]|$))/i.test(model);
  const nativeClaudeEffort = official && provider === "anthropic" &&
    /^claude-(?:(?:sonnet|opus)-4-[6-9](?:-|$)|(?:haiku|sonnet|opus|fable)-5(?:-|$))/i.test(model);
  const nativeSchema = nativeGemini || nativeOpenAiReasoning || nativeClaudeEffort ||
    (official && provider === "openai" && /^gpt-(?:4\.1(?:-|$)|4o(?:-mini|-2024-(?:08|11)|$))/i.test(model)) ||
    (official && provider === "anthropic" && /^claude-(?:haiku|sonnet|opus)-4-5(?:-|$)/i.test(model));
  const format = capability?.structuredOutput ?? (nativeSchema ? "schema" : undefined);
  const medium = capability?.mediumReasoning ?? (nativeOpenAiReasoning || nativeClaudeEffort || (nativeGemini && !/^gemini-2\.0/i.test(model)));
  const schema = heritage ? HERITAGE_SUGGEST_SCHEMA : VISUAL_TAG_SCHEMA;
  if (provider === "anthropic")
    return format === "schema" || medium
      ? { output_config: {
          ...(format === "schema" ? { format: { type: "json_schema", schema } } : {}),
          ...(medium ? { effort: "medium" } : {}),
        } }
      : {};
  if (provider === "deepseek" && official)
    return { response_format: { type: "json_object" }, reasoning_effort: "high" };
  const responseFormat = format === "schema"
    ? { type: "json_schema", json_schema: { name: heritage ? "heritage_elements" : "visual_tags", strict: true, schema } }
    : format === "json" ? { type: "json_object" } : undefined;
  const reasoning = provider === "openrouter" ? { reasoning: { effort: "medium" } } : { reasoning_effort: "medium" };
  return {
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(medium ? reasoning : {}),
    ...(provider === "openrouter" && (responseFormat || medium) ? { provider: { require_parameters: true } } : {}),
  };
}

/** One row of a provider's /models answer, as a catalogue model. */
function catalogModel(provider: ApiProvider, m: any): ProviderModel | null {
  if (provider === "gemini") {
    if (typeof m?.name !== "string") return null;
    const id = m.name.replace(/^models\//, ""),
      methods: string[] = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    return {
      id,
      ...(typeof m.displayName === "string" ? { name: m.displayName } : {}),
      contextLength: contextOf(m.inputTokenLimit),
      maxOutputTokens: outputLimitOf(m.outputTokenLimit),
      vision: declaredVision(m) ?? (methods.includes("generateContent") &&
        (/^gemini-(?:\d+(?:\.\d+)?-(?:flash|pro)|(?:flash|pro)-latest)/i.test(id) || /^gemma-3-(?:4|12|27)b-it$/i.test(id)) &&
        !/(?:^|-)(?:image|tts|audio|live|robotics|computer-use)(?:-|$)/i.test(id)),
      // Imagen answers through «predict», which Imago does not use.
      imageOutput: /image/i.test(id) && !/^imagen/i.test(id) && methods.includes("generateContent"),
    };
  }
  if (typeof m?.id !== "string" || !m.id.trim()) return null;
  const output: string[] | undefined = m.architecture?.output_modalities ?? m.output_modalities;
  const vision = declaredVision(m) ?? documentedVision(provider, m.id);
  const parameters = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
  const efforts = m.reasoning?.supported_efforts;
  // Thinking levels, read as Nodus reads them: Anthropic's capabilities, the
  // OpenAI-style effort lists (DeepSeek also takes thinking off, which it does
  // not list) and OpenRouter's, which runs highest first.
  const mandatory = typeof m.reasoning?.mandatory === "boolean" ? m.reasoning.mandatory : undefined;
  let reasoningLevels =
    provider === "anthropic"
      ? m.capabilities?.effort?.supported === true
        ? ["low", "medium", "high", "xhigh", "max"].filter((level) => m.capabilities?.effort?.[level]?.supported === true)
        : []
      : advertisedEfforts(m.effort?.supported_levels ?? efforts, mandatory);
  if (provider === "deepseek" && reasoningLevels.length && !reasoningLevels.some((l) => l === "none" || l === "off"))
    reasoningLevels = ["none", ...reasoningLevels];
  if (provider === "openrouter") reasoningLevels = [...reasoningLevels].reverse();
  const structuredOutput = parameters.includes("structured_outputs") || m.capabilities?.structured_outputs?.supported === true
    ? "schema" : parameters.includes("response_format") ? "json" : undefined;
  return {
    id: m.id,
    ...(typeof m.name === "string" ? { name: m.name } : typeof m.display_name === "string" ? { name: m.display_name } : {}),
    ...(provider === "openrouter" ? { group: m.id.includes("/") ? m.id.split("/")[0] : "other" } : {}),
    contextLength: contextOf(m.context_length, m.top_provider?.context_length, m.context_window, m.max_context_length, m.max_model_len, m.max_input_tokens),
    maxOutputTokens: outputLimitOf(m.max_output_tokens, m.max_completion_tokens, m.top_provider?.max_completion_tokens),
    ...(structuredOutput ? { structuredOutput } : {}),
    ...(reasoningLevels.length ? { reasoningLevels } : {}),
    ...(mandatory !== undefined ? { reasoningMandatory: mandatory } : {}),
    ...(provider === "openrouter" && efforts === null
      ? { mediumReasoning: true }
      : Array.isArray(efforts) ? { mediumReasoning: efforts.includes("medium") } : {}),
    vision: Array.isArray(output) && !output.includes("text") ? false : vision,
    // An edit needs an image in and an image out; OpenAI edits with its image models.
    imageOutput:
      provider === "openai"
        ? /^(gpt-image|chatgpt-image)/.test(m.id)
        : Array.isArray(output) && output.includes("image") && vision !== false,
  };
}

function declaredVision(model: any): boolean | undefined {
  const input = model.architecture?.input_modalities ?? model.input_modalities ?? model.inputModalities;
  if (Array.isArray(input)) return input.some((type) => typeof type === "string" && type.toLowerCase() === "image");
  if (typeof model.capabilities?.image_input?.supported === "boolean") return model.capabilities.image_input.supported;
  if (typeof model.capabilities?.vision === "boolean") return model.capabilities.vision;
  if (Array.isArray(model.capabilities)) return model.capabilities.includes("vision");
}

// Some official listings omit modal capabilities. Recognize documented model families from those listings.
function documentedVision(provider: ApiProvider, id: string): boolean | undefined {
  if (provider === "openai") {
    return !/(?:audio|realtime|transcribe|tts|codex|search)/.test(id) &&
      (/^(?:gpt-[56](?:[.-]|$)|gpt-4\.1(?:-|$)|gpt-4o(?:-|$)|gpt-4-turbo(?:-\d|$)|o[134](?:-\d|-pro|$)|o4-mini(?:-|$)|chatgpt-4o-latest$)/.test(id));
  }
  if (provider === "anthropic") return /^claude-(?:3-|(?:opus|sonnet|haiku)-[4-9](?:-|$))/.test(id);
  if (provider === "groq")
    return /^(?:qwen\/qwen3\.(?:6|8)-27b|meta-models\/muse-spark-open|meta-llama\/llama-4-(?:scout|maverick)-.+)$/.test(id);
}
