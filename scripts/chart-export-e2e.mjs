// «Exportar gráfico» in an isolated native profile, with synthetic data: the
// chart editor, the notice before the first figure corrected by hand, every
// file format opened again, what is copied and what is remembered.
import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import sharp from "sharp";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-chart-export-e2e-"));
const env = { ...process.env, IMAGO_DISABLE_UPDATES: "1", IMAGO_USER_DATA: path.join(root, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IMAGO_DEV_URL;
let app, page;
const errors = [],
  checks = [];
const call = (command, input) => page.evaluate(({ command, input }) => window.imago.call(command, input), { command, input });
const shot = (name) => page.screenshot({ path: `test-results/chart-export-${name}.png` });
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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1360, 920));

  // 100 records: 40 «Calles», 30 «Puentes», 20 «Fiestas & ferias», 10 without a
  // theme; volume 1 holds every street. And a place of 75 different ones.
  const themes = [...Array(40).fill("Calles"), ...Array(30).fill("Puentes"), ...Array(20).fill("Fiestas & ferias"), ...Array(10).fill("")];
  const csv = path.join(root, "Laminas.csv");
  await fs.writeFile(
    csv,
    ["Título,Tema,Volumen,Soporte,Lugar", ...themes.map((theme, i) => `Lámina ${i + 1},${theme},Volumen ${theme === "Calles" ? 1 : 2 + (i % 2)},${i % 4 ? "Papel" : "Placa"},Lugar ${(i % 75) + 1}`)].join("\n"),
  );
  const out = path.join(root, "out");
  await fs.mkdir(out);
  await app.evaluate(
    ({ dialog, clipboard }, { csv, out }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [csv] });
      dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: `${out}/${options.defaultPath.split(/[\\/]/).pop()}` });
      // What would be copied, without touching the clipboard of whoever runs this.
      clipboard.writeImage = (image) => {
        globalThis.__copied = { size: image.getSize(), scales: image.getScaleFactors() };
      };
      return true;
    },
    { csv, out },
  );
  const plan = await call("csvPreview");
  const db = await call("csvImport", { token: plan.token, name: "Láminas", types: ["title", "select", "select", "select", "select"], headers: plan.headers });
  const databaseId = db.database.id,
    column = (name) => db.columns.find((c) => c.name === name).id;
  const spec = { kind: "frequency", columnId: column("Tema"), groupColumnId: column("Volumen"), limit: 10 };
  await call("statisticSave", { databaseId, name: "Temas de las láminas", spec });
  await call("statisticSave", { databaseId, name: "Tema por soporte", spec: { kind: "crosstab", rowColumnId: column("Tema"), colColumnId: column("Soporte"), limit: 12 } });
  await call("statisticSave", { databaseId, name: "Lugares", spec: { kind: "frequency", columnId: column("Lugar"), limit: 20 } });
  const compute = () => call("statisticCompute", { search: { databaseIds: [databaseId] }, spec });
  const before = JSON.stringify(await compute());
  await page.reload();
  await page.locator(".sidebar-databases>button").filter({ hasText: "Láminas" }).click();
  await page.locator(".view-tabs > button").filter({ hasText: /^\s*Estadísticas\s*$/ }).click();

  const editor = page.getByTestId("chart-export"),
    preview = editor.getByTestId("chart-preview"),
    saveButton = page.getByTestId("chart-save"),
    confirm = page.getByTestId("chart-edit-confirm");
  const drawn = async () => decodeURIComponent((await preview.getAttribute("src")).replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
  const tab = (name) => editor.getByRole("tab", { name, exact: true }).click();
  const type = (name) => editor.locator(".chart-types button").filter({ hasText: new RegExp(`^${name.replace(/ /g, "\\s")}$`) }).click();
  const types = async () => (await editor.locator(".chart-types button").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
  const figure = (name) => editor.getByRole("textbox", { name, exact: true });
  const plain = (text) => text.replace(/\s/g, "");
  const ready = () => page.waitForFunction(() => document.querySelector('[data-testid="chart-save"]')?.disabled === false);
  const open = async (name) => {
    await page.locator(".stats-list li button").filter({ hasText: name }).click();
    await page.locator(".stats-list li button.active, .stats-list li.active").filter({ hasText: name }).waitFor();
    await page.getByTestId("stats-export").click();
    await preview.waitFor();
    await ready();
  };
  const closed = () => editor.waitFor({ state: "detached" });
  /** Saves as a format and gives the file, whose name says what it is. */
  const exported = async (format, extension, title = "Temas de las láminas") => {
    const file = path.join(out, `${title}.${extension}`);
    await fs.rm(file, { force: true });
    await editor.getByTestId("chart-format").selectOption(format);
    await saveButton.click();
    const deadline = Date.now() + 30000;
    for (;;) {
      const size = await fs.stat(file).then((s) => s.size, () => 0);
      if (size && (await saveButton.isEnabled())) break;
      const failed = await editor.locator(".chart-error").allInnerTexts();
      assert.deepEqual(failed, [], `${format}: ${failed}`);
      if (Date.now() > deadline) throw new Error(`Chart export: ${format} timed out`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return fs.readFile(file);
  };
  /** Every XML part of a package, read by a real parser. */
  const sound = async (zip) => {
    const parts = zip.getEntries().filter((e) => /\.(xml|rels|svg)$/.test(e.entryName)).map((e) => [e.entryName, zip.readAsText(e, "utf8")]);
    const broken = await page.evaluate(
      (parts) => parts.filter(([, xml]) => new DOMParser().parseFromString(xml, "application/xml").querySelector("parsererror")).map(([name]) => name),
      parts,
    );
    assert.deepEqual(broken, []);
  };

  // As on screen: by record and by group, and only the types that make sense.
  await open("Temas de las láminas");
  assert.deepEqual(await types(), ["Barras", "Columnas", "Puntos", "Circular", "Anillo", "Mapa de árbol"]);
  assert.match(plain(await drawn()), /%deregistros[^]*Mediaporgrupo[^]*40%[^]*33,3%/);
  await editor.getByRole("button", { name: "Media por grupo", exact: true }).click();
  assert.doesNotMatch(await drawn(), /Media por grupo/);
  await editor.getByRole("button", { name: "Media por grupo", exact: true }).click();
  await editor.getByLabel("Elementos que aparecen").fill("2");
  assert.doesNotMatch(await drawn(), /Fiestas/);
  await editor.getByLabel("Elementos que aparecen").fill("3");
  await editor.getByRole("textbox", { name: "Nombre de «Puentes» en el gráfico" }).fill("Puentes y viaductos");
  assert.match(plain(await drawn()), /Puentesyviaductos/);
  await shot("content");
  checks.push("Both units, the number of items and their names are chosen with the drawing in view");

  // The first correction asks; saying no changes nothing.
  await tab("Datos");
  const count = figure("Calles · Registros"),
    share = figure("Calles · % de registros");
  assert.equal(await count.inputValue(), "40");
  await count.fill("50");
  await count.press("Enter");
  await confirm.waitFor();
  await shot("notice");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  assert.equal(await count.inputValue(), "40");
  assert.equal(await editor.getByText("Datos ajustados", { exact: true }).count(), 0);
  // 60 more streets: 100 of 160 records.
  await count.fill("100");
  await count.press("Enter");
  await confirm.click();
  assert.equal(await count.inputValue(), "100");
  assert.equal(plain(await share.inputValue()), "62,5%");
  assert.equal(plain(await figure("Puentes · % de registros").inputValue()), "18,75%", "the rest follow the new total");
  assert.equal(plain(await figure("Calles · Media por grupo").inputValue()), "33,33%");
  assert.match(plain(await drawn()), /Datosajustadosmanualmente\./);
  // From then on without asking; what is not a figure is marked and not used.
  const mean = figure("Calles · Media por grupo");
  await mean.fill("41,5 %");
  await mean.press("Enter");
  assert.equal(await confirm.count(), 0);
  assert.equal(plain(await mean.inputValue()), "41,5%");
  for (const wrong of ["muchos", "-3", "140 %"]) {
    await mean.fill(wrong);
    await mean.press("Enter");
    assert.equal(await mean.getAttribute("aria-invalid"), "true", wrong);
  }
  // Escape leaves the figure, not the window.
  await mean.press("Escape");
  await mean.focus();
  await mean.fill("12");
  await mean.press("Escape");
  assert.equal(plain(await mean.inputValue()), "41,5%");
  assert.equal(await editor.count(), 1);
  await editor.getByRole("button", { name: "Restaurar: Calles · Media por grupo", exact: true }).click();
  assert.equal(plain(await mean.inputValue()), "33,33%");
  await shot("data");
  checks.push("The first figure corrected by hand asks for confirmation; the rest are marked, can be restored and refuse what is not a figure");

  // Every format, with the corrected figure.
  const word = new AdmZip(await exported("docx", "docx"));
  await sound(word);
  const chart = word.readAsText("word/charts/chart1.xml", "utf8");
  assert.match(chart, /<c:v>0\.625<\/c:v>/);
  assert.match(chart, /Fiestas &amp; ferias/);
  const book = new AdmZip(word.readFile("word/embeddings/Microsoft_Excel_Worksheet.xlsx"));
  await sound(book);
  assert.match(book.readAsText("xl/worksheets/sheet1.xml", "utf8"), /<c r="B2" s="1"><v>0\.625<\/v>/);
  await editor.getByLabel("En Word").selectOption("image");
  const picture = new AdmZip(await exported("docx", "docx"));
  await sound(picture);
  assert.ok(picture.getEntry("word/media/chart.svg") && !picture.getEntry("word/charts/chart1.xml"));
  await editor.getByLabel("En Word").selectOption("native");
  assert.match((await exported("svg", "svg")).toString("utf8"), /^<\?xml[^]*<svg /);
  // 16 cm at 300 dpi.
  for (const [format, extension] of [["png", "png"], ["jpeg", "jpg"], ["tiff", "tif"]]) {
    const image = await exported(format, extension),
      meta = await sharp(image).metadata();
    assert.deepEqual([meta.format, meta.width, Math.round(meta.density)], [format, 1890, 300]);
    const { channels } = await sharp(image).stats();
    assert.ok(channels[0].stdev > 10, `${format} has the drawing, not a blank page`);
  }
  await editor.getByLabel("Resolución").selectOption("600");
  assert.equal((await sharp(await exported("png", "png")).metadata()).width, 3780);
  const pdf = (await exported("pdf", "pdf")).toString("latin1");
  assert.match(pdf, /^%PDF-/);
  assert.equal(pdf.match(/\/Type\s*\/Page\b/g).length, 1, "one page");
  const [, width] = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)/.exec(pdf);
  assert.ok(Math.abs(Number(width) - (16 / 2.54) * 72) < 2, `the page measures the chart (${width} pt)`);
  const excel = new AdmZip(await exported("xlsx", "xlsx"));
  await sound(excel);
  assert.match(excel.readAsText("xl/worksheets/sheet1.xml", "utf8"), /Calles<\/t><\/is><\/c><c r="B2" s="1"><v>0\.625<\/v>/);
  assert.match((await exported("csv", "csv")).toString("utf8"), /^\ufeffTema,% de registros,Media por grupo\r?\nCalles,0\.625,/);
  await editor.getByRole("button", { name: "Copiar imagen", exact: true }).click();
  await editor.getByRole("button", { name: "Copiada", exact: true }).waitFor();
  const copied = await app.evaluate(() => globalThis.__copied);
  // In points, as it should measure on paper.
  assert.ok(Math.abs(copied.size.width - (16 / 2.54) * 72) < 2, JSON.stringify(copied));
  checks.push("Word (chart and image), SVG, PNG, JPG, TIFF, PDF, Excel and CSV open again with the corrected figure; the image is copied at its size");

  // Parts of a whole are completed on their own.
  await tab("Contenido");
  await editor.getByLabel("Elementos que aparecen").fill("1");
  await type("Circular");
  assert.match(plain(await drawn()), /Otros[^]*Sinvalor/);
  await shot("pie");
  await type("Barras");

  // Colours: one bar stands out, also in Word; and back to the palette.
  await editor.getByRole("button", { name: "Media por grupo", exact: true }).click();
  await tab("Aspecto");
  await editor.getByLabel("% de registros", { exact: true }).fill("#006644");
  await editor.getByText("Destacar elementos con otro color", { exact: true }).click();
  await editor.getByLabel("Calles", { exact: true }).fill("#aa0011");
  assert.match(await drawn(), /#aa0011/);
  assert.match(await drawn(), /#006644/);
  await shot("colours");
  const coloured = new AdmZip(await exported("docx", "docx"));
  await sound(coloured);
  assert.match(coloured.readAsText("word/charts/chart1.xml", "utf8"), /<c:dPt><c:idx val="0"\/>[^]*?AA0011/);
  await editor.getByRole("button", { name: "Apta para daltonismo", exact: true }).click();
  assert.doesNotMatch(await drawn(), /#aa0011|#006644/);
  await editor.getByLabel("% de registros", { exact: true }).fill("#006644");
  await editor.getByRole("button", { name: "Volver a los colores de la paleta", exact: true }).click();
  assert.match(await drawn(), /#0072b2/);
  await editor.getByRole("button", { name: "Color", exact: true }).click();
  checks.push("Each colour can be chosen, one bar can stand out, also in Word, and the palette comes back");

  // Corrected again and not exported: leaving asks. Nothing reached the database.
  await tab("Datos");
  await count.fill("60");
  await count.press("Enter");
  await tab("Textos");
  await editor.getByTestId("chart-title").fill("Título propio");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Seguir editando", exact: true }).click();
  assert.equal(await editor.count(), 1);
  await page.keyboard.press("Escape");
  await page.locator("dialog, [role=dialog]").filter({ has: page.getByRole("button", { name: "Seguir editando" }) }).last().locator("button.danger").click();
  await closed();
  assert.equal(JSON.stringify(await compute()), before);
  await page.getByTestId("stats-export").click();
  await preview.waitFor();
  await ready();
  await tab("Textos");
  assert.equal(await editor.getByTestId("chart-title").inputValue(), "Título propio");
  await tab("Datos");
  assert.equal(await count.inputValue(), "40");
  // The notice is for each export.
  await count.fill("41");
  await count.press("Enter");
  await confirm.waitFor();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  // Closed right after a change: it is kept.
  await tab("Textos");
  await editor.getByTestId("chart-title").fill("Otro título");
  await page.keyboard.press("Escape");
  await closed();
  await page.getByTestId("stats-export").click();
  await tab("Textos");
  assert.equal(await editor.getByTestId("chart-title").inputValue(), "Otro título");
  await page.keyboard.press("Escape");
  await closed();
  checks.push("Corrections are never kept nor reach the database; the rest of the choices are remembered for the statistic");

  // A heat map goes to Word as an image; stacked, as a chart. Both sides swap.
  await open("Tema por soporte");
  assert.ok((await types()).includes("Barras al 100 %"));
  await editor.getByTestId("chart-format").selectOption("docx");
  await editor.getByText("Word no dibuja este tipo de gráfico", { exact: false }).waitFor();
  const heat = new AdmZip(await exported("docx", "docx", "Tema por soporte"));
  await sound(heat);
  assert.ok(heat.getEntry("word/media/chart.svg"));
  await tab("Aspecto");
  await editor.getByLabel("Valores más altos", { exact: true }).fill("#aa0011");
  assert.match(await drawn(), /#aa0011/);
  await shot("heatmap-colour");
  await tab("Contenido");
  await type("Barras al 100 %");
  await editor.getByRole("button", { name: "Intercambiar filas y columnas", exact: true }).click();
  const full = new AdmZip(await exported("docx", "docx", "Tema por soporte"));
  await sound(full);
  const parts = full.readAsText("word/charts/chart1.xml", "utf8");
  assert.match(parts, /<c:grouping val="percentStacked"\/>/);
  assert.match(parts, /<c:cat>[^]*?<c:v>Papel<\/c:v>/);
  await page.keyboard.press("Escape");
  await closed();
  checks.push("A crosstab swaps its sides and goes to Word as a chart, or as an image when Word cannot draw it");

  // More items than the screen counts.
  await open("Lugares");
  await editor.getByText("20 de 75", { exact: true }).waitFor();
  await editor.getByLabel("Elementos que aparecen").fill("75");
  await editor.getByText("75 de 75", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await closed();
  checks.push("The chart can show every value, also those the screen leaves out");

  assert.deepEqual(errors, []);
  await fs.writeFile("test-results/chart-export-e2e.json", JSON.stringify({ status: "passed", checks, errors }, null, 2));
  console.log("Chart export E2E passed:", checks.join("; "));
} catch (error) {
  if (page) await page.screenshot({ path: "test-results/chart-export-failure.png" }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
