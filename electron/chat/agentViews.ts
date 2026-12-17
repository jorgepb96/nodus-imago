// The research agent's own views: sets of records it defines with a calculation
// («photographs of the 1960s with children»), names V1, V2… and goes back to.
// They live in the conversation's answers, so the user never sees them, they
// never touch the user's views, and they go when the chat is deleted. A view
// keeps its definition, not its records: it is worked out again on the data
// as it is each time it is used.
import type { ChatMessage } from "../../shared/chat";

export type AgentView = { alias: string; name: string; code: string; count?: number };

/** Helpers the code of a view or a calculation can use. */
export function viewPrelude(views: Record<string, string[]>): string {
  return [
    "const db = (name) => databases.find((d) => d.name === name) ?? databases.find((d) => d.name.toLowerCase().includes(String(name).toLowerCase()));",
    `const views = ${JSON.stringify(views)};`,
  ].join("\n");
}

/**
 * A calculation with the helpers in reach. Its own code runs in an inner
 * function, so it may declare its own `db` or `views` and still `return`.
 */
export function calcProgram(code: string, views: Record<string, string[]>): string {
  return `${viewPrelude(views)}
return (function () {
${code}
})();`;
}

/** The code that works out a view: its records' ids (only real ones) and how many fall in each database. */
export function viewProgram(code: string, views: Record<string, string[]>): string {
  return `${viewPrelude(views)}
const __out = (function () {
${code}
})();
const __all = new Set(databases.flatMap((d) => d.rows.map((r) => r._id)));
const __ids = (Array.isArray(__out) ? __out : []).map((r) => (typeof r === "string" ? r : r && r._id)).filter((id) => __all.has(id));
const __set = new Set(__ids);
return {
  ids: [...__set],
  returned: Array.isArray(__out) ? __out.length : -1,
  byDatabase: databases.map((d) => [d.name, d.rows.filter((r) => __set.has(r._id)).length]),
};`;
}

export class AgentViews {
  private views = new Map<string, AgentView>();
  private rows = new Map<string, string[]>();
  /** Views made in this answer, kept with it. */
  readonly made: AgentView[] = [];

  constructor(earlier: ChatMessage[]) {
    for (const message of earlier) for (const view of message.agentViews ?? []) this.views.set(view.alias, { ...view });
  }
  get(alias: string) {
    return this.views.get(alias);
  }
  records(alias: string) {
    return this.rows.get(alias);
  }
  /** Views not worked out yet in this answer. */
  pending(aliases: string[]) {
    return aliases.filter((alias) => this.views.has(alias) && !this.rows.has(alias));
  }
  known() {
    return [...this.views.keys()];
  }
  worked(alias: string, ids: string[]) {
    this.rows.set(alias, ids);
    const view = this.views.get(alias);
    if (view) view.count = ids.length;
  }
  /** The records of every view worked out so far, for calculations. */
  computed(): Record<string, string[]> {
    return Object.fromEntries(this.rows);
  }
  add(name: string, code: string, ids: string[]): string {
    const next = Math.max(0, ...[...this.views.keys()].map((alias) => Number(alias.slice(1)) || 0)) + 1;
    const alias = `V${next}`;
    const view = { alias, name, code, count: ids.length };
    this.views.set(alias, view);
    this.rows.set(alias, ids);
    this.made.push(view);
    return alias;
  }
  /** A short list for the model, after its notes replace the context. */
  describe(): string {
    return [...this.views.values()].map((v) => `${v.alias} «${v.name}»${v.count !== undefined ? ` (${v.count} records)` : ""}`).join("; ");
  }
}
