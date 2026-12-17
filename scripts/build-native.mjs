// Builds the native document reader (native/macos/imago-docs.swift) on macOS,
// for Apple silicon and Intel in one binary, into dist-electron/bin. On other
// systems there is nothing to build: PDFs are read there by a later engine.
// Skipped when the binary is newer than its source.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const source = "native/macos/imago-docs.swift";
const output = "dist-electron/bin/imago-docs";

export function buildNative() {
  if (process.platform !== "darwin") return;
  if (fs.existsSync(output) && fs.statSync(output).mtimeMs >= fs.statSync(source).mtimeMs) return;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "imago-docs-"));
  try {
    const slices = ["arm64", "x86_64"].map((arch) => {
      const file = path.join(temp, arch);
      execFileSync("swiftc", ["-O", "-target", `${arch}-apple-macos12.0`, source, "-o", file], { stdio: "inherit" });
      return file;
    });
    execFileSync("lipo", ["-create", ...slices, "-output", output], { stdio: "inherit" });
    fs.chmodSync(output, 0o755);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) buildNative();
