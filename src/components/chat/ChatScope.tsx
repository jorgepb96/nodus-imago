// What the chat reads, chosen in two header balloons: the databases, and the
// filtered views the user saved in them. A view chosen replaces its whole
// database: the chat reads only the records the view shows.
import { useRef, useState } from "react";
import { Database, Layers, ListFilter, ShieldCheck } from "lucide-react";
import type { DatabaseSummary } from "../../../shared/databases";
import type { SavedView } from "../../../shared/savedViews";
import { formatNumber, useT } from "../../i18n";
import { VIEW_INFO } from "../SavedViews";
import { BalloonSearch, HeaderBalloon, fold } from "./HeaderBalloon";

export function DatabasesBalloon({
  databases,
  selection,
  onChange,
  disabled,
}: {
  databases: DatabaseSummary[];
  selection: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = databases.filter((d) => selection.includes(d.id));
  const label = chosen.length === 1 ? chosen[0].name : chosen.length ? t("{n} bases de datos").replace("{n}", String(chosen.length)) : t("Bases de datos");
  const listed = databases.filter((d) => fold(d.name).includes(fold(query)));
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`chat-context-trigger ${open ? "is-open" : ""}`}
        data-testid="chat-context-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tooltip={t("Bases de datos que lee el chat")}
        onClick={() => setOpen(!open)}
      >
        <Layers size={15} />
        <span className="chat-context-label">{label}</span>
        <span className="chat-context-count">{chosen.length}</span>
      </button>
      <HeaderBalloon
        open={open}
        anchor={trigger}
        onClose={() => setOpen(false)}
        icon={<Layers size={18} />}
        title={t("Bases de datos")}
        meta={`${chosen.length}/${databases.length}`}
        testId="chat-context"
        width={400}
      >
        <p className="header-balloon-intro">{t("El chat solo lee las bases de datos que marques aquí.")}</p>
        {databases.length > 0 && <BalloonSearch value={query} onChange={setQuery} placeholder={t("Buscar bases de datos")} />}
        {listed.length > 0 && (
          <div className="header-balloon-checks" role="group" aria-label={t("Bases de datos del chat")}>
            {listed.map((database) => {
              const checked = selection.includes(database.id);
              return (
                <label key={database.id} className={`header-balloon-check ${checked ? "is-on" : ""} ${disabled ? "is-disabled" : ""}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange(event.target.checked ? [...selection, database.id] : selection.filter((id) => id !== database.id))
                    }
                  />
                  <Database size={14} />
                  <span>
                    <strong>{database.name}</strong>
                    <small>
                      {formatNumber(database.rowCount, 0)} {t("registros")}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {query && !listed.length && <p className="header-balloon-empty">{t("Ninguna base de datos coincide.")}</p>}
        {!chosen.length && <p className="chat-context-empty">{t("Elige al menos una base de datos.")}</p>}
        <p className="chat-context-note">
          <ShieldCheck size={14} />
          {t("Las cifras exactas se calculan con código que se ejecuta en un entorno aislado de este ordenador, sin acceso a tus archivos ni a internet. Al modelo se le envían el resumen de las bases de datos, los resultados de los cálculos y lo que consulte al investigar: fichas, fragmentos de los documentos e imágenes.")}
        </p>
      </HeaderBalloon>
    </>
  );
}

export function ViewsBalloon({
  databases,
  databaseIds,
  views,
  selection,
  onChange,
  onOpen,
  disabled,
  current,
}: {
  /** The filters on screen in the database beside the panel, unsaved. */
  current?: { filters: number; on: boolean; onChange: (on: boolean) => void } | null;
  databases: DatabaseSummary[];
  /** The databases the chat reads: only their views are offered. */
  databaseIds: string[];
  views: Record<string, SavedView[]>;
  selection: string[];
  onChange: (ids: string[]) => void;
  /** Reads the views again, in case some were saved meanwhile. */
  onOpen: () => void;
  disabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const groups = databaseIds
    .map((id) => ({ database: databases.find((d) => d.id === id), views: views[id] ?? [] }))
    .filter((g): g is { database: DatabaseSummary; views: SavedView[] } => !!g.database);
  const all = groups.flatMap((g) => g.views);
  const chosen = all.filter((v) => selection.includes(v.id));
  const count = chosen.length + (current?.on ? 1 : 0);
  const shown = groups
    .map((g) => ({ ...g, views: g.views.filter((v) => fold(`${v.name} ${g.database.name}`).includes(fold(query))) }))
    .filter((g) => g.views.length);
  const filters = (view: SavedView) => (view.criteria.filters?.length ?? 0) + (view.criteria.filterGroups?.length ?? 0);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`chat-views-trigger ${count ? "is-active" : ""}`}
        data-testid="chat-views-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={!databaseIds.length}
        data-tooltip={t("Vistas filtradas que lee el chat")}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        <ListFilter size={15} />
        <span className="chat-views-label">{t("Vistas")}</span>
        {count > 0 && <span className="chat-context-count">{count}</span>}
      </button>
      <HeaderBalloon
        open={open}
        anchor={trigger}
        onClose={() => setOpen(false)}
        icon={<ListFilter size={18} />}
        title={t("Vistas filtradas")}
        meta={count ? `${count}/${all.length + (current?.filters ? 1 : 0)}` : t("Bases completas")}
        testId="chat-views"
        width={420}
        footer={
          count > 0 ? (
            <>
              <span className="spacer" />
              <button
                type="button"
                className="header-balloon-link"
                disabled={disabled}
                onClick={() => {
                  onChange([]);
                  current?.onChange(false);
                }}
              >
                {t("Leer las bases completas")}
              </button>
            </>
          ) : undefined
        }
      >
        <p className="header-balloon-intro">
          {t("Marca una vista para que el chat lea solo los registros que muestra, en lugar de toda su base de datos.")}
        </p>
        {current && current.filters > 0 && (
          <div className="header-balloon-checks chat-views-current">
            <label className={`header-balloon-check ${current.on ? "is-on" : ""} ${disabled ? "is-disabled" : ""}`}>
              <input type="checkbox" checked={current.on} disabled={disabled} onChange={(event) => current.onChange(event.target.checked)} />
              <ListFilter size={14} />
              <span>
                <strong>{t("Filtros actuales")}</strong>
                <small>
                  {current.filters === 1 ? t("1 filtro") : t("{n} filtros").replace("{n}", String(current.filters))} ·{" "}
                  {t("los que ves ahora en la base de datos")}
                </small>
              </span>
            </label>
          </div>
        )}
        {all.length > 0 && <BalloonSearch value={query} onChange={setQuery} placeholder={t("Buscar vistas")} />}
        {shown.map(({ database, views: list }) => (
          <div key={database.id}>
            <p className="header-balloon-section-label">{database.name}</p>
            <div className="header-balloon-checks" role="group" aria-label={database.name}>
              {list.map((view) => {
                const checked = selection.includes(view.id);
                const Icon = VIEW_INFO[view.view]?.Icon ?? ListFilter;
                const n = filters(view);
                return (
                  <label key={view.id} className={`header-balloon-check ${checked ? "is-on" : ""} ${disabled ? "is-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={(event) =>
                        onChange(event.target.checked ? [...selection, view.id] : selection.filter((id) => id !== view.id))
                      }
                    />
                    <Icon size={14} />
                    <span>
                      <strong>{view.name}</strong>
                      <small>
                        {t(VIEW_INFO[view.view]?.label ?? "Vista")} ·{" "}
                        {n ? (n === 1 ? t("1 filtro") : t("{n} filtros").replace("{n}", String(n))) : t("Sin filtros")}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        {!all.length && !current?.filters && (
          <p className="header-balloon-empty">
            {t("Las bases de datos elegidas no tienen vistas guardadas. Crea una desde la base de datos, con sus filtros, y aparecerá aquí.")}
          </p>
        )}
        {query && all.length > 0 && !shown.length && <p className="header-balloon-empty">{t("Ninguna vista coincide.")}</p>}
      </HeaderBalloon>
    </>
  );
}
