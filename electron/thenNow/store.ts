// «Antes y ahora» on the service side: the compositions, the files added to
// them (kept under their SHA-256 in the collection, so a composition opens
// offline and travels in backups) and what the page needs to know about each
// image. Images of records are only ever read.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID as uuid } from "node:crypto";
import type { Repository } from "../db/repository";
import { CompareBoards } from "../db/compare";
import { assetView } from "../../shared/imageRotation";
import { decodeDatabaseLocation } from "../../shared/databaseProperties";
import {
  normaliseComposition,
  yearLabel,
  type LayerSource,
  type ThenNowComposition,
  type ThenNowFile,
  type ThenNowImage,
  type ThenNowSummary,
} from "../../shared/thenNow";
import type { RenderSource } from "./renderWorker";

type FileRow = { hash: string; name: string; file: string; width: number; height: number; date: string | null; credit: string | null; page: string | null; created_at: string };
const fileOf = (r: FileRow): ThenNowFile => ({ hash: r.hash, name: r.name, width: r.width, height: r.height, date: r.date, credit: r.credit, page: r.page });
const now = () => new Date().toISOString();
/** What the page can show as it is; anything else is converted on import. */
const SHOWABLE = new Set(["jpeg", "png", "webp"]);

export class ThenNowStore {
  private boards: CompareBoards;
  constructor(private repo: Repository) {
    this.boards = new CompareBoards(repo);
  }
  get folder() {
    return path.join(this.repo.root, "then-now");
  }

  // ------------------------------------------------------------ compositions
  list(): ThenNowSummary[] {
    const rows = this.repo.db.prepare("SELECT id,name,data_json,updated_at FROM then_now_compositions ORDER BY updated_at DESC").all() as {
      id: string;
      name: string;
      data_json: string;
      updated_at: string;
    }[];
    return rows.map((r) => {
      let layers: ThenNowComposition["layers"] = [];
      try {
        layers = JSON.parse(r.data_json).layers ?? [];
      } catch {
        /* an unreadable composition still lists */
      }
      return { id: r.id, name: r.name, layers: layers.length, cover: layers[0]?.source ?? null, updatedAt: r.updated_at };
    });
  }
  get(id: string): ThenNowComposition {
    const r = this.repo.db.prepare("SELECT * FROM then_now_compositions WHERE id=?").get(id) as
      | { id: string; name: string; data_json: string; created_at: string; updated_at: string }
      | undefined;
    if (!r) throw new Error("Composición no encontrada.");
    const data = JSON.parse(r.data_json) as Omit<ThenNowComposition, "id" | "name" | "createdAt" | "updatedAt">;
    return normaliseComposition({ ...data, id: r.id, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at });
  }
  save(input: Omit<ThenNowComposition, "id" | "createdAt" | "updatedAt"> & { id?: string | null }): ThenNowComposition {
    const at = now();
    const name = input.name.trim().slice(0, 200) || "Antes y ahora";
    const data = JSON.stringify({ layers: input.layers, compare: input.compare, design: input.design });
    const exists = input.id ? this.repo.db.prepare("SELECT 1 FROM then_now_compositions WHERE id=?").get(input.id) : null;
    const id = exists ? input.id! : uuid();
    if (exists) this.repo.db.prepare("UPDATE then_now_compositions SET name=?,data_json=?,updated_at=? WHERE id=?").run(name, data, at, id);
    else this.repo.db.prepare("INSERT INTO then_now_compositions(id,name,data_json,created_at,updated_at) VALUES(?,?,?,?,?)").run(id, name, data, at, at);
    return this.get(id);
  }
  delete(id: string) {
    this.repo.db.prepare("DELETE FROM then_now_compositions WHERE id=?").run(id);
    this.prune();
  }
  /** Files no composition uses any more are removed with their row. */
  prune() {
    const used = new Set<string>();
    for (const r of this.repo.db.prepare("SELECT data_json FROM then_now_compositions").all() as { data_json: string }[]) {
      try {
        for (const l of JSON.parse(r.data_json).layers ?? []) if (l.source?.kind === "file") used.add(l.source.hash);
      } catch {
        /* keeps everything it cannot read */
        return;
      }
    }
    for (const f of this.repo.db.prepare("SELECT hash,file FROM then_now_files").all() as { hash: string; file: string }[]) {
      if (used.has(f.hash)) continue;
      this.repo.db.prepare("DELETE FROM then_now_files WHERE hash=?").run(f.hash);
      fs.rmSync(f.file, { force: true });
    }
  }

  // ------------------------------------------------------------------ files
  /**
   * Keeps a copy of an image file under its hash. Formats the page cannot
   * show (TIFF, HEIC…) and photographs turned by their EXIF orientation are
   * stored as an upright PNG or JPEG; the rest as they are.
   */
  async importFile(input: { path: string; name?: string; credit?: string | null; date?: string | null; page?: string | null }): Promise<ThenNowFile> {
    const { imagePipeline } = await import("../import/images");
    const pipeline = await imagePipeline(input.path);
    const meta = await pipeline.metadata();
    if (!meta.width || !meta.height) throw new Error("No se puede leer la imagen.");
    const turned = (meta.orientation ?? 1) > 1;
    const keep = SHOWABLE.has(meta.format ?? "") && !turned;
    const bytes = keep
      ? await fsp.readFile(input.path)
      : await pipeline
          .rotate()
          .toFormat(meta.format === "jpeg" ? "jpeg" : "png", meta.format === "jpeg" ? { quality: 95 } : { compressionLevel: 6 })
          .toBuffer();
    const ext = keep ? (meta.format === "jpeg" ? "jpg" : meta.format!) : meta.format === "jpeg" ? "jpg" : "png";
    const hash = createHash("sha256").update(bytes).digest("hex");
    const known = this.repo.db.prepare("SELECT * FROM then_now_files WHERE hash=?").get(hash) as FileRow | undefined;
    if (known && fs.existsSync(known.file)) return fileOf(known);
    await fsp.mkdir(this.folder, { recursive: true });
    const file = path.join(this.folder, `${hash}.${ext}`);
    await fsp.writeFile(file, bytes);
    const [width, height] = (meta.orientation ?? 1) >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
    let date = input.date ?? null;
    if (!date) {
      try {
        const exifr = (await import("exifr")).default;
        const exif = await exifr.parse(input.path, ["DateTimeOriginal", "CreateDate"]);
        const d: unknown = exif?.DateTimeOriginal ?? exif?.CreateDate;
        if (d instanceof Date && !Number.isNaN(d.getTime())) date = d.toISOString().slice(0, 10);
      } catch {
        /* no date in the file */
      }
    }
    const row: FileRow = {
      hash,
      name: (input.name ?? path.basename(input.path)).slice(0, 300),
      file,
      width,
      height,
      date,
      credit: input.credit?.slice(0, 500) ?? null,
      page: input.page?.slice(0, 1000) ?? null,
      created_at: now(),
    };
    this.repo.db
      .prepare("INSERT OR REPLACE INTO then_now_files(hash,name,file,width,height,date,credit,page,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(row.hash, row.name, row.file, row.width, row.height, row.date, row.credit, row.page, row.created_at);
    return fileOf(row);
  }
  filePath(hash: string): string {
    const r = this.repo.db.prepare("SELECT file FROM then_now_files WHERE hash=?").get(hash) as { file: string } | undefined;
    if (!r) throw new Error("Archivo no encontrado.");
    return r.file;
  }

  // ----------------------------------------------------------------- images
  /** What the page shows and says about each image. Missing ones are left out (null). */
  images(sources: LayerSource[]): (ThenNowImage | null)[] {
    const assets = this.boards.items(sources.flatMap((s) => (s.kind === "asset" ? [s.assetId] : [])));
    return sources.map((s) => {
      if (s.kind === "file") {
        const r = this.repo.db.prepare("SELECT * FROM then_now_files WHERE hash=?").get(s.hash) as FileRow | undefined;
        if (!r) return null;
        return {
          source: s,
          url: `imago://thennow/file/${r.hash}`,
          width: r.width,
          height: r.height,
          label: yearLabel(r.date),
          caption: r.name.replace(/\.[a-z0-9]{2,5}$/i, ""),
          credit: r.credit ?? "",
        };
      }
      const item = assets.find((a) => a.assetId === s.assetId);
      if (!item) return null;
      return {
        source: s,
        url: `imago://asset/${item.assetId}/preview${item.revision ? "?v=" + encodeURIComponent(item.revision) : ""}`,
        width: item.width,
        height: item.height,
        label: yearLabel(item.date, item.year),
        caption: item.title,
        credit: `${item.databaseName} · ${item.title}`,
        place: this.place(item.rowId, item.databaseId),
      };
    });
  }
  /** The first located place of a record, to look for photographs taken there. */
  private place(rowId: string, databaseId: string) {
    const columns = this.repo.detail(databaseId).columns.filter((c) => c.type === "location");
    if (!columns.length) return null;
    const [row] = this.repo.hydrate([rowId]);
    for (const c of columns) {
      const v = decodeDatabaseLocation(row?.cells[c.id] ?? null);
      if (v && typeof v.latitude === "number" && typeof v.longitude === "number") return { latitude: v.latitude, longitude: v.longitude, name: v.name };
    }
    return null;
  }
  /** Where the renderer reads a layer from. */
  source(s: LayerSource): RenderSource {
    if (s.kind === "file") return { kind: "file", path: this.filePath(s.hash) };
    const asset = this.repo.asset(s.assetId) as { original_path: string; metadata_json: string };
    return { kind: "asset", path: asset.original_path, view: assetView(asset.metadata_json) };
  }
}
