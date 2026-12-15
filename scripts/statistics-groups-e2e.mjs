// Statistics by record and by group in an isolated native profile, with
// synthetic data: the detected property, both units in one chart, the unit
// switch in tables and trends, saving and reopening, and a deleted property.
import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-statistics-groups-e2e-"));
const env = { ...process.env, IMAGO_DISABLE_UPDATES: "1", IMAGO_USER_DATA: path.join(root, "profile") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IMAGO_DEV_URL;
let app, page;
const errors = [],
  checks = [];
const call = (command, input) =>
  page.evaluate(({ command, input }) => window.imago.call(command, input), { command, input });
const shot = async (name) => {
  // The result, without the messages that pass over it.
  await page.waitForFunction(() => !/Estadística guardada(?!s)/.test(document.body.innerText));
  if (!name.startsWith("trend")) await page.locator(".stats-editor").evaluate((e) => e.scrollIntoView({ block: "start" }));
  if (name.includes("narrow")) await page.locator(".stats-result .bar-list").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(250);
  await page.screenshot({ path: `test-results/statistics-groups-${name}.png` });
};
const theme = async (dark) => {
  if ((await page.evaluate(() => document.documentElement.classList.contains("dark"))) !== dark)
    await page.getByRole("button", { name: /modo (oscuro|claro)|tema/i }).first().click();
  await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, dark);
  await page.waitForTimeout(500);
};
const resize = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
  await page.waitForTimeout(400);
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
  await resize(1360, 980);

  // Six volumes of very different size; one theme fills the largest.
  const themes = ["Calles", "Retratos", "Puentes", "Talleres", "Jardines"],
    sizes = [120, 30, 16, 10, 6, 4];
  const rows = sizes.flatMap((size, v) =>
    Array.from({ length: size }, (_, i) => [
      `Lámina ${v + 1}-${i + 1}`,
      v === 0 ? (i % 10 < 8 ? "Calles" : "Retratos") : themes[1 + ((i * (v + 1)) % 4)],
      String(1921 + ((i * 7 + v * 3) % 30)),
      i % 3 ? "Papel" : "Placa",
      String(10 + ((i * 3 + v) % 20)),
    ]),
  );
  rows.push(["Lámina suelta 1", "Calles", "1930", "Papel", "12"], ["Lámina suelta 2", "Puentes", "1931", "Placa", "14"]);
  const csv = path.join(root, "Laminas.csv");
  await fs.writeFile(csv, ["Título,Tema,Año,Soporte,Alto", ...rows.map((r) => r.join(","))].join("\n"));
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    return true;
  }, csv);
  const plan = await call("csvPreview");
  const db = await call("csvImport", { token: plan.token, name: "Láminas", types: ["title", "select", "number", "select", "number"], headers: plan.headers });
  const databaseId = db.database.id;
  const volumes = await call("createDatabase", { name: "Volúmenes", kind: "sources" }),
    volumeTitle = volumes.columns.find((c) => c.type === "title").id;
  const volumeIds = [];
  for (let v = 0; v < sizes.length; v++) {
    const { id } = await call("createRow", { databaseId: volumes.database.id });
    await call("setCell", { rowId: id, columnId: volumeTitle, value: `Volumen ${v + 1}` });
    volumeIds.push(id);
  }
  const relation = await call("addColumn", { databaseId, name: "Procede de", type: "relation", config: { relationTargetDatabaseId: volumes.database.id } });
  const records = (await call("search", { databaseIds: [databaseId], limit: 200 })).rows;
  await call("setCells", {
    cells: records.flatMap((r) => {
      const v = /^Lámina (\d)-/.exec(r.title)?.[1];
      return v ? [{ rowId: r.id, columnId: relation.id, value: JSON.stringify([volumeIds[v - 1]]) }] : [];
    }),
  });
  await page.reload();
  const open = () => page.locator(".sidebar-databases>button").filter({ hasText: "Láminas" }).click();
  const tab = (name) => page.locator(".view-tabs > button").filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) });
  await open();
  await tab("Estadísticas").click();
  const view = page.locator(".stats-view"),
    tile = (name) => view.locator(".stat-tiles > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${name.replace(/[()]/g, "\\$&")}$`) }) }).locator("dd"),
    group = view.getByRole("button", { name: "Contar también por", exact: true });

  // The relation is detected, whatever its name, and both units show at once.
  await tile("Grupos (Procede de)").waitFor();
  assert.match(await group.innerText(), /Procede de · Detectada/);
  assert.equal(await tile("Registros analizados").innerText(), "188");
  assert.equal(await tile("Grupos (Procede de)").innerText(), "6");
  assert.equal(await tile("Registros sin grupo").innerText(), "2");
  const streets = view.locator(".bar-row").filter({ hasText: "Calles" });
  // 96 of volume 1's 120 and a loose one: 97 / 188 by record, (96/120) / 6 by group.
  assert.deepEqual((await streets.locator(".bar-value").allInnerTexts()).map((s) => s.replace(/\s/g, "")), ["51,6%", "13,3%"]);
  assert.match((await streets.locator(".bar-aside").innerText()).replace(/\s+/g, " "), /16,7 % ?1 de 6/);
  const widths = await streets.locator(".bar-fill").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().width));
  assert.ok(Math.abs(widths[0] / widths[1] - 97 / 188 / (0.8 / 6)) < 0.1, "both bars share one scale");
  await view.getByTestId("stats-group-explained").waitFor();
  await shot("frequency-light");
  await view.locator(".stats-table > summary").click();
  assert.deepEqual(await view.locator(".stats-table th").allInnerTexts(), ["Valor", "Registros", "Porcentaje", "Grupos (Procede de)", "% de grupos que lo incluyen", "Media por grupo"]);
  await view.locator(".stats-table > summary").click();
  checks.push("The property that gathers the records is detected and both units share one chart, with every measure in the table");

  // Saved with the statistic; a new one remembers the last choice.
  await view.getByRole("button", { name: "Guardar", exact: true }).click();
  await view.getByRole("button", { name: "Guardada", exact: true }).waitFor();
  const [stored] = await call("statisticsList", { databaseId });
  assert.equal(stored.spec.groupColumnId, relation.id);

  await theme(true);
  await shot("frequency-dark");
  await resize(900, 980);
  const overflow = await view.locator(".stats-result").evaluate((e) => e.scrollWidth - e.clientWidth);
  assert.ok(overflow <= 1, `the result fits a narrow window (${overflow}px over)`);
  const narrow = await view.locator(".bar-list").evaluate((list) => {
    const box = (selector) => list.querySelector(selector).getBoundingClientRect();
    return { list: list.clientWidth, track: box(".bar-track"), axis: box(".bar-axis > span") };
  });
  assert.ok(narrow.track.width > narrow.list * 0.4, `the bars keep their room (${narrow.track.width} of ${narrow.list}px)`);
  assert.ok(Math.abs(narrow.track.left - narrow.axis.left) < 2 && Math.abs(narrow.track.width - narrow.axis.width) < 2, "the axis matches the bars");
  await shot("frequency-narrow-dark");
  await theme(false);
  await shot("frequency-narrow-light");
  await resize(1360, 980);

  // Crosstab: the switch changes the table; there is no test by group.
  await view.getByRole("tab", { name: /Tabla cruzada/ }).click();
  await tile("V de Cramér por grupo").waitFor();
  await view.getByText("El valor p supone que los registros son independientes", { exact: false }).waitFor();
  const unit = view.getByTestId("stats-unit");
  await unit.getByRole("button", { name: "Por grupo", exact: true }).click();
  assert.equal(await tile("Significación").count(), 0);
  assert.equal(await view.getByRole("button", { name: "Residuos", exact: true }).isDisabled(), true);
  await view.getByRole("button", { name: "% por fila", exact: true }).click();
  assert.match(await view.locator(".heatmap td").first().getAttribute("data-tooltip"), /registros.*Por grupo: .* de 6 grupos/);
  await shot("crosstab-groups");
  await unit.getByRole("button", { name: "Registros", exact: true }).click();
  assert.equal(await tile("Significación").count(), 1);
  checks.push("A crosstab switches between records and groups, without p by group");

  // Evolution with a series: both figures under the cursor.
  await view.getByRole("tab", { name: "Evolución", exact: true }).click();
  await tile("Periodo").waitFor();
  await view.getByRole("button", { name: "Separar por", exact: true }).click();
  await view.getByRole("option", { name: "Tema", exact: true }).click();
  await view.getByRole("button", { name: "Décadas", exact: true }).click();
  await unit.getByRole("button", { name: "Por grupo", exact: true }).click();
  await view.getByText("Media por grupo: qué parte", { exact: false }).waitFor();
  await page.waitForTimeout(400);
  await view.locator(".stat-chart svg").hover({ position: { x: 330, y: 120 } });
  assert.match(await view.locator(".chart-tooltip").innerText(), /% de registros\s+Media por grupo\s+Grupos[^]*%\s\(\d+\)\s+[\d,]+\s%\s+\d+ de \d+/);
  await shot("trend-groups");
  checks.push("An evolution shows both units, with both figures under the cursor");

  await view.getByRole("tab", { name: "Numérica", exact: true }).click();
  await tile("Mediana de los grupos").waitFor();
  await shot("numeric");

  // «Solo registros» goes back to the chart as it was, and is remembered.
  await view.getByRole("tab", { name: "Frecuencias", exact: true }).click();
  await tile("Grupos (Procede de)").waitFor();
  await group.click();
  await view.getByRole("option", { name: "Solo registros", exact: true }).click();
  await view.locator(".bar-list:not(.paired) .bar-row").first().waitFor();
  assert.equal(await view.locator(".bar-list.paired").count(), 0);
  await shot("records-only");
  await view.getByRole("button", { name: "Nueva estadística", exact: true }).click();
  assert.match(await group.innerText(), /Solo registros/);
  // The saved one keeps its own.
  await view.locator(".stats-list li button").first().click();
  await tile("Grupos (Procede de)").waitFor();
  checks.push("The choice is saved with each statistic and remembered for new ones; saved ones do not change");

  // The property deleted: by record, with a notice.
  await call("deleteColumn", { id: relation.id });
  await page.reload();
  await open();
  await tab("Estadísticas").click();
  await view.getByTestId("stats-group-lost").waitFor();
  await view.locator(".bar-list:not(.paired) .bar-row").first().waitFor();
  await shot("property-deleted");
  checks.push("A saved statistic whose property was deleted counts records and says so");

  assert.deepEqual(errors, []);
  await fs.writeFile("test-results/statistics-groups-e2e.json", JSON.stringify({ status: "passed", checks, errors }, null, 2));
  console.log("Statistics by group E2E passed:", checks.join("; "));
} catch (error) {
  if (page) await page.screenshot({ path: "test-results/statistics-groups-failure.png" }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}
