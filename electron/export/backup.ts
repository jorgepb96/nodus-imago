import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID as uuid, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import Database from "better-sqlite3";
import { z } from "zod";
import { Repository } from "../db/repository";
import { scopeLegacyVisualTags } from "../db/schema";
import { Archive } from "../import/archive";
import { hashFile } from "../import/images";
import { ensureDiskSpace } from "../storage/disk";
import { settingsSchema } from "../../shared/validation";
import { defaultEmbeddingModel } from "../../shared/embeddingBackends";

export const BACKUP_TABLES = [
  "db_databases",
  "db_columns",
  "db_select_options",
  "db_rows",
  "db_cells",
  "page_documents",
  "image_assets",
  "db_relations",
  "automation_rules",
  "automation_events",
  "automation_runs",
  "jobs",
  "job_errors",
  "embeddings",
  "record_embeddings",
  "image_captions",
  "proposals",
  "history",
  "settings",
  "saved_searches",
  "agreement_experiments",
] as const;
/**
 * What the researcher made beyond records and images, restored after them in
 * this order (parents first), so a restore is a 1:1 copy of the collection.
 * A backup from an older version may lack a table or some columns: only what
 * both sides have is copied. Restored versions of images travel as files with
 * the originals; the computed caches come too, so nothing is recalculated.
 */
export const RESTORE_EXTRA_TABLES = [
  "option_authorities",
  "option_restores",
  "heritage_elements",
  "heritage_link_batches",
  "heritage_proposals",
  "image_annotations",
  "db_statistics",
  "db_views",
  "db_decisions",
  "visual_maps",
  "compare_boards",
  "then_now_files",
  "then_now_compositions",
  "chat_folders",
  "chat_system_prompts",
  "chat_conversations",
  "restorations",
  "tile_embeddings",
  "image_fingerprints",
  "image_pair_checks",
  "variant_verdicts",
  "image_appearances",
  "relation_details",
  "ai_prompts",
  "image_crops",
  "image_origins",
  "image_tags",
  "image_tag_options",
  "image_tag_reviews",
  "image_tag_suggestions",
  // Documents and their converted text; their files travel with the originals.
  "document_assets",
  "document_texts",
  "document_pages",
  "document_chunks",
  "chunk_embeddings",
  "image_miniatures",
  "automation_control",
] as const;
const manifestSchema = z
  .object({
    format: z.literal("nodus.imago/1"),
    createdAt: z.string(),
    databaseHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    applicationHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    files: z.array(
      z
        .object({
          source: z.string(),
          entry: z.string().regex(/^originals\/[a-f0-9]{64}$/),
          hash: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    ),
  })
  .strict();

const columnsOf = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/** A legacy region stored its label in the same row. Current regions need their label links. */
function checkVisualTagLinks(snapshot: Database.Database) {
  const columns = columnsOf(snapshot, "image_tags");
  if (!columns.length || columns.includes("option_id")) return;
  const links = columnsOf(snapshot, "image_tag_options");
  if (
    !["region_id", "option_id", "position"].every((name) => links.includes(name)) ||
    snapshot.prepare(
      `SELECT 1 FROM image_tags t
       WHERE NOT EXISTS(SELECT 1 FROM image_tag_options link WHERE link.region_id=t.id) LIMIT 1`,
    ).get()
  )
    throw new Error("La copia contiene regiones de etiquetado sin sus etiquetas.");
}

export async function writeBackup(
  repo: Repository,
  destination: string,
  options: { application?: string; signal?: AbortSignal } = {},
) {
  const staging = path.join(repo.root, "staging", uuid());
  await fsp.mkdir(staging,{mode:0o700});
  const temp = destination + ".partial-" + uuid();
  let backupDb: Database.Database | undefined;
  try {
    const pageSize = repo.db.pragma("page_size", { simple: true }) as number,
      pageCount = repo.db.pragma("page_count", { simple: true }) as number;
    await ensureDiskSpace(staging, pageSize * pageCount);
    const snapshot = path.join(staging, "imago.sqlite");
    await repo.db.backup(snapshot);
    backupDb = new Database(snapshot);
    const assetSources = backupDb
      .prepare(
        `SELECT original_path,content_hash FROM image_assets${
          backupDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_assets'").get()
            ? " UNION SELECT original_path,content_hash FROM document_assets"
            : ""
        }`,
      )
      .all() as { original_path: string; content_hash: string }[];
    const expected = new Map(
      assetSources.map((a) => [a.original_path, a.content_hash]),
    );
    const sources = new Set(assetSources.map((a) => a.original_path));
    for (const job of backupDb
      .prepare(
        "SELECT id,payload_json,done FROM jobs WHERE kind='images' AND state IN ('queued','paused','running','failed')",
      )
      .all() as any[]) {
      const payload = JSON.parse(job.payload_json);
      for(const file of payload.files) file.originalName ??= path.basename(file.path);
      backupDb.prepare("UPDATE jobs SET payload_json=? WHERE id=?").run(JSON.stringify(payload),job.id);
      const errors = new Set(
        (
          backupDb
            .prepare("SELECT item FROM job_errors WHERE job_id=?")
            .all(job.id) as { item: number }[]
        ).map((x) => x.item),
      );
      for (let i = 0; i < payload.files.length; i++)
        if (
          errors.has(i) ||
          (i >= job.done &&
            (!payload.retryItems || payload.retryItems.includes(i)))
        )
          sources.add(payload.files[i].path);
    }
    // Restored versions of images: their files travel with the originals.
    const hasRestorations = backupDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='restorations'")
      .get();
    if (hasRestorations)
      for (const r of backupDb.prepare("SELECT file FROM restorations").all() as { file: string }[])
        if (fs.existsSync(r.file)) sources.add(r.file);
    // So do the files added to «Antes y ahora».
    if (backupDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='then_now_files'").get())
      for (const r of backupDb.prepare("SELECT file FROM then_now_files").all() as { file: string }[])
        if (fs.existsSync(r.file)) sources.add(r.file);
    backupDb.close();
    backupDb=undefined;
    const files = [];
    for (const source of sources) {
      options.signal?.throwIfAborted();
      const hash = await hashFile(source);
      if (expected.has(source) && expected.get(source) !== hash)
        throw new Error(
          "Un original ha cambiado. Reimporta el archivo antes de crear una copia completa.",
        );
      files.push({ source, entry: "originals/" + hash, hash });
    }
    const manifest = {
      format: "nodus.imago/1",
      createdAt: new Date().toISOString(),
      databaseHash: await hashFile(snapshot),
      ...(options.application
        ? {
            applicationHash: createHash("sha256")
              .update(options.application)
              .digest("hex"),
          }
        : {}),
      files,
    };
    let archiveBytes =
      (await fsp.stat(snapshot)).size +
      Buffer.byteLength(JSON.stringify(manifest)) +
      Buffer.byteLength(options.application ?? "") +
      1024 * 1024;
    for (const source of new Set(files.map((file) => file.source)))
      archiveBytes += (await fsp.stat(source)).size + 1024;
    await ensureDiskSpace(path.dirname(destination), archiveBytes);
    const out = fs.createWriteStream(temp);
    const archive = new ZipArchive({ zlib: { level: 0 } });
    const done = new Promise<void>((resolve, reject) => {
      out.on("close", resolve);
      out.on("error", reject);
      archive.on("error", reject);
      archive.on("warning", reject);
    });
    archive.pipe(out);
    const abort = () => {
      archive.abort();
      out.destroy(new Error("Copia cancelada."));
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    archive.file(snapshot, { name: "imago.sqlite" });
    archive.append(JSON.stringify(manifest), { name: "manifest.json" });
    if (options.application)
      archive.append(options.application, { name: "application.json" });
    const seen = new Set<string>();
    for (const file of files)
      if (!seen.has(file.entry)) {
        const content = Readable.from(
          (async function* () {
            const hash = createHash("sha256");
            for await (const chunk of fs.createReadStream(file.source)) {
              options.signal?.throwIfAborted();
              hash.update(chunk);
              yield chunk;
            }
            if (hash.digest("hex") !== file.hash)
              throw new Error("Un original cambió durante la copia.");
          })(),
        );
        content.on("error", (error) => {
          archive.abort();
          out.destroy(error);
        });
        archive.append(content, { name: file.entry });
        seen.add(file.entry);
      }
    try {
      await Promise.all([archive.finalize(), done]);
      options.signal?.throwIfAborted();
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
    await fsp.rename(temp, destination);
  } finally {
    if(backupDb?.open)backupDb.close();
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.rm(temp, { force: true });
  }
}
export async function restoreBackup(
  repo: Repository,
  file: string,
  options: { replace?: boolean } = {},
): Promise<number> {
  // A restore is deliberate and only accepts an empty collection. It never merges IDs.
  if (
    (!options.replace && repo.stats().databases) ||
    repo
      .jobs()
      .some((job) =>
        (options.replace
          ? ["queued", "running"]
          : ["queued", "running", "paused"]
        ).includes(job.state),
      )
  )
    throw new Error(
      "Restaura en una instalación vacía y sin trabajos activos para preservar todos los identificadores. Exporta primero tus datos actuales.",
    );
  const archive = await Archive.open(file, Number.MAX_SAFE_INTEGER),
    staging = path.join(repo.root, "staging", uuid());
  await fsp.mkdir(staging);
  let snapshot: Database.Database | undefined;
  const promoted: string[] = [];
  // Restoration files that came through the originals folder.
  const carried = new Set<string>();
  let committed = false;
  try {
    await archive.preflight(staging);
    const manifest = manifestSchema.parse(
      JSON.parse((await archive.read("manifest.json")).toString("utf8")),
    );
    checkManifest(manifest);
    const source = path.join(staging, "snapshot.sqlite");
    await archive.extract("imago.sqlite", source);
    if (
      manifest.databaseHash &&
      (await hashFile(source)) !== manifest.databaseHash
    )
      throw new Error("Hash de la base de datos incorrecto.");
    snapshot = new Database(source, { readonly: true, fileMustExist: true });
    snapshot.pragma("trusted_schema=OFF");
    if (
      snapshot.pragma("integrity_check", { simple: true }) !== "ok" ||
      (snapshot.pragma("foreign_key_check") as unknown[]).length
    )
      throw new Error("La copia no supera la comprobación de integridad.");
    if (
      (snapshot.prepare("SELECT version FROM imago_schema").get() as any)
        ?.version !== 1
    )
      throw new Error("Versión de copia no compatible.");
    checkVisualTagLinks(snapshot);
    const relocated = new Map<string, string>();
    const staged = new Map<string, string>();
    for (const item of manifest.files) {
      let local = staged.get(item.hash);
      if (!local) {
        local = path.join(staging, item.hash);
        await archive.extract(item.entry, local);
        if ((await hashFile(local)) !== item.hash)
          throw new Error("Hash de archivo incorrecto.");
        staged.set(item.hash, local);
      }
      relocated.set(item.source, path.join(repo.root, "originals", item.hash));
    }
    // Check all referenced paths before moving a byte into managed originals.
    const images = snapshot
      .prepare("SELECT * FROM image_assets")
      .all() as any[];
    for (const a of images) {
      if (!relocated.has(a.original_path))
        throw new Error("La copia omite un original.");
      const m = manifest.files.find((f) => f.source === a.original_path);
      if (m?.hash !== a.content_hash)
        throw new Error("Original y metadatos no coinciden.");
    }
    for (const [hash, local] of staged) {
      const dest = path.join(repo.root, "originals", hash);
      if (fs.existsSync(dest)) {
        if ((await hashFile(dest)) !== hash)
          throw new Error("Original existente dañado.");
      } else {
        await fsp.rename(local, dest);
        promoted.push(dest);
      }
    }
    // An otherwise empty target can still hold orphaned vectors or saved
    // searches from deleted databases. Restore replaces them with the backup
    // instead of failing on a UNIQUE/PRIMARY KEY collision.
    repo.db.transaction(() => {
      if (
        (!options.replace && repo.stats().databases) ||
        repo
          .jobs()
          .some((job) =>
            (options.replace
              ? ["queued", "running"]
              : ["queued", "running", "paused"]
            ).includes(job.state),
          )
      )
        throw new Error(
          "La colección ha cambiado durante la restauración; no se ha sustituido ningún dato.",
        );
      if (options.replace) repo.db.prepare("DELETE FROM db_databases").run();
      repo.db.prepare("DELETE FROM embeddings").run();
      repo.db.prepare("DELETE FROM record_embeddings").run();
      repo.db.prepare("DELETE FROM image_captions").run();
      repo.db.prepare("DELETE FROM saved_searches").run();
      repo.db.prepare("DELETE FROM agreement_experiments").run();
      repo.db.prepare("DELETE FROM history").run();
      repo.db.prepare("DELETE FROM proposals").run();
      repo.db.prepare("DELETE FROM jobs").run();
      repo.db.prepare("DELETE FROM automation_events").run();
      repo.db.prepare("DELETE FROM automation_runs").run();
      for (const table of BACKUP_TABLES) {
        if (table === "settings") continue;
        // Older v1 backups predate the optional research snapshots table.
        if (
          [
            "agreement_experiments",
            "image_captions",
            "record_embeddings",
            "page_documents",
            "automation_rules",
            "automation_events",
            "automation_runs",
          ].includes(table) &&
          !snapshot!
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            )
            .get(table)
        )
          continue;
        // The columns both sides have: a backup made before a column was
        // added (or after one was dropped) still restores.
        const before = new Set(
          (snapshot!.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name),
        );
        const expected = (
          repo.db.prepare(`PRAGMA table_info(${table})`).all() as any[]
        )
          .map((c) => c.name)
          .filter((name: string) => before.has(name));
        const records = snapshot!
          .prepare(`SELECT ${expected.join(",")} FROM ${table}`)
          .all() as any[];
        const insert = repo.db.prepare(
          `INSERT INTO ${table}(${expected.join(",")}) VALUES(${expected.map(() => "?").join(",")})`,
        );
        for (const r of records) {
          if (table === "automation_rules") {
            r.enabled = 0;
            const config = JSON.parse(r.config_json);
            config.enabled = false;
            r.config_json = JSON.stringify(config);
          }
          if (table === "automation_events") continue;
          if (table === "image_assets") {
            r.original_path = relocated.get(r.original_path);
            r.managed = 1;
          }
          if (table === "jobs") {
            if (["running", "queued"].includes(r.state)) r.state = "paused";
            if (r.kind === "images" && !["completed","cancelled"].includes(r.state)) {
              const p = JSON.parse(r.payload_json);
              for (const f of p.files)
                f.path =
                  relocated.get(f.path) ??
                  path.join(repo.root, "staging", "unavailable-" + uuid());
              r.payload_json = JSON.stringify(p);
            }
          }
          insert.run(...expected.map((c) => r[c]));
        }
      }
      // Relations among these are checked when the restore commits.
      repo.db.pragma("defer_foreign_keys = ON");
      for (const table of RESTORE_EXTRA_TABLES) {
        repo.db.prepare(`DELETE FROM ${table}`).run();
        if (!snapshot!.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const old = new Set(columnsOf(snapshot!, table));
        const shared = columnsOf(repo.db, table).filter((c) => old.has(c));
        if (!shared.length) continue;
        const insert = repo.db.prepare(
          `INSERT INTO ${table}(${shared.join(",")}) VALUES(${shared.map(() => "?").join(",")})`,
        );
        for (const r of snapshot!.prepare(`SELECT ${shared.join(",")} FROM ${table}`).all() as Record<string, unknown>[]) {
          if (table === "restorations") {
            // The restored version's file came with the originals: it goes
            // back to the restorations folder under its own name.
            const moved = relocated.get(r.file as string);
            if (!moved) continue;
            const target = path.join(repo.root, "restorations", path.basename(r.file as string));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(moved, target);
            carried.add(moved);
            r.file = target;
          }
          if (table === "document_assets") {
            const moved = relocated.get(r.original_path as string);
            if (!moved) throw new Error("La copia omite un original.");
            // Managed originals keep their extension, so the system opens them.
            const target = path.join(repo.root, "originals", path.basename(moved) + path.extname(r.original_path as string).toLowerCase());
            if (!fs.existsSync(target)) fs.copyFileSync(moved, target);
            carried.add(moved);
            r.original_path = target;
            r.managed = 1;
          }
          if (table === "then_now_files") {
            const moved = relocated.get(r.file as string);
            if (!moved) continue;
            const target = path.join(repo.root, "then-now", path.basename(r.file as string));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(moved, target);
            carried.add(moved);
            r.file = target;
          }
          insert.run(...shared.map((c) => r[c]));
        }
      }
      if (columnsOf(snapshot!, "image_tags").includes("option_id")) {
        const insert = repo.db.prepare("INSERT INTO image_tag_options(region_id,option_id,position) VALUES(?,?,0)");
        for (const region of snapshot!.prepare("SELECT id,option_id FROM image_tags").iterate() as Iterable<{ id: string; option_id: string }>)
          insert.run(region.id, region.option_id);
      }
      if (!columnsOf(snapshot!, "db_select_options").includes("visual_tag_dictionary_id"))
        scopeLegacyVisualTags(repo.db);
      const saved = snapshot!
        .prepare("SELECT value FROM settings WHERE key='preferences'")
        .get() as { value: string } | undefined;
      if (saved) {
        const preferences = JSON.parse(saved.value);
        const embeddingModel =
          process.platform === "darwin" &&
          process.arch === "x64" &&
          preferences.embeddingModel === "embeddinggemma2-onnx"
            ? defaultEmbeddingModel(process.platform, process.arch)
            : (preferences.embeddingModel ?? repo.getSettings().embeddingModel);
        repo.updateSettings(
          settingsSchema.parse({
            ...repo.getSettings(),
            ...preferences,
            embeddingModel,
            // Tied to this computer: the Python found here and the processor.
            python: repo.getSettings().python,
            device: "cpu",
          }),
        );
      }
      repo.rebuildText();
      if ((repo.db.pragma("foreign_key_check") as unknown[]).length)
        throw new Error("Relaciones de la copia incoherentes.");
    })();
    committed = true;
    for (const file of carried)
      if (!repo.db.prepare("SELECT 1 FROM image_assets WHERE original_path=? LIMIT 1").get(file))
        await fsp.rm(file, { force: true });
    return repo.stats().databases;
  } finally {
    snapshot?.close();
    archive.close();
    await fsp.rm(staging, { recursive: true, force: true });
    if (!committed)
      for (const file of promoted) {
        // Never remove a pre-existing file or one adopted by another operation.
        if (
          !repo.db
            .prepare("SELECT 1 FROM image_assets WHERE original_path=? LIMIT 1")
            .get(file)
        )
          await fsp.rm(file, { force: true });
      }
  }
}

function checkManifest(manifest: z.infer<typeof manifestSchema>) {
  const sources = new Set<string>();
  for (const file of manifest.files) {
    if (sources.has(file.source) || file.entry !== "originals/" + file.hash)
      throw new Error("Manifiesto ambiguo o incoherente.");
    sources.add(file.source);
  }
}
/** Fully inspect a backup without promoting files or mutating the collection. */
export async function verifyBackup(repo: Repository, file: string) {
  const archive = await Archive.open(file, Number.MAX_SAFE_INTEGER),
    staging = path.join(repo.root, "staging", uuid());
  let db: Database.Database | undefined;
  await fsp.mkdir(staging, { mode: 0o700 });
  try {
    await archive.preflight(staging);
    const manifest = manifestSchema.parse(
      JSON.parse((await archive.read("manifest.json")).toString()),
    );
    checkManifest(manifest);
    const snapshot = path.join(staging, "imago.sqlite");
    await archive.extract("imago.sqlite", snapshot);
    if (
      manifest.databaseHash &&
      (await hashFile(snapshot)) !== manifest.databaseHash
    )
      throw Error("Hash de la base de datos incorrecto.");
    db = new Database(snapshot, { readonly: true, fileMustExist: true });
    db.pragma("trusted_schema=OFF");
    if (
      db.pragma("integrity_check", { simple: true }) !== "ok" ||
      (db.pragma("foreign_key_check") as unknown[]).length
    )
      throw Error("La copia no supera la comprobación de integridad.");
    if (
      (db.prepare("SELECT version FROM imago_schema").get() as any)?.version !==
      1
    )
      throw Error("Versión de copia no compatible.");
    const optional = new Set([
      "agreement_experiments",
      "image_captions",
      "record_embeddings",
      "page_documents",
      "automation_rules",
      "automation_events",
      "automation_runs",
    ]);
    for (const table of BACKUP_TABLES) {
      const exists = db
        .prepare("SELECT type,sql FROM sqlite_master WHERE name=?")
        .get(table) as { type: string; sql: string } | undefined;
      if (!exists && optional.has(table)) continue;
      if (
        !exists ||
        exists.type !== "table" ||
        /CREATE\s+VIRTUAL/i.test(exists.sql)
      )
        throw Error("Tabla de copia inválida: " + table);
      const stored = new Set(columnsOf(db, table));
      const columns = columnsOf(repo.db, table).filter((column) =>
        table !== "db_select_options" || column !== "visual_tag_dictionary_id" || stored.has(column),
      );
      db.prepare(`SELECT ${columns.join(",")} FROM ${table} LIMIT 0`).all();
    }
    checkVisualTagLinks(db);
    const preferences = db.prepare("SELECT value FROM settings WHERE key='preferences'").get() as {value: string} | undefined;
    if (preferences) settingsSchema.parse({...repo.getSettings(), ...JSON.parse(preferences.value)});
    const map = new Map(manifest.files.map((f) => [f.source, f.hash]));
    for (const asset of db
      .prepare("SELECT original_path,content_hash FROM image_assets")
      .all() as any[])
      if (map.get(asset.original_path) !== asset.content_hash)
        throw Error("La copia omite un original o sus metadatos no coinciden.");
    const seen = new Set<string>();
    for (const file of manifest.files) {
      if (seen.has(file.hash)) continue;
      const output = path.join(staging, file.hash);
      await archive.extract(file.entry, output);
      if ((await hashFile(output)) !== file.hash)
        throw Error("Hash de archivo incorrecto.");
      seen.add(file.hash);
    }
    let application: string | undefined;
    if (manifest.applicationHash) {
      application = (
        await archive.read("application.json", 8 * 2 ** 20)
      ).toString();
      if (
        createHash("sha256").update(application).digest("hex") !==
        manifest.applicationHash
      )
        throw Error("Preferencias de copia dañadas.");
    }
    return {
      databases: (
        db.prepare("SELECT count(*) n FROM db_databases").get() as any
      ).n as number,
      rows: (db.prepare("SELECT count(*) n FROM db_rows").get() as any)
        .n as number,
      files: seen.size,
      createdAt: manifest.createdAt,
      application,
      legacy: !manifest.databaseHash,
    };
  } finally {
    db?.close();
    archive.close();
    await fsp.rm(staging, { recursive: true, force: true });
  }
}
