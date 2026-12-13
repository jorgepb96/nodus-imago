// Selecting table cells as in a spreadsheet: drag across cells, click a
// column header for the whole column or the left edge of a row for the whole
// row; Shift extends the selection. The selection holds positions (row and
// shown column), so a column stays whole as more rows load.

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { edgeSpeed } from "./edgeScroll";

export type CellPoint = { row: number; col: number };
export type CellRange = { mode: "cells" | "rows" | "cols"; anchor: CellPoint; focus: CellPoint };
export type CellBounds = { r0: number; r1: number; c0: number; c1: number };
type Cursor = { x: number; y: number };
type CellDrag = {
  mode: "cells" | "rows";
  start: CellPoint;
  focus: CellPoint | null;
  origin: Cursor;
};

export function rangeBounds(range: CellRange, rowCount: number, colCount: number): CellBounds | null {
  if (!rowCount || !colCount) return null;
  const rows = range.mode === "cols" ? [0, rowCount - 1] : [range.anchor.row, range.focus.row].sort((a, b) => a - b),
    cols = range.mode === "rows" ? [0, colCount - 1] : [range.anchor.col, range.focus.col].sort((a, b) => a - b);
  const r0 = Math.max(0, rows[0]),
    r1 = Math.min(rowCount - 1, rows[1]),
    c0 = Math.max(0, cols[0]),
    c1 = Math.min(colCount - 1, cols[1]);
  return r0 > r1 || c0 > c1 ? null : { r0, r1, c0, c1 };
}

/**
 * Clicks inside these keep their own meaning and never start a selection.
 * Text fields do not count: a drag that leaves the field selects cells.
 */
const OWN_CLICKS = "input[type='checkbox'], input[type='radio'], select, [contenteditable='true'], .column-resize, .column-ai-button";
const ownClick = (target: EventTarget) => target instanceof Element && !!target.closest(OWN_CLICKS);

/** Whether typing goes to a field (or an open editor), not to the table. */
export function typingElsewhere(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && !["checkbox", "radio", "button"].includes((el as HTMLInputElement).type);
}

const leaveCellEditor = () => {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest(".data-table") && typingElsewhere()) active.blur();
};

/** The click that ends a drag or a Shift+click must not open the cell's editor. */
function swallowNextClick() {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

const inside = (value: number, start: number, end: number) =>
  Math.min(Math.max(value, start + 1), end - 1);
const scrollStep = (speed: number) =>
  speed && Math.sign(speed) * Math.max(1, Math.round(Math.abs(speed)));

/** Recheck the cell under a stationary mouse after either scroller moves. */
function scrollSelection(
  box: HTMLDivElement,
  workspace: HTMLElement,
  cursor: Cursor,
  drag: CellDrag,
): { point?: CellPoint; scrolling: boolean } {
  const table = box.querySelector("table");
  const body = table?.tBodies[0];
  const headers = table?.tHead?.rows[0];
  if (!body?.rows.length || !headers) return { scrolling: false };

  const boxRect = box.getBoundingClientRect();
  const workspaceRect = workspace.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();
  const viewportTop = Math.max(0, workspaceRect.top);
  const scrollbar = box.nextElementSibling;
  const viewportBottom = Math.min(
    window.innerHeight,
    workspaceRect.top + workspace.clientHeight,
    scrollbar?.classList.contains("sticky-scrollbar") && !scrollbar.classList.contains("is-idle")
      ? scrollbar.getBoundingClientRect().top
      : Infinity,
  );
  const top = Math.max(viewportTop, bodyRect.top);
  const bottom = Math.min(viewportBottom, bodyRect.bottom);
  const left = Math.max(
    boxRect.left,
    (headers.querySelector(".frozen-edge") ?? headers.cells[0]).getBoundingClientRect().right,
  );
  const right = Math.min(boxRect.right, headers.cells[headers.cells.length - 1].getBoundingClientRect().left);
  if (bottom - top < 2 || right - left < 2) return { scrolling: false };

  const dx = drag.mode === "cells" && Math.abs(cursor.x - drag.origin.x) >= 4
    ? scrollStep(edgeSpeed(cursor.x, left, right, 48, 20))
    : 0;
  const dy = Math.abs(cursor.y - drag.origin.y) >= 4
    ? scrollStep(edgeSpeed(cursor.y, top, bottom, 56, 22))
    : 0;
  const beforeX = box.scrollLeft;
  const beforeY = workspace.scrollTop;
  if (dx) box.scrollLeft += dx;
  if ((dy < 0 && bodyRect.top < viewportTop) || (dy > 0 && bodyRect.bottom > viewportBottom))
    workspace.scrollTop += dy;
  const movedX = box.scrollLeft !== beforeX;
  const movedY = workspace.scrollTop - beforeY;
  if (!movedX && !movedY) return { scrolling: false };

  // The gutter, frozen columns and action buttons can cover scrolled cells.
  const x = drag.mode === "rows" || !movedX
    ? inside(cursor.x, boxRect.left, right)
    : inside(cursor.x, left, right);
  const y = inside(
    cursor.y,
    Math.max(viewportTop, bodyRect.top - movedY),
    Math.min(viewportBottom, bodyRect.bottom - movedY),
  );
  const cell = document.elementsFromPoint(x, y)
    .find((element): element is HTMLTableCellElement =>
      element instanceof HTMLTableCellElement && element.parentElement?.parentElement === body,
    );
  const row = cell?.parentElement;
  const point = cell && row instanceof HTMLTableRowElement
    ? { row: row.sectionRowIndex, col: Math.max(0, cell.cellIndex - 1) }
    : undefined;
  return { point, scrolling: true };
}

export function useCellSelection(
  rowCount: number,
  colCount: number,
  resetKey: string,
  scrollBox: React.RefObject<HTMLDivElement>,
) {
  const [range, setRange] = useState<CellRange | null>(null);
  const drag = useRef<CellDrag | null>(null);
  const focusDrag = useCallback((d: CellDrag, point: CellPoint) => {
    if (d.mode === "rows") point = { row: point.row, col: 0 };
    const last = d.focus ?? d.start;
    if (last.row === point.row && last.col === point.col) return;
    if (!d.focus || d.mode === "rows") {
      leaveCellEditor();
      window.getSelection()?.removeAllRanges();
      document.body.classList.add("cell-selecting");
    }
    d.focus = point;
    setRange({ mode: d.mode, anchor: d.start, focus: point });
  }, []);
  useEffect(() => setRange(null), [resetKey]);
  useEffect(() => {
    let cursor: Cursor | null = null;
    let frame = 0;
    const pause = () => {
      cursor = null;
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const stop = () => {
      pause();
      drag.current = null;
      document.body.classList.remove("cell-selecting");
    };
    const up = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const selected = drag.current?.focus;
      stop();
      if (selected) swallowNextClick();
    };
    const tick = () => {
      frame = 0;
      const d = drag.current;
      const box = scrollBox.current;
      const workspace = box?.closest<HTMLElement>(".workspace");
      if (!d || !cursor || !box || !workspace) return;
      const { point, scrolling } = scrollSelection(box, workspace, cursor, d);
      if (point) focusDrag(d, point);
      if (scrolling) frame = requestAnimationFrame(tick);
    };
    const move = (event: MouseEvent) => {
      if (!drag.current) return;
      if (!(event.buttons & 1)) return stop();
      cursor = { x: event.clientX, y: event.clientY };
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const leave = (event: MouseEvent) => {
      if (!event.relatedTarget) pause();
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
    window.addEventListener("mouseout", leave);
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", up, true);
      window.removeEventListener("mouseout", leave);
      window.removeEventListener("blur", stop);
    };
  }, [focusDrag, resetKey, scrollBox]);
  const bounds = range ? rangeBounds(range, rowCount, colCount) : null;
  const extend = (mode: CellRange["mode"], point: CellPoint) => {
    setRange(range ? { mode: range.mode === mode ? mode : "cells", anchor: range.anchor, focus: point } : { mode, anchor: point, focus: point });
  };
  /** Mouse down on a cell: a drag selects; Shift+click extends the selection. */
  const cellDown = (e: React.MouseEvent, point: CellPoint) => {
    if (e.button !== 0 || ownClick(e.target)) return;
    // Shift+click: from the selection to this cell, or this cell alone
    // (a plain click opens the cell's editor).
    if (e.shiftKey) {
      e.preventDefault();
      leaveCellEditor();
      swallowNextClick();
      if (range) extend(range.mode, point);
      else setRange({ mode: "cells", anchor: point, focus: point });
      return;
    }
    drag.current = { mode: "cells", start: point, focus: null, origin: { x: e.clientX, y: e.clientY } };
    if (range) setRange(null);
  };
  /** Mouse down on a row's left edge: that row; dragging takes the rows passed. */
  const rowDown = (e: React.MouseEvent, row: number) => {
    if (e.button !== 0 || ownClick(e.target)) return;
    e.preventDefault();
    leaveCellEditor();
    const point = { row, col: 0 };
    if (e.shiftKey && range) return extend("rows", point);
    drag.current = { mode: "rows", start: point, focus: point, origin: { x: e.clientX, y: e.clientY } };
    setRange({ mode: "rows", anchor: point, focus: point });
  };
  /** A click on a column header: the whole column; Shift takes the columns between. */
  const headerClick = (e: React.MouseEvent, col: number) => {
    if (e.button !== 0 || ownClick(e.target)) return;
    leaveCellEditor();
    const point = { row: 0, col };
    if (e.shiftKey && range) return extend("cols", point);
    const current = range;
    // A second click on the only column selected lets it go.
    if (current?.mode === "cols" && current.anchor.col === col && current.focus.col === col) setRange(null);
    else setRange({ mode: "cols", anchor: point, focus: point });
  };
  const cellEnter = (e: React.MouseEvent, point: CellPoint) => {
    const d = drag.current;
    if (d && (e.buttons & 1)) focusDrag(d, point);
  };
  const clear = useCallback(() => {
    drag.current = null;
    document.body.classList.remove("cell-selecting");
    setRange(null);
  }, []);
  const inRange = (row: number, col: number) =>
    !!bounds && row >= bounds.r0 && row <= bounds.r1 && col >= bounds.c0 && col <= bounds.c1;
  /** The class for a cell: selected, with an outline on the selection's edges. */
  const cellClass = (row: number, col: number) => {
    if (!inRange(row, col)) return "";
    return (
      " cell-selected" +
      (row === bounds!.r0 ? " sel-top" : "") +
      (row === bounds!.r1 ? " sel-bottom" : "") +
      (col === bounds!.c0 ? " sel-left" : "") +
      (col === bounds!.c1 ? " sel-right" : "")
    );
  };
  const rowSelected = (row: number) => !!bounds && bounds.c0 === 0 && bounds.c1 === colCount - 1 && row >= bounds.r0 && row <= bounds.r1;
  const colSelected = (col: number) => !!bounds && bounds.r0 === 0 && bounds.r1 === rowCount - 1 && col >= bounds.c0 && col <= bounds.c1;
  return { range, bounds, clear, cellDown, rowDown, headerClick, cellEnter, cellClass, rowSelected, colSelected };
}
