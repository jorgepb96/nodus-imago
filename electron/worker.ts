import { parentPort, workerData } from "node:worker_threads";
import { Service } from "./service";
let nextCompletion = 0;
const completions = new Map<
  number,
  {
    resolve: (v: any) => void;
    reject: (error: Error) => void;
    onDelta?: (text: string, reset?: boolean) => void;
  }
>();
const service = new Service(
  workerData.root,
  workerData.script,
  (scope) => parentPort!.postMessage({ event: "changed", scope: scope ?? "data" }),
  (input, signal, onDelta) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) { reject(new Error("Solicitud cancelada.")); return; }
      const id = ++nextCompletion;
      const abort = () =>
        parentPort!.postMessage({ event: "abortCompletion", completionId: id });
      signal.addEventListener("abort", abort, { once: true });
      completions.set(id, {
        onDelta,
        resolve: (v) => {
          signal.removeEventListener("abort", abort);
          resolve(v);
        },
        reject: (e) => {
          signal.removeEventListener("abort", abort);
          reject(e);
        },
      });
      parentPort!.postMessage({ event: "complete", completionId: id, input });
    }),
);
service.gazetteerPath = workerData.gazetteer;
// Text an AI property is writing, shown in its cell while it arrives.
service.engine.onCellStream = (delta) =>
  parentPort!.postMessage({ event: "cellStream", delta });
parentPort!.on("message", async (message) => {
  if (message.event === "completionDelta") {
    completions.get(message.completionId)?.onDelta?.(message.text, message.reset === true);
    return;
  }
  if (message.event === "completionReply") {
    const pending = completions.get(message.completionId);
    if (!pending) return;
    completions.delete(message.completionId);
    if (message.ok) pending.resolve(message.result);
    else {
      const error = Object.assign(new Error(message.error), {
        fatal: message.fatal,
      });
      pending.reject(error);
    }
    return;
  }
  try {
    const result = await service.run(message.command, message.input);
    parentPort!.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    parentPort!.postMessage({
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
