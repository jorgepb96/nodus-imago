// Passages of the attached documents that answer a search, above the records
// it finds: the record and the pages of each, the words found marked, and a
// way to read on in the document from that page.
import { useEffect, useMemo, useState } from "react";
import { BookOpen, FileText } from "lucide-react";
import type { Passage, PassagePage } from "../../shared/documents";
import { Button, Spinner } from "./ui";
import { DocumentReader } from "./DocumentProperty";
import { useT } from "../i18n";

const FIRST = 6,
  STEP = 12,
  SNIPPET = 360;

/** Words of the query worth marking in a passage. */
function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))];
}
const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A window of the passage around the first word found, with the words marked. */
export function passageSnippet(text: string, words: string[]): { before: boolean; parts: { text: string; hit: boolean }[]; after: boolean } {
  const folded = fold(text);
  const first = words.map((w) => folded.indexOf(fold(w))).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  let start = Math.max(0, first - SNIPPET / 3);
  if (start > 0) start = text.indexOf(" ", start) + 1 || start;
  let end = Math.min(text.length, start + SNIPPET);
  if (end < text.length) end = text.lastIndexOf(" ", end) > start ? text.lastIndexOf(" ", end) : end;
  const slice = text.slice(start, end).replace(/\s+/g, " ");
  const parts: { text: string; hit: boolean }[] = [];
  const pattern = words.length
    ? new RegExp(`(${words.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi")
    : null;
  if (!pattern) parts.push({ text: slice, hit: false });
  else {
    let last = 0;
    // Matching is done on the folded text, so «niño» also marks «nino».
    const foldedSlice = fold(slice);
    for (const match of foldedSlice.matchAll(new RegExp(pattern.source, "gi"))) {
      const at = match.index!;
      if (at > last) parts.push({ text: slice.slice(last, at), hit: false });
      parts.push({ text: slice.slice(at, at + match[0].length), hit: true });
      last = at + match[0].length;
    }
    if (last < slice.length) parts.push({ text: slice.slice(last), hit: false });
  }
  return { before: start > 0, parts, after: end < text.length };
}

export function PassageResults({
  query,
  mode,
  databaseIds,
  revision,
  onOpenRecord,
}: {
  query: string;
  mode: "literal" | "semantic" | "hybrid";
  databaseIds?: string[];
  revision?: number;
  onOpenRecord: (rowId: string) => void;
}) {
  const t = useT();
  const [limit, setLimit] = useState(FIRST);
  const [result, setResult] = useState<PassagePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<Passage | null>(null);
  const scopeKey = JSON.stringify(databaseIds ?? null);
  useEffect(() => setLimit(FIRST), [query, mode, scopeKey]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    window.imago
      .call("searchPassages", { query, mode, databaseIds, limit, perDocument: 3 })
      .then((page) => {
        if (cancelled) return;
        setResult(page);
        setError(null);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, mode, scopeKey, limit, revision]);
  const words = useMemo(() => queryWords(query), [query]);
  if (error) return <p className="passage-results error">{t(error)}</p>;
  if (!result) return loading ? <div className="passage-results"><Spinner /></div> : null;
  if (!result.chunks || (!result.passages.length && !loading)) return null;
  const unindexed = mode !== "literal" ? result.chunks - result.indexed : 0;
  return (
    <section className="passage-results" aria-label={t("En los documentos")}>
      <header>
        <FileText size={15} />
        <h3>{t("En los documentos")}</h3>
        <small className="muted">
          {result.total.toLocaleString()} {t(result.total === 1 ? "pasaje" : "pasajes")}
        </small>
        {loading && <Spinner />}
      </header>
      {unindexed > 0 && (
        <p className="muted passage-note">
          {t("Algunos pasajes aún no están indexados: por ahora solo se buscan por sus palabras.")}
        </p>
      )}
      <ol>
        {result.passages.map((passage) => {
          const snippet = passageSnippet(passage.text, words);
          return (
            <li key={passage.chunkId} className="passage">
              <div className="passage-source">
                <button type="button" className="passage-record" onClick={() => onOpenRecord(passage.rowId)}>
                  {passage.recordTitle || passage.fileName}
                </button>
                {passage.pages && <span className="passage-pages">{passage.pages}</span>}
                {passage.headings.length > 0 && <span className="muted passage-heading">{passage.headings[passage.headings.length - 1]}</span>}
              </div>
              <p className="passage-text">
                {snippet.before && "… "}
                {snippet.parts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
                {snippet.after && " …"}
              </p>
              <div className="passage-actions">
                <small className="muted">
                  {passage.fileName}
                  {passage.score !== undefined && ` · ${t("Similitud")} ${passage.score.toFixed(3)}`}
                </small>
                <Button type="button" onClick={() => setReading(passage)}>
                  <BookOpen size={13} /> {t("Leer aquí")}
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      {result.total > result.passages.length && (
        <Button type="button" onClick={() => setLimit((n) => n + STEP)}>
          {t("Mostrar más")} ({(result.total - result.passages.length).toLocaleString()})
        </Button>
      )}
      {reading && (
        <DocumentReader
          document={{ id: reading.documentId, fileName: reading.fileName }}
          page={reading.pageFrom}
          onClose={() => setReading(null)}
          onOpenRecord={() => {
            setReading(null);
            onOpenRecord(reading.rowId);
          }}
        />
      )}
    </section>
  );
}
