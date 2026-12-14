// «Decisiones metodológicas»: the criteria a database is coded and described
// by, written down in Markdown next to it. Saved as the researcher types; a
// model connected through MCP reads them whenever it looks at the database.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import {
  Bold,
  Code,
  Eye,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  NotebookPen,
  Plus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Undo2,
} from "lucide-react";
import type { DatabaseDetail } from "../../shared/databases";
import { externalHttpsUrl } from "../../shared/externalLinks";
import { uiLocale, useT } from "../i18n";
import { MarkdownView } from "./MarkdownView";
import { Button, Modal, Spinner } from "./ui";

type Heading = { level: number; text: string; pos: number };

export function DecisionsDialog({
  detail,
  onClose,
}: {
  detail: DatabaseDetail;
  onClose: () => void;
}) {
  const t = useT(),
    databaseId = detail.database.id;
  const [loaded, setLoaded] = useState<{ markdown: string; updatedAt: string | null } | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    window.imago
      .call("decisionsGet", { databaseId })
      .then((value) => live && setLoaded(value))
      .catch((cause) => live && setError(String(cause?.message ?? cause)));
    return () => {
      live = false;
    };
  }, [databaseId]);
  return (
    <Modal
      title={t("Decisiones metodológicas · {db}").replace("{db}", detail.database.name)}
      icon={NotebookPen}
      wide
      onClose={onClose}
    >
      {loaded ? (
        <DecisionsEditor databaseId={databaseId} initial={loaded} />
      ) : error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : (
        <Spinner />
      )}
    </Modal>
  );
}

function DecisionsEditor({
  databaseId,
  initial,
}: {
  databaseId: string;
  initial: { markdown: string; updatedAt: string | null };
}) {
  const t = useT();
  const saved = useRef(initial.markdown),
    pending = useRef<string | null>(null),
    timer = useRef<ReturnType<typeof setTimeout>>();
  const [state, setState] = useState<"saved" | "saving" | "error">("saved"),
    [updatedAt, setUpdatedAt] = useState(initial.updatedAt),
    [error, setError] = useState(""),
    [mode, setMode] = useState<"edit" | "source" | "preview">("edit"),
    [source, setSource] = useState(initial.markdown),
    [headings, setHeadings] = useState<Heading[]>([]),
    [linkDraft, setLinkDraft] = useState<string | null>(null),
    [, setTick] = useState(0);
  const save = (markdown: string) => {
    pending.current = null;
    if (markdown === saved.current) {
      setState((current) => (current === "saving" ? "saved" : current));
      return;
    }
    const before = saved.current;
    saved.current = markdown;
    setState("saving");
    window.imago
      .call("decisionsSave", { databaseId, markdown })
      .then((result) => {
        setUpdatedAt(result.updatedAt);
        setState("saved");
        setError("");
      })
      .catch((cause) => {
        saved.current = before;
        setState("error");
        setError(String(cause?.message ?? cause));
      });
  };
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  const later = (markdown: string) => {
    pending.current = markdown;
    setState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => saveRef.current(markdown), 500);
  };
  // Closing the window keeps what was typed last.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (pending.current !== null) saveRef.current(pending.current);
    },
    [],
  );
  const outline = (editor: Editor) => {
    const found: Heading[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.attrs.level <= 2 && node.textContent.trim())
        found.push({ level: node.attrs.level, text: node.textContent.trim(), pos });
      return node.type.name !== "heading";
    });
    setHeadings(found);
  };
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: true, isAllowedUri: (url) => !!externalHttpsUrl(url) },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Markdown,
    ],
    content: initial.markdown,
    contentType: "markdown",
    autofocus: initial.markdown ? false : "end",
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": t("Decisiones metodológicas"),
        "aria-multiline": "true",
        class: "wysiwyg-document decisions-document",
      },
      handleKeyDown: (view, event) => {
        const dialog = view.dom.closest("dialog");
        if (event.key === "Escape" && dialog) {
          event.preventDefault();
          dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
          return true;
        }
        return false;
      },
      handleClick: (_view, _pos, event) => {
        const anchor = (event.target as HTMLElement).closest("a");
        if (!anchor) return false;
        event.preventDefault();
        const url = externalHttpsUrl(anchor.getAttribute("href") ?? "");
        if (url && (event.metaKey || event.ctrlKey)) void window.imago.call("openExternalLink", { url });
        return true;
      },
    },
    onCreate: ({ editor }) => outline(editor),
    onUpdate: ({ editor }) => {
      outline(editor);
      later(editor.getMarkdown());
    },
    onSelectionUpdate: () => setTick((n) => n + 1),
    onBlur: ({ editor }) => {
      if (pending.current !== null) {
        clearTimeout(timer.current);
        save(editor.getMarkdown());
      }
    },
  });
  if (!editor) return null;
  const markdown = () => (mode === "source" ? source : editor.getMarkdown());
  const switchTo = (next: typeof mode) => {
    if (next === mode) return;
    if (mode === "source") {
      editor.commands.setContent(source, { contentType: "markdown", emitUpdate: false });
      outline(editor);
    }
    if (next === "source") setSource(editor.getMarkdown());
    setMode(next);
  };
  const addDecision = () => {
    switchTo("edit");
    const date = new Date().toLocaleDateString(uiLocale(), { day: "numeric", month: "long", year: "numeric" });
    const block = [
      `## ${t("Nueva decisión")}`,
      `*${date}*`,
      `**${t("Decisión")}:** `,
      `**${t("Motivo")}:** `,
      `**${t("Afecta a")}:** `,
    ].join("\n\n");
    // The first one replaces the empty line a new document starts with.
    if (editor.isEmpty) editor.commands.setContent(block, { contentType: "markdown" });
    else editor.chain().insertContentAt(editor.state.doc.content.size, block, { contentType: "markdown" }).run();
    // The new heading, selected, so its name is typed over it.
    let at: Heading | undefined;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.textContent === t("Nueva decisión")) at = { level: 2, text: node.textContent, pos };
    });
    if (at)
      editor
        .chain()
        .setTextSelection({ from: at.pos + 1, to: at.pos + 1 + at.text.length })
        .scrollIntoView()
        .run();
    // At once, not on the next frame: what is typed right away lands in it.
    editor.view.focus();
  };
  const go = (heading: Heading) => {
    switchTo("edit");
    editor.chain().setTextSelection(heading.pos + 1).run();
    editor.view.focus();
    const dom = editor.view.nodeDOM(heading.pos);
    if (dom instanceof HTMLElement) dom.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const editing = mode === "edit";
  const tool = (
    label: string,
    icon: ReactNode,
    active: boolean,
    run: () => void,
    disabled = false,
  ) => (
    <button
      type="button"
      key={label}
      aria-label={t(label)}
      data-tooltip={t(label)}
      aria-pressed={active}
      disabled={!editing || disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon}
    </button>
  );
  const chain = () => editor.chain().focus();
  return (
    <div className="decisions">
      <div className="decisions-topline">
        <p className="muted decisions-intro">
          {t(
            "Anota los criterios con los que se codifica y describe esta base de datos: qué cuenta en cada categoría, cómo se resuelven los casos dudosos, qué se dejó fuera y por qué. La IA conectada por MCP las lee al consultar esta base de datos y sigue los mismos criterios.",
          )}
        </p>
        <div className="decisions-modes segmented" role="group" aria-label={t("Modo")}>
          <button type="button" aria-pressed={mode === "edit"} onClick={() => switchTo("edit")}>
            <NotebookPen size={14} />
            {t("Editar")}
          </button>
          <button type="button" aria-pressed={mode === "source"} onClick={() => switchTo("source")}>
            <FileCode2 size={14} />
            Markdown
          </button>
          <button type="button" aria-pressed={mode === "preview"} onClick={() => switchTo("preview")}>
            <Eye size={14} />
            {t("Vista previa")}
          </button>
        </div>
      </div>
      <div className="decisions-layout">
        <nav className="decisions-outline" aria-label={t("Índice de decisiones")}>
          <Button primary onMouseDown={(e) => e.preventDefault()} onClick={addDecision}>
            <Plus size={14} />
            {t("Nueva decisión")}
          </Button>
          {headings.length ? (
            <ol>
              {headings.map((heading) => (
                <li key={heading.pos} className={heading.level === 1 ? "top" : ""}>
                  <button type="button" onClick={() => go(heading)}>
                    {heading.text}
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">{t("Cada decisión con su título aparece aquí, para saltar a ella.")}</p>
          )}
        </nav>
        <div className="decisions-main">
          <div className="markdown-toolbar decisions-toolbar" role="toolbar" aria-label={t("Formato")}>
            <span className="toolbar-group">
              {tool("Título 1", <Heading1 size={15} />, editor.isActive("heading", { level: 1 }), () => chain().toggleHeading({ level: 1 }).run())}
              {tool("Título 2", <Heading2 size={15} />, editor.isActive("heading", { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
              {tool("Título 3", <Heading3 size={15} />, editor.isActive("heading", { level: 3 }), () => chain().toggleHeading({ level: 3 }).run())}
            </span>
            <span className="toolbar-group">
              {tool("Negrita", <Bold size={15} />, editor.isActive("bold"), () => chain().toggleBold().run())}
              {tool("Cursiva", <Italic size={15} />, editor.isActive("italic"), () => chain().toggleItalic().run())}
              {tool("Tachado", <Strikethrough size={15} />, editor.isActive("strike"), () => chain().toggleStrike().run())}
              {tool("Código", <Code size={15} />, editor.isActive("code"), () => chain().toggleCode().run())}
              {tool("Enlace", <Link size={15} />, editor.isActive("link"), () => setLinkDraft(editor.getAttributes("link").href ?? "https://"))}
            </span>
            <span className="toolbar-group">
              {tool("Lista", <List size={15} />, editor.isActive("bulletList"), () => chain().toggleBulletList().run())}
              {tool("Lista numerada", <ListOrdered size={15} />, editor.isActive("orderedList"), () => chain().toggleOrderedList().run())}
              {tool("Lista de tareas", <ListChecks size={15} />, editor.isActive("taskList"), () => chain().toggleTaskList().run())}
            </span>
            <span className="toolbar-group">
              {tool("Cita", <Quote size={15} />, editor.isActive("blockquote"), () => chain().toggleBlockquote().run())}
              {tool("Bloque de código", <SquareCode size={15} />, editor.isActive("codeBlock"), () => chain().toggleCodeBlock().run())}
              {tool("Separador", <Minus size={15} />, false, () => chain().setHorizontalRule().run())}
            </span>
            <span className="toolbar-group">
              {tool("Deshacer", <Undo2 size={15} />, false, () => chain().undo().run(), !editor.can().undo())}
              {tool("Rehacer", <Redo2 size={15} />, false, () => chain().redo().run(), !editor.can().redo())}
            </span>
          </div>
          {linkDraft !== null && (
            <div className="row decisions-link">
              <input
                aria-label={t("URL HTTPS")}
                value={linkDraft}
                autoFocus
                onChange={(e) => setLinkDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setLinkDraft(null);
                  }
                }}
              />
              <Button
                onClick={() => {
                  if (!linkDraft.trim()) {
                    chain().extendMarkRange("link").unsetLink().run();
                    setLinkDraft(null);
                    return;
                  }
                  const url = externalHttpsUrl(linkDraft);
                  if (!url) {
                    setError(t("Solo se permiten enlaces HTTPS válidos."));
                    return;
                  }
                  chain().extendMarkRange("link").setLink({ href: url }).run();
                  setLinkDraft(null);
                  setError("");
                }}
              >
                {t("Guardar enlace")}
              </Button>
              <Button onClick={() => setLinkDraft(null)}>{t("Cancelar")}</Button>
            </div>
          )}
          <div className="decisions-page">
            {mode === "preview" ? (
              markdown().trim() ? (
                <MarkdownView text={markdown()} />
              ) : (
                <p className="muted">{t("Aún no hay decisiones anotadas.")}</p>
              )
            ) : mode === "source" ? (
              <textarea
                className="decisions-source"
                aria-label={t("Decisiones metodológicas")}
                value={source}
                spellCheck
                onChange={(e) => {
                  setSource(e.target.value);
                  later(e.target.value);
                }}
              />
            ) : (
              <EditorContent editor={editor} />
            )}
          </div>
        </div>
      </div>
      <footer className="decisions-footer">
        <span role="status" className={state === "error" ? "error" : "muted"}>
          {state === "saving"
            ? t("Guardando…")
            : state === "error"
              ? error
              : updatedAt
                ? t("Guardado · {when}").replace(
                    "{when}",
                    new Date(updatedAt).toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" }),
                  )
                : t("Se guarda solo mientras escribes.")}
        </span>
        {state !== "error" && error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </footer>
    </div>
  );
}
