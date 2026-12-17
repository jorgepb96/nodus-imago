// Nodus EmbeddingGemma worker contract extended with the official vision encoder.
import path from "node:path";
import net from "node:net";
import tls from "node:tls";
import {
  prepareEmbeddingGemma2Input,
  reduceEmbeddingGemma2,
} from "../../shared/embeddingGemma2";

let configuration:
  | { directory: string; threads: number; gpu: boolean; verify: boolean }
  | undefined;
// The inference process is file-only. Downloads belong to the model manager.
const offline = () => {
  throw new Error("La inferencia local no puede acceder a la red.");
};
net.Socket.prototype.connect = offline as typeof net.Socket.prototype.connect;
tls.connect = offline as typeof tls.connect;
globalThis.fetch = (async () => offline()) as typeof fetch;
type Runtime = { processor: any; model: any; RawImage: any; device: string };
let runtime: Promise<Runtime> | undefined;
/** Probes the GPU result is checked against: a passage and a query. */
const PROBES = [
  prepareEmbeddingGemma2Input(
    "Las procesiones de Semana Santa recorren de noche las calles estrechas, entre balcones llenos de gente.",
    "document",
  ),
  prepareEmbeddingGemma2Input("photographs of fishermen mending nets", "query"),
];
const cosine = (a: number[], b: number[]) => {
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
};
async function load() {
  return (runtime ??= (async () => {
    if (!configuration)
      throw new Error("Falta configuración del proceso ONNX.");
    const settings = configuration;
    const { env, AutoConfig, AutoModel, AutoProcessor, RawImage } =
      await import("@nodus/embeddinggemma-transformers");
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.useBrowserCache = false;
    env.cacheDir = settings.directory;
    const options = { local_files_only: true };
    const config: any = await AutoConfig.from_pretrained(
      settings.directory,
      options,
    );
    config.audio_config = null;
    const processor: any = await AutoProcessor.from_pretrained(
      settings.directory,
      options,
    );
    const open = (device: string): Promise<any> =>
      AutoModel.from_pretrained(settings.directory, {
        ...options,
        config,
        device,
        dtype: "q8",
        session_options: {
          intraOpNumThreads: settings.threads,
          interOpNumThreads: 1,
        },
      } as any);
    const probe = async (model: any) => {
      const vectors: number[][] = [];
      for (const text of PROBES) {
        const inputs = await processor(text, null, null, null, {
          padding: true,
          truncation: false,
        });
        vectors.push((await model(inputs)).sentence_embedding.tolist()[0]);
      }
      return vectors;
    };
    if (settings.gpu)
      for (const device of gpuDevices()) {
        let model: any;
        try {
          model = await open(device);
          if (settings.verify) {
            // A driver that computes differently would put vectors in the
            // index that the CPU's cannot be compared with.
            const cpu = await open("cpu");
            try {
              const [expected, got] = [await probe(cpu), await probe(model)];
              if (!expected.every((vector, i) => cosine(vector, got[i]) > 0.999))
                throw new Error(`${device} does not match the CPU.`);
            } finally {
              await cpu.dispose?.();
            }
          } else await probe(model);
          return { processor, model, RawImage, device };
        } catch (error) {
          process.stderr.write(
            `GPU ${device} descartada: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          await model?.dispose?.().catch(() => {});
        }
      }
    return { processor, model: await open("cpu"), RawImage, device: "cpu" };
  })());
}
/** The GPU backends the bundled ONNX Runtime ships for this platform, best first. */
function gpuDevices(): string[] {
  if (process.platform === "darwin") return ["webgpu"];
  if (process.platform === "win32") return ["webgpu", "dml"];
  if (process.platform === "linux" && process.arch === "x64") return ["webgpu"];
  return [];
}
async function embed(request: any) {
  const { processor, model, RawImage, device } = await load();
  // Gemma 4 vision encoders are trained for 70, 140 and 280 soft tokens per
  // image (9 patches each); fewer tokens cost far less CPU.
  processor.image_processor.max_soft_tokens = [70, 140, 280].includes(
    request.visionBudget,
  )
    ? request.visionBudget
    : 280;
  const results: number[][] = [];
  for (const item of request.inputs as {
    text?: string;
    image?: string;
    role?: string;
  }[]) {
    const text = item.image
      ? null
      : prepareEmbeddingGemma2Input(
          item.text ?? "",
          item.role === "query" ? "query" : "document",
        );
    const image = item.image ? await RawImage.read(item.image) : null;
    const inputs = await processor(text, image ? [image] : null, null, null, {
      padding: true,
      truncation: false,
    });
    if (inputs.input_ids.dims.at(-1) > 8192)
      throw Object.assign(
        new Error("La entrada supera los 8192 tokens; reduce su longitud."),
        { input: true },
      );
    const { sentence_embedding } = await model(inputs);
    results.push(
      ...reduceEmbeddingGemma2(
        sentence_embedding.tolist(),
        1,
        request.dimensions,
      ),
    );
  }
  return { results, device };
}
let chain = Promise.resolve();
process.on("message", (request: any) => {
  if (request.operation === "init") {
    if (
      !configuration &&
      typeof request.directory === "string" &&
      path.isAbsolute(request.directory) &&
      Number.isInteger(request.threads) &&
      request.threads >= 1 &&
      request.threads <= 4
    )
      configuration = {
        directory: request.directory,
        threads: request.threads,
        gpu: request.gpu === true,
        verify: request.verify !== false,
      };
    return;
  }
  chain = chain.then(async () => {
    try {
      let answer: { results: number[][]; device: string };
      try {
        answer = await embed(request);
      } catch (error) {
        // A GPU that fails mid-run hands the work to the CPU for good.
        const current = runtime && (await runtime.catch(() => null));
        if (!current || current.device === "cpu" || (error as { input?: boolean }).input) throw error;
        process.stderr.write(
          `GPU ${current.device} falló: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        await current.model.dispose?.().catch(() => {});
        configuration = { ...configuration!, gpu: false };
        runtime = undefined;
        answer = await embed(request);
      }
      process.send!({
        id: request.id,
        ok: true,
        result: answer.results,
        device: answer.device,
      });
    } catch (error) {
      process.send!({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
});
