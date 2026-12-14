import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { cellIsWritable } from "../../shared/cellClipboard";
import { decodeMultiSelect, encodeMultiSelect, type DatabaseColumn } from "../../shared/databases";
import { databasePropertyPlainText, decodeDatabaseLocation } from "../../shared/databaseProperties";
import type { RecordRow } from "../../shared/imago";
import { useLanguage, useT } from "../i18n";
import { CriteriaSelect } from "./CriteriaSelect";
import { sortOptions } from "./OptionEditMenu";
import type { Perform } from "./Properties";

const isSelection = (column: DatabaseColumn) => ["select", "status", "multi_select"].includes(column.type);

function fieldValues(column: DatabaseColumn, raw: string | null): { id: string; label: string; color?: string | null }[] {
  if (!raw) return [];
  if (isSelection(column)) {
    const ids = column.type === "multi_select" ? decodeMultiSelect(raw) : [raw];
    return ids.flatMap((id) => {
      const option = column.options.find((candidate) => candidate.id === id);
      return option ? [option] : [];
    });
  }
  const label = column.type === "location" ? decodeDatabaseLocation(raw)?.name : databasePropertyPlainText(column.type, raw);
  return label ? [{ id: column.id, label }] : [];
}

function FieldValue({ name, values, showNames }: {
  name: string;
  values: ReturnType<typeof fieldValues>;
  showNames: boolean;
}) {
  const t = useT();
  return (
    <>
      {showNames && <span className="viewer-strip-field-name">{name}</span>}
      {values.length === 0 && <span className="viewer-strip-field-empty" aria-label={t("Sin valor")}>—</span>}
      {values.map(({ id, label, color }) => (
        <span key={id} className="viewer-strip-field-value"
          style={color ? { "--field-color": color } as CSSProperties : undefined}>
          {label}
        </span>
      ))}
    </>
  );
}

function SelectionField({ column, row, showNames, perform, onChanged }: {
  column: DatabaseColumn;
  row: RecordRow;
  showNames: boolean;
  perform: Perform;
  onChanged: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  const [saved, setSaved] = useState<{ value: string | null; revision: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  // Show the saved choice while the viewer reloads the record.
  const raw = saved?.revision === row.updatedAt ? saved.value : row.cells[column.id] ?? null;
  const multiple = column.type === "multi_select";
  const values = fieldValues(column, raw);
  const noValue = t("Sin valor");
  const options = useMemo(() => {
    const choices = sortOptions(column.options, column.config.optionSort, language)
      .map(({ id, label, color }) => ({ value: id, label, color }));
    return multiple ? choices : [{ value: "", label: noValue, color: null }, ...choices];
  }, [column.options, column.config.optionSort, language, multiple, noValue]);
  const change = (ids: string[]) => {
    const value = multiple ? encodeMultiSelect(ids) : ids[0] || null;
    if (inFlight.current || value === raw) return;
    inFlight.current = true;
    setSaving(true);
    void perform(async () => {
      try {
        await window.imago.call("setCell", { rowId: row.id, columnId: column.id, value });
        setSaved({ value, revision: row.updatedAt });
        onChanged();
      } finally {
        inFlight.current = false;
        setSaving(false);
      }
    });
  };
  return (
    <li className="viewer-strip-field-editable" aria-busy={saving}>
      <CriteriaSelect
        label={column.name}
        popoverLabel={column.name}
        options={options}
        values={multiple ? decodeMultiSelect(raw) : [raw ?? ""]}
        onChange={change}
        multiple={multiple}
        triggerValue={
          <span className="viewer-strip-trigger-value" data-tooltip={`${column.name} · ${values.map(({ label }) => label).join(", ") || noValue}`}>
            <FieldValue name={column.name} values={values} showNames={showNames} />
          </span>
        }
      />
    </li>
  );
}

export function ViewerStripFields({ fields, row, showNames, perform, onChanged }: {
  fields: DatabaseColumn[];
  row: RecordRow;
  showNames: boolean;
  perform: Perform;
  onChanged: () => void;
}) {
  const t = useT();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest(".criteria-popover")) return;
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
        if (event.target !== event.currentTarget) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
        event.preventDefault();
        event.currentTarget.scrollLeft += event.key === "ArrowRight" ? 64 : -64;
      }}
    >
      <ul>
        {fields.map((column) => {
          if (isSelection(column) && cellIsWritable(column, row))
            return (
              <SelectionField
                key={`${row.id}:${column.id}`}
                column={column}
                row={row}
                showNames={showNames}
                perform={perform}
                onChanged={onChanged}
              />
            );
          const values = fieldValues(column, row.cells[column.id] ?? null);
          const detail = column.type === "location" ? databasePropertyPlainText(column.type, row.cells[column.id] ?? null)
            : values.map(({ label }) => label).join(", ");
          const label = `${column.name} · ${detail || t("Sin valor")}`;
          return (
            <li key={column.id} className="viewer-strip-field" data-tooltip={label} aria-label={showNames ? undefined : label}>
              <FieldValue name={column.name} values={values} showNames={showNames} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
