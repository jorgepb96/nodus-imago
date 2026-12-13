// Selecting table cells as in a spreadsheet: drag across cells, click a
// column header for the whole column or the left edge of a row for the whole
// row; Shift extends the selection. The selection holds positions (row and
// shown column), so a column stays whole as more rows load.

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";

export type CellPoint = { row: number; col: number };
export type CellRange = { mode: "cells" | "rows" | "cols"; anchor: CellPoint; focus: CellPoint };
export type CellBounds = { r0: number; r1: number; c0: number; c1: number };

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

/** The click that ends a drag or a Shift+click must not open the cell's editor. */
function swallowNextClick() {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

export function useCellSelection(rowCount: number, colCount: number, resetKey: string) {
  const [range, setRange] = useState<CellRange | null>(null);
  const drag = useRef<{ mode: CellRange["mode"]; start: CellPoint; moved: boolean } | null>(null);
  useEffect(() => setRange(null), [resetKey]);
  useEffect(() => {
    const up = () => {
      const d = drag.current;
      drag.current = null;
      document.body.classList.remove("cell-selecting");
      if (d?.moved) swallowNextClick();
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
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
      swallowNextClick();
      if (range) extend(range.mode, point);
      else setRange({ mode: "cells", anchor: point, focus: point });
      return;
    }
    drag.current = { mode: "cells", start: point, moved: false };
    if (range) setRange(null);
  };
  /** Mouse down on a row's left edge: that row; dragging takes the rows passed. */
  const rowDown = (e: React.MouseEvent, row: number) => {
    if (e.button !== 0 || ownClick(e.target)) return;
    e.preventDefault();
    const point = { row, col: 0 };
    if (e.shiftKey && range) return extend("rows", point);
    drag.current = { mode: "rows", start: point, moved: true };
    setRange({ mode: "rows", anchor: point, focus: point });
  };
  /** A click on a column header: the whole column; Shift takes the columns between. */
  const headerClick = (e: React.MouseEvent, col: number) => {
    if (e.button !== 0 || ownClick(e.target)) return;
    const point = { row: 0, col };
    if (e.shiftKey && range) return extend("cols", point);
    const current = range;
    // A second click on the only column selected lets it go.
    if (current?.mode === "cols" && current.anchor.col === col && current.focus.col === col) setRange(null);
    else setRange({ mode: "cols", anchor: point, focus: point });
  };
  const cellEnter = (e: React.MouseEvent, point: CellPoint) => {
    const d = drag.current;
    if (!d || !(e.buttons & 1)) return;
    if (d.mode === "cells" && !d.moved && d.start.row === point.row && d.start.col === point.col) return;
    if (!d.moved || d.mode === "rows") {
      // The drag may have started in a cell's text field: leave it.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest(".data-table")) active.blur();
      window.getSelection()?.removeAllRanges();
      document.body.classList.add("cell-selecting");
    }
    d.moved = true;
    setRange({ mode: d.mode, anchor: d.start, focus: point });
  };
  const clear = useCallback(() => setRange(null), []);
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
