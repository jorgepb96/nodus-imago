import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import assert from "node:assert/strict";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-e2e-"));
await fs.mkdir("test-results", { recursive: true });
const csv = path.join(root, "Archivo.csv"),
  out = path.resolve("test-results/e2e-export.csv"),
  heic = path.resolve("tests/fixtures/synthetic.heic");
await fs.writeFile(
  csv,
  'ID,Descripción,Categorías,Año\nIMG001,Patio de una vivienda rural,"Paisaje, Patrimonio",1945\nIMG002,Retrato de familia,"Retratos, Costumbres",1950\nIMG003,Arquitectura tradicional,"Paisaje, Patrimonio",1960\nIMG004,Escena cotidiana,"Retratos, Costumbres",1955',
);
const images = [];
for (let i = 1; i <= 4; i++) {
  const file = path.join(root, `IMG00${i}.jpg`);
  const svg = `<svg width="640" height="440" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="440" fill="${["#d7c3a2", "#a5bbc2", "#c8c9b4", "#c3afb0"][i - 1]}"/><rect x="70" y="80" width="500" height="300" rx="10" fill="#ffffff30"/><circle cx="320" cy="215" r="90" fill="#ffffff50"/><text x="320" y="390" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#444">QA · IMG00${i} · imagen de prueba</text></svg>`;
  await sharp(Buffer.from(svg)).jpeg().toFile(file);
  images.push(file);
}
const rowImage = path.join(root, "row-add.jpg");
await sharp({
  create: {
    width: 420,
    height: 300,
    channels: 3,
    background: { r: 86, g: 113, b: 172 },
  },
})
  .jpeg()
  .toFile(rowImage);
const env = { ...process.env, IMAGO_DISABLE_UPDATES: "1", IMAGO_USER_DATA: path.join(root, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IMAGO_DEV_URL;
const launchOptions = process.env.IMAGO_E2E_EXECUTABLE
  ? {
      executablePath: process.env.IMAGO_E2E_EXECUTABLE,
      args: process.env.IMAGO_E2E_NO_SANDBOX ? ["--no-sandbox"] : [],
      env,
    }
  : {
      args: process.env.IMAGO_E2E_NO_SANDBOX ? [".", "--no-sandbox"] : ["."],
      env,
    };
let app;
const errors = [];
const noticeEtag = '"e2e-notice"';
const noticeUrl = "https://example.com/survey";
const noticeTitle = "Encuesta de Imago";
const feed = http.createServer((request, response) => {
  if (request.headers["if-none-match"] === noticeEtag) {
    response.writeHead(304, { etag: noticeEtag }).end();
    return;
  }
  response.writeHead(200, { "content-type": "application/json", etag: noticeEtag });
  response.end(JSON.stringify({ notices: [{
    id: "e2e-notice",
    date: "2026-12-07",
    severity: "info",
    url: noticeUrl,
    copy: {
      es: { title: noticeTitle, body: "Comparte tus sugerencias." },
      en: { title: "Imago survey", body: "Share your feedback." },
    },
  }] }));
});
// The app rewrites the Dock icon asynchronously; on a slow runner the file can
// still hold the previous theme when the test looks at it. Wait for the write
// that matters instead of guessing how long it takes.
async function waitForDockIcon(page, file, differsFrom = null, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const bytes = await fs.readFile(file).catch(() => null);
    // Only a complete PNG counts: the app may still be replacing the file.
    const png = bytes && (await sharp(bytes).metadata().then(() => true, () => false));
    if (png && (!differsFrom || !bytes.equals(differsFrom))) return bytes;
    if (Date.now() > deadline) return bytes;
    await page.waitForTimeout(100);
  }
}
async function assertSquareDockIcon(bytes) {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (const [x, y] of [
    [0.15, 0.15],
    [0.85, 0.15],
    [0.15, 0.85],
    [0.85, 0.85],
  ]) {
    const pixel =
      (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) *
      info.channels;
    assert.equal(
      data[pixel + 3],
      255,
      "The macOS app/Dock icon must retain its square tile",
    );
  }
  const center =
    (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) *
    info.channels;
  assert.equal(data[center + 3], 255);
}
try {
  await new Promise((resolve, reject) => feed.once("error", reject).listen(0, "127.0.0.1", resolve));
  env.IMAGO_ANNOUNCEMENTS_URL = `http://127.0.0.1:${feed.address().port}/announcements.json`;
  app = await electron.launch(launchOptions);
  const page = await app.firstWindow();
  if (process.platform === "darwin") {
    // The icon exists before the UI has loaded, even on a clean profile.
    const startupIcon = path.join(
      root,
      "profile",
      "last-app-icon-camera-lens-tile-v5.png",
    );
    assert.equal(
      (await sharp(await fs.readFile(startupIcon)).metadata()).format,
      "png",
    );
    await assertSquareDockIcon(await fs.readFile(startupIcon));
    if (process.env.IMAGO_E2E_EXECUTABLE) {
      const plist = path.resolve(
        path.dirname(process.env.IMAGO_E2E_EXECUTABLE),
        "..",
        "Info.plist",
      );
      assert.match(
        await fs.readFile(plist, "utf8"),
        /<string>nodus-imago-camera-lens-v5\.icns<\/string>/,
      );
      await fs.access(
        path.join(
          path.dirname(plist),
          "Resources",
          "nodus-imago-camera-lens-v5.icns",
        ),
      );
    }
  }
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page
    .getByRole("heading", {
      name: "Tu espacio de investigación visual",
      exact: true,
    })
    .waitFor();
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const handler = ipcMain._invokeHandlers.get("imago:call");
    const installs = [Promise.withResolvers(), Promise.withResolvers()];
    let attempts = 0;
    ipcMain.removeHandler("imago:call");
    ipcMain.handle("imago:call", async (event, command, input) => {
      if (command === "latestCitation")
        return { doi: "10.5281/zenodo.11111111", version: "0.99.0", year: "2026" };
      if (command === "updateStatus")
        return { ...(await handler(event, command, input)), status: "downloaded", version: "0.99.0" };
      if (command === "updateInstall") {
        const reply = Promise.withResolvers();
        installs[attempts++].resolve(reply);
        return reply.promise;
      }
      return handler(event, command, input);
    });
    globalThis.testUpdateInstalls = installs.map(({ promise }) => promise);
    globalThis.restoreHeaderHandler = () => {
      ipcMain.removeHandler("imago:call");
      ipcMain.handle("imago:call", handler);
    };
    BrowserWindow.getAllWindows()[0].webContents.send("imago:changed", "jobs");
  });
  const about = page.getByRole("button", { name: "Acerca de Nodus Imago" });
  const citation = page.getByRole("dialog", { name: "Acerca de Nodus Imago" });
  await about.click();
  await citation.getByRole("link", { name: /10\.5281\/zenodo\.11111111/ }).waitFor();
  for (const [label, repo] of [
    ["Nodus Imago", "nodus-imago"],
    ["Nodus Research", "nodus-research"],
    ["Nodus for Zotero", "nodus-for-zotero"],
  ]) {
    assert.equal(
      await citation.getByRole("link", { name: new RegExp(`^${label}`) }).getAttribute("href"),
      `https://github.com/jorgepb96/${repo}`,
    );
  }
  await page.keyboard.press("Escape");
  await citation.waitFor({ state: "hidden" });
  await about.click();
  await citation.waitFor();
  await page.mouse.click(6, await page.evaluate(() => innerHeight - 8));
  await citation.waitFor({ state: "hidden" });

  await page.locator(".nodus-header").getByRole("button", { name: "Ajustes", exact: true }).click();
  await page.locator('[data-tour="settings-tab-updates"]').click();
  const banner = page.locator(".update-banner"),
    updates = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Actualizaciones y novedades" }) }),
    install = (scope) => scope.getByRole("button", { name: "Instalar y reiniciar" });
  await install(updates).waitFor();
  await install(banner).click();
  assert.equal(await install(banner).isDisabled(), true);
  assert.equal(await install(updates).isDisabled(), true);
  await app.evaluate(async () => (await globalThis.testUpdateInstalls[0]).reject(new Error("Fallo de instalación simulado")));
  await page.getByText("Fallo de instalación simulado", { exact: true }).waitFor();
  assert.equal(await install(banner).isEnabled(), true);
  await install(updates).click();
  await app.evaluate(async () => (await globalThis.testUpdateInstalls[1]).resolve());
  // The main process still reports a downloaded release after the IPC reply.
  await page.evaluate(() => window.imago.call("updateStatus"));
  assert.equal(await install(banner).isDisabled(), true);
  assert.equal(await install(updates).isDisabled(), true);
  await app.evaluate(() => globalThis.restoreHeaderHandler());
  await page.reload();
  await page.getByRole("heading", { name: "Tu espacio de investigación visual", exact: true }).waitFor();

  await page.screenshot({ path: "test-results/01-empty.png" });
  await page.getByTestId("header-notifications").click();
  const notifications = page.getByTestId("header-notifications-panel");
  const refreshNotices = notifications.getByTestId("header-notifications-refresh");
  const feedback = notifications.getByRole("status");
  await refreshNotices.click();
  assert.match(await feedback.getAttribute("data-status"), /^(updated|not-modified)$/);
  await notifications.getByText(noticeTitle, { exact: true }).waitFor();
  await refreshNotices.click();
  assert.equal(await feedback.getAttribute("data-status"), "not-modified");
  assert.equal(await app.evaluate(async ({ net }, url) => {
    try {
      await net.fetch(url);
      return null;
    } catch (error) {
      return error.message;
    }
  }, env.IMAGO_ANNOUNCEMENTS_URL), "net::ERR_BLOCKED_BY_CLIENT");
  await notifications.getByRole("button", { name: "Cerrar", exact: true }).click();
  const windowIconAlpha = await page
    .locator(".nodus-header-brand .imago-mark img")
    .evaluate(async (img) => {
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 512;
      const context = canvas.getContext("2d");
      context.drawImage(img, 0, 0, 512, 512);
      return [
        [77, 77],
        [435, 77],
        [77, 435],
        [435, 435],
        [256, 256],
      ].map(([x, y]) => context.getImageData(x, y, 1, 1).data[3]);
    });
  assert.deepEqual(
    windowIconAlpha,
    [0, 0, 0, 0, 255],
    "The window mark must be circular and transparent outside the lens",
  );
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, csv);
  await page.getByRole("button", { name: "Importar CSV", exact: true }).click();
  await page
    .getByRole("heading", { name: "Previsualización de importación" })
    .waitFor();
  await page.locator(".preview-table select").nth(1).selectOption("rich_text");
  await page
    .locator(".preview-table select")
    .nth(2)
    .selectOption("multi_select");
  await page.getByRole("button", { name: "Importar 4 registros" }).click();
  await page.getByRole("heading", { name: "Archivo", exact: true }).waitFor();
  // Property editor: an attachment target chosen by the user and a formula
  // created with the new arithmetic/expression recipe editor.
  await page.getByRole("button", { name: "Propiedades", exact: true }).click();
  const properties = page.getByRole("dialog");
  await properties.getByRole("button", { name: "Añadir propiedad" }).click();
  await properties
    .getByLabel("Nombre", { exact: true })
    .fill("Archivo adjunto");
  await properties.locator("select").nth(0).selectOption("attachment");
  await properties
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await properties.getByRole("button", { name: "Añadir propiedad" }).click();
  await properties.getByLabel("Nombre", { exact: true }).fill("Doble año");
  await properties.locator("select").nth(0).selectOption("formula");
  await properties.locator("select").nth(2).selectOption({ label: "Año" });
  await properties.locator("select").nth(3).selectOption("multiply");
  await properties.locator('input[type="number"]').fill("2");
  await properties
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await properties.getByRole("button", { name: "Cerrar", exact: true }).click();
  // A database opens in Table unless another view is featured.
  await page
    .locator(".view-tabs button.active")
    .filter({ hasText: "Tabla" })
    .waitFor();
  await page.getByRole("button", { name: "Galería", exact: true }).click();
  await page.locator(".gallery-card").nth(3).waitFor();
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, images);
  await page.locator(".toolbar-actions .actions-menu summary").click();
  await page
    .getByRole("button", { name: "Importar imágenes", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Importar imágenes", exact: true })
    .waitFor();
  await page
    .locator("label")
    .filter({ hasText: "Columna de destino" })
    .locator("select")
    .selectOption({ label: "Archivo adjunto" });
  assert.equal(await page.locator(".matching-table .badge.safe").count(), 4);
  await page
    .getByRole("button", { name: "Confirmar importación", exact: true })
    .click();
  await page.getByRole("heading", { name: "Tareas", exact: true }).waitFor();
  await page.locator(".job .badge.completed").waitFor({ timeout: 30000 });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cerrar", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".gallery-card img")].every(
        (i) => i.complete && i.naturalWidth > 0,
      ) && document.querySelectorAll(".gallery-card img").length === 4,
  );
  await page.screenshot({ path: "test-results/02-gallery.png" });
  await page
    .locator(".sidebar nav button")
    .filter({ hasText: "Bases de datos" })
    .click();
  await page.locator(".collection-home").waitFor();
  await page
    .locator(".database-cards button")
    .filter({ hasText: "Archivo" })
    .click();
  await page.getByRole("heading", { name: "Archivo", exact: true }).waitFor();
  await page.getByRole("button", { name: "Tabla", exact: true }).click();
  await page.locator(".data-table").waitFor();
  assert.equal(await page.locator(".data-table tbody tr").count(), 4);
  assert.equal(await page.locator(".database-search").count(), 1, "one search box per database view");
  // Column edges: dragging shows guides with the width, resizes every cell
  // of the column, Escape puts it back and a release saves the width.
  {
    const header = page.locator(".data-table th.column-header").first(),
      edge = header.locator(".column-resize"),
      cell = page.locator(".data-table tbody tr").first().locator("td").nth(1),
      box = await edge.boundingBox(),
      before = (await header.boundingBox()).width;
    await page.mouse.move(box.x + 3, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 63, box.y + 5, { steps: 4 });
    assert.equal(await page.locator(".column-resize-guide").count(), 2);
    assert.match(await page.locator(".column-resize-width").innerText(), /^\d+ px$/);
    assert.ok(Math.abs((await cell.boundingBox()).width - (await header.boundingBox()).width) < 2);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await page.locator(".column-resize-guide").count(), 0);
    assert.ok(Math.abs((await header.boundingBox()).width - before) < 1);
    await page.mouse.move(box.x + 3, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 43, box.y + 5, { steps: 4 });
    await page.mouse.up();
    const widened = (await header.boundingBox()).width;
    assert.ok(widened > before + 30, `column widened (${before} → ${widened})`);
    assert.ok(
      await page.evaluate(() =>
        Object.entries(localStorage).some(
          ([k, v]) => k.startsWith("imago.tableView.") && Object.keys(JSON.parse(v).widths ?? {}).length > 0,
        ),
      ),
    );
  }
  await page
    .locator(".data-table thead")
    .getByText("Doble año", { exact: true })
    .waitFor();
  assert.match(
    await page.locator(".data-table tbody tr").first().innerText(),
    /3890/,
  );
  const firstDescription = page
    .locator('.data-table input[aria-label="Descripción"]')
    .first();
  await firstDescription.fill("Vivienda rural junto al camino");
  await firstDescription.press("Tab");
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/03-table.png" });
  await page
    .getByRole("button", { name: "Búsqueda", exact: false })
    .first()
    .click();
  await page.getByRole("heading", { name: "Búsqueda", exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "Buscar", exact: true })
    .fill("camino");
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".data-table tbody tr").length === 1,
  );
  await page
    .getByRole("button", { name: "Abrir registro", exact: true })
    .click();
  await page.locator(".record-panel").waitFor();
  await page.waitForTimeout(300);
  assert.ok(
    await page
      .locator(".record-panel")
      .innerText()
      .then((t) => t.includes("IMG001")),
  );
  const markdownToolbar = page
    .locator(".record-panel .markdown-toolbar")
    .first();
  await markdownToolbar.waitFor();
  await markdownToolbar
    .getByRole("button", { name: "Vista previa", exact: true })
    .click();
  await page.locator(".record-panel .markdown-view").waitFor();
  await page.screenshot({ path: "test-results/04-record.png" });
  await page
    .locator(".record-panel")
    .getByRole("button", { name: "Cerrar", exact: true })
    .click();
  assert.equal(
    await page
      .getByRole("textbox", { name: "Buscar", exact: true })
      .inputValue(),
    "camino",
  );
  await page
    .getByRole("button", { name: "Guardar búsqueda", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Nombre", exact: true })
    .fill("Viviendas junto al camino");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Guardar", exact: true })
    .click();
  await page
    .locator(".sidebar-databases>button")
    .filter({ hasText: "Archivo" })
    .click();
  await page.locator(".data-table tbody tr").nth(3).waitFor();
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, out);
  await page.locator(".export-button").click();
  await page.getByRole("button", { name: "CSV", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".spin"));
  assert.match(
    await fs.readFile(out, "utf8"),
    /Vivienda rural junto al camino/,
  );
  // Import a real HEIC through the packaged app: this exercises the WASM
  // libheif path in the production bundle, not only the source unit test.
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, heic);
  await page.locator(".toolbar-actions .actions-menu summary").click();
  await page
    .getByRole("button", { name: "Importar imágenes", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Importar imágenes", exact: true })
    .waitFor();
  await page
    .locator("label")
    .filter({ hasText: "Columna de destino" })
    .locator("select")
    .selectOption({ label: "Archivo adjunto" });
  await page
    .getByLabel("Crear registros sin correspondencia", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "Confirmar importación", exact: true })
    .click();
  await page.getByRole("heading", { name: "Tareas", exact: true }).waitFor();
  // The first import is still listed: wait until this second one has finished too.
  await page.waitForFunction(
    () => {
      const imports = [...document.querySelectorAll(".job")].filter((job) => job.textContent?.includes("Importar imágenes"));
      return imports.length >= 2 && imports.every((job) => job.querySelector(".badge.completed"));
    },
    undefined,
    { timeout: 30000 },
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cerrar", exact: true })
    .click();
  await page.getByRole("button", { name: "Galería", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".gallery-card img").length === 5,
  );
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, rowImage);
  await page.locator(".gallery-card .image-add").first().click();
  await page.waitForFunction(
    async () => {
      const rows = await window.imago.call("search", {
        query: "IMG001",
        limit: 1,
      });
      return rows.rows[0]?.images.some(
        (image) => image.fileName === "row-add.jpg",
      );
    },
    null,
    { timeout: 30000 },
  );
  await page
    .locator(".sidebar-bottom")
    .getByRole("button", { name: "Ajustes", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Proveedores de IA y modelos" })
    .waitFor();
  await page.screenshot({ path: "test-results/06-providers.png" });
  await page
    .getByRole("button", { name: "Equivalencias de campos", exact: true })
    .first()
    .click();
  await page
    .getByRole("heading", { name: "Equivalencias de campos", exact: true })
    .waitFor();
  // On slow Windows runners a settings refresh can land between filling the
  // form and adding the group; fill it again until the group is saved.
  const equivalence = page
    .locator(".equivalence-item")
    .filter({ hasText: "Campos de texto" })
    .first();
  for (let attempt = 1; ; attempt++) {
    await page.getByPlaceholder("Lugar, Autor, Fecha…").fill("Campos de texto");
    await page
      .locator(".equivalence-form select")
      .selectOption([{ label: "ID" }, { label: "Descripción" }]);
    const add = page.getByRole("button", { name: "Añadir grupo", exact: true });
    if (await add.isEnabled()) await add.click();
    try {
      await equivalence.waitFor({ timeout: 10000 });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
  await page.screenshot({ path: "test-results/09-equivalences.png" });
  const queueTrigger = page.locator("[data-queue-trigger]");
  assert.equal(await queueTrigger.count(), 1);
  await queueTrigger.click();
  await page.locator(".queue-popover").waitFor();
  await page
    .locator(".queue-tabs > button")
    .filter({ hasText: "Imágenes" })
    .click();
  await page
    .locator(".queue-tabs > button")
    .filter({ hasText: "Imágenes" })
    .waitFor();
  assert.match(
    await page
      .locator(".queue-tabs > button")
      .filter({ hasText: "Imágenes" })
      .getAttribute("class"),
    /active/,
  );
  await page
    .locator(".queue-tabs > button")
    .filter({ hasText: "Todas" })
    .click();
  await page
    .locator(".queue-popover")
    .getByLabel("Mostrar completadas")
    .check();
  assert.equal(
    await page
      .locator(".queue-tabs > button")
      .first()
      .locator("span")
      .innerText(),
    "3",
  );
  await page.screenshot({ path: "test-results/07-queues.png" });
  await page
    .locator(".queue-popover")
    .getByRole("button", { name: "Cerrar", exact: true })
    .click();
  const appIconFile = path.join(
    root,
    "profile",
    "last-app-icon-camera-lens-tile-v5.png",
  );
  let lightIcon = null;
  if (process.platform === "darwin") {
    lightIcon = await waitForDockIcon(page, appIconFile);
    assert.ok(lightIcon, "The macOS app icon is written for the light theme");
    assert.equal((await sharp(lightIcon).metadata()).width, 512);
    await assertSquareDockIcon(lightIcon);
  }
  await page.getByRole("button", { name: "Interfaz", exact: true }).click();
  await page.getByRole("combobox").first().selectOption("dark");
  await page.waitForFunction(() =>
    document.documentElement.classList.contains("dark"),
  );
  if (process.platform === "darwin") {
    const darkIcon = await waitForDockIcon(page, appIconFile, lightIcon);
    assert.ok(darkIcon, "The macOS app icon is written for the dark theme");
    assert.equal((await sharp(darkIcon).metadata()).width, 512);
    assert.notDeepEqual(darkIcon, lightIcon);
    await assertSquareDockIcon(darkIcon);
  }
  await page.screenshot({ path: "test-results/05-settings-dark.png" });
  await page.evaluate(() =>
    window.imago.call("updateSettings", { language: "en" }),
  );
  await page.reload();
  await page
    .getByRole("heading", { name: "Your visual research space", exact: true })
    .waitFor();
  await page.screenshot({ path: "test-results/08-home-en.png" });
  await page.evaluate(() =>
    window.imago.call("updateSettings", { language: "es" }),
  );
  await page.reload();
  await page
    .getByRole("heading", {
      name: "Tu espacio de investigación visual",
      exact: true,
    })
    .waitFor();
  await app.close();
  app = undefined;
  app = await electron.launch(launchOptions);
  const reopened = await app.firstWindow();
  await reopened
    .getByRole("heading", {
      name: "Tu espacio de investigación visual",
      exact: true,
    })
    .waitFor();
  await reopened.waitForFunction(() =>
    document.documentElement.classList.contains("dark"),
  );
  assert.ok(
    await reopened
      .locator(".home-recent")
      .innerText()
      .then((t) => t.includes("Archivo")),
  );
  const stored = await reopened.evaluate(() =>
    window.imago.call("search", { query: "camino" }),
  );
  assert.equal(stored.total, 1);
  assert.equal(stored.rows[0].images.length, 2);
  const savedEquivalences = await reopened.evaluate(
    async () => (await window.imago.call("status")).settings.fieldEquivalences,
  );
  assert.equal(savedEquivalences.length, 1);
  assert.ok(savedEquivalences[0].columnIds.length >= 2);
  const hierarchyIds = await reopened.evaluate(async () => {
    const detail = await window.imago.call("createDatabase", {
        name: "Jerarquía",
      }),
      title = detail.columns.find((column) => column.type === "title"),
      parent = await window.imago.call("createRow", {
        databaseId: detail.database.id,
      }),
      child = await window.imago.call("createRow", {
        databaseId: detail.database.id,
      });
    await window.imago.call("setCell", {
      rowId: parent.id,
      columnId: title.id,
      value: "Padre",
    });
    await window.imago.call("setCell", {
      rowId: child.id,
      columnId: title.id,
      value: "Hijo",
    });
    const relation = await window.imago.call("addColumn", {
      databaseId: detail.database.id,
      name: "Padre",
      type: "relation",
      config: {
        relationTargetKind: "db_row",
        relationTargetDatabaseId: detail.database.id,
        relationCardinality: "one",
      },
    });
    await window.imago.call("setCell", {
      rowId: child.id,
      columnId: relation.id,
      value: JSON.stringify([parent.id]),
    });
    return { parent: parent.id, child: child.id };
  });
  assert.ok(hierarchyIds.parent);
  await reopened.reload();
  await reopened
    .getByRole("heading", {
      name: "Tu espacio de investigación visual",
      exact: true,
    })
    .waitFor();
  await reopened
    .locator(".sidebar nav button")
    .filter({ hasText: "Bases de datos" })
    .click();
  await reopened.locator(".collection-home").waitFor();
  await reopened
    .locator(".database-cards button")
    .filter({ hasText: "Jerarquía" })
    .click();
  await reopened
    .getByRole("heading", { name: "Jerarquía", exact: true })
    .waitFor();
  await reopened.getByRole("button", { name: "Árbol", exact: true }).click();
  await reopened.locator(".hierarchy-row").first().waitFor();
  assert.deepEqual(await reopened.locator(".hierarchy-row").allInnerTexts(), [
    "Padre",
    "Hijo",
  ]);
  await reopened.screenshot({ path: "test-results/09-tree.png" });
  const rowsBeforeBulk = (
    await reopened.evaluate(() => window.imago.call("status"))
  ).rows;
  await reopened
    .getByRole("button", { name: "Añadir registros", exact: true })
    .click();
  const bulkDialog = reopened.getByRole("dialog");
  await bulkDialog.getByLabel("Número de registros", { exact: true }).fill("3");
  await bulkDialog.getByRole("button", { name: /^Crear/ }).click();
  await reopened.waitForFunction(
    async (expected) => (await window.imago.call("status")).rows === expected,
    rowsBeforeBulk + 3,
    { timeout: 30000 },
  );
  assert.equal(
    (await reopened.evaluate(() => window.imago.call("status"))).rows,
    rowsBeforeBulk + 3,
  );
  assert.deepEqual(errors, []);
  console.log(
    "E2E passed: native desktop, CSV mapping, target attachment, formula editor, HEIC import, image association, gallery/table editing, search, record, export, field equivalences, theme, restart persistence, hierarchy tree, bulk rows, per-row image import.",
  );
} catch (error) {
  if (app) {
    try {
      const page = await app.firstWindow();
      await page.screenshot({ path: "test-results/e2e-failure.png" });
      console.error((await page.locator("body").innerText()).slice(-7000));
    } catch {}
  }
  console.error(errors);
  throw error;
} finally {
  if (app) await app.close();
  if (feed.listening) await new Promise((resolve) => feed.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
}
