// Questions waiting their turn in one conversation, adapted from Nodus'
// researchChatQueue: each keeps a copy of the choices made when it was queued
// (model, depth, thinking, prompt, council, databases and views), so changing
// the composer afterwards does not change it. Kept per conversation in
// localStorage; a queue restored after a restart waits paused.
import type { ModelChoice } from "../../../shared/aiConfig";
import type { ChatCriteria, ChatMode, ConciliumConfig } from "../../../shared/chat";
import type { ChatEffort } from "../../../shared/chatReasoning";

export type ChatTurnSettings = {
  model: ModelChoice;
  mode: ChatMode;
  effort?: ChatEffort;
  /** The thinking level of each council member, by `provider|model`. */
  efforts?: Record<string, ChatEffort | undefined>;
  systemPromptId: string | null;
  systemPromptName: string | null;
  concilium: ConciliumConfig | null;
  databaseIds: string[];
  viewIds: string[];
  /** Unsaved filters of the database beside the panel. */
  criteria?: ChatCriteria | null;
  /** Whether the agent may search the internet too. */
  web?: boolean;
};
export type QueuedTurn = { id: string; content: string; settings: ChatTurnSettings };
type QueueState = {
  items: QueuedTurn[];
  paused: boolean;
  /** Paused because the answer before it failed: it goes on once that one is repeated. */
  held?: boolean;
  editingId: string | null;
  deletingId: string | null;
  draggingId: string | null;
  error: string;
};
const empty: QueueState = { items: [], paused: false, editingId: null, deletingId: null, draggingId: null, error: "" };
const states = new Map<string, QueueState>();
const listeners = new Set<() => void>();
const running = new Set<string>();
export const QUEUE_HELD = "La respuesta anterior ha fallado. La cola seguirá cuando la reintentes o la reanudes.";
const storageKey = (key: string) => `imago.chatQueue.v1:${key}`;

export const chatQueue = {
  isRunning: (key: string | null) => !!key && running.has(key),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  get(key: string | null): QueueState {
    if (!key) return empty;
    if (!states.has(key)) {
      let restored = empty;
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey(key)) ?? "null");
        if (Array.isArray(saved?.items) && saved.items.length) restored = { ...empty, items: saved.items, paused: true };
      } catch {
        /* Memory remains usable when storage is unavailable. */
      }
      states.set(key, restored);
    }
    return states.get(key)!;
  },
  change(key: string, patch: Partial<QueueState>) {
    const next = { ...this.get(key), ...patch };
    // Pausing or resuming by hand is the user's decision, no longer a wait.
    if (patch.paused !== undefined) next.held = patch.held ?? false;
    states.set(key, next);
    try {
      if (next.items.length) localStorage.setItem(storageKey(key), JSON.stringify({ items: next.items, paused: next.paused }));
      else localStorage.removeItem(storageKey(key));
    } catch {
      /* Preserve in memory. */
    }
    for (const listener of [...listeners]) listener();
  },
  add(key: string, item: QueuedTurn) {
    const { items } = this.get(key);
    // A pause ends with the questions it held: a new queue starts running.
    this.change(key, { items: [...items, structuredClone(item)], ...(items.length ? {} : { paused: false, error: "" }) });
  },
  /** The answer before the queue did not finish: what waits does not run on its own. */
  hold(key: string, failed: boolean) {
    if (this.get(key).items.length) this.change(key, { paused: true, held: true, error: failed ? QUEUE_HELD : "" });
  },
  /** That answer was repeated and finished: the queue goes on. */
  release(key: string) {
    if (this.get(key).held) this.change(key, { paused: false, error: "" });
  },
  save(key: string, id: string, content: string) {
    this.change(key, { items: this.get(key).items.map((item) => (item.id === id ? { ...item, content } : item)), editingId: null });
  },
  remove(key: string, id: string) {
    const state = this.get(key);
    this.change(key, {
      items: state.items.filter((item) => item.id !== id),
      deletingId: null,
      editingId: state.editingId === id ? null : state.editingId,
    });
  },
  move(key: string, id: string, targetId: string) {
    const items = [...this.get(key).items];
    const from = items.findIndex((item) => item.id === id),
      to = items.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    this.change(key, { items, draggingId: null });
  },
  clear(key: string) {
    this.change(key, { ...empty });
  },
  /** One worker per conversation, kept when its view unmounts. */
  async run(key: string, execute: (item: QueuedTurn) => Promise<"completed" | "cancelled" | "failed">) {
    if (running.has(key)) return;
    running.add(key);
    try {
      while (this.get(key).items.length) {
        const state = this.get(key);
        if (state.paused || state.editingId || state.deletingId || state.draggingId) break;
        const [item, ...rest] = state.items;
        this.change(key, { items: rest, error: "" });
        try {
          const outcome = await execute(item);
          if (outcome !== "completed") {
            this.hold(key, outcome === "failed");
            break;
          }
        } catch (error) {
          this.change(key, {
            items: [item, ...this.get(key).items],
            paused: true,
            error: error instanceof Error ? error.message : String(error),
          });
          break;
        }
      }
    } finally {
      running.delete(key);
    }
  },
};
