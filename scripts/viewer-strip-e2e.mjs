// The strip under the image viewer, in an isolated native profile: a record
// opened from a database table shows the photographs of that list; the arrow
// keys pass to the next record with an image (records without one are passed
// over, and the next batch of the list is read when the first runs out); a
// photograph of the strip opens its record; the header button hides and shows
// the strip, and the choice is kept.
import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import sharp from "sharp";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-viewer-strip-e2e-"));
const env = { ...process.env, IMAGO_DISABLE_UPDATES: "1", IMAGO_USER_DATA: path.join(root, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IMAGO_DEV_URL;
let app, page;
const errors = [],
  checks = [];
const call = (command, input) => page.evaluate(({ command, input }) => window.imago.call(command, input), { command, input });
const poll = async (predicate, what = "condition") => {
  const deadline = Date.now() + 30000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Viewer strip: ${what} timed out`);
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
};
const idle = () => poll(async () => !(await call("jobs")).some((j) => ["queued", "running"].includes(j.state)), "jobs");
const TOTAL = 230;
const title = (n) => `Postal ${String(n).padStart(3, "0")}`;
// Photographs on the first records, none on 2, and one far down the list (past the first batch of 100).
const withImages = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 160];
const scene = (n) => {
  const hue = (n * 37) % 360;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600">
    <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},45%,72%)"/><stop offset="1" stop-color="hsl(${hue},35%,38%)"/></linearGradient></defs>
    <rect width="900" height="600" fill="url(#s)"/>
    <path d="M0 470 Q 220 ${380 + (n % 4) * 20} 450 440 T 900 420 V600 H0Z" fill="hsl(${(hue + 40) % 360},25%,24%)"/>
    <circle cx="${180 + (n * 53) % 540}" cy="140" r="54" fill="hsl(45,80%,88%)" opacity=".85"/>
    <text x="40" y="560" font-family="Georgia,serif" font-size="44" fill="#f4efe6">${title(n)}</text></svg>`);
};
const current = (viewer) => viewer.locator('[data-testid="viewer-strip-item"][aria-current="true"]').getAttribute("aria-label");
try {
  await fs.mkdir("test-results", { recursive: true });
  app = await electron.launch(
    process.env.IMAGO_E2E_EXECUTABLE
      ? { executablePath: process.env.IMAGO_E2E_EXECUTABLE, args: process.env.IMAGO_E2E_NO_SANDBOX ? ["--no-sandbox"] : [], env }
      : { args: process.env.IMAGO_E2E_NO_SANDBOX ? [".", "--no-sandbox"] : ["."], env },
  );
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("heading", { name: "Tu espacio de investigación visual", exact: true }).waitFor();

  const csv = path.join(root, "Postales.csv");
  await fs.writeFile(csv, "Título\n" + Array.from({ length: TOTAL }, (_, i) => `"${title(i + 1)}"`).join("\n") + "\n");
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    return true;
  }, csv);
  const plan = await call("csvPreview");
  const db = await call("csvImport", { token: plan.token, name: "Postales", types: ["title"], headers: plan.headers });
  await call("addColumn", { databaseId: db.database.id, name: "Imágenes", type: "attachment" });
  const rows = [...(await call("search", { databaseIds: [db.database.id], limit: 200 })).rows, ...(await call("search", { databaseIds: [db.database.id], offset: 200, limit: 200 })).rows];
  const addField = (name, type) => call("addColumn", { databaseId: db.database.id, name, type });
  const topic = await addField("Tema principal", "select");
  const place = await addField("Lugar", "location");
  const date = await addField("Fecha", "historical_date");
  const tags = await addField("Temas secundarios", "multi_select");
  await addField("Notas", "rich_text");
  await call("saveOptions", { columnId: topic.id, options: [
    { label: "Arquitectura", color: "#7c93dd" },
    { label: "Paisaje", color: "#67967c" },
  ] });
  await call("saveOptions", { columnId: tags.id, options: [
    { label: "Patrimonio", color: "#ab7bc5" },
    { label: "Viaje", color: "#bd8b5a" },
  ] });
  const { columns } = await call("detail", { id: db.database.id });
  const option = (columnId, label) => columns.find((col) => col.id === columnId).options.find((entry) => entry.label === label).id;
  for (const [n, values] of [
    [11, [[topic.id, option(topic.id, "Paisaje")], [place.id, "Cuenca"]]],
    [12, [[topic.id, option(topic.id, "Arquitectura")], [place.id, JSON.stringify({ name: "Toledo", address: "Castilla-La Mancha" })],
      [date.id, "ca. 1962"], [tags.id, JSON.stringify([option(tags.id, "Patrimonio"), option(tags.id, "Viaje")])]]],
  ]) {
    const rowId = rows.find((row) => row.title === title(n)).id;
    for (const [columnId, value] of values) await call("setCell", { rowId, columnId, value });
  }
  for (const n of withImages) {
    const file = path.join(root, `${title(n)}.png`);
    await sharp(scene(n)).png().toFile(file);
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
      return true;
    }, file);
    const preview = await call("imagePreview", { databaseId: db.database.id, source: "files" });
    await call("importImages", {
      token: preview.token,
      storage: "copy",
      createUnmatched: false,
      assignments: preview.matches.map((m) => ({ pathToken: m.pathToken, rowId: rows.find((r) => r.title === title(n)).id })),
    });
  }
  await idle();
  for (const n of [11, 160]) {
    const row = rows.find((r) => r.title === title(n));
    const { images } = await call("getRow", { id: row.id });
    await call("visualTagReview", { assetId: images[0].id, reviewed: true, dictionaryId: null });
  }
  const heritageColumn = await call("heritageSelectDictionary", { databaseId: db.database.id, sourceId: null });
  const heritageOption = await call("heritageAddElement", { columnId: heritageColumn.id, label: "Catedral - Toledo", link: null });
  for (const n of [10, 160]) {
    const row = rows.find((r) => r.title === title(n));
    await call("setCell", { rowId: row.id, columnId: heritageColumn.id, value: JSON.stringify([heritageOption]) });
  }
  await page.reload();
  await page.locator(".sidebar-databases>button").filter({ hasText: "Postales" }).click();
  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).first().click();
  await page.getByTestId("record-image-open").click();
  const viewer = page.getByTestId("image-viewer");
  await viewer.locator(".viewer-image").waitFor();

  // The strip is shown at first, with the photographs of the list read so far.
  const strip = viewer.getByTestId("viewer-strip");
  await strip.waitFor();
  await poll(async () => (await strip.getByTestId("viewer-strip-item").count()) === withImages.length - 1, "first batch in the strip");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), `1 / ${TOTAL}`);
  assert.equal(await current(viewer), title(1));
  assert.equal(await viewer.locator(".viewer-image").getAttribute("fetchpriority"), "high");
  assert.equal(await strip.getByTestId("viewer-strip-item").filter({ hasText: title(4) }).locator("img").getAttribute("loading"), "eager");
  checks.push(`The strip shows the table's photographs (first batch: ${withImages.length - 1}) and «1 / ${TOTAL}»`);

  // → passes over the record without a photograph.
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await current(viewer)) === title(3), "→ to Postal 003");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), `3 / ${TOTAL}`);
  assert.match(await page.getByTestId("record-panel").innerText(), new RegExp(title(3)));
  checks.push("→ opens the next record with a photograph (Postal 002, without one, is passed over) and the record panel follows");

  // The strip can switch with a record refresh still waiting on IPC.
  const target = rows.find((r) => r.title === title(12));
  await app.evaluate(({ ipcMain }, rowId) => {
    const handler = ipcMain._invokeHandlers.get("imago:call");
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    const backgroundReads = [];
    ipcMain.removeHandler("imago:call");
    ipcMain.handle("imago:call", async (event, command, ...args) => {
      if (["imageVariants", "workshopVersions", "linkedRecords", "provenance"].includes(command)) backgroundReads.push(command);
      if (command === "getRow" && args[0]?.id === rowId) await hold;
      return handler(event, command, ...args);
    });
    globalThis.releaseStripRefresh = release;
    globalThis.stripBackgroundReads = backgroundReads;
  }, target.id);
  await strip.getByTestId("viewer-strip-item").filter({ hasText: title(12) }).click();
  await poll(async () => (await current(viewer)) === title(12), "strip click to Postal 012");
  const image = viewer.locator(".viewer-image");
  await image.waitFor({ state: "visible" });
  assert.equal(await image.getAttribute("alt"), title(12));
  await strip.getByTestId("viewer-strip-item").filter({ hasText: title(11) }).click();
  await app.evaluate(() => globalThis.releaseStripRefresh());
  await poll(async () => (await current(viewer)) === title(11), "rapid strip click to Postal 011");
  await image.waitFor({ state: "visible" });
  assert.equal(await image.getAttribute("alt"), title(11));
  await strip.getByTestId("viewer-strip-item").filter({ hasText: title(12) }).click();
  await poll(async () => (await current(viewer)) === title(12), "return to Postal 012");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), `12 / ${TOTAL}`);
  assert.deepEqual(await app.evaluate(() => globalThis.stripBackgroundReads), []);
  checks.push("The strip switches photographs while the refresh waits, without loading the details of the covered record");

  // At the end of what was read, → reads the next batch of the list.
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await current(viewer)) === title(160), "→ to Postal 160 in the second batch");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), `160 / ${TOTAL}`);
  assert.equal(await strip.getByTestId("viewer-strip-item").count(), withImages.length);
  await page.keyboard.press("ArrowLeft");
  await poll(async () => (await current(viewer)) === title(12), "← back to Postal 012");
  checks.push("→ past the last photograph read loads the next batch (Postal 160 of 230) and ← comes back");

  const stripOptions = strip.getByRole("button", { name: "Opciones" });
  await stripOptions.click();
  const options = strip.getByRole("dialog", { name: "Opciones de la tira de fotos" });
  const pendingOnly = options.getByRole("switch", { name: "Solo fotos sin revisar en Etiquetas" });
  const noHeritage = options.getByRole("switch", { name: "Solo fotos sin patrimonio" });
  const optionsBox = await stripOptions.boundingBox();
  const popoverBox = await options.boundingBox();
  assert.ok(popoverBox.y + popoverBox.height < optionsBox.y, "options open above the button");
  await pendingOnly.check();
  const stripPhoto = (n) => strip.getByTestId("viewer-strip-item").filter({ hasText: title(n) });
  await poll(async () => (await current(viewer)) === title(12), "pending strip loaded");
  assert.equal(await stripPhoto(11).count(), 0);
  assert.equal(await stripPhoto(160).count(), 0);
  await pendingOnly.press("ArrowLeft");
  await poll(async () => (await current(viewer)) === title(10), "filtered arrow skips reviewed Postal 011");
  await pendingOnly.press("ArrowRight");
  await poll(async () => (await current(viewer)) === title(12), "filtered arrow returns to Postal 012");
  await noHeritage.check();
  await stripPhoto(12).waitFor();
  assert.equal(await stripPhoto(10).count(), 0);
  assert.equal(await stripPhoto(11).count(), 0);
  await noHeritage.press("ArrowLeft");
  await poll(async () => (await current(viewer)) === title(9), "both filters skip Postal 010 and Postal 011");
  await noHeritage.press("ArrowRight");
  await poll(async () => (await current(viewer)) === title(12), "filtered arrow returns to Postal 012");
  await pendingOnly.uncheck();
  await stripPhoto(11).waitFor();
  assert.equal(await stripPhoto(10).count(), 0);
  await noHeritage.uncheck();
  await stripPhoto(10).waitFor();
  await noHeritage.press("Escape");
  await options.waitFor({ state: "hidden" });
  assert.equal(await stripOptions.getAttribute("aria-expanded"), "false");
  checks.push("The strip popover filters by Tags and Heritage independently or together, including arrow navigation");

  await stripOptions.click();
  const pin = (name) => options.getByRole("checkbox", { name, exact: true });
  assert.equal(await pin("Notas").count(), 0);
  assert.equal(await pin("Imágenes").count(), 0);
  await pin("Tema principal").check();
  await pin("Lugar").check();
  await pin("Fecha").check();
  const fields = strip.getByRole("region", { name: "Campos fijados" });
  await fields.getByText("Arquitectura", { exact: true }).waitFor();
  assert.match(await fields.innerText(), /Toledo/);
  assert.match(await fields.innerText(), /ca\. 1962/);
  const fieldsBox = await fields.boundingBox();
  const nextBox = await strip.getByTestId("viewer-strip-next").boundingBox();
  assert.ok(nextBox.x + nextBox.width < fieldsBox.x && fieldsBox.x + fieldsBox.width < optionsBox.x);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/viewer-strip.png" });
  const showNames = options.getByRole("switch", { name: "Mostrar nombres de las propiedades" });
  const width = () => fields.locator("ul").evaluate((node) => node.scrollWidth);
  const namedWidth = await width();
  assert.equal(await showNames.isChecked(), true);
  await showNames.uncheck();
  assert.equal(await fields.getByText("Tema principal", { exact: true }).count(), 0);
  assert.match(await fields.innerText(), /Arquitectura\s+Toledo\s+ca\. 1962/);
  assert.ok(await width() < namedWidth, "the values take less space by themselves");
  const topicField = fields.getByRole("button", { name: "Tema principal", exact: true });
  assert.equal(await topicField.locator("[data-tooltip]").getAttribute("data-tooltip"), "Tema principal · Arquitectura");
  await page.screenshot({ path: "test-results/viewer-strip-compact.png" });
  await showNames.check();

  await pin("Temas secundarios").check();
  await poll(async () => {
    const menu = await options.boundingBox();
    const button = await stripOptions.boundingBox();
    return menu.y + menu.height < button.y;
  }, "the open menu follows the bar when the scrollbar appears");
  await pin("Temas secundarios").press("Escape");
  await options.waitFor({ state: "hidden" });
  assert.match(await fields.innerText(), /Patrimonio\s+Viaje/);
  assert.ok(await fields.evaluate((node) => node.scrollWidth > node.clientWidth), "the pinned fields overflow their section");
  assert.equal((await strip.getByTestId("viewer-strip-next").boundingBox()).x, nextBox.x);
  assert.equal((await stripOptions.boundingBox()).x, optionsBox.x);
  const scrollLeft = () => fields.evaluate((node) => node.scrollLeft);
  await fields.hover();
  await page.mouse.wheel(250, 0);
  await poll(async () => (await scrollLeft()) > 0, "horizontal trackpad scroll");
  await fields.evaluate((node) => { node.scrollLeft = 0; });
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 250);
  await page.keyboard.up("Shift");
  await poll(async () => (await scrollLeft()) > 0, "Shift and vertical wheel scroll");
  await fields.evaluate((node) => { node.scrollLeft = 0; });
  await page.mouse.wheel(0, 250);
  await poll(async () => (await scrollLeft()) > 0, "vertical mouse wheel scroll");
  const beforeKeyboard = await scrollLeft();
  await fields.press("ArrowLeft");
  assert.ok((await scrollLeft()) < beforeKeyboard, "the focused fields scroll by keyboard");
  assert.equal(await current(viewer), title(12), "scrolling with the focused fields does not navigate away");
  await strip.getByTestId("viewer-strip-next").press("ArrowLeft");
  await poll(async () => (await current(viewer)) === title(11), "arrow to Postal 011 with pinned fields");
  assert.match(await fields.innerText(), /Paisaje/);
  assert.match(await fields.innerText(), /Cuenca/);
  assert.equal(await fields.getByLabel("Sin valor").count(), 2);
  await strip.getByTestId("viewer-strip-next").click();
  await poll(async () => (await current(viewer)) === title(12), "arrow back to Postal 012 with pinned fields");
  checks.push("Eligible fields pin with their current values and scroll independently by trackpad, wheel or keyboard");

  await topicField.click();
  const topicMenu = strip.getByRole("dialog", { name: "Tema principal", exact: true });
  await topicMenu.getByRole("option", { name: "Paisaje", exact: true }).click();
  await topicMenu.waitFor({ state: "hidden" });
  await poll(async () => (await call("getRow", { id: target.id })).cells[topic.id] === option(topic.id, "Paisaje"), "single selection saved");
  await topicField.getByText("Paisaje", { exact: true }).waitFor();
  const tagsField = fields.getByRole("button", { name: "Temas secundarios", exact: true });
  await tagsField.click();
  const tagsMenu = strip.getByRole("dialog", { name: "Temas secundarios", exact: true });
  const travel = tagsMenu.getByRole("option", { name: "Viaje", exact: true });
  await travel.click();
  await poll(async () => (await call("getRow", { id: target.id })).cells[tags.id] === JSON.stringify([option(tags.id, "Patrimonio")]), "tag removed");
  await poll(async () => (await travel.getAttribute("aria-selected")) === "false", "tag picker remains open with the new selection");
  await travel.click();
  await poll(async () => (await travel.getAttribute("aria-selected")) === "true", "tag added back");
  await tagsMenu.getByRole("button", { name: "Listo", exact: true }).click();
  assert.equal(await current(viewer), title(12));
  checks.push("Pinned selection fields save replacements and removals or additions to the current record in the viewer");

  // Capas hides the strip, and the choice is kept for the next opening.
  await stripOptions.click();
  await showNames.uncheck();
  await showNames.press("Escape");
  await options.waitFor({ state: "hidden" });
  const layers = viewer.getByTestId("viewer-layers");
  const layerMenu = viewer.getByRole("dialog", { name: "Capas", exact: true });
  const stripToggle = layerMenu.getByTestId("viewer-strip-toggle");
  await layers.click();
  await stripToggle.click();
  assert.equal(await viewer.getByTestId("viewer-strip").count(), 0);
  assert.equal(await stripToggle.getAttribute("aria-pressed"), "false");
  await page.keyboard.press("Escape");
  await layerMenu.waitFor({ state: "hidden" });
  await page.keyboard.press("ArrowRight");
  await poll(async () => /160/.test(await page.getByTestId("record-panel").innerText()), "→ without the strip");
  await page.keyboard.press("Escape");
  await poll(async () => !(await page.getByTestId("image-viewer").count()), "viewer closed");
  await page.getByTestId("record-image-open").click();
  await viewer.locator(".viewer-image").waitFor();
  assert.equal(await viewer.getByTestId("viewer-strip").count(), 0, "the strip stays hidden");
  await layers.click();
  await stripToggle.click();
  await strip.waitFor();
  assert.equal(await stripToggle.getAttribute("aria-pressed"), "true");
  await topicField.locator('[data-tooltip="Tema principal · Sin valor"]').waitFor();
  assert.equal(await fields.getByText("Tema principal", { exact: true }).count(), 0);
  await page.keyboard.press("Escape");
  await layerMenu.waitFor({ state: "hidden" });
  await stripOptions.click();
  assert.equal(await showNames.isChecked(), false);
  await showNames.check();
  await fields.getByText("Tema principal", { exact: true }).waitFor();
  assert.equal(await pin("Lugar").isChecked(), true);
  await pin("Lugar").uncheck();
  assert.equal(await fields.getByText("Lugar", { exact: true }).count(), 0);
  await pin("Lugar").press("Escape");
  await options.waitFor({ state: "hidden" });
  checks.push("Capas hides and shows the strip, the arrow still works without it, and the choice is kept");
  checks.push("Pinned fields survive reopening the viewer and can be unpinned from Options");
  checks.push("Property names can be hidden to save space, remain identifiable in tooltips, and stay hidden after reopening the viewer");

  await viewer.locator(".viewer-close").click();
  await viewer.waitFor({ state: "detached" });
  await page.getByTestId("record-panel").getByRole("button", { name: "Cerrar", exact: true }).last().click();

  const firstRow = page.locator("tbody tr").filter({ has: page.getByRole("checkbox", { name: `seleccionar ${title(1)}`, exact: true }) });
  await firstRow.getByTestId("row-view-image").click();
  await poll(async () => (await current(viewer)) === title(1), "open viewer from table row");
  await viewer.locator(".viewer-close").click();
  await page.getByTestId("record-panel").waitFor({ state: "detached" });
  await firstRow.getByTestId("row-view-image").click();
  await viewer.locator(".viewer-image").waitFor();
  checks.push("The table opens the image directly, and closing the viewer returns to the table");

  // The viewer hands the selected asset to the workshop. Render and save a
  // derived version of the generated scene, then use it as an AI input.
  await viewer.getByTestId("viewer-inspect").click();
  await viewer.getByTestId("viewer-open-workshop").click();
  const workshop = page.getByTestId("workshop-view");
  await workshop.getByRole("button", { name: "Inspección visual", exact: true }).click();
  await workshop.getByTestId("workshop-tool-invert").click();
  await workshop.getByTestId("workshop-apply").click();
  const asset = (await call("getRow", { id: rows.find((r) => r.title === title(1)).id })).images[0];
  const before = await call("workshopIntegrity", { assetId: asset.id });
  assert.equal(before.ok, true);
  await workshop.getByTestId("workshop-save").click();
  await workshop.getByTestId("workshop-version-item").first().waitFor();
  const [version] = await call("workshopVersions", { assetId: asset.id });
  assert.deepEqual(version.own, [{ tool: "invert" }]);
  assert.equal(version.ai, false);
  assert.match(version.sha256, /^[a-f\d]{64}$/);
  assert.notEqual(version.sha256, before.sha256);
  assert.deepEqual(await call("workshopIntegrity", { assetId: asset.id }), before);
  await workshop.getByRole("button", { name: "Inteligencia artificial", exact: true }).click();
  await workshop.getByTestId("workshop-ai-restore").click();
  const base = page.getByTestId("restoration-base");
  await poll(async () => (await base.inputValue()) === version.id, "saved workshop version is selected for restoration");
  assert.equal(await page.getByTestId("restoration-version").count(), 0);
  checks.push("The viewer opens the workshop, which saves a sealed version and passes it to restoration while preserving the original");

  // Verify these IPC commands enforce the same local-only preference as the UI.
  await call("updateSettings", { remoteEnabled: false });
  assert.deepEqual(await call("upscaleApiCatalog", { refresh: true }), []);
  for (const provider of ["fal", "replicate"]) {
    await assert.rejects(call("checkUpscaleKey", { service: provider }), /Las APIs remotas están desactivadas/);
    await assert.rejects(call("restorationRun", {
      assetId: asset.id, region: null, provider, model: "synthetic/test-model", task: "restore",
      prompt: "Restore the test image", baseId: version.id,
    }), /Las APIs remotas están desactivadas/);
  }
  checks.push("The specialised catalogue, key checks and restoration obey the remote APIs setting");

  assert.deepEqual(errors, []);
  await fs.writeFile("test-results/viewer-strip-e2e.json", JSON.stringify({ status: "passed", checks, errors }, null, 2));
  console.log("Viewer strip E2E passed:", checks.join("; "));
} catch (error) {
  if (page) await page.screenshot({ path: "test-results/viewer-strip-failure.png" }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
