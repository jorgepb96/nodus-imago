// Databases of different kinds linked both ways, in an isolated native
// profile: a Sources database created from the dialog, a property of codes
// turned into a two-way relation (match found by itself, a saved view kept
// working), a related property brought in, the book's photographs in its
// record, links made from either side, and statistics by relation.
import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import sharp from "sharp";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-relations-e2e-"));
const env = { ...process.env, IMAGO_DISABLE_UPDATES: "1", IMAGO_USER_DATA: path.join(root, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IMAGO_DEV_URL;
let app, page;
const errors = [],
  checks = [];
const call = (command, input) =>
  page.evaluate(({ command, input }) => window.imago.call(command, input), { command, input });
const poll = async (predicate, what = "condition") => {
  const deadline = Date.now() + 30000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Relations: ${what} timed out`);
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
};
const openDatabase = async (name) => {
  await page.locator(".sidebar-databases>button").filter({ hasText: name }).click();
  await page.getByRole("heading", { name, exact: true }).waitFor();
};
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

  // A Sources database from the dialog: its starting properties.
  await page.getByRole("button", { name: "Nueva base de datos", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre", { exact: true }).fill("Obras");
  await dialog.getByTestId("database-kinds").getByText("Fuentes", { exact: true }).click();
  // An icon found by searching, in a colour.
  const picker = dialog.getByTestId("database-icon-picker");
  assert.equal(await picker.locator(".database-icon-preview .database-icon").getAttribute("data-icon"), "BookOpen");
  await picker.getByRole("searchbox").fill("castillo");
  assert.deepEqual(await picker.locator(".database-icon-option").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), ["Castle"]);
  await picker.getByTestId("database-icon-Castle").click();
  await picker.getByTestId("database-icon-color-green").click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: "test-results/relations-new-database.png" });
  await dialog.getByRole("button", { name: "Crear", exact: true }).click();
  await page.getByRole("heading", { name: "Obras", exact: true }).waitFor();
  const books = (await call("listDatabases")).find((d) => d.name === "Obras");
  assert.equal(books.icon, "Castle:green");
  const sideIcon = page.locator(".sidebar-databases>button").filter({ hasText: "Obras" }).locator(".database-icon");
  assert.equal(await sideIcon.getAttribute("data-icon"), "Castle");
  assert.equal(await sideIcon.getAttribute("data-color"), "green");
  // Changed from the heading's icon, then back to the kind's icon.
  await page.getByTestId("database-title-icon").click();
  // It opens on the group of the current icon; another group is a tab away.
  assert.equal(await page.getByRole("dialog").getByRole("tab", { selected: true }).innerText(), "Lugares y viajes");
  await page.getByRole("dialog").getByRole("tab", { name: "Colecciones", exact: true }).click();
  await page.getByRole("dialog").getByTestId("database-icon-Library").click();
  await page.getByRole("dialog").getByRole("button", { name: "Guardar", exact: true }).click();
  await poll(async () => (await call("listDatabases")).find((d) => d.name === "Obras").icon === "Library:green", "icon changed");
  await page.getByTestId("database-title-icon").click();
  await page.getByRole("dialog").getByRole("button", { name: "Restablecer", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Guardar", exact: true }).click();
  await poll(async () => (await call("listDatabases")).find((d) => d.name === "Obras").icon === null, "icon reset");
  await poll(
    async () => (await page.locator(".sidebar-databases>button").filter({ hasText: "Obras" }).locator(".database-icon").getAttribute("data-icon")) === "BookOpen",
    "the sidebar shows the kind's icon again",
  );
  checks.push("A database icon chosen by search, coloured, changed from its heading and reset to its kind's icon");
  assert.equal(books.kind, "sources");
  const booksDetail = await call("detail", { id: books.id });
  assert.deepEqual(
    booksDetail.columns.map((c) => c.name),
    ["Título", "Tipo", "Autor", "Editorial", "Lugar de edición", "Año", "Identificador", "Cubierta"],
  );
  const col = (detail, name) => detail.columns.find((c) => c.name === name).id;
  const bookIds = [];
  for (const [title, publisher, code] of [["Guía ilustrada", "Editorial Norte", "B-001"], ["Álbum de viaje", "Editorial Sur", "B-002"], ["Cuaderno", "Editorial Sur", "B-003"]]) {
    const row = await call("createRow", { databaseId: books.id });
    await call("setCell", { rowId: row.id, columnId: col(booksDetail, "Título"), value: title });
    await call("setCell", { rowId: row.id, columnId: col(booksDetail, "Editorial"), value: publisher });
    await call("setCell", { rowId: row.id, columnId: col(booksDetail, "Identificador"), value: code });
    bookIds.push(row.id);
  }
  checks.push("A Sources database from the dialog, with its starting properties");

  // Photographs whose «Libro» holds book codes, and a saved view by one code.
  const csv = path.join(root, "Fotos.csv");
  await fs.writeFile(csv, 'Título,Libro\n"F1","B-001"\n"F2","b-002"\n"F3","B-002"\n"F4","B-009"\n"F5",""\n');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    return true;
  }, csv);
  const plan = await call("csvPreview");
  const photos = await call("csvImport", { token: plan.token, name: "Fotos", types: ["title", "select"], headers: plan.headers });
  const book = photos.columns.find((c) => c.name === "Libro");
  const second = book.options.find((o) => o.label.toUpperCase() === "B-002").id;
  await call("savedViewSave", {
    databaseId: photos.database.id,
    name: "Del segundo libro",
    view: "table",
    criteria: { filters: [{ columnId: book.id, op: "any", value: [second] }], filterLogic: "and", filterGroups: [], sorts: [] },
  });
  await page.reload();
  await openDatabase("Fotos");

  // «Libro» becomes a two-way relation to «Obras», matched by itself.
  await page.locator('th[data-column] .column-header-label', { hasText: "Libro" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Cambiar tipo" }).click();
  await page.getByTestId("convert-to-relation").click();
  const convert = page.getByTestId("convert-relation");
  await poll(async () => /3\s*de\s*4/.test(await convert.getByTestId("convert-preview").innerText()), "preview found the codes");
  assert.equal(await convert.getByTestId("convert-match").locator("option:checked").innerText(), "Identificador");
  await convert.getByTestId("convert-preview").locator("summary").click();
  assert.match(await convert.getByTestId("convert-preview").innerText(), /1 valor sin registro[\s\S]*B-009/);
  await page.screenshot({ path: "test-results/relations-convert.png" });
  await convert.getByTestId("convert-apply").click();
  await poll(async () => (await call("detail", { id: photos.database.id })).columns.find((c) => c.id === book.id).type === "relation", "converted");
  const photoRows = (await call("search", { databaseIds: [photos.database.id], limit: 10 })).rows;
  const photo = (title) => photoRows.find((r) => r.title === title);
  assert.deepEqual(JSON.parse(photo("F1").cells[book.id]), [bookIds[0]]);
  assert.deepEqual(JSON.parse(photo("F2").cells[book.id]), [bookIds[1]]);
  // The saved view keeps finding the second book's photographs.
  const view = (await call("savedViewsList", { databaseId: photos.database.id }))[0];
  const kept = await call("search", { databaseIds: [photos.database.id], ...view.criteria, limit: 10 });
  assert.deepEqual(kept.rows.map((r) => r.title).sort(), ["F2", "F3"]);
  const twin = (await call("detail", { id: books.id })).columns.find((c) => c.config.relationInverseColumnId === book.id);
  assert.equal(twin.name, "Fotos");
  checks.push("Book codes became a two-way relation (match found by itself, 3 of 4, missing code listed); the saved view still works");

  // A related property brought in.
  await page.locator('th[data-column] .column-header-label', { hasText: /^Libro$/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Traer una propiedad de la base relacionada" }).click();
  await page.getByTestId("lookup-property").selectOption({ label: "Editorial" });
  await page.getByTestId("lookup-apply").click();
  await poll(async () => (await call("detail", { id: photos.database.id })).columns.some((c) => c.name === "Editorial (Libro)"), "rollup added");
  const lookup = (await call("detail", { id: photos.database.id })).columns.find((c) => c.name === "Editorial (Libro)");
  const withLookup = (await call("search", { databaseIds: [photos.database.id], limit: 10 })).rows;
  assert.equal(withLookup.find((r) => r.title === "F3").cells[lookup.id], "Editorial Sur");
  const bySouth = await call("search", { databaseIds: [photos.database.id], filters: [{ columnId: lookup.id, op: "contains", value: "Sur" }], limit: 10 });
  assert.deepEqual(bySouth.rows.map((r) => r.title).sort(), ["F2", "F3"]);
  checks.push("A related property (publisher) brought in, filterable");

  // Links from the book's side show on the photograph; the book shows its photographs.
  await call("setCell", { rowId: bookIds[2], columnId: twin.id, value: JSON.stringify([photo("F5").id]) });
  assert.deepEqual(JSON.parse((await call("getRow", { id: photo("F5").id })).cells[book.id]), [bookIds[2]]);
  await openDatabase("Obras");
  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).nth(1).click();
  const linked = page.getByTestId("linked-records");
  await linked.getByTestId("linked-group").filter({ hasText: "Fotos" }).waitFor();
  assert.match(await linked.innerText(), /F2[\s\S]*F3|F3[\s\S]*F2/);
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/relations-book-record.png" });
  await page.locator(".record-panel>header").getByRole("button", { name: "Cerrar", exact: true }).click();
  checks.push("Linking from the book shows on the photograph; the book's record lists its photographs");

  // Statistics count photographs by book.
  const stats = await call("statisticCompute", { search: { databaseIds: [photos.database.id] }, spec: { kind: "frequency", columnId: book.id } });
  assert.deepEqual(
    stats.categories.map((c) => [c.label, c.count]),
    [["Álbum de viaje", 2], ["Cuaderno", 1], ["Guía ilustrada", 1]],
  );
  checks.push("Statistics by relation count photographs per book");

  // Each link records where the book prints the photograph, from the record panel.
  await openDatabase("Fotos");
  const f2Cell = page.locator("tbody tr").nth(1).getByTestId("relation-cell");
  assert.match(await f2Cell.innerText(), /Álbum de viaje/, "the table shows the linked book by title");
  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).nth(1).click();
  const libro = page.locator(".record-property").filter({ has: page.locator("label", { hasText: /^Libro$/ }) });
  const link = libro.getByTestId("relation-link").filter({ hasText: "Álbum de viaje" });
  await link.getByTestId("relation-link-edit").click();
  const form = link.getByTestId("link-details-form");
  await form.getByLabel("Página", { exact: true }).fill("12");
  await form.getByLabel("Figura o lámina", { exact: true }).fill("3");
  await form.getByLabel("Pie de foto", { exact: true }).fill("Vista desde el mirador");
  await form.getByTestId("link-details-save").click();
  await poll(async () => (await call("getRow", { id: photo("F2").id })).links[book.id]?.[0]?.page === "12", "link details saved");
  await poll(async () => /p\. 12 · fig\. 3/.test(await link.innerText()), "the link shows its page and figure");
  // A book found as you type, and a new one created from the search.
  await libro.getByRole("textbox", { name: "Libro", exact: true }).fill("Cuader");
  await libro.getByTestId("relation-choice").filter({ hasText: "Cuaderno" }).click();
  await poll(async () => (await call("getRow", { id: photo("F2").id })).links[book.id]?.length === 2, "second book linked");
  await libro.getByRole("textbox", { name: "Libro", exact: true }).fill("Atlas de España");
  await libro.getByTestId("relation-create").click();
  await poll(async () => (await call("getRow", { id: photo("F2").id })).links[book.id]?.some((l) => l.title === "Atlas de España"), "new book created and linked");
  assert.ok((await call("search", { databaseIds: [books.id], query: "Atlas", limit: 5 })).rows.some((r) => r.title === "Atlas de España"));
  assert.equal((await call("getRow", { id: photo("F2").id })).links[book.id].find((l) => l.title === "Álbum de viaje").page, "12", "details kept while linking more");
  await page.waitForTimeout(200);
  await page.screenshot({ path: "test-results/relations-link-details.png" });
  await page.locator(".record-panel>header").getByRole("button", { name: "Cerrar", exact: true }).click();
  // The page and figure, brought into the table as a property of the link.
  await page.locator('th[data-column] .column-header-label', { hasText: /^Libro$/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Traer una propiedad de la base relacionada" }).click();
  await page.getByTestId("lookup-property").selectOption({ label: "Página" });
  await page.getByTestId("lookup-apply").click();
  await poll(async () => (await call("detail", { id: photos.database.id })).columns.some((c) => c.name === "Página (Libro)"), "link rollup added");
  const pageColumn = (await call("detail", { id: photos.database.id })).columns.find((c) => c.name === "Página (Libro)");
  assert.equal((await call("getRow", { id: photo("F2").id })).cells[pageColumn.id], "12");
  // The book's record shows the page under the photograph, and edits it too.
  await openDatabase("Obras");
  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).nth(1).click();
  await poll(async () => /p\. 12/.test(await page.getByTestId("linked-records").innerText()), "the book shows the page");
  await page.locator(".record-panel>header").getByRole("button", { name: "Cerrar", exact: true }).click();
  checks.push("Page, figure and caption recorded on a link from the record panel, seen from the book, brought into the table; books found as you type and created from the search");

  // The viewer uses the book's ordered list, including photos beyond the preview's limit.
  const media = await call("addColumn", { databaseId: photos.database.id, name: "Imágenes", type: "attachment" });
  const filler = await call("createRows", { databaseId: photos.database.id, count: 201 });
  const tail = filler.at(-1);
  const photoTitle = col(photos, "Título");
  await call("setCells", { cells: filler.slice(0, -1).map((rowId, i) => ({ rowId, columnId: photoTitle, value: `Z${String(i + 1).padStart(3, "0")}` })) });
  await call("setCell", { rowId: tail, columnId: photoTitle, value: "Z201" });
  await call("setCell", { rowId: bookIds[1], columnId: twin.id, value: JSON.stringify([photo("F4").id, photo("F3").id, photo("F2").id, ...filler]) });
  const assets = Object.fromEntries([["F1.png", photo("F1").id], ["F2.png", photo("F2").id], ["F3.png", photo("F3").id], ["Z201.png", tail]]);
  for (const [i, name] of Object.keys(assets).entries()) {
    await sharp({ create: { width: 240, height: 160, channels: 3, background: { r: 60 + i * 36, g: 110, b: 145 } } })
      .png().toFile(path.join(root, name));
  }
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, Object.keys(assets).map((name) => path.join(root, name)));
  const imagePlan = await call("imagePreview", { databaseId: photos.database.id, columnId: media.id, source: "files" });
  await call("importImages", {
    token: imagePlan.token, storage: "copy", createUnmatched: false,
    assignments: imagePlan.matches.map((m) => ({ pathToken: m.pathToken, rowId: assets[m.fileName] })),
  });
  await poll(async () => !!(await call("getRow", { id: tail })).images.length, "linked photographs imported");
  const [bookPhotos] = await call("linkedRecords", { rowId: bookIds[1], includePhotos: true });
  assert.deepEqual(bookPhotos.photoIds, [photo("F2").id, photo("F3").id, tail]);
  assert.deepEqual(bookPhotos.rows.slice(0, 4).map((row) => row.title), ["F2", "F3", "F4", "Z001"]);
  assert.equal(bookPhotos.rows.some((row) => row.id === tail), false);

  await page.locator("tbody tr").getByRole("button", { name: "Abrir registro", exact: true }).nth(1).click();
  const record = page.getByTestId("record-panel");
  const openPhotos = linked.getByRole("button", { name: "Abrir fotos en el visor", exact: true });
  await openPhotos.click();
  const viewer = page.getByTestId("image-viewer");
  const strip = viewer.getByRole("navigation", { name: "Álbum de viaje", exact: true });
  const stripItems = strip.getByTestId("viewer-strip-item");
  const currentPhoto = () => strip.locator('[data-testid="viewer-strip-item"][aria-current="true"]').getAttribute("aria-label");
  await poll(async () => (await stripItems.count()) === 3, "the viewer shows all of the book's photos");
  assert.deepEqual(await stripItems.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))), ["F2", "F3", "Z201"]);
  assert.equal(await currentPhoto(), "F2");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), "1 / 3");
  await page.keyboard.press("ArrowRight");
  await poll(async () => (await currentPhoto()) === "F3", "the keyboard goes to the next linked photograph");
  await stripItems.getByText("Z201", { exact: true }).click();
  await poll(async () => (await currentPhoto()) === "Z201", "the strip opens a photograph beyond the book preview");
  await viewer.locator(".viewer-close").click();
  await viewer.waitFor({ state: "hidden" });
  await openPhotos.waitFor();
  assert.match(await record.locator("header").first().innerText(), /Álbum de viaje/);

  await linked.getByRole("button", { name: "Abrir registro F3", exact: true }).click();
  await poll(async () => /F3/.test(await record.locator("header").first().innerText()), "the linked tile opens its photo record");
  assert.equal(await viewer.count(), 0);
  const recordStrip = record.getByTestId("record-strip");
  assert.equal(await recordStrip.getByRole("button", { name: "F3", exact: true }).getAttribute("aria-current"), "true");
  await recordStrip.getByRole("button", { name: "F4", exact: true }).click();
  await poll(async () => /F4/.test(await record.locator("header").first().innerText()), "the record strip includes links with no image");
  await recordStrip.getByRole("button", { name: "Z201", exact: true }).click();
  await poll(async () => /Z201/.test(await record.locator("header").first().innerText()), "the record strip reaches links beyond the preview");
  await recordStrip.getByRole("button", { name: "Volver a la ficha de origen", exact: true }).click();
  await openPhotos.waitFor();
  await linked.getByRole("button", { name: "Abrir registro F3", exact: true }).click();
  await poll(async () => /F3/.test(await record.locator("header").first().innerText()), "return to the linked photo");
  await record.locator("header").first().hover();
  assert.equal(await record.locator(".record-image-tools").evaluate((node) => getComputedStyle(node).opacity), "1");
  await record.getByRole("button", { name: "Ampliar y anotar", exact: true }).click();
  await poll(async () => (await currentPhoto()) === "F3", "the viewer starts on the photo chosen in the book");
  assert.equal(await strip.getByTestId("viewer-strip-count").innerText(), "2 / 3");
  await page.keyboard.press("ArrowLeft");
  await poll(async () => (await currentPhoto()) === "F2", "the earlier linked photo is reachable");
  await viewer.getByRole("button", { name: "Volver a la ficha de origen", exact: true }).click();
  await viewer.waitFor({ state: "hidden" });
  await openPhotos.waitFor();
  await record.locator("header").first().getByRole("button", { name: "Cerrar", exact: true }).click();
  checks.push("Linked records browse the full book group, and the photo viewer browses its photos. Both return to the book.");

  // People and events databases from the dialog.
  await page.getByRole("button", { name: "Nueva base de datos", exact: true }).first().click();
  const peopleDialog = page.getByRole("dialog");
  await peopleDialog.getByLabel("Nombre", { exact: true }).fill("Fotógrafos");
  await peopleDialog.getByTestId("database-kinds").getByText("Personas", { exact: true }).click();
  await page.screenshot({ path: "test-results/relations-kinds.png" });
  await peopleDialog.getByRole("button", { name: "Crear", exact: true }).click();
  await page.getByRole("heading", { name: "Fotógrafos", exact: true }).waitFor();
  const peopleDb = (await call("listDatabases")).find((d) => d.name === "Fotógrafos");
  assert.equal(peopleDb.kind, "people");
  assert.deepEqual((await call("detail", { id: peopleDb.id })).columns.map((c) => c.name), ["Nombre", "Retrato", "Fechas", "Papel", "Wikidata", "Notas"]);
  checks.push("A people database from the dialog, with its starting properties");

  assert.deepEqual(errors, []);
  await fs.writeFile("test-results/relations-e2e.json", JSON.stringify({ status: "passed", checks, errors }, null, 2));
  console.log("Relations E2E passed:", checks.join("; "));
} catch (error) {
  if (page) await page.screenshot({ path: "test-results/relations-failure.png" }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
