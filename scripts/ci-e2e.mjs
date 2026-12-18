// One cross-platform driver for source and installed executables. Never copies the repository.
import { spawn } from "node:child_process";
const all = [
  "scripts/e2e.mjs",
  "scripts/audit-e2e.mjs",
  "scripts/places-e2e.mjs",
  "scripts/map-e2e.mjs",
  "scripts/criteria-e2e.mjs",
  "scripts/views-e2e.mjs",
  "scripts/statistics-groups-e2e.mjs",
  "scripts/chart-export-e2e.mjs",
  "scripts/variants-e2e.mjs",
  "scripts/relations-e2e.mjs",
  "scripts/methodology-e2e.mjs",
  "scripts/visual-tags-e2e.mjs",
  "scripts/viewer-strip-e2e.mjs",
  "scripts/agreement-e2e.mjs",
  "scripts/phase2-e2e.mjs",
  "scripts/backups-e2e.mjs",
  "scripts/modals-e2e.mjs",
  "scripts/update-protocol-e2e.mjs",
  "scripts/chat-e2e.mjs",
  "scripts/chat-agent-e2e.mjs",
  "scripts/viewer-sync-e2e.mjs",
  "scripts/restore-points-e2e.mjs",
];
// IMAGO_E2E_SMOKE=1 runs only the quick launch check (see smoke-e2e.mjs).
const entries = process.env.IMAGO_E2E_SMOKE === "1" ? ["scripts/smoke-e2e.mjs"] : all;
for (const entry of entries) {
  const args =
    process.platform === "linux"
      ? ["-a", "env", "IMAGO_E2E_NO_SANDBOX=1", process.execPath, entry]
      : [entry];
  const command = process.platform === "linux" ? "xvfb-run" : process.execPath;
  console.log("Running", entry, process.env.IMAGO_E2E_EXECUTABLE || "source");
  const code = await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env: process.env });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  if (code !== 0) process.exit(Number(code));
}
