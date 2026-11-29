import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Models } from "../electron/ai/models";
import { Repository } from "../electron/db/repository";
test("download network failure preserves resumable bytes and a later response verifies them", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-offline-")),
    repo = new Repository(root),
    models = new Models(repo),
    payload = Buffer.from("exact model fixture bytes");
  const model = {
    id: "fixture-download",
    repository: "test/fixture",
    revision: "revision",
    label: "Fixture (not an inference test)",
    task: "embedding",
    license: "Apache-2.0",
    files: [
      {
        path: "config.json",
        size: payload.length,
        algorithm: "sha256",
        digest: createHash("sha256").update(payload).digest("hex"),
      },
    ],
  };
  try {
    context.mock.method(models, "catalog", () => [model]);
    const dir = models.directory(model.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "config.json.part"),
      payload.subarray(0, 5),
    );
    const offline = context.mock.method(globalThis, "fetch", async () => {
      throw Error("ENETUNREACH: offline");
    });
    await assert.rejects(
      models.downloadFile(model.id, 0, new AbortController().signal, () => {}),
      /offline/,
    );
    assert.equal((await fs.stat(path.join(dir, "config.json.part"))).size, 5);
    offline.mock.restore();
    context.mock.method(globalThis, "fetch", async (_url: any, init: any) => {
      assert.equal(init.headers.Range, "bytes=5-");
      return new Response(payload.subarray(5), {
        status: 206,
        headers: {
          "Content-Range": `bytes 5-${payload.length - 1}/${payload.length}`,
        },
      });
    });
    await models.downloadFile(
      model.id,
      0,
      new AbortController().signal,
      () => {},
    );
    await models.verify(model.id);
    assert.equal(
      await fs.readFile(path.join(dir, "config.json"), "utf8"),
      payload.toString(),
    );
  } finally {
    context.mock.restoreAll();
    repo.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a partial download that is already whole is verified without asking for bytes past its end", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "imago-whole-part-")),
    repo = new Repository(root),
    models = new Models(repo),
    payload = Buffer.from("model bytes paused right after the last one");
  const model = {
    id: "fixture-whole",
    repository: "test/fixture",
    revision: "revision",
    label: "Fixture (not an inference test)",
    task: "embedding",
    license: "Apache-2.0",
    files: [{ path: "config.json", size: payload.length, algorithm: "sha256", digest: createHash("sha256").update(payload).digest("hex") }],
  };
  try {
    context.mock.method(models, "catalog", () => [model]);
    const dir = models.directory(model.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "config.json.part"), payload);
    // A server answers a range past the end with HTTP 416; no request is needed at all.
    const fetched = context.mock.method(globalThis, "fetch", async () => new Response("", { status: 416 }));
    await models.downloadFile(model.id, 0, new AbortController().signal, () => {});
    assert.equal(fetched.mock.callCount(), 0);
    assert.equal(await fs.readFile(path.join(dir, "config.json"), "utf8"), payload.toString());
    // A whole partial copy that is not the official file is discarded, as before.
    await fs.rm(path.join(dir, "config.json"));
    await fs.writeFile(path.join(dir, "config.json.part"), Buffer.alloc(payload.length, 1));
    await assert.rejects(models.downloadFile(model.id, 0, new AbortController().signal, () => {}), /verificación/);
    assert.equal(await fs.stat(path.join(dir, "config.json.part")).catch(() => null), null);
  } finally {
    context.mock.restoreAll();
    repo.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
