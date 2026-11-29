// The chat's queue of questions: each keeps the choices it was asked with,
// runs in order, survives a restart paused, and stops at the first turn that
// is stopped or fails.
import { test } from "node:test";
import assert from "node:assert/strict";
// It reads localStorage only when used, so the page's storage is stood in below.
import { chatQueue } from "../src/components/chat/chatQueueStore";

const memory = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
};
type Item = Parameters<typeof chatQueue.add>[1];

const item = (id: string, content = id): Item => ({
  id,
  content,
  settings: {
    model: { provider: "deepseek", model: "deepseek-flash" },
    mode: "fast",
    effort: "low",
    systemPromptId: null,
    systemPromptName: null,
    concilium: null,
    databaseIds: ["d"],
    viewIds: [],
  },
});

test("questions wait in order, keep their choices, and can be edited, moved and removed", () => {
  const key = "chat-a";
  const queued = item("1", "Primera");
  chatQueue.add(key, queued);
  queued.settings.mode = "extended";
  assert.equal(chatQueue.get(key).items[0].settings.mode, "fast", "a copy, independent of later changes");
  chatQueue.add(key, item("2"));
  chatQueue.add(key, item("3"));
  chatQueue.save(key, "2", "Segunda corregida");
  chatQueue.move(key, "3", "1");
  assert.deepEqual(chatQueue.get(key).items.map((i) => [i.id, i.content]), [["3", "3"], ["1", "Primera"], ["2", "Segunda corregida"]]);
  chatQueue.remove(key, "1");
  assert.deepEqual(chatQueue.get(key).items.map((i) => i.id), ["3", "2"]);
  chatQueue.clear(key);
  assert.equal(memory.has("imago.chatQueue.v1:chat-a"), false, "an empty queue leaves nothing stored");
});

test("a queue restored after a restart waits paused", async () => {
  memory.set("imago.chatQueue.v1:chat-b", JSON.stringify({ items: [item("x")], paused: false }));
  const restored = chatQueue.get("chat-b");
  assert.deepEqual([restored.items.length, restored.paused], [1, true]);
  const ran: string[] = [];
  await chatQueue.run("chat-b", async (i) => (ran.push(i.id), "completed" as const));
  assert.equal(ran.length, 0, "nothing runs until the user resumes it");
  chatQueue.change("chat-b", { paused: false });
  await chatQueue.run("chat-b", async (i) => (ran.push(i.id), "completed" as const));
  assert.deepEqual(ran, ["x"]);
});

test("the queue runs one question after another and pauses at a stopped or failed turn", async () => {
  const key = "chat-c";
  for (const id of ["1", "2", "3"]) chatQueue.add(key, item(id));
  const ran: string[] = [];
  const done = chatQueue.run(key, async (i) => {
    ran.push(i.id);
    // A second worker for the same conversation does nothing.
    await chatQueue.run(key, async () => "completed" as const);
    assert.equal(chatQueue.isRunning(key), true);
    return i.id === "2" ? ("cancelled" as const) : ("completed" as const);
  });
  await done;
  assert.deepEqual(ran, ["1", "2"]);
  assert.deepEqual([chatQueue.get(key).paused, chatQueue.get(key).items.map((i) => i.id)], [true, ["3"]]);
  assert.equal(chatQueue.isRunning(key), false);
  // An error puts the question back first, with the reason.
  chatQueue.change(key, { paused: false });
  await chatQueue.run(key, async () => {
    throw new Error("Sin conexión");
  });
  const state = chatQueue.get(key);
  assert.deepEqual([state.paused, state.error, state.items.map((i) => i.id)], [true, "Sin conexión", ["3"]]);
  // A question being edited holds the queue.
  chatQueue.change(key, { paused: false, error: "", editingId: "3" });
  const held: string[] = [];
  await chatQueue.run(key, async (i) => (held.push(i.id), "completed" as const));
  assert.deepEqual(held, []);
});
