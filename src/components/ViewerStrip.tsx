// The strip under the image viewer: the photographs of the list the record
// was opened from (a database view, search results or linked records),
// around the one on screen. The list is read in batches as the
// researcher moves along it, so a long working session goes through the whole
// filter; records without images are passed over.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Loader2, Pin, SlidersHorizontal } from "lucide-react";
import { columnTypeDef, decodeMultiSelect, type DatabaseColumn, type DatabaseColumnType } from "../../shared/databases";
import type { RecordRow, SearchInput } from "../../shared/imago";
import { useT } from "../i18n";
import { CriteriaPopover } from "./CriteriaSelect";
import type { Perform } from "./Properties";
import { ViewerStripFields } from "./ViewerStripFields";
import { Thumbnail } from "./ui";

/** The list a record was opened from, and where it is in it. */
export type BrowseList = { index: number; total: number; label: string; revision?: number } &
  ({ input: SearchInput; rowIds?: never } | { rowIds: string[]; input?: never });
export type BrowseItem = { row: RecordRow; index: number; imageIndex?: number };
export type StripFilters = { tags: boolean; heritage: boolean };
type PendingBrowse = {
  databaseId: string;
  tags: { dictionaryId: string | null; revision: number } | null;
  heritage: { columnId: string | null } | null;
};
const BATCH = 100;
const inDirection = (item: BrowseItem, from: number, direction: 1 | -1, imageIndex?: number) =>
  (item.index - from) * direction > 0 || (item.index === from &&
    item.imageIndex !== undefined && imageIndex !== undefined && (item.imageIndex - imageIndex) * direction > 0);

export function readBrowseRows(browse: BrowseList, offset: number, limit: number): Promise<(RecordRow | null)[]> {
  return browse.rowIds
    ? window.imago.call("getRows", { ids: browse.rowIds.slice(offset, offset + limit) })
    : window.imago.call("search", { ...browse.input, offset, limit }).then((page) => page.rows);
}

/**
 * The records of a browse list, read in batches around the current one; and
 * the next or previous record with an image, reading further batches when
 * needed.
 */
export function useBrowse(browse: BrowseList | null | undefined, scope: PendingBrowse | null) {
  const key = browse ? JSON.stringify([browse.rowIds ?? browse.input, scope, scope?.heritage ? browse.revision : null]) : "";
  type Page = BrowseItem[] | null;
  const requests = useMemo(() => {
    return { key, running: new Map<number, Promise<Page>>() };
  }, [key]);
  const [cache, setCache] = useState(() => ({ requests, pages: new Map<number, Page>() }));
  if (cache.requests !== requests) setCache({ requests, pages: new Map() });
  const { pages } = cache;
  const active = useRef<typeof requests | null>(null);
  useLayoutEffect(() => {
    active.current = requests;
    return () => { active.current = null; };
  }, [requests]);
  const batch = useCallback(
    (n: number, retry = false): Promise<Page> => {
      if (active.current !== requests || !browse || n < 0 || n * BATCH >= browse.total) return Promise.resolve(null);
      const done = pages.get(n);
      if (done !== undefined && !(retry && done === null)) return Promise.resolve(done);
      const running = requests.running.get(n);
      if (running) return running;
      const remember = (items: Page) => {
        if (active.current === requests) setCache((current) => current.requests === requests
          ? { requests, pages: new Map(current.pages).set(n, items) } : current);
        return items;
      };
      const offset = n * BATCH;
      const request = readBrowseRows(browse, offset, BATCH)
        .then(async (rows) => {
          const candidates = rows.flatMap((row, i): BrowseItem[] => {
            if (!row?.images.length || (scope && row.databaseId !== scope.databaseId)) return [];
            const columnId = scope?.heritage?.columnId;
            if (columnId && decodeMultiSelect(row.cells[columnId] ?? null).length) return [];
            return [{ row, index: offset + i }];
          });
          if (!scope || !candidates.length) return remember(candidates);
          const pendingIds = scope.tags ? new Set(await window.imago.call("visualTagPending", {
            databaseId: scope.databaseId, dictionaryId: scope.tags.dictionaryId, rowIds: candidates.map(({ row }) => row.id),
          })) : null;
          return remember(candidates.flatMap(({ row, index }) => row.images.flatMap((asset, imageIndex) =>
            !pendingIds || pendingIds.has(asset.id) ? [{ row, index, imageIndex }] : [],
          )));
        })
        .catch(() => scope ? remember(null) : null)
        .finally(() => requests.running.delete(n));
      requests.running.set(n, request);
      return request;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [requests, pages, browse?.total],
  );
  // The current batch is read, and the next or previous one near its edges.
  const index = browse?.index ?? 0;
  useEffect(() => {
    if (!browse) return;
    const n = Math.floor(index / BATCH);
    void batch(n);
    if (index % BATCH >= BATCH - 20) void batch(n + 1);
    if (index % BATCH < 20) void batch(n - 1);
  }, [browse, index, batch]);
  /** The next (1) or previous (-1) record with an image from `from`, or null at the end of the list. */
  const step = useCallback(
    async (from: number, direction: 1 | -1, imageIndex?: number): Promise<BrowseItem | null> => {
      if (!browse) return null;
      for (let n = Math.floor(from / BATCH); n >= 0 && n * BATCH < browse.total; n += direction) {
        const items = await batch(n);
        if (!items || active.current !== requests) return null;
        const choices = direction === 1 ? items : [...items].reverse();
        const next = choices.find((item) => inDirection(item, from, direction, imageIndex));
        if (next) return next;
      }
      return null;
    },
    [browse, batch, requests],
  );
  // Everything read so far, in list order: the strip draws it.
  const current = Math.floor(index / BATCH);
  const ready = !!pages.get(current);
  let first = current, last = current;
  while (pages.get(first - 1)) first--;
  while (pages.get(last + 1)) last++;
  const items = useMemo(() => {
    const shown: BrowseItem[] = [];
    for (let n = first; n <= last; n++) shown.push(...(pages.get(n) ?? []));
    return shown;
  }, [first, last, pages]);
  const before = ready && first > 0;
  const after = ready && !!browse && (last + 1) * BATCH < browse.total;
  const more = (direction: 1 | -1) => void batch(direction === 1 ? last + 1 : first - 1);
  const canStep = (direction: 1 | -1, imageIndex?: number) =>
    (direction === 1 ? after : before) || items.some((item) => inDirection(item, index, direction, imageIndex));
  const failedBatches = (ready ? [first - 1, last + 1] : [current]).filter((n) => pages.get(n) === null);
  const retry = failedBatches.length ? () => {
    for (const n of failedBatches) void batch(n, true);
  } : undefined;
  return { key, items, step, more, before, after, ready, canStep, retry };
}

const PINNABLE_TYPES = new Set<DatabaseColumnType>(["select", "multi_select", "status", "date", "historical_date", "time", "location", "number"]);

function readPinnedFields(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(stored)) return [...new Set(stored.filter((id): id is string => typeof id === "string"))];
  } catch {
    // The preference is optional if storage is unavailable.
  }
  return [];
}

export function ViewerStrip({
  browse,
  items,
  row,
  columns,
  perform,
  onChanged,
  currentAssetId,
  queued,
  filters,
  onFilterChange,
  before,
  after,
  ready,
  onRetry,
  onOpen,
  onStep,
  canStep,
  onMore,
}: {
  browse: BrowseList;
  items: BrowseItem[];
  row: RecordRow;
  columns: DatabaseColumn[];
  perform: Perform;
  onChanged: () => void;
  currentAssetId: string | undefined;
  /** Images waiting in an AI tag queue or being analysed. */
  queued?: ReadonlySet<string>;
  filters: StripFilters;
  onFilterChange: (filter: keyof StripFilters, enabled: boolean) => void;
  before: boolean;
  after: boolean;
  ready: boolean;
  onRetry: (() => void) | undefined;
  onOpen: (item: BrowseItem) => void;
  /** The next (1) or previous (-1) photograph of the list, as the arrow keys. */
  onStep: (direction: 1 | -1) => void;
  canStep: (direction: 1 | -1) => boolean;
  /** Read the next (1) or previous (-1) batch: the strip reached an end. */
  onMore: (direction: 1 | -1) => void;
}) {
  const t = useT();
  const list = useRef<HTMLOListElement>(null);
  const optionsTrigger = useRef<HTMLButtonElement>(null);
  const firstFilter = useRef<HTMLInputElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const pinnedKey = `imago.viewerStripFields.${row.databaseId}`;
  const fieldNamesKey = `imago.viewerStripFieldNames.${row.databaseId}`;
  const [pinnedIds, setPinnedIds] = useState(() => readPinnedFields(pinnedKey));
  const [showFieldNames, setShowFieldNames] = useState(() => {
    try {
      return localStorage.getItem(fieldNamesKey) !== "0";
    } catch {
      return true;
    }
  });
  const pinnable = columns.filter((column) => PINNABLE_TYPES.has(column.type));
  const pinned = pinnedIds.flatMap((id) => {
    const column = pinnable.find((candidate) => candidate.id === id);
    return column ? [column] : [];
  });
  const togglePinned = (id: string, checked: boolean) => {
    const next = checked ? [...pinnedIds, id] : pinnedIds.filter((current) => current !== id);
    setPinnedIds(next);
    try {
      localStorage.setItem(pinnedKey, JSON.stringify(next));
    } catch {
      // Keep the current viewer's selection even when storage is unavailable.
    }
  };
  const changeFieldNames = (show: boolean) => {
    setShowFieldNames(show);
    try {
      localStorage.setItem(fieldNamesKey, show ? "1" : "0");
    } catch {
      // The display preference stays available for this viewer.
    }
  };
  const currentRowId = row.id;
  const filterCount = Number(filters.tags) + Number(filters.heritage);
  const filtered = filterCount > 0;
  const activePosition = items.findIndex((item) => item.imageIndex === undefined
    ? item.row.id === currentRowId : item.row.images[item.imageIndex]?.id === currentAssetId);
  useEffect(() => {
    if (optionsOpen) firstFilter.current?.focus();
  }, [optionsOpen]);
  // The record on screen stays in view, centred.
  useLayoutEffect(() => {
    const node = list.current?.querySelector<HTMLElement>(".viewer-strip-item.is-current");
    node?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
  }, [currentRowId, currentAssetId, items.length]);
  useEffect(() => {
    if (!filtered || !ready || items.length >= 8) return;
    if (before) onMore(-1);
    if (after) onMore(1);
  }, [filtered, ready, items.length, before, after, onMore]);
  return (
    <nav className="viewer-strip" aria-label={browse.label} data-testid="viewer-strip">
      <div className="viewer-strip-head">
        <div className="viewer-strip-position">
          <span className="viewer-strip-label">{browse.label}</span>
          <span className="viewer-strip-count" data-testid="viewer-strip-count">
            {filtered ? items.length === 1 ? t("1 foto pendiente") : t("{n} fotos pendientes").replace("{n}", items.length.toLocaleString())
              : <>{(browse.index + 1).toLocaleString()} / {browse.total.toLocaleString()}</>}
          </span>
        </div>
        <div className="viewer-strip-navigation">
          <button
            type="button"
            aria-label={t("Foto anterior")}
            aria-keyshortcuts="ArrowLeft"
            data-tooltip={t("Foto anterior (←)")}
            disabled={filtered ? !canStep(-1) : browse.index <= 0}
            onClick={() => onStep(-1)}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </button>
          <span data-tooltip={t("← y → cambian de foto; ↑ y ↓ recorren las etiquetas, anotaciones o elementos de patrimonio de la pestaña abierta.")}>
            {t("Usa las flechas del teclado")}
          </span>
          <button
            type="button"
            aria-label={t("Foto siguiente")}
            aria-keyshortcuts="ArrowRight"
            data-tooltip={t("Foto siguiente (→)")}
            data-testid="viewer-strip-next"
            disabled={filtered ? !canStep(1) : browse.index >= browse.total - 1}
            onClick={() => onStep(1)}
          >
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="viewer-strip-actions">
          {pinned.length > 0 && (
            <ViewerStripFields fields={pinned} row={row} showNames={showFieldNames} perform={perform} onChanged={onChanged} />
          )}
          <button
            type="button"
            ref={optionsTrigger}
            className={`viewer-strip-options${filtered ? " is-on" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={optionsOpen}
            data-testid="viewer-strip-options"
            onClick={() => setOptionsOpen((open) => !open)}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            {t("Opciones")}
            {filtered && <span className="viewer-side-tab-count">{filterCount}</span>}
          </button>
        </div>
        {optionsOpen && (
          <CriteriaPopover anchor={optionsTrigger} onClose={() => setOptionsOpen(false)} width={320} placement="top-end"
            label={t("Opciones de la tira de fotos")} className="viewer-strip-options-menu">
            <label className="viewer-strip-switch viewer-strip-pending" data-tooltip={t("Muestra las fotos que no tienen etiquetas validadas ni se han marcado como revisadas. Se aplica al diccionario activo.")}>
              <input ref={firstFilter} type="checkbox" role="switch" checked={filters.tags} onChange={(event) => onFilterChange("tags", event.target.checked)} />
              {t("Solo fotos sin revisar en Etiquetas")}
            </label>
            <label className="viewer-strip-switch viewer-strip-pending" data-tooltip={t("Muestra las fotos cuya ficha está vacía en la propiedad de patrimonio seleccionada.")}>
              <input type="checkbox" role="switch" checked={filters.heritage} onChange={(event) => onFilterChange("heritage", event.target.checked)} />
              {t("Solo fotos sin patrimonio")}
            </label>
            <fieldset className="viewer-strip-pin-picker">
              <legend><Pin size={13} aria-hidden="true" />{t("Fijar campos en la barra")}</legend>
              {pinnable.length > 0 && (
                <label className="viewer-strip-switch">
                  <input type="checkbox" role="switch" checked={showFieldNames} onChange={(event) => changeFieldNames(event.target.checked)} />
                  {t("Mostrar nombres de las propiedades")}
                </label>
              )}
              {pinnable.length === 0 && <p>{t("Esta base no tiene campos que se puedan fijar.")}</p>}
              {pinnable.map((column) => (
                <label key={column.id} className="viewer-strip-pin-choice">
                  <input type="checkbox" aria-label={column.name} checked={pinnedIds.includes(column.id)}
                    onChange={(event) => togglePinned(column.id, event.target.checked)} />
                  <span>{column.name}</span>
                  <small aria-hidden="true">{t(columnTypeDef(column.type).label)}</small>
                </label>
              ))}
            </fieldset>
          </CriteriaPopover>
        )}
      </div>
      <ol
        ref={list}
        className="viewer-strip-items"
        onScroll={(e) => {
          // Near either end, the next batch of the list.
          const el = e.currentTarget;
          if (el.scrollLeft + el.clientWidth > el.scrollWidth - 400 && after) onMore(1);
          if (el.scrollLeft < 400 && before) onMore(-1);
        }}
      >
        {filtered && (onRetry || items.length === 0) && (
          <li className="viewer-strip-empty">
            <span role="status">{t(onRetry ? "No se pudieron cargar las fotos pendientes." : !ready || before || after
              ? "Buscando fotos pendientes…" : "No quedan fotos pendientes en esta lista.")}</span>
            {onRetry && <button type="button" onClick={onRetry}>{t("Reintentar")}</button>}
          </li>
        )}
        {items.map((item, position) => {
          const asset = item.row.images[item.imageIndex ?? 0];
          const active = item.imageIndex === undefined ? item.row.id === currentRowId : asset?.id === currentAssetId;
          const name = item.imageIndex === undefined || item.row.images.length === 1
            ? item.row.title : `${item.row.title} · ${asset?.fileName ?? item.imageIndex + 1}`;
          const waiting = !!queued?.size && (item.imageIndex === undefined
            ? item.row.images.some((image) => queued.has(image.id)) : !!asset && queued.has(asset.id));
          const label = waiting ? `${name} · ${t("En la cola de IA")}` : name;
          return (
            <li key={item.imageIndex === undefined ? item.row.id : asset.id}>
              <button
                type="button"
                className={"viewer-strip-item" + (active ? " is-current" : "")}
                aria-current={active ? "true" : undefined}
                aria-label={label}
                data-tooltip={label}
                data-testid="viewer-strip-item"
                onClick={() => onOpen(item)}
              >
                <Thumbnail id={asset?.id} revision={asset?.revision} alt={name}
                  eager={activePosition >= 0 && Math.abs(position - activePosition) <= 8} fetchPriority="low" />
                {waiting && <i className="viewer-strip-queued" aria-hidden="true"><Loader2 size={18} className="spin" /></i>}
                <span>{name}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
