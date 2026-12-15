// Restore points in the real app: deleting a database by mistake says a
// point is saved first, Settings › Storage and backups lists it, and
// returning to it brings the database back with its records.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { launchNative } from "./native-test-support.mjs";

const root = path.resolve("test-results/restore-points-e2e-" + Date.now()),
  profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
await fs.writeFile(path.join(profile, "isolation.json"), JSON.stringify({ format: "nodus.imago.native-qa/1", root: profile }));
let { app, page, call } = await launchNative(profile);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await call("updateSettings", { language: "es" });
  const db = await call("createDatabase", { name: "Postales" });
  const title = db.columns.find((c) => c.type === "title");
  const ids = await call("createRows", { databaseId: db.database.id, count: 5 });
  for (let i = 0; i < ids.length; i++) await call("setCell", { rowId: ids[i], columnId: title.id, value: "P" + (i + 1) });
  await page.reload();

  // Deleting the database: the confirmation says a point is saved first.
  await page.locator(".sidebar-databases > button", { hasText: "Postales" }).click();
  const menu = page.locator(".page-heading .actions-menu");
  await menu.locator("summary").click();
  await menu.getByRole("button", { name: "Eliminar", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Confirmar eliminación" });
  assert.match(await confirm.innerText(), /Antes se guarda un punto de restauración[\s\S]*Ajustes › Almacenamiento y copias/);
  await confirm.getByRole("button", { name: "Eliminar", exact: true }).click();
  await confirm.waitFor({ state: "detached" });
  // The sidebar refreshes once the deletion returns; a slower machine shows it a moment later.
  await page.locator(".sidebar-databases > button", { hasText: "Postales" }).waitFor({ state: "detached" });

  // The point is listed in Settings and returning to it brings the database back.
  await page.locator('[data-tour="nav-settings"]').click();
  await page.locator('[data-tour="settings-tab-storage"]').click();
  const points = page.getByTestId("restore-points");
  const point = points.getByTestId("restore-point").first();
  assert.match(await point.innerText(), /Antes de eliminar la base de datos «Postales»/);
  await point.getByTestId("restore-point-return").click();
  const dialog = page.getByRole("dialog", { name: "Volver a un punto de restauración" });
  assert.match(await dialog.innerText(), /Antes se guarda un punto con el estado actual/);
  // The interface reloads once the collection is back. The sidebar can list the
  // database just before that, so wait for the new page, not only for its name.
  const reloaded = page.waitForEvent("framenavigated", { timeout: 60000 });
  await dialog.getByTestId("restore-point-confirm").click();
  await reloaded;
  await page.locator(".sidebar-databases > button", { hasText: "Postales" }).waitFor({ timeout: 60000 });
  const restored = (await call("listDatabases")).find((d) => d.name === "Postales");
  assert.equal(restored.rowCount, 5);
  // The state left was saved as a point too, newest first.
  const list = await call("restorePointsList");
  assert.deepEqual(list.map((p) => p.action), ["restore", "deleteDatabase"]);

  assert.deepEqual(errors, []);
  console.log("restore points e2e ok");
} finally {
  await app.close().catch(() => {});
}
