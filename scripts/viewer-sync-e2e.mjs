// In the real app: the image picker of the tools reads the next batch when it
// reaches its end; in the viewer, the terms of the record's dictionary
// property that no region names yet wait to be drawn, one of them is drawn
// from there, and a term drawn by hand is marked in the record's property.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import sharp from "sharp";
import { launchNative } from "./native-test-support.mjs";

const root = path.resolve("test-results/viewer-sync-e2e-" + Date.now()),
  profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
await fs.writeFile(path.join(profile, "isolation.json"), JSON.stringify({ format: "nodus.imago.native-qa/1", root: profile }));
const { app, page, call } = await launchNative(profile);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const poll = async (check, what, ms = 60000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw Error("Timed out waiting for " + what);
    await page.waitForTimeout(100);
  }
};
const idle = () => poll(async () => !(await call("jobs")).some((j) => ["queued", "running"].includes(j.state)), "jobs");
/** Imports files through the app's own preview, as the file dialog would. */
const importFiles = async (databaseId, files, rowOf) => {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
    return true;
  }, files);
  const preview = await call("imagePreview", { databaseId, source: "files" });
  await call("importImages", {
    token: preview.token,
    storage: "copy",
    createUnmatched: !rowOf,
    assignments: preview.matches.map((m) => ({ pathToken: m.pathToken, rowId: rowOf ? rowOf(m) : null })),
  });
  await idle();
};
try {
  await call("updateSettings", { language: "es" });
  // 70 photographs: more than one batch of the picker.
  const lot = await call("createDatabase", { name: "Lote" });
  const files = [];
  for (let i = 0; i < 70; i++) {
    const file = path.join(root, `L${String(i).padStart(3, "0")}.jpg`);
    await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: (i * 37) % 255, g: 90, b: 140 } } }).jpeg().toFile(file);
    files.push(file);
  }
  await importFiles(lot.database.id, files);
  // A record whose dictionary property already names two terms.
  const db = await call("createDatabase", { name: "Postales" });
  const title = db.columns.find((c) => c.type === "title");
  const theme = await call("addColumn", { databaseId: db.database.id, name: "Tema", type: "multi_select" });
  await call("saveOptions", { columnId: theme.id, options: [{ label: "Fiesta", color: null }, { label: "Campo", color: null }, { label: "Mar", color: null }] });
  const options = Object.fromEntries((await call("detail", { id: db.database.id })).columns.find((c) => c.id === theme.id).options.map((o) => [o.label, o.id]));
  const [rowId] = await call("createRows", { databaseId: db.database.id, count: 1 });
  await call("setCell", { rowId, columnId: title.id, value: "Plaza" });
  await call("setCell", { rowId, columnId: theme.id, value: JSON.stringify([options.Fiesta, options.Campo]) });
  const plazaFile = path.join(root, "Plaza.png");
  await sharp({ create: { width: 900, height: 600, channels: 3, background: "#8a6d4b" } }).png().toFile(plazaFile);
  await importFiles(db.database.id, [plazaFile], () => rowId);
  await call("visualTagDictionary", { databaseId: db.database.id, columnId: theme.id });
  await page.reload();

  // The picker reads the next batch at its end.
  await page.locator('[data-tour="nav-restorations"]').click();
  await page.getByRole("button", { name: "Elegir imagen" }).first().click();
  const grid = page.locator(".compare-picker-grid");
  await poll(async () => (await grid.locator(".compare-pick").count()) === 60, "the first batch");
  // Identical images are merged on import, so the expected count is the collection's own.
  const total = (await call("search", { limit: 200 })).rows.filter((r) => r.images.length).length;
  assert.ok(total > 60, `more than one batch (${total})`);
  await grid.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await poll(async () => (await grid.locator(".compare-pick").count()) === total, "the next batch");
  await grid.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await page.waitForTimeout(500);
  assert.equal(await grid.locator(".compare-pick").count(), total, "nothing more past the end");
  await page.getByRole("button", { name: "Cancelar" }).click();

  // The viewer offers the record's terms not drawn yet, and draws one.
  await page.locator(".sidebar-databases>button").filter({ hasText: "Postales" }).click();
  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).first().click();
  await page.getByTestId("record-image-open").click();
  const viewer = page.getByTestId("image-viewer");
  await poll(async () => (await viewer.locator(".viewer-image").boundingBox())?.width > 100, "image shown");
  await viewer.getByRole("tablist", { name: "Secciones del visor" }).getByRole("tab", { name: "Etiquetas", exact: true }).click();
  const unplaced = viewer.getByTestId("viewer-tag-unplaced");
  await unplaced.waitFor();
  assert.deepEqual((await unplaced.locator(".chip").allInnerTexts()).map((s) => s.trim()).sort(), ["Campo", "Fiesta"]);
  await unplaced.locator(".chip", { hasText: "Campo" }).click();
  assert.equal(await viewer.getByTestId("viewer-tagging").getAttribute("aria-pressed"), "true");
  const drag = async (x0, y0, x1, y1) => {
    const image = await viewer.locator(".viewer-image").boundingBox();
    await page.mouse.move(image.x + image.width * x0, image.y + image.height * y0);
    await page.mouse.down();
    await page.mouse.move(image.x + image.width * x1, image.y + image.height * y1, { steps: 6 });
    await page.mouse.up();
  };
  await drag(0.1, 0.2, 0.4, 0.6);
  const picker = viewer.getByTestId("tag-picker");
  await picker.getByRole("button", { name: "Quitar «Campo»", exact: true }).waitFor();
  await picker.getByTestId("tag-picker-save").click();
  await viewer.locator('[data-tag-region][aria-label="Campo"]').waitFor();
  await poll(async () => (await unplaced.locator(".chip").allInnerTexts()).map((s) => s.trim()).join() === "Fiesta", "Campo drawn");

  // A term drawn by hand is marked in the record's property, once.
  await drag(0.5, 0.2, 0.8, 0.6);
  await picker.waitFor();
  await page.keyboard.type("Mar");
  await picker.getByTestId("tag-picker-term").filter({ hasText: "Mar" }).getByRole("button").click();
  await picker.getByTestId("tag-picker-save").click();
  await viewer.locator('[data-tag-region][aria-label="Mar"]').waitFor();
  const cell = async () => JSON.parse((await call("getRow", { id: rowId })).cells[theme.id]);
  await poll(async () => (await cell()).includes(options.Mar), "Mar marked in Tema");
  assert.deepEqual(await cell(), [options.Fiesta, options.Campo, options.Mar]);

  assert.deepEqual(errors, []);
  console.log("viewer sync e2e ok");
} finally {
  await app.close().catch(() => {});
}
