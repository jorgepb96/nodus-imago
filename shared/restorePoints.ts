// Restore points: the collection's database as it was right before an
// operation the history cannot undo. Shared so the window can describe them.

export const RESTORE_POINT_ACTIONS = [
  "deleteDatabase",
  "deleteColumn",
  "convertColumn",
  "deleteRows",
  "deleteImages",
  "saveOptions",
  "valueMerge",
  "importImages",
  "reassignImages",
  "restore",
] as const;
export type RestorePointAction = (typeof RESTORE_POINT_ACTIONS)[number];

export type RestorePoint = {
  id: string;
  createdAt: string;
  /** What was about to happen. */
  action: RestorePointAction;
  /** The property, database or point it was about («Tema»); user data, not translated. */
  subject: string | null;
  /** The database it happened in. */
  database: string | null;
  /** How many records or images it touched. */
  count: number | null;
  bytes: number;
  compressed: boolean;
};

/** What each point says, in Spanish (the window translates it); {s} subject, {d} database, {n} count. */
export const RESTORE_POINT_LABELS: Record<RestorePointAction, string> = {
  deleteDatabase: "Antes de eliminar la base de datos «{s}»",
  deleteColumn: "Antes de eliminar la propiedad «{s}» de «{d}»",
  convertColumn: "Antes de cambiar el tipo de la propiedad «{s}» de «{d}»",
  deleteRows: "Antes de eliminar {n} registros de «{d}»",
  deleteImages: "Antes de eliminar {n} imágenes",
  saveOptions: "Antes de quitar opciones de la propiedad «{s}» de «{d}»",
  valueMerge: "Antes de unificar valores de la propiedad «{s}» de «{d}»",
  importImages: "Antes de importar {n} imágenes en «{d}»",
  reassignImages: "Antes de mover {n} imágenes a otro registro",
  restore: "Antes de volver a un punto de restauración",
};
