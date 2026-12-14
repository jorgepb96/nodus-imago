import { useEffect, useRef, type CSSProperties } from "react";
import { decodeMultiSelect, type DatabaseColumn } from "../../shared/databases";
import { databasePropertyPlainText, decodeDatabaseLocation } from "../../shared/databaseProperties";
import type { RecordRow } from "../../shared/imago";
import { useT } from "../i18n";

function fieldValues(column: DatabaseColumn, raw: string | null): { id: string; label: string; color?: string | null }[] {
  if (!raw) return [];
  if (column.type === "select" || column.type === "status" || column.type === "multi_select") {
    const ids = column.type === "multi_select" ? decodeMultiSelect(raw) : [raw];
    return ids.flatMap((id) => {
      const option = column.options.find((candidate) => candidate.id === id);
      return option ? [option] : [];
    });
  }
  const label = column.type === "location" ? decodeDatabaseLocation(raw)?.name : databasePropertyPlainText(column.type, raw);
  return label ? [{ id: column.id, label }] : [];
}

export function ViewerStripFields({ fields, row, showNames }: { fields: DatabaseColumn[]; row: RecordRow; showNames: boolean }) {
  const t = useT();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.deltaX || !event.deltaY ||
        node.scrollWidth <= node.clientWidth) return;
      // Horizontal trackpad gestures scroll natively. Map a mouse wheel,
      // including Shift + wheel, when the platform delivers a vertical delta.
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? node.clientWidth : 1;
      node.scrollLeft += event.deltaY * unit;
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);

  return (
    <div
      className="viewer-strip-fields"
      ref={scroll}
      role="region"
      aria-label={t("Campos fijados")}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
        event.preventDefault();
        event.currentTarget.scrollLeft += event.key === "ArrowRight" ? 64 : -64;
      }}
    >
      <ul>
        {fields.map((column) => {
          const values = fieldValues(column, row.cells[column.id] ?? null);
          const detail = column.type === "location" ? databasePropertyPlainText(column.type, row.cells[column.id] ?? null)
            : values.map(({ label }) => label).join(", ");
          const label = `${column.name} · ${detail || t("Sin valor")}`;
          return (
            <li key={column.id} className="viewer-strip-field" data-tooltip={label} aria-label={showNames ? undefined : label}>
              {showNames && <span className="viewer-strip-field-name">{column.name}</span>}
              {values.length === 0 && <span className="viewer-strip-field-empty" aria-label={t("Sin valor")}>—</span>}
              {values.map(({ id, label, color }) => (
                <span key={id} className="viewer-strip-field-value"
                  style={color ? { "--field-color": color } as CSSProperties : undefined}>
                  {label}
                </span>
              ))}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
