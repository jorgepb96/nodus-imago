// Restore points: a copy of the database taken right before an operation the
// history cannot undo, and the way back to it. Each case runs through the
// service, as the window and MCP reach it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { Service } from "../electron/service";
import { RestorePoints } from "../electron/db/restorePoints";

async function withService(run: (ctx: { service: Service; root: string; db: string; place: string; theme: string; rows: string[] }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-points-")),
    service = new Service(path.join(root, "data"), "unused", () => {});
  try {
    const detail = service.repo.importCsv(
      "Fotos",
      ["ID", "Lugar", "Tema"],
      ["title", "text", "multi_select"],
      [
        ["F1", "Sevilla", "Fiesta"],
        ["F2", "Granada", "Campo, Fiesta"],
        ["F3", "Córdoba", "Campo"],
      ],
    );
    const column = (name: string) => detail.columns.find((c) => c.name === name)!.id;
    const rows = (service.repo.db.prepare("SELECT id FROM db_rows WHERE database_id=? ORDER BY position").pluck().all(detail.database.id) as string[]);
    await run({ service, root, db: detail.database.id, place: column("Lugar"), theme: column("Tema"), rows });
  } finally {
    await service.restorePoints.settle();
    await service.run("_close").catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  }
}
const titles = (service: Service, db: string) =>
  (service.repo.db.prepare("SELECT c.value_text FROM db_rows r JOIN db_columns k ON k.database_id=r.database_id AND k.type='title' JOIN db_cells c ON c.row_id=r.id AND c.column_id=k.id WHERE r.database_id=? ORDER BY r.position").pluck().all(db) as string[]);

test("a deleted property comes back with its values, and the return can itself be undone", async () =>
  withService(async ({ service, db, place, rows }) => {
    await service.run("setCell", { rowId: rows[0], columnId: place, value: "Sevilla centro" });
    await service.run("deleteColumn", { id: place });
    assert.equal(service.repo.detail(db).columns.some((c) => c.id === place), false);
    const [point] = await service.run("restorePointsList");
    assert.deepEqual([point.action, point.subject, point.database], ["deleteColumn", "Lugar", "Fotos"]);
    const { safety } = await service.run("restorePointRestore", { id: point.id });
    assert.equal(service.repo.getRow(rows[0]).cells[place], "Sevilla centro");
    assert.equal(service.repo.getRow(rows[1]).cells[place], "Granada");
    // The value's history came back too: Undo still reverts the earlier edit.
    await service.run("undo", {});
    assert.equal(service.repo.getRow(rows[0]).cells[place], "Sevilla");
    // Returning to the point saved before the return undoes it.
    assert.equal(safety.action, "restore");
    await service.run("restorePointRestore", { id: safety.id });
    assert.equal(service.repo.detail(db).columns.some((c) => c.id === place), false);
  }));

test("a deleted database comes back whole, and searching finds it again", async () =>
  withService(async ({ service, db }) => {
    await service.run("deleteDatabase", { id: db });
    assert.deepEqual(service.repo.list(), []);
    const [point] = await service.run("restorePointsList");
    assert.deepEqual([point.action, point.subject], ["deleteDatabase", "Fotos"]);
    await service.run("restorePointRestore", { id: point.id });
    assert.deepEqual(titles(service, db), ["F1", "F2", "F3"]);
    assert.deepEqual(service.repo.literal({ databaseIds: [db], query: "Granada" }).rows.map((r) => r.title), ["F2"]);
  }));

test("images imported into the wrong database are taken back with their records", async () =>
  withService(async ({ service, root, db }) => {
    const files: string[] = [];
    for (let i = 0; i < 3; i++) {
      const file = path.join(root, `wrong-${i}.png`);
      await sharp({ create: { width: 40 + i, height: 30, channels: 3, background: { r: 30 * i, g: 120, b: 90 } } }).png().toFile(file);
      files.push(file);
    }
    const preview = await service.run("imagePreview", { databaseId: db, paths: files });
    const job = await service.run("importImages", {
      token: preview.token,
      storage: "copy",
      createUnmatched: true,
      assignments: preview.matches.map((m: { pathToken: string }) => ({ pathToken: m.pathToken, rowId: null })),
    });
    for (let i = 0; i < 200 && service.repo.jobs().find((j) => j.id === job)?.state !== "completed"; i++)
      await new Promise((r) => setTimeout(r, 25));
    assert.equal(titles(service, db).length, 6, "three records were created for the images");
    const [point] = await service.run("restorePointsList");
    assert.deepEqual([point.action, point.count, point.database], ["importImages", 3, "Fotos"]);
    await service.run("restorePointRestore", { id: point.id });
    assert.deepEqual(titles(service, db), ["F1", "F2", "F3"]);
    assert.equal(service.repo.db.prepare("SELECT count(*) FROM image_assets").pluck().get(), 0);
    // The finished import stays in the task list: the queue is not rewound.
    assert.equal(service.repo.jobs().find((j) => j.id === job)?.state, "completed");
  }));

test("deleted records come back", async () =>
  withService(async ({ service, db, rows }) => {
    await service.run("deleteRows", { ids: [rows[0], rows[2]] });
    assert.deepEqual(titles(service, db), ["F2"]);
    const [point] = await service.run("restorePointsList");
    assert.deepEqual([point.action, point.count, point.database], ["deleteRows", 2, "Fotos"]);
    await service.run("restorePointRestore", { id: point.id });
    assert.deepEqual(titles(service, db), ["F1", "F2", "F3"]);
  }));

test("only risky operations take a point; what the history covers does not", async () =>
  withService(async ({ service, db, place, theme, rows }) => {
    const options = service.repo.column(theme).options;
    await service.run("setCell", { rowId: rows[0], columnId: place, value: "Otra" });
    await service.run("convertColumn", { id: place, type: "number", apply: false });
    await service.run("saveOptions", { columnId: theme, options: options.map((o) => ({ ...o, label: o.label + "!" })) });
    assert.deepEqual(await service.run("restorePointsList"), []);
    // Removing an option in use is refused unless asked: the refused attempt leaves no point.
    await assert.rejects(service.run("saveOptions", { columnId: theme, options: options.slice(1) }), /en uso/);
    assert.deepEqual(await service.run("restorePointsList"), []);
    await service.run("saveOptions", { columnId: theme, options: options.slice(1), dropFromCells: true });
    await service.run("convertColumn", { id: place, type: "number", apply: true });
    assert.deepEqual(
      (await service.run("restorePointsList")).map((p: { action: string }) => p.action),
      ["convertColumn", "saveOptions"],
    );
    assert.ok(db);
  }));

test("a return keeps this computer's preferences and does not wake automations", async () =>
  withService(async ({ service, place, rows }) => {
    service.repo.db
      .prepare("INSERT INTO automation_events(row_id,column_id,kind,created_at) VALUES(?,?,'changed','2026-01-01')")
      .run(rows[0], place);
    await service.run("deleteColumn", { id: place });
    await service.run("updateSettings", { ...service.repo.getSettings(), language: "fr" });
    const [point] = await service.run("restorePointsList");
    await service.run("restorePointRestore", { id: point.id });
    assert.equal(service.repo.getSettings().language, "fr");
    assert.equal(service.repo.db.prepare("SELECT count(*) FROM automation_events").pluck().get(), 0);
    assert.equal(service.repo.db.prepare("SELECT muted FROM automation_control WHERE id=1").pluck().get() ?? 0, 0);
  }));

test("if a point cannot be saved, the operation does not run", async () =>
  withService(async ({ service, root, db, place }) => {
    // A file where the points folder should be: nothing can be written there.
    await fs.writeFile(path.join(root, "data", "restore-points"), "");
    await assert.rejects(service.run("deleteColumn", { id: place }), /No se ha podido guardar un punto de restauración/);
    assert.equal(service.repo.detail(db).columns.some((c) => c.id === place), true);
  }));

test("points are compressed, still return, and only the newest are kept", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-points-keep-")),
    service = new Service(path.join(root, "data"), "unused", () => {});
  let now = Date.parse("2026-11-01T10:00:00Z");
  const points = new RestorePoints(service.repo, { keep: 4, minimum: 2, days: 30 }, () => new Date(now));
  try {
    const db = service.repo.create("Uno").database.id;
    const first = await points.create({ action: "deleteDatabase", subject: "Uno" });
    await points.settle();
    assert.equal(points.list()[0].compressed, true);
    assert.equal(existsSync(path.join(points.folder, first.id + ".sqlite")), false, "the raw copy is gone once compressed");
    service.repo.db.prepare("DELETE FROM db_databases").run();
    await points.restore(first.id);
    assert.deepEqual(service.repo.list().map((d) => d.id), [db]);
    // Six more, one a day: four stay.
    for (let i = 0; i < 6; i++) {
      now += 86400000;
      await points.create({ action: "deleteRows", count: i });
    }
    await points.settle();
    assert.deepEqual(points.list().map((p) => p.count), [5, 4, 3, 2]);
    // A month later only the last two remain, however old.
    now += 40 * 86400000;
    await points.create({ action: "deleteRows", count: 9 });
    await points.settle();
    assert.deepEqual(points.list().map((p) => p.count), [9, 5]);
    assert.equal((await fs.readdir(points.folder)).filter((f) => f.endsWith(".gz")).length, 2);
    await points.delete(points.list()[1].id);
    assert.deepEqual(points.list().map((p) => p.count), [9]);
  } finally {
    await points.settle();
    await service.run("_close").catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  }
});
