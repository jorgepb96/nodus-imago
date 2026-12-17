// Restore points: a copy of the collection's database taken automatically
// right before an operation that cannot be undone from the history (deleting
// a database, a property, records or images; changing a property's type;
// removing options; importing or moving images), so a mistake can be taken
// back by returning the collection to how it was.
//
// A point holds the database only. Image originals are never deleted from
// the collection's folder, so the files a point refers to are still there.
// Points live beside the database, not in it, so returning to one does not
// lose the others; the newest are kept (12, at most 30 days old, the last 3
// always) and each is compressed in the background once taken.
//
// Returning to a point copies its tables into the open database in one
// transaction: the preferences, the task queue and the automations' switch
// stay as they are, automations do not react to it, and the search index is
// rebuilt. The state being left is saved as a point first, so a return can be
// undone too.
import Database from "better-sqlite3";
import { randomUUID as uuid } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import type { Repository } from "./repository";
import { ensureDiskSpace } from "../storage/disk";
import type { RestorePoint, RestorePointAction } from "../../shared/restorePoints";

const INDEX = "index.json";
/** What a return leaves as it is: this computer's preferences, the queue and derived search tables. */
const KEPT = new Set(["settings", "jobs", "job_errors", "automation_control", "automation_events", "imago_schema", "search_documents", "records_fts"]);
const kept = (table: string) => KEPT.has(table) || table.startsWith("records_fts_") || table.startsWith("document_chunks_fts") || table.startsWith("sqlite_");

export class RestorePoints {
  readonly folder: string;
  private compressing = new Map<string, Promise<void>>();
  constructor(
    private repo: Repository,
    private limits = { keep: 12, minimum: 3, days: 30 },
    private now = () => new Date(),
  ) {
    this.folder = path.join(repo.root, "restore-points");
  }

  private read(): RestorePoint[] {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(this.folder, INDEX), "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  private write(list: RestorePoint[]) {
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const file = path.join(this.folder, INDEX),
      temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(list, null, 1));
    fs.renameSync(temp, file);
  }
  private file(point: Pick<RestorePoint, "id" | "compressed">) {
    return path.join(this.folder, point.id + (point.compressed ? ".sqlite.gz" : ".sqlite"));
  }

  /** The points that can be returned to, newest first. */
  list(): RestorePoint[] {
    return this.read().filter((point) => fs.existsSync(this.file(point)));
  }

  /** A copy of the database as it is now, before `action`. */
  async create(point: Pick<RestorePoint, "action"> & Partial<Pick<RestorePoint, "subject" | "database" | "count">>): Promise<RestorePoint> {
    await fsp.mkdir(this.folder, { recursive: true, mode: 0o700 });
    const pageSize = this.repo.db.pragma("page_size", { simple: true }) as number,
      pageCount = this.repo.db.pragma("page_count", { simple: true }) as number;
    await ensureDiskSpace(this.folder, pageSize * pageCount);
    const createdAt = this.now().toISOString();
    const id = createdAt.replace(/[:.]/g, "-") + "-" + uuid().slice(0, 8);
    const raw = path.join(this.folder, id + ".sqlite");
    try {
      await this.repo.db.backup(raw);
    } catch (error) {
      await fsp.rm(raw, { force: true });
      throw error;
    }
    const entry: RestorePoint = {
      id,
      createdAt,
      action: point.action,
      subject: point.subject ?? null,
      database: point.database ?? null,
      count: point.count ?? null,
      bytes: (await fsp.stat(raw)).size,
      compressed: false,
    };
    this.write([entry, ...this.read()]);
    await this.prune();
    const task = this.compress(id).finally(() => this.compressing.delete(id));
    this.compressing.set(id, task);
    task.catch(() => {});
    return entry;
  }

  /** Compressed in the background (about a third of the size); the raw copy stays until it is done. */
  private async compress(id: string) {
    const raw = path.join(this.folder, id + ".sqlite"),
      gz = raw + ".gz",
      partial = gz + ".partial";
    try {
      await pipeline(fs.createReadStream(raw), zlib.createGzip({ level: 1 }), fs.createWriteStream(partial));
      await fsp.rename(partial, gz);
      const bytes = (await fsp.stat(gz)).size;
      const list = this.read();
      const entry = list.find((p) => p.id === id);
      if (!entry) {
        await fsp.rm(gz, { force: true });
        return;
      }
      Object.assign(entry, { compressed: true, bytes });
      this.write(list);
      await fsp.rm(raw, { force: true });
    } catch {
      // The raw copy stays usable.
      await fsp.rm(partial, { force: true });
    }
  }

  /** Waits for background compression (closing the collection, tests). */
  async settle() {
    await Promise.all([...this.compressing.values()].map((task) => task.catch(() => {})));
  }

  /** The newest points stay; older ones beyond the limits go, never the last few. */
  private async prune() {
    const list = this.read();
    const oldest = this.now().getTime() - this.limits.days * 86400000;
    const keep = list.filter((point, i) => i < this.limits.minimum || (i < this.limits.keep && Date.parse(point.createdAt) >= oldest));
    const gone = list.filter((point) => !keep.includes(point));
    if (!gone.length) return;
    this.write(keep);
    for (const point of gone) {
      await this.compressing.get(point.id)?.catch(() => {});
      await fsp.rm(path.join(this.folder, point.id + ".sqlite"), { force: true });
      await fsp.rm(path.join(this.folder, point.id + ".sqlite.gz"), { force: true });
    }
  }

  /**
   * Returns the collection to a point. The current state is saved as a point
   * first; nothing changes unless the whole copy succeeds.
   */
  async restore(id: string): Promise<{ point: RestorePoint; safety: RestorePoint }> {
    const point = this.list().find((p) => p.id === id);
    if (!point) throw new Error("Ese punto de restauración ya no existe.");
    if (this.repo.jobs().some((job) => ["queued", "running"].includes(job.state)))
      throw new Error("Termina o pausa las tareas en curso antes de volver a un punto de restauración.");
    await this.compressing.get(id)?.catch(() => {});
    const current = this.list().find((p) => p.id === id)!;
    const safety = await this.create({ action: "restore", subject: current.createdAt });
    let source = this.file(current),
      temp: string | undefined;
    try {
      if (current.compressed) {
        temp = path.join(this.folder, `restoring-${uuid()}.sqlite`);
        await ensureDiskSpace(this.folder, current.bytes * 4);
        await pipeline(fs.createReadStream(source), zlib.createGunzip(), fs.createWriteStream(temp));
        source = temp;
      }
      const check = new Database(source, { readonly: true, fileMustExist: true });
      try {
        if (check.pragma("quick_check", { simple: true }) !== "ok") throw new Error("El punto de restauración está dañado.");
        if ((check.prepare("SELECT version FROM imago_schema").get() as { version: number } | undefined)?.version !== 1)
          throw new Error("El punto de restauración no es compatible con esta versión.");
      } finally {
        check.close();
      }
      this.copyFrom(source);
    } finally {
      if (temp) await fsp.rm(temp, { force: true });
    }
    return { point: current, safety };
  }

  private copyFrom(file: string) {
    const db = this.repo.db;
    db.prepare("ATTACH DATABASE ? AS point").run(file);
    try {
      const tables = (db.prepare("SELECT name FROM main.sqlite_master WHERE type='table'").pluck().all() as string[]).filter((t) => !kept(t));
      const saved = new Set(db.prepare("SELECT name FROM point.sqlite_master WHERE type='table'").pluck().all() as string[]);
      const columns = (schema: string, table: string) =>
        (db.prepare(`PRAGMA ${schema}.table_info(${JSON.stringify(table)})`).all() as { name: string }[]).map((c) => c.name);
      const muted = (db.prepare("SELECT muted FROM automation_control WHERE id=1").get() as { muted: number } | undefined)?.muted ?? 0;
      db.transaction(() => {
        db.prepare("INSERT OR REPLACE INTO automation_control(id,muted) VALUES(1,1)").run();
        db.pragma("defer_foreign_keys = ON");
        for (const table of tables) db.prepare(`DELETE FROM main."${table}"`).run();
        for (const table of tables) {
          if (!saved.has(table)) continue;
          // Only the columns both have: a point taken before an update still returns.
          const old = new Set(columns("point", table));
          const shared = columns("main", table).filter((c) => old.has(c));
          if (!shared.length) continue;
          const list = shared.map((c) => `"${c}"`).join(",");
          db.prepare(`INSERT INTO main."${table}"(${list}) SELECT ${list} FROM point."${table}"`).run();
        }
        // Automations do not react to returning to a point.
        db.prepare("DELETE FROM automation_events").run();
        db.prepare("UPDATE automation_control SET muted=? WHERE id=1").run(muted);
        if ((db.pragma("foreign_key_check") as unknown[]).length)
          throw new Error("El punto de restauración tiene relaciones incoherentes. No se ha cambiado nada.");
      })();
    } finally {
      db.prepare("DETACH DATABASE point").run();
    }
    this.repo.rebuildText();
    for (const database of this.repo.list()) this.repo.recompute(database.id);
  }

  /** Removes a point the user no longer wants. */
  async delete(id: string) {
    const list = this.read();
    if (!list.some((p) => p.id === id)) return;
    this.write(list.filter((p) => p.id !== id));
    await this.compressing.get(id)?.catch(() => {});
    await fsp.rm(path.join(this.folder, id + ".sqlite"), { force: true });
    await fsp.rm(path.join(this.folder, id + ".sqlite.gz"), { force: true });
  }
}
