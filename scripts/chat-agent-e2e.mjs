// The database chat as an agent, in the real app against a mock
// OpenAI-compatible server on 127.0.0.1: the databases and views balloons with
// their search, a system prompt made in its balloon, the thinking level the
// server's catalogue publishes, the plan and the reasoning (closed), the queue
// while an answer is being written, the note when the data changes, Concilium,
// and the panel beside a database showing only the essentials.
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import assert from "node:assert/strict";
import { launchNative } from "./native-test-support.mjs";

const completions = [];
let gate = null;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", async () => {
    // The catalogue publishes thinking levels for one of the two models.
    if (req.method === "GET") {
      res.writeHead(req.url.startsWith("/v1/models") ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "analista", effort: { supported_levels: ["low", "high"] } }, { id: "revisor" }] }));
      return;
    }
    const json = JSON.parse(body || "{}");
    completions.push(json);
    if (gate) await gate.promise;
    const last = json.messages?.at(-1)?.content ?? "";
    let answer,
      reasoning = "";
    if (last.includes("RESPUESTAS INDEPENDIENTES")) answer = "Consenso del consejo: las cifras coinciden.";
    else if (last.startsWith("Resultado del cálculo")) answer = `Hay ${/```json\n(\d+)\n```/.exec(last)?.[1]} registros.`;
    else {
      reasoning = "Pienso en contar las filas.";
      answer = "```plan\nContar los registros\n```\n```calc\nreturn databases[0].rows.length;\n```";
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (reasoning) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: reasoning } }] })}\n\n`);
    for (const piece of answer.match(/[\s\S]{1,16}/g)) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 5));
    }
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const root = path.resolve("test-results/chat-agent-e2e-" + Date.now()),
  profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
await fs.writeFile(path.join(profile, "isolation.json"), JSON.stringify({ format: "nodus.imago.native-qa/1", root: profile }));
const { app, page, call } = await launchNative(profile);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const waitFor = async (check, what, ms = 60000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw Error("Timed out waiting for " + what);
    await page.waitForTimeout(100);
  }
};
try {
  await page.evaluate(async (port) => {
    const api = window.imago;
    await api.call("updateSettings", {
      language: "es",
      apiProfiles: { lmstudio: { baseUrl: `http://127.0.0.1:${port}/v1`, models: ["analista", "revisor"] } },
    });
    const d = await api.call("createDatabase", { name: "Postales" });
    const title = d.columns.find((c) => c.type === "title");
    const place = await api.call("addColumn", { databaseId: d.database.id, name: "Lugar", type: "text" });
    const ids = await api.call("createRows", { databaseId: d.database.id, count: 30 });
    for (let i = 0; i < ids.length; i++) {
      await api.call("setCell", { rowId: ids[i], columnId: title.id, value: "P" + String(i + 1).padStart(3, "0") });
      await api.call("setCell", { rowId: ids[i], columnId: place.id, value: i < 12 ? "Sevilla" : "Granada" });
    }
    await api.call("savedViewSave", {
      databaseId: d.database.id,
      name: "Solo Sevilla",
      view: "table",
      criteria: { filters: [{ id: "f", columnId: place.id, op: "equals", value: "Sevilla" }], filterLogic: "and", filterGroups: [], sorts: [] },
    });
  }, server.address().port);
  await page.reload();
  await page.locator('[data-tour="nav-chat"]').click();
  const view = page.locator('[data-testid="chat-view"]');
  await view.waitFor();

  // Databases: a balloon with a search box.
  await view.locator('[data-testid="chat-context-toggle"]').click();
  const databases = page.locator('[data-testid="chat-context"]');
  await databases.getByRole("textbox", { name: "Buscar bases de datos" }).fill("zzz");
  await databases.getByText("Ninguna base de datos coincide.").waitFor();
  await databases.getByRole("textbox", { name: "Buscar bases de datos" }).fill("post");
  assert.equal(await databases.getByRole("checkbox").count(), 1);
  await page.keyboard.press("Escape");
  await databases.waitFor({ state: "detached" });

  // Views: tick boxes and a search box; the chosen view replaces its database.
  await view.locator('[data-testid="chat-views-toggle"]').click();
  const views = page.locator('[data-testid="chat-views"]');
  await views.getByRole("textbox", { name: "Buscar vistas" }).waitFor();
  await views.getByRole("checkbox", { name: /Solo Sevilla/ }).check();
  await page.keyboard.press("Escape");
  assert.equal((await view.locator('[data-testid="chat-views-toggle"]').innerText()).replace(/\s+/g, " ").trim(), "Vistas 1");

  // Thinking: the levels the catalogue publishes, starting at the one nearest medium.
  const effort = view.locator('[data-testid="chat-effort"]');
  await waitFor(async () => (await effort.count()) === 1, "the thinking picker");
  assert.equal((await effort.innerText()).trim(), "Bajo");
  await effort.click();
  await page.getByRole("slider", { name: "Esfuerzo de thinking" }).press("ArrowRight");
  assert.equal((await effort.innerText()).trim(), "Alto");
  await page.keyboard.press("Escape");

  // A system prompt made in its balloon becomes the conversation's.
  await view.locator('[data-testid="chat-prompt-trigger"]').click();
  const prompts = page.locator('[data-testid="chat-prompt-panel"]');
  await prompts.getByRole("button", { name: "Nuevo prompt" }).click();
  const editor = page.getByRole("dialog", { name: "Nuevo prompt" });
  await editor.getByRole("textbox", { name: "Nombre del prompt" }).fill("Breve");
  await editor.getByRole("textbox", { name: "Instrucciones personalizadas" }).fill("Responde en una sola línea.");
  await editor.getByRole("button", { name: "Guardar" }).click();
  await prompts.getByRole("button", { name: "Activo: Breve" }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await waitFor(async () => (await prompts.count()) === 0, "the prompts balloon to close");
  assert.equal(await view.locator('[data-testid="chat-prompt-trigger"]').getAttribute("aria-label"), "System prompt: Breve");

  // A question asked while another is being answered waits in the queue.
  let release;
  gate = { promise: new Promise((resolve) => (release = resolve)) };
  const input = view.locator("textarea");
  await input.fill("¿Cuántos registros hay?");
  await input.press("Enter");
  await waitFor(() => completions.length >= 1, "the first request");
  await input.fill("¿Y ahora cuántos?");
  await input.press("Enter");
  const queue = view.locator('[data-testid="chat-queue"]');
  await queue.getByText("¿Y ahora cuántos?").waitFor();
  assert.match(await queue.innerText(), /En cola \(1\)[\s\S]*analista · Rápido · Alto · Breve · 1 vistas/);
  gate = null;
  release();
  await waitFor(async () => (await view.locator('[data-testid="chat-assistant-message"]').count()) === 2 && (await queue.count()) === 0, "the queued question to be answered");
  await view.locator('[data-testid="chat-send"]').waitFor();

  const first = completions[0];
  assert.equal(first.reasoning_effort, "high", "the level reaches the server as its catalogue says");
  assert.match(first.messages[0].content, /CUSTOM USER PREFERENCES[\s\S]*Responde en una sola línea/);
  assert.match(first.messages[1].content, /=== BASE DE DATOS: Postales › Solo Sevilla ===/);
  assert.match(first.messages[1].content, /PERFIL \(calculado sobre los 12 registros\)/);
  assert.match(await view.locator('[data-testid="chat-assistant-message"]').first().innerText(), /Hay 12 registros\./);

  // The plan shows; the reasoning is closed until opened.
  const plan = view.locator('[data-testid="chat-plan"]').first();
  assert.match(await plan.innerText(), /Plan[\s\S]*1 paso[\s\S]*Contar los registros/);
  const reasoning = view.locator('[data-testid="chat-reasoning"]').first();
  assert.equal(await reasoning.evaluate((d) => d.open), false);
  await reasoning.locator("summary").click();
  assert.match(await reasoning.innerText(), /Pienso en contar las filas\./);

  // Reading the whole database again is noted, for the model and in the conversation.
  await view.locator('[data-testid="chat-views-toggle"]').click();
  await page.locator('[data-testid="chat-views"]').getByRole("checkbox", { name: /Solo Sevilla/ }).uncheck();
  await page.keyboard.press("Escape");
  const before = completions.length;
  await input.fill("¿Y en toda la base?");
  await input.press("Enter");
  await view.locator('[data-testid="chat-scope-change"]').waitFor();
  await waitFor(async () => (await view.locator('[data-testid="chat-assistant-message"]').count()) === 3, "the third answer");
  assert.match(await view.locator('[data-testid="chat-scope-change"]').innerText(), /Datos cambiados: ahora se lee «Postales»/);
  assert.match(completions[before].messages[1].content, /AVISO: el usuario ha cambiado los datos[\s\S]*antes se leía «Postales › Solo Sevilla»/);
  await view.locator('[data-testid="chat-send"]').waitFor();

  // Concilium: both models answer, the chairman writes the consensus.
  await view.locator('[data-testid="chat-concilium-trigger"]').click();
  const council = page.locator('[data-testid="chat-concilium-panel"]');
  await council.getByRole("switch", { name: "Activar Concilium" }).click();
  await page.keyboard.press("Escape");
  await input.fill("¿Cuántos hay en total?");
  await input.press("Enter");
  const responses = view.locator('[data-testid="concilium-responses"]').last();
  await waitFor(async () => /Consenso del chairman/.test((await responses.innerText().catch(() => "")) ?? ""), "the council's consensus");
  // The turn is over once Send is back; the saved answer keeps the council.
  await view.locator('[data-testid="chat-send"]').waitFor();
  assert.equal(await responses.locator(".concilium-member").count(), 2);
  assert.match(await view.locator('[data-testid="chat-assistant-message"]').last().innerText(), /Consenso del consejo/);
  assert.ok(completions.some((c) => c.messages.at(-1).content.includes("RESPUESTAS INDEPENDIENTES")));
  assert.deepEqual(new Set(completions.slice(-5).map((c) => c.model)), new Set(["analista", "revisor"]));

  const saved = await call("chatGet", { id: (await call("chatList", {})).conversations[0].id });
  assert.equal(saved.systemPromptId !== null, true);
  assert.equal(saved.messages.at(-1).concilium.status, "complete");

  // Beside a database: only the essentials.
  await page.locator(".sidebar-databases > button", { hasText: "Postales" }).click();
  await page.locator('[data-tour="db-chat"]').click();
  const panel = page.locator('[data-testid="chat-panel"]');
  await panel.waitFor();
  for (const id of ["chat-context-toggle", "chat-prompt-trigger", "chat-concilium-trigger", "chat-enqueue"])
    assert.equal(await panel.locator(`[data-testid="${id}"]`).count(), 0, id);
  assert.equal(await panel.locator('[data-testid="chat-views-toggle"]').count(), 1);
  await panel.locator('[data-testid="chat-effort"]').waitFor();
  // It reads the view open in the database, and follows it when the tab changes.
  const viewsCount = panel.locator('[data-testid="chat-views-toggle"] .chat-context-count');
  assert.equal(await viewsCount.count(), 0);
  await page.locator(".view-tabs > button").filter({ hasText: /^\s*Solo Sevilla\s*$/ }).click();
  await viewsCount.waitFor();
  await panel.locator('[data-testid="chat-views-toggle"]').click();
  assert.equal(await page.locator('[data-testid="chat-views"]').getByRole("checkbox", { name: /Solo Sevilla/ }).isChecked(), true);
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, []);
  console.log("chat agent e2e ok");
} finally {
  await app.close().catch(() => {});
  server.close();
}
