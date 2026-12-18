// What every group of MCP tools shares: the context they run in, how they
// answer and refuse, and the lookups that turn the names a model gives into
// Imago's ids. tools.ts builds one kit per session and hands it to each group.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DatabaseColumn, DatabaseDetail } from "../../shared/databases";
import type { CalcOutcome } from "../../shared/chat";
import type { PropertyFilter, RecordRow, SearchInput } from "../../shared/imago";
import type { ApiProvider, ProviderModel } from "../../shared/aiConfig";
import type { AgreementResult } from "../../shared/agreement";
import type { StatSpec } from "../../shared/statistics";
import { optionKey, type McpAccess, type McpActivity } from "../../shared/mcp";

/**
 * Commands answered by the main process (they need the network, the keys or a
 * hidden window) that a tool may use. Nothing about keys, settings, backups or
 * the MCP server itself is here, so no tool can reach it.
 */
export const MCP_DESKTOP_COMMANDS = [
  "authoritySearch",
  "imageModelCatalog",
  "platesExport",
  "restorationRun",
  "upscaleApiCatalog",
  "upscaleServicesStatus",
  "visualTagModels",
  "visualTagQueue",
] as const;
export type McpDesktopCommand = (typeof MCP_DESKTOP_COMMANDS)[number];

export interface ImagoMcpContext {
  /** A service command (the worker in the app, the service itself in tests). */
  call: (command: string, input?: unknown) => Promise<any>;
  /** The access the user has granted now. */
  access: () => McpAccess;
  /** Data changed: the window refreshes what it shows. */
  changed: () => void;
  /** Runs code over the data in the isolated calculation process. */
  calc?: (code: string, json: string, timeoutMs: number) => Promise<CalcOutcome>;
  version: string;
  activity?: (entry: McpActivity) => void;
  /**
   * AI providers, which live in the main process beside the keys: which
   * providers have a key saved, and a provider's catalogue of models.
   */
  ai?: {
    keyStatus: () => { encryptionAvailable: boolean; providers: Record<string, boolean> } | Promise<{ encryptionAvailable: boolean; providers: Record<string, boolean> }>;
    listModels: (provider: ApiProvider) => Promise<ProviderModel[]>;
  };
  /** A command of the main process; «saveTo» stands for the file a dialog would ask for. */
  desktop?: (command: McpDesktopCommand, input: unknown, saveTo?: string) => Promise<any>;
}

/** A refusal the model can act on (a wrong name, a missing permission). */
export class ToolError extends Error {}

export const MAX_TEXT = 4000;
export const clip = (value: unknown) =>
  typeof value === "string" && value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + "…" : value;

export function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value ?? null, null, 1) }] };
}
export function failure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }], isError: true };
}

export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
export const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

export const databaseRef = z.string().min(1).max(300).describe("Database id, short id (DB-XXXX) or exact name.");
export const propertyRef = z.string().min(1).max(300).describe("Property id or exact name.");
export const idRef = z.string().min(1).max(200);
export const regionSchema = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) })
  .describe("A region as fractions (0–1) of the image as shown; x and y are its top left corner.");

export interface ToolKit {
  server: McpServer;
  ctx: ImagoMcpContext;
  /** The session can write: only then are the write tools listed. */
  writing: boolean;
  /** A service command, with the same validation as the window's. */
  run: (command: string, input?: unknown) => Promise<any>;
  handler: <A>(name: string, kind: McpAccess, fn: (args: A) => Promise<unknown>, raw?: boolean) => (args: A) => Promise<any>;
  resolveDatabase: (ref: string) => Promise<DatabaseDetail>;
  resolveProperty: (detail: DatabaseDetail, ref: string) => DatabaseColumn;
  getRecord: (id: string) => Promise<RecordRow>;
  /** The records of a call: filters, text search and a saved view. */
  viewSearch: (detail: DatabaseDetail, args: any) => Promise<{ input: SearchInput }>;
  fetchAll: (input: SearchInput) => Promise<RecordRow[]>;
  compileFilters: (detail: DatabaseDetail, filters: any) => PropertyFilter[];
  statisticSpec: (detail: DatabaseDetail, args: any) => StatSpec;
  runAgreement: (detail: DatabaseDetail, args: any) => Promise<AgreementResult>;
  /** Input fields shared with the tools that read. */
  shapes: { filters: z.ZodTypeAny; filterLogic: z.ZodTypeAny; view: z.ZodTypeAny; statistic: z.ZodRawShape; agreement: z.ZodRawShape };
}

/** A command of the main process, refused where there is none (tests). */
export async function desktop(kit: ToolKit, command: McpDesktopCommand, input: unknown, saveTo?: string): Promise<any> {
  if (!kit.ctx.desktop) throw new ToolError("Esta función solo está disponible en la aplicación.");
  return kit.ctx.desktop(command, input, saveTo);
}

/** An option of a property, by id or by label. */
export function optionOf(column: DatabaseColumn, ref: string) {
  const option = column.options.find((o) => o.id === ref) ?? column.options.find((o) => optionKey(o.label) === optionKey(ref));
  if (!option) throw new ToolError(`«${column.name}» no tiene el valor «${ref}».`);
  return option;
}

/** The record an image belongs to. */
export async function imageRecord(kit: ToolKit, imageId: string): Promise<RecordRow> {
  const rowId: string | null = await kit.run("_mcpImageOwner", { id: imageId });
  if (!rowId) throw new ToolError(`No existe la imagen «${imageId}».`);
  return kit.getRecord(rowId);
}

/** The saved item a name or id points to. */
export function savedItem<T extends { id: string; name: string }>(list: T[], ref: string, what: string): T {
  const found = list.find((s) => s.id === ref) ?? list.find((s) => optionKey(s.name) === optionKey(ref));
  if (!found) throw new ToolError(`No existe ${what} «${ref}».${list.length ? ` Hay: ${list.slice(0, 40).map((s) => `«${s.name}»`).join(", ")}.` : ""}`);
  return found;
}
