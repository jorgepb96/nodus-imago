import { build } from "esbuild";
import { buildNative } from "./build-native.mjs";
await build({
  entryPoints: [
    "electron/main.ts",
    "electron/preload.ts",
    "electron/worker.ts",
    "electron/workshop/renderWorker.ts",
    "electron/thenNow/renderWorker.ts",
    "electron/ai/onnxWorker.ts",
    "electron/chat/sandboxChild.ts",
  ],
  outdir: "dist-electron",
  bundle: true,
  platform: "node",
  format: "cjs",
  outExtension: { ".js": ".cjs" },
  packages: "external",
  sourcemap: true,
});
// The native document reader (macOS), next to the bundles it serves.
buildNative();
