// A quick check of an installed package that shares its files with another
// package already exercised in full: it starts, its window and worker answer,
// and SQLite with its text search works. Pull requests run it on the extra
// package formats (ZIP, DEB, RPM); releases run the whole suite on all of them.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { launchNative } from "./native-test-support.mjs";

const root = path.resolve("test-results/smoke-e2e-" + Date.now()),
  profile = path.join(root, "profile");
await fs.mkdir(profile, { recursive: true });
await fs.writeFile(
  path.join(profile, "isolation.json"),
  JSON.stringify({ format: "nodus.imago.native-qa/1", root: profile }),
);
const { app, call } = await launchNative(profile);
try {
  const created = await call("createDatabase", { name: "Postales" });
  const title = created.columns.find((c) => c.type === "title");
  const [rowId] = await call("createRows", { databaseId: created.database.id, count: 1 });
  await call("setCell", { rowId, columnId: title.id, value: "Postal del camino" });
  const found = await call("search", { query: "camino" });
  assert.equal(found.total, 1);
  assert.equal(found.rows[0].id, rowId);
  assert.equal((await call("listDatabases")).length, 1);
  console.log("Smoke E2E passed: launch, window, worker, SQLite and text search");
} finally {
  await app.close();
  await fs.rm(root, { recursive: true, force: true });
}
