// The database chat, adapted from Nodus Research's Research chat: the same
// header (history, model, Fast/Extended, the databases and views it reads,
// system prompt and Concilium), history with folders, message cards and a
// composer with the thinking level and a queue. It reads only the databases
// (or filtered views) chosen for the conversation; the model plans its work
// and runs as many calculations as it needs in an isolated process. Used as a
// section of its own and as a panel beside a database.
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Calculator,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Eye,
  Image as ImageIcon,
  Layers,
  List,
  ListChecks,
  Maximize2,
  MessageSquare,
  NotebookPen,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Square,
  SquareStack,
  X,
  Trash2,
  Archive,
  BookMarked,
  Filter,
  Globe,
} from "lucide-react";
import type { Settings } from "../../../shared/imago";
import type { DatabaseSummary } from "../../../shared/databases";
import type { SavedView } from "../../../shared/savedViews";
import { PROVIDERS, type ModelChoice } from "../../../shared/aiConfig";
import {
  parseChatSegments,
  readableAnswer,
  scopeText,
  type ChartSpec,
  type ChatConversationSummary,
  type ChatFolder,
  type ChatMessage,
  type ChatMode,
  type ChatCriteria,
  type ChatSystemPrompt,
  type ConciliumConfig,
} from "../../../shared/chat";
import {
  chatEffortFor,
  effortKey,
  type ChatEffort,
} from "../../../shared/chatReasoning";
import { useT, formatNumber } from "../../i18n";
import { Modal, Button } from "../ui";
import { CriteriaSelect } from "../CriteriaSelect";
import { BarList, ColumnChart, LineChart } from "../charts";
import { ChatMarkdown } from "./ChatMarkdown";
import { CitationContext, LookedAt } from "./Citations";
import type { ToolTrace } from "../../../shared/research";
import { ChatSidebar } from "./ChatSidebar";
import { endRun, startRun, useChatRuns } from "./chatRuns";
import { DatabasesBalloon, ViewsBalloon } from "./ChatScope";
import { SystemPromptControl } from "./ChatSystemPrompt";
import { ConciliumControl, ConciliumResponses } from "./ChatConcilium";
import { WebSearchEngine } from "./WebSearchEngine";
import { EffortControl } from "./ChatEffort";
import { ChatQueue } from "./ChatQueue";
import { useModelInfo } from "./useModelInfo";
import {
  chatQueue,
  type ChatTurnSettings,
  type QueuedTurn,
} from "./chatQueueStore";
import "./chat.css";
import "./chatAgent.css";
import { SectionSideResize, useSectionSideWidth } from "../SectionSide";

const STARTERS = [
  "Resume esta base de datos en tres puntos.",
  "¿Cuántos registros hay por década? Muéstralo en un gráfico.",
  "¿Qué lugares y temas aparecen con más frecuencia?",
  "¿Qué propiedades tienen más valores vacíos?",
];
const encode = (choice: ModelChoice) => `${choice.provider}|${choice.model}`;
const decode = (value: string): ModelChoice => {
  const [provider, ...rest] = value.split("|");
  return {
    provider: provider as ModelChoice["provider"],
    model: rest.join("|"),
  };
};
const stored = <T,>(key: string, fallback: T): T => {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
};
const store = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Preferences are a convenience. */
  }
};
type Outcome = "completed" | "cancelled" | "failed";

/** The chat models: those listed in each provider's settings. */
export function chatModelChoices(settings: Settings): ModelChoice[] {
  return Object.entries(settings.apiProfiles).flatMap(([provider, profile]) =>
    (profile?.models ?? []).map((model) => ({
      provider: provider as ModelChoice["provider"],
      model,
    })),
  );
}

export function ChatView({
  settings,
  databases,
  initialDatabaseIds,
  compact = false,
  onClose,
  onExpand,
  onOpenSettings,
  onOpenRecord,
  current,
}: {
  settings: Settings;
  databases: DatabaseSummary[];
  initialDatabaseIds?: string[];
  /**
   * Beside a database: the saved view open in it (unchanged) and the filters
   * on screen otherwise. The panel reads them by default.
   */
  current?: {
    savedViewId: string | null;
    criteria: Omit<ChatCriteria, "databaseId" | "name"> | null;
  };
  /** The panel beside a database: narrower, history closed by default. */
  compact?: boolean;
  onClose?: () => void;
  onExpand?: () => void;
  onOpenSettings: () => void;
  /** Opens a cited record in its panel. */
  onOpenRecord?: (rowId: string) => void;
}) {
  const t = useT();
  const api = window.imago;
  const runs = useChatRuns();
  const prefix = compact ? "imago.chat.panel." : "imago.chat.";
  const [conversations, setConversations] = useState<ChatConversationSummary[]>(
    [],
  );
  const [folders, setFolders] = useState<ChatFolder[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() =>
    stored(prefix + "history", !compact),
  );
  // The Chat section's history shares its width with the other sections' side panels.
  const [sideWidth, resizeSide] = useSectionSideWidth();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [newFolderId, setNewFolderId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const valid = useCallback(
    (ids: string[]) => ids.filter((id) => databases.some((d) => d.id === id)),
    [databases],
  );
  // A new chat reads the databases chosen last time (books and their photographs
  // together, say), or the first one.
  const [selection, setSelection] = useState<string[]>(() => {
    if (initialDatabaseIds?.length) return initialDatabaseIds;
    const last = stored<string[]>("imago.chat.databases", []).filter((id) =>
      databases.some((d) => d.id === id),
    );
    return last.length ? last : databases[0] ? [databases[0].id] : [];
  });
  const [viewSelection, setViewSelection] = useState<string[]>(() =>
    current?.savedViewId ? [current.savedViewId] : [],
  );
  const [useCurrent, setUseCurrent] = useState(() => !!current?.criteria);
  const [views, setViews] = useState<Record<string, SavedView[]>>({});
  const choices = useMemo(() => chatModelChoices(settings), [settings]);
  const [model, setModel] = useState<ModelChoice | null>(() =>
    stored<ModelChoice | null>("imago.chat.model", null),
  );
  const [mode, setMode] = useState<ChatMode>(() =>
    stored<ChatMode>("imago.chat.mode", "fast"),
  );
  const [web, setWeb] = useState<boolean>(() =>
    stored<boolean>("imago.chat.web", false),
  );
  // The engine's notice, until the user closes it.
  const [engineNotice, setEngineNotice] = useState<boolean>(
    () => !stored<boolean>("imago.chat.webEngineDismissed", false),
  );
  // The thinking level is remembered per model, as in Nodus.
  const [effortMemory, setEffortMemory] = useState<Record<string, ChatEffort>>(
    () => stored("imago.chat.effort", {}),
  );
  const [prompts, setPrompts] = useState<ChatSystemPrompt[]>([]);
  const [promptId, setPromptId] = useState<string | null>(null);
  const [concilium, setConcilium] = useState<ConciliumConfig | null>(null);
  const [input, setInput] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatConversationSummary[] | null>(
    null,
  );
  const [deletingFolder, setDeletingFolder] = useState<ChatFolder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const activeRef = useRef<string | null>(null);
  const creating = useRef(false);
  const beforeEdit = useRef<string | null>(null);
  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);

  const chosenModel =
    model && choices.some((c) => encode(c) === encode(model))
      ? model
      : (choices[0] ?? null);
  // Beside a database the chat reads that database only: its context is
  // implied, so there is nothing to choose (and older chats opened from the
  // history answer about it too).
  const lockedIds =
    compact && initialDatabaseIds?.length ? initialDatabaseIds : null;
  const databaseIds = valid(lockedIds ?? selection);
  // Only views of the databases read count; the others wait in case their database returns.
  const viewIds = viewSelection.filter((id) =>
    databaseIds.some((db) => views[db]?.some((v) => v.id === id)),
  );
  const run = activeId ? runs.get(activeId) : undefined;
  const sending = !!run;
  const runningIds = useMemo(() => new Set(runs.keys()), [runs]);
  // A council member whose model left Settings ends the council.
  // The panel beside a database keeps to the essentials: no council there.
  const council =
    !compact &&
    concilium &&
    concilium.models.every((m) => choices.some((c) => encode(c) === encode(m)))
      ? concilium
      : null;
  const currentFilters = current?.criteria
    ? current.criteria.filters.length + current.criteria.filterGroups.length
    : 0;
  const criteria: ChatCriteria | null =
    lockedIds && useCurrent && current?.criteria && currentFilters
      ? {
          databaseId: lockedIds[0],
          name: t("Filtros actuales"),
          ...current.criteria,
        }
      : null;
  const infoOf = useModelInfo([chosenModel, ...(council?.models ?? [])]);
  const effort = chatEffortFor(effortMemory, chosenModel, infoOf(chosenModel));
  const selectedPrompt = prompts.find((p) => p.id === promptId) ?? null;

  const queueKey = activeId;
  const queue = useSyncExternalStore(chatQueue.subscribe, () =>
    chatQueue.get(queueKey),
  );
  const editingQueued = queue.items.find((item) => item.id === queue.editingId);
  const deletingQueued = queue.items.find(
    (item) => item.id === queue.deletingId,
  );

  const refreshList = useCallback(async () => {
    const list = await api.call("chatList", { includeArchived: showArchived });
    setConversations(list.conversations);
    setFolders(list.folders);
    setArchivedCount(list.archivedCount);
  }, [api, showArchived]);
  useEffect(() => {
    void refreshList().catch(() => {});
  }, [refreshList]);
  const refreshPrompts = useCallback(
    async () => setPrompts(await api.call("chatPrompts", {})),
    [api],
  );
  useEffect(() => {
    void refreshPrompts().catch(() => {});
  }, [refreshPrompts]);
  const databaseKey = databaseIds.join(",");
  const loadViews = useCallback(
    async (key: string) =>
      setViews(
        key ? await api.call("chatViews", { databaseIds: key.split(",") }) : {},
      ),
    [api],
  );
  useEffect(() => {
    void loadViews(databaseKey).catch(() => {});
  }, [loadViews, databaseKey]);
  // A panel beside a database follows that database while no chat is open.
  const initialKey = (initialDatabaseIds ?? []).join(",");
  const [followed, setFollowed] = useState(initialKey);
  if (initialKey !== followed) {
    setFollowed(initialKey);
    if (!activeId && initialDatabaseIds?.length)
      setSelection(initialDatabaseIds);
  }
  // It also follows the view and filters open in the database, as they change.
  const currentKey = JSON.stringify(current ?? null);
  const [followedView, setFollowedView] = useState(currentKey);
  if (currentKey !== followedView) {
    setFollowedView(currentKey);
    if (current) {
      setViewSelection(current.savedViewId ? [current.savedViewId] : []);
      setUseCurrent(!!current.criteria);
    }
  }

  const leaveQueueEdit = () => {
    if (queueKey)
      chatQueue.change(queueKey, { editingId: null, deletingId: null });
    if (beforeEdit.current != null) setInput(beforeEdit.current);
    beforeEdit.current = null;
  };
  const open = useCallback(
    async (id: string) => {
      setError(null);
      const chat = await api.call("chatGet", { id });
      if (activeRef.current)
        chatQueue.change(activeRef.current, {
          editingId: null,
          deletingId: null,
        });
      setActiveId(chat.id);
      setMessages(chat.messages);
      if (chat.databaseIds.length) setSelection(chat.databaseIds);
      if (!current) setViewSelection(chat.viewIds ?? []);
      if (chat.model) setModel(chat.model);
      setMode(chat.mode);
      setPromptId(chat.systemPromptId ?? null);
      // The council of the last answer is the council of the conversation.
      const last = chat.messages
        .filter((m) => m.role === "assistant")
        .at(-1)?.concilium;
      setConcilium(
        last
          ? {
              chairman: last.chairman,
              models: last.members.map((member) => member.model),
            }
          : null,
      );
      requestAnimationFrame(() =>
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }),
      );
    },
    [api, current],
  );
  const startNew = (folderId: string | null = null) => {
    if (activeId)
      chatQueue.change(activeId, { editingId: null, deletingId: null });
    beforeEdit.current = null;
    setActiveId(null);
    setMessages([]);
    setNewFolderId(folderId);
    setError(null);
    setPromptId(null);
    setConcilium(null);
    setViewSelection(current?.savedViewId ? [current.savedViewId] : []);
    setUseCurrent(!!current?.criteria);
    if (compact && initialDatabaseIds?.length) setSelection(initialDatabaseIds);
    inputRef.current?.focus();
  };

  // Keep the newest text in view while it streams, unless the reader scrolled up.
  useEffect(() => {
    if (atBottom)
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, run?.content, run?.concilium, atBottom]);

  /** A copy of the composer's choices, independent of later changes. */
  const snapshot = (): ChatTurnSettings | null => {
    if (!chosenModel || !databaseIds.length) return null;
    const chairman = council ? council.models[council.chairman] : chosenModel;
    return structuredClone({
      model: chairman,
      mode,
      effort: chatEffortFor(effortMemory, chairman, infoOf(chairman)),
      efforts: council
        ? Object.fromEntries(
            council.models.map((m) => [
              effortKey(m),
              chatEffortFor(effortMemory, m, infoOf(m)),
            ]),
          )
        : undefined,
      systemPromptId: selectedPrompt?.id ?? null,
      systemPromptName: selectedPrompt?.name ?? null,
      concilium: council,
      databaseIds,
      viewIds,
      criteria,
      web,
    });
  };
  const conversationFor = async (turn: ChatTurnSettings) => {
    if (activeRef.current) return activeRef.current;
    if (creating.current) return null;
    creating.current = true;
    try {
      const created = await api.call("chatCreate", {
        databaseIds: turn.databaseIds,
        viewIds: turn.viewIds,
        folderId: newFolderId,
        model: turn.model,
        mode: turn.mode,
        systemPromptId: turn.systemPromptId,
      });
      activeRef.current = created.id;
      setActiveId(created.id);
      setNewFolderId(null);
      return created.id as string;
    } finally {
      creating.current = false;
    }
  };

  /** One turn, with the choices it was asked with; the chat may be closed meanwhile. */
  const runTurn = async (
    id: string,
    question: string,
    turn: ChatTurnSettings,
    regenerate: boolean,
  ): Promise<Outcome> => {
    const now = new Date().toISOString();
    if (activeRef.current === id) {
      if (regenerate)
        setMessages((current) => {
          const next = [...current];
          while (next.length && next[next.length - 1].role === "assistant")
            next.pop();
          return next;
        });
      else
        setMessages((current) => [
          ...current,
          {
            id: `local-${now}`,
            role: "user",
            content: question,
            createdAt: now,
          },
        ]);
      setAtBottom(true);
    }
    startRun(id, question, regenerate);
    void refreshList();
    let outcome: Outcome = "failed";
    try {
      const result = await api.chatSend({
        conversationId: id,
        question: regenerate ? "" : question,
        databaseIds: turn.databaseIds,
        viewIds: turn.viewIds,
        criteria: turn.criteria ?? null,
        model: turn.model,
        mode: turn.mode,
        effort: turn.effort,
        systemPromptId: turn.systemPromptId,
        concilium: turn.concilium
          ? {
              chairman: turn.concilium.chairman,
              members: turn.concilium.models.map((m) => ({
                model: m,
                effort: turn.efforts?.[effortKey(m)],
              })),
            }
          : null,
        regenerate,
        web: turn.web ?? false,
      });
      outcome = result.message.error
        ? "failed"
        : result.message.interrupted
          ? "cancelled"
          : "completed";
      // The saved answer takes the place of the one being written in the same
      // paint: ending the run first left the conversation without it a moment.
      if (activeRef.current === id) {
        const chat = await api.call("chatGet", { id }).catch(() => null);
        if (chat && activeRef.current === id) setMessages(chat.messages);
      }
    } finally {
      endRun(id);
    }
    await refreshList();
    return outcome;
  };

  const drain = useCallback(
    (id: string) =>
      void chatQueue.run(id, (item) =>
        runTurn(id, item.content, item.settings, false),
      ),
    // runTurn reads refs and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    if (activeId && !sending && queue.items.length && !queue.paused)
      drain(activeId);
  }, [activeId, sending, queue, drain]);

  const enqueue = async () => {
    const content = input.trim();
    if (editingQueued && queueKey) {
      if (!content) return;
      chatQueue.save(queueKey, editingQueued.id, content);
      setInput(beforeEdit.current ?? "");
      beforeEdit.current = null;
      return;
    }
    const turn = snapshot();
    if (!content || !turn) return;
    setError(null);
    try {
      const id = await conversationFor(turn);
      if (!id) return;
      const item: QueuedTurn = {
        id: crypto.randomUUID(),
        content,
        settings: turn,
      };
      chatQueue.add(id, item);
      setInput("");
      if (!runs.has(id)) drain(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const send = async (text?: string, regenerate = false) => {
    const question = (text ?? input).trim();
    if (
      !regenerate &&
      (editingQueued ||
        sending ||
        queue.items.length ||
        chatQueue.isRunning(queueKey))
    ) {
      if (text === undefined) await enqueue();
      return;
    }
    const turn = snapshot();
    if (!turn || sending) return;
    if (!regenerate && !question) return;
    setError(null);
    try {
      const id = await conversationFor(turn);
      if (!id) return;
      if (!regenerate && text === undefined) setInput("");
      await runTurn(id, question, turn, regenerate);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const editQueued = (item: QueuedTurn) => {
    if (!queueKey) return;
    if (beforeEdit.current == null) beforeEdit.current = input;
    chatQueue.change(queueKey, { editingId: item.id });
    setInput(item.content);
    inputRef.current?.focus();
  };

  const chooseEffort = (next: ChatEffort) => {
    if (!chosenModel) return;
    const memory = { ...effortMemory, [effortKey(chosenModel)]: next };
    setEffortMemory(memory);
    store("imago.chat.effort", memory);
  };
  const choosePrompt = (id: string | null) => {
    setPromptId(id);
    if (activeId)
      void api
        .call("chatUpdate", { ids: [activeId], systemPromptId: id })
        .catch(() => {});
  };

  const copy = async (message: ChatMessage) => {
    await navigator.clipboard.writeText(
      message.role === "assistant"
        ? readableAnswer(message.content)
        : message.content,
    );
    setCopied(message.id);
    setTimeout(
      () => setCopied((current) => (current === message.id ? null : current)),
      1500,
    );
  };

  const shown: ChatMessage[] = run
    ? [
        ...messages,
        {
          id: "streaming",
          role: "assistant",
          content: run.content,
          reasoning: run.reasoning,
          concilium: run.concilium,
          sources: run.sources,
          createdAt: "",
        },
      ]
    : messages;
  const lastId = shown[shown.length - 1]?.id;
  const ready = !!chosenModel && databaseIds.length > 0;

  return (
    <div
      className={`research-chat-surface chat-view ${compact ? "is-compact" : ""}`}
      data-testid={compact ? "chat-panel" : "chat-view"}
    >
      <header className="research-assistant-header">
        <button
          type="button"
          className="chat-header-button"
          data-testid="chat-history-toggle"
          aria-label={t("Historial de chats")}
          data-tooltip={t("Historial de chats")}
          aria-expanded={historyOpen}
          onClick={() => {
            setHistoryOpen(!historyOpen);
            store(prefix + "history", !historyOpen);
          }}
        >
          <Clock size={16} />
        </button>
        <div className="chat-title">
          <MessageSquare size={18} className="research-accent-text" />
          <span>{t("Chat")}</span>
        </div>
        <div className="chat-model" data-testid="chat-model">
          <CriteriaSelect
            label={council ? t("Chairman") : t("Modelo del chat")}
            options={choices.map((choice) => ({
              value: encode(choice),
              label: choice.model,
              description:
                choice.provider === "local"
                  ? ""
                  : t(PROVIDERS[choice.provider].label),
            }))}
            values={chosenModel ? [encode(chosenModel)] : []}
            placeholder={t("Sin modelo seleccionado")}
            disabled={!choices.length || !!council}
            onChange={(values) => {
              if (!values[0]) return;
              const next = decode(values[0]);
              setModel(next);
              store("imago.chat.model", next);
            }}
          />
        </div>
        <div
          className="segmented chat-mode"
          role="group"
          aria-label={t("Profundidad de la respuesta")}
        >
          {(["fast", "extended"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={mode === value ? "active" : ""}
              aria-pressed={mode === value}
              data-tooltip={t(
                value === "fast"
                  ? "Menos registros de ejemplo y hasta 12 cálculos por respuesta."
                  : "Más registros de ejemplo, más valores por propiedad y hasta 24 cálculos por respuesta.",
              )}
              onClick={() => {
                setMode(value);
                store("imago.chat.mode", value);
              }}
            >
              {t(value === "fast" ? "Rápido" : "Ampliado")}
            </button>
          ))}
        </div>
        {!lockedIds && (
          <DatabasesBalloon
            databases={databases}
            selection={selection}
            onChange={(next) => {
              setSelection(next);
              if (!compact) store("imago.chat.databases", next);
            }}
            disabled={false}
          />
        )}
        <ViewsBalloon
          databases={databases}
          databaseIds={databaseIds}
          views={views}
          selection={viewIds}
          onChange={setViewSelection}
          onOpen={() => void loadViews(databaseKey).catch(() => {})}
          disabled={false}
          current={
            lockedIds && current
              ? {
                  filters: currentFilters,
                  on: useCurrent,
                  onChange: setUseCurrent,
                }
              : null
          }
        />
        {/* Beside a database only the essentials show; the Chat section has everything. */}
        {!compact && (
          <SystemPromptControl
            prompts={prompts}
            selectedId={selectedPrompt?.id ?? null}
            disabled={false}
            compact={compact}
            onSelect={choosePrompt}
            refresh={refreshPrompts}
          />
        )}
        {!compact && (
          <ConciliumControl
            value={council}
            models={choices}
            selectedModel={chosenModel}
            disabled={false}
            compact={compact}
            onChange={(next) => {
              setConcilium(next);
              if (next) setModel(next.models[next.chairman]);
            }}
          />
        )}
        <span className="chat-header-spacer" />
        {compact && <span className="chat-header-break" aria-hidden="true" />}
        {compact && onExpand && (
          <button
            type="button"
            className="chat-header-icon"
            aria-label={t("Abrir en la sección Chat")}
            data-tooltip={t("Abrir en la sección Chat")}
            onClick={onExpand}
          >
            <Maximize2 size={15} />
          </button>
        )}
        {compact && onClose && (
          <button
            type="button"
            className="chat-header-icon"
            aria-label={t("Cerrar el chat")}
            data-tooltip={t("Cerrar el chat")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        )}
      </header>
      <div className="chat-body">
        <aside
          hidden={!historyOpen}
          className="research-chat-history"
          data-testid="chat-history"
          style={compact ? undefined : { width: sideWidth }}
        >
          <ChatSidebar
            conversations={conversations}
            folders={folders}
            activeId={activeId}
            runningIds={runningIds}
            archivedCount={archivedCount}
            showArchived={showArchived}
            onToggleArchived={() => setShowArchived(!showArchived)}
            onNewConversation={(folderId) => {
              startNew(folderId);
              // In the panel the history covers the conversation: close it once a chat is chosen.
              if (compact) setHistoryOpen(false);
            }}
            onOpenConversation={(id) => {
              if (compact) setHistoryOpen(false);
              void open(id).catch((e) => setError(String(e?.message ?? e)));
            }}
            onRename={async (c, title) => {
              await api.call("chatUpdate", { ids: [c.id], title });
              await refreshList();
            }}
            onPin={async (c, pinned) => {
              await api.call("chatUpdate", { ids: [c.id], pinned });
              await refreshList();
            }}
            onArchive={async (list, archived) => {
              await api.call("chatUpdate", {
                ids: list.map((c) => c.id),
                archived,
              });
              await refreshList();
            }}
            onDelete={setDeleting}
            onMove={async (list, folderId) => {
              await api.call("chatUpdate", {
                ids: list.map((c) => c.id),
                folderId,
              });
              await refreshList();
            }}
            onFolderSave={async (folder) => {
              const saved = await api.call("chatFolderSave", folder);
              await refreshList();
              return saved;
            }}
            onFolderDelete={setDeletingFolder}
          />
        </aside>
        {!compact && historyOpen && (
          <SectionSideResize width={sideWidth} onResize={resizeSide} />
        )}
        <section className="chat-main">
          <div className="chat-scroll-frame">
            <div
              ref={scrollRef}
              className="chat-scroll"
              onScroll={(event) => {
                const el = event.currentTarget;
                setAtBottom(
                  el.scrollHeight - el.scrollTop - el.clientHeight < 80,
                );
              }}
            >
              {shown.length === 0 && (
                <div className="research-empty-state">
                  <span className="chat-empty-mark">
                    <MessageSquare size={22} />
                  </span>
                  <p>
                    {t(
                      "Pregunta a tus bases de datos. El chat calcula cifras, tablas y gráficos sobre tus registros, e investiga en tus imágenes y documentos citando cada fuente.",
                    )}
                  </p>
                  {!choices.length ? (
                    <div className="chat-setup">
                      <p>
                        {t(
                          "Para usar el chat, añade al menos un modelo de un proveedor en Ajustes › Proveedores de IA. También puedes conectar Ollama o LM Studio para usar un modelo en este ordenador.",
                        )}
                      </p>
                      <Button onClick={onOpenSettings}>
                        <SettingsIcon size={14} />
                        {t("Abrir Ajustes")}
                      </Button>
                    </div>
                  ) : (
                    <div className="chat-suggestions">
                      {STARTERS.map((starter) => (
                        <button
                          key={starter}
                          type="button"
                          className="suggestion-chip"
                          disabled={sending || !ready}
                          onClick={() => void send(t(starter))}
                        >
                          {t(starter)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {shown.map((message, index) => (
                <Fragment key={message.id}>
                  {scopeChanged(shown, index) && (
                    <div
                      className="chat-scope-change"
                      role="note"
                      data-testid="chat-scope-change"
                    >
                      <Layers size={13} />
                      <span>
                        {t("Datos cambiados: ahora se lee {now}").replace(
                          "{now}",
                          scopeText(message.scope!),
                        )}
                      </span>
                    </div>
                  )}
                  <div
                    className={`msg-in chat-message-row ${message.role === "user" ? "is-user" : ""}`}
                  >
                    <div
                      className={`research-message chat-message ${message.role === "user" ? "research-accent-solid" : message.error ? "is-error" : "is-assistant"}`}
                      data-testid={
                        message.role === "user"
                          ? "chat-user-message"
                          : "chat-assistant-message"
                      }
                    >
                      <div className="chat-message-actions">
                        {message.role === "assistant" &&
                          message.id === lastId &&
                          message.id !== "streaming" &&
                          !message.error && (
                            <button
                              type="button"
                              aria-label={t("Regenerar respuesta")}
                              data-tooltip={t("Regenerar respuesta")}
                              disabled={sending}
                              onClick={() => void send(undefined, true)}
                            >
                              <RefreshCw size={13} />
                            </button>
                          )}
                        {message.id !== "streaming" &&
                          message.content.trim() &&
                          !message.error && (
                            <button
                              type="button"
                              aria-label={t("Copiar")}
                              data-tooltip={
                                copied === message.id
                                  ? t("Copiado")
                                  : t("Copiar")
                              }
                              onClick={() => void copy(message)}
                            >
                              {copied === message.id ? (
                                <Check size={13} />
                              ) : (
                                <Copy size={13} />
                              )}
                            </button>
                          )}
                      </div>
                      <CitationContext.Provider
                        value={{ sources: message.sources, onOpenRecord }}
                      >
                        {message.role === "assistant" && message.concilium && (
                          <ConciliumResponses
                            result={message.concilium}
                            renderAnswer={(text) => <AnswerBody text={text} />}
                          />
                        )}
                        {message.role === "assistant" && (
                          <Reasoning text={message.reasoning} />
                        )}
                        {message.role === "user" ? (
                          message.content
                        ) : message.error ? (
                          <>
                            {t(message.content)}
                            {message.id === lastId && !sending && (
                              <button
                                type="button"
                                className="chat-retry"
                                onClick={() => void send(undefined, true)}
                              >
                                <RefreshCw size={12} /> {t("Reintentar")}
                              </button>
                            )}
                          </>
                        ) : message.content ? (
                          <div
                            className={
                              message.id === "streaming"
                                ? "stream-body"
                                : undefined
                            }
                          >
                            <AnswerBody text={message.content} />
                            {message.id === "streaming" && (
                              <span aria-hidden className="stream-caret" />
                            )}
                          </div>
                        ) : message.id === "streaming" ? (
                          <span
                            className="chat-typing-indicator"
                            role="status"
                            aria-label={t("Generando…")}
                          >
                            <span className="chat-typing-dot" />
                            <span className="chat-typing-dot" />
                            <span className="chat-typing-dot" />
                          </span>
                        ) : null}
                      </CitationContext.Provider>
                      {message.interrupted && (
                        <p className="chat-aborted">
                          {t("Respuesta detenida.")}
                        </p>
                      )}
                      {message.model && !compact && (
                        <p className="chat-message-meta">{message.model}</p>
                      )}
                    </div>
                  </div>
                </Fragment>
              ))}
            </div>
            {!atBottom && shown.length > 0 && (
              <button
                type="button"
                className="chat-jump"
                aria-label={t("Bajar al final")}
                data-tooltip={t("Bajar al final")}
                onClick={() => {
                  setAtBottom(true);
                  scrollRef.current?.scrollTo({
                    top: scrollRef.current.scrollHeight,
                    behavior: "smooth",
                  });
                }}
              >
                <ArrowDown size={18} />
              </button>
            )}
          </div>
          <footer className="research-composer-footer">
            {web && engineNotice && !compact && (
              <WebSearchEngine
                variant="chat"
                onDismiss={() => {
                  setEngineNotice(false);
                  store("imago.chat.webEngineDismissed", true);
                }}
              />
            )}
            {queueKey && (
              <ChatQueue
                queueKey={queueKey}
                items={queue.items}
                paused={queue.paused}
                editingId={queue.editingId}
                error={queue.error}
                onEdit={editQueued}
              />
            )}
            {error && (
              <p className="chat-error" role="alert">
                {t(error)}
              </p>
            )}
            <div className="research-composer-shell">
              {editingQueued && (
                <div className="chat-queue-editing" role="status">
                  <span>
                    {t(
                      "Editando petición · conserva su posición y configuración",
                    )}
                  </span>
                  <button type="button" onClick={leaveQueueEdit}>
                    {t("Cancelar")}
                  </button>
                </div>
              )}
              <div className="research-composer">
                <textarea
                  ref={inputRef}
                  className="research-composer-input"
                  aria-label={t("Pregunta sobre tus bases de datos…")}
                  placeholder={t("Pregunta sobre tus bases de datos…")}
                  rows={1}
                  value={input}
                  onChange={(event) => {
                    setInput(event.target.value);
                    const el = event.target;
                    el.style.height = "auto";
                    el.style.height = `${Math.min(224, el.scrollHeight)}px`;
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (event.metaKey || event.ctrlKey) &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void enqueue();
                      return;
                    }
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
                {/* Off by default: the agent's queries leave the computer only when asked. */}
                <button
                  type="button"
                  className={`chat-composer-web${web ? " is-on" : ""}`}
                  aria-pressed={web}
                  aria-label={t("Buscar también en internet")}
                  data-tooltip={t(
                    web
                      ? "Busca también en internet: bibliografía (OpenAlex, Crossref) y páginas públicas. Solo se envían las consultas del agente."
                      : "Buscar también en internet: bibliografía (OpenAlex, Crossref) y páginas públicas.",
                  )}
                  onClick={() => {
                    setWeb(!web);
                    store("imago.chat.web", !web);
                  }}
                >
                  <Globe size={18} />
                </button>
                <EffortControl
                  model={chosenModel}
                  info={infoOf(chosenModel)}
                  value={effort}
                  onChange={chooseEffort}
                  disabled={false}
                />
                {!compact && (!editingQueued || sending) && (
                  <button
                    type="button"
                    className="chat-composer-queue"
                    data-testid="chat-enqueue"
                    aria-label={t(
                      editingQueued ? "Guardar en cola" : "Añadir a la cola",
                    )}
                    data-tooltip={`${t(editingQueued ? "Guardar en cola" : "Añadir a la cola")} (⌘/Ctrl + Enter)`}
                    disabled={!input.trim() || !ready}
                    onClick={() => void enqueue()}
                  >
                    {editingQueued ? <Check size={19} /> : <List size={19} />}
                  </button>
                )}
                {sending ? (
                  <button
                    type="button"
                    className="research-composer-send research-composer-stop"
                    aria-label={t("Detener generación")}
                    data-tooltip={t("Detener generación")}
                    onClick={() => activeId && void api.chatCancel(activeId)}
                  >
                    <Square size={16} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="research-composer-send"
                    data-testid="chat-send"
                    aria-label={t(editingQueued ? "Guardar en cola" : "Enviar")}
                    data-tooltip={
                      !chosenModel
                        ? t("Elige un modelo")
                        : !databaseIds.length
                          ? t("Elige al menos una base de datos.")
                          : t(editingQueued ? "Guardar en cola" : "Enviar")
                    }
                    disabled={!input.trim() || !ready}
                    onClick={() => void send()}
                  >
                    <ArrowUp size={23} />
                  </button>
                )}
              </div>
            </div>
            <div className="research-composer-shortcuts">
              <kbd className="composer-kbd">Enter</kbd>
              <span>{t("para enviar")}</span>
              <span className="composer-dot">·</span>
              <kbd className="composer-kbd">Shift</kbd>
              <span>+</span>
              <kbd className="composer-kbd">Enter</kbd>
              <span>{t("salto de línea")}</span>
              {!compact && (
                <>
                  <span className="composer-dot">·</span>
                  <kbd className="composer-kbd">⌘/Ctrl</kbd>
                  <span>+</span>
                  <kbd className="composer-kbd">Enter</kbd>
                  <span>{t("para añadir a la cola")}</span>
                </>
              )}
            </div>
          </footer>
        </section>
      </div>
      {queueKey && deletingQueued && (
        <Modal
          icon={Trash2}
          title={t("Borrar petición de la cola")}
          onClose={() => chatQueue.change(queueKey, { deletingId: null })}
        >
          <div className="modal-body">
            <p>{t("Se eliminará esta petición de la cola.")}</p>
            <p className="chat-queue-quote">«{deletingQueued.content}»</p>
          </div>
          <footer>
            <Button
              onClick={() => chatQueue.change(queueKey, { deletingId: null })}
            >
              {t("Cancelar")}
            </Button>
            <Button
              className="danger"
              onClick={() => {
                if (editingQueued?.id === deletingQueued.id)
                  setInput(beforeEdit.current ?? "");
                chatQueue.remove(queueKey, deletingQueued.id);
              }}
            >
              {t("Borrar")}
            </Button>
          </footer>
        </Modal>
      )}
      {deleting && (
        <Modal
          icon={Trash2}
          title={t("Eliminar chats")}
          onClose={() => setDeleting(null)}
        >
          <div className="modal-body">
            <p>
              {deleting.length === 1
                ? t(
                    "Se eliminará «{name}» con todos sus mensajes. No se puede deshacer.",
                  ).replace("{name}", deleting[0].title)
                : t(
                    "Se eliminarán {n} chats con todos sus mensajes. No se puede deshacer.",
                  ).replace("{n}", String(deleting.length))}
            </p>
          </div>
          <footer>
            <Button onClick={() => setDeleting(null)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              onClick={() =>
                void (async () => {
                  const ids = deleting.map((c) => c.id);
                  setDeleting(null);
                  await api.call("chatDelete", { ids });
                  for (const id of ids) chatQueue.clear(id);
                  if (activeId && ids.includes(activeId)) startNew();
                  await refreshList();
                })().catch((e) => setError(String(e?.message ?? e)))
              }
            >
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
      {deletingFolder && (
        <Modal
          icon={Trash2}
          title={t("Eliminar carpeta")}
          onClose={() => setDeletingFolder(null)}
        >
          <div className="modal-body">
            <p>
              {t(
                "Se eliminará «{name}» con sus subcarpetas. Sus chats no se borran: vuelven al historial general.",
              ).replace("{name}", deletingFolder.name)}
            </p>
          </div>
          <footer>
            <Button onClick={() => setDeletingFolder(null)}>
              {t("Cancelar")}
            </Button>
            <Button
              className="danger"
              onClick={() =>
                void (async () => {
                  const id = deletingFolder.id;
                  setDeletingFolder(null);
                  await api.call("chatFolderDelete", { id });
                  await refreshList();
                })().catch((e) => setError(String(e?.message ?? e)))
              }
            >
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
    </div>
  );
}

/** Whether the user changed the data the conversation reads before this question. */
function scopeChanged(messages: ChatMessage[], index: number) {
  const scope =
    messages[index].role === "user" ? messages[index].scope : undefined;
  if (!scope?.length) return false;
  for (let i = index - 1; i >= 0; i--) {
    const before = messages[i].role === "user" ? messages[i].scope : undefined;
    if (before?.length) return before.join("\u0000") !== scope.join("\u0000");
  }
  return false;
}

/** What a thinking model reasoned: closed by default, as in Nodus. */
function Reasoning({ text }: { text?: string }) {
  const t = useT();
  if (!text?.trim()) return null;
  return (
    <details className="chat-reasoning" data-testid="chat-reasoning">
      <summary>{t("Razonamiento")}</summary>
      <div className="chat-reasoning-body">{text}</div>
    </details>
  );
}

/** The model's plan for the answer: the steps it set out to take. */
function PlanCard({ steps, revision }: { steps: string[]; revision: boolean }) {
  const t = useT();
  return (
    <div className="chat-plan" data-testid="chat-plan">
      <div className="chat-plan-head">
        <ListChecks size={14} />
        <span>{t(revision ? "Plan revisado" : "Plan")}</span>
        <small>
          {steps.length === 1
            ? t("1 paso")
            : t("{n} pasos").replace("{n}", String(steps.length))}
        </small>
      </div>
      <ol>
        {steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
    </div>
  );
}
/** Indented JSON that keeps short lists and pairs on one line. */
function compactJson(value: unknown, indent = ""): string {
  const flat = JSON.stringify(value);
  if (flat === undefined) return "null";
  if (flat.length <= 72 || value === null || typeof value !== "object")
    return flat;
  const next = indent + "  ";
  if (Array.isArray(value))
    return `[\n${value.map((v) => next + compactJson(v, next)).join(",\n")}\n${indent}]`;
  return `{\n${Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${next}${JSON.stringify(k)}: ${compactJson(v, next)}`)
    .join(",\n")}\n${indent}}`;
}

/** Steps whose label is what was searched for, shown in quotes. */
const QUOTED_STEPS = new Set([
  "search_texts",
  "search_images",
  "zotero_search",
  "zotero_find",
  "web_works",
  "web_authors",
  "web_search",
]);

/** One search, reading or look of the research agent, as a line of its work. */
function ToolStep({ trace }: { trace: ToolTrace }) {
  const t = useT();
  if (trace.tool === "condense")
    return (
      <div className="chat-tool-step is-condensed" data-testid="chat-tool-step">
        <Archive size={12} aria-hidden />
        <span>
          {t("Resumió lo investigado para seguir con el contexto despejado")}
        </span>
        {trace.label && <small className="muted">{trace.label}</small>}
      </div>
    );
  const Icon = trace.tool.startsWith("web_")
    ? Globe
    : trace.tool.startsWith("zotero_")
      ? BookMarked
      : trace.tool === "view"
        ? Filter
        : trace.tool === "look"
          ? Eye
          : trace.tool === "search_images"
            ? ImageIcon
            : trace.tool === "records"
              ? SquareStack
              : trace.tool === "read"
                ? BookOpen
                : Search;
  const what =
    trace.tool === "search_texts"
      ? t("Buscó en los textos")
      : trace.tool === "search_images"
        ? t("Buscó imágenes")
        : trace.tool === "read"
          ? t("Leyó")
          : trace.tool === "look"
            ? t("Miró imágenes")
            : trace.tool === "records"
              ? t("Consultó fichas")
              : trace.tool === "view"
                ? t("Creó una vista")
                : trace.tool === "zotero_search"
                  ? t("Buscó en Zotero")
                  : trace.tool === "zotero_find"
                    ? t("Buscó dentro de las obras")
                    : trace.tool === "zotero_read"
                      ? t("Leyó en Zotero")
                      : trace.tool === "zotero_item"
                        ? t("Consultó obras de Zotero")
                        : trace.tool === "zotero_collections"
                          ? t("Miró las colecciones de Zotero")
                          : trace.tool === "web_works"
                            ? t("Buscó bibliografía en internet")
                            : trace.tool === "web_authors"
                              ? t("Buscó autores")
                              : trace.tool === "web_work"
                                ? t("Consultó obras en internet")
                                : trace.tool === "web_read"
                                  ? t("Leyó una página web")
                                  : trace.tool === "web_search"
                                    ? t("Buscó en la web")
                                    : t("Herramienta");
  return (
    <div
      className={`chat-tool-step${trace.error ? " is-failed" : ""}`}
      data-testid="chat-tool-step"
    >
      <Icon size={12} aria-hidden />
      <span>{what}</span>
      {trace.tool === "look" && trace.refs ? (
        <LookedAt refs={trace.refs} />
      ) : (
        trace.label && (
          <span className="chat-tool-label">
            {QUOTED_STEPS.has(trace.tool) ? `«${trace.label}»` : trace.label}
          </span>
        )
      )}
      {trace.error ? (
        <small className="chat-tool-error">{trace.error}</small>
      ) : (
        trace.count !== undefined && (
          <small className="muted">{trace.count.toLocaleString()}</small>
        )
      )}
    </div>
  );
}

/** An answer: its plan, Markdown, charts and the calculations it ran. */
function AnswerBody({ text }: { text: string }) {
  const t = useT();
  const segments = parseChatSegments(text);
  return (
    <>
      {segments.map((segment, i) =>
        segment.kind === "chart" ? (
          <ChatChart key={i} spec={segment.spec} />
        ) : segment.kind === "calc" ? (
          <CalcCard key={i} code={segment.code} result={segment.result} />
        ) : segment.kind === "plan" ? (
          <PlanCard key={i} steps={segment.steps} revision={segment.revision} />
        ) : segment.kind === "tool" ? (
          <ToolStep key={i} trace={segment.trace} />
        ) : segment.kind === "notes" ? (
          <details key={i} className="chat-notes">
            <summary>
              <NotebookPen size={13} /> {t("Notas de investigación")}
            </summary>
            <ChatMarkdown text={segment.text} />
          </details>
        ) : (
          <ChatMarkdown key={i} text={segment.text} />
        ),
      )}
    </>
  );
}

function ChatChart({ spec }: { spec: ChartSpec }) {
  return (
    <figure className="chat-chart stat-viz">
      {spec.title && <figcaption>{spec.title}</figcaption>}
      {spec.type === "column" ? (
        <ColumnChart items={spec.items} label={spec.title ?? ""} />
      ) : spec.type === "line" ? (
        <LineChart
          labels={spec.items.map((i) => i.label)}
          series={[
            { label: spec.title ?? "", values: spec.items.map((i) => i.value) },
          ]}
          label={spec.title ?? ""}
        />
      ) : (
        <BarList items={spec.items.slice(0, 40)} />
      )}
    </figure>
  );
}

function CalcCard({
  code,
  result,
}: {
  code: string;
  result: { ok: boolean; result?: string; error?: string; ms?: number } | null;
}) {
  const t = useT();
  let pretty = result?.result ?? "";
  try {
    if (result?.ok && pretty) pretty = compactJson(JSON.parse(pretty));
  } catch {
    /* Shown as it came. */
  }
  if (pretty.length > 6000) pretty = pretty.slice(0, 6000) + "\n…";
  return (
    <details
      className={`chat-calc ${result ? (result.ok ? "is-ok" : "is-failed") : "is-pending"}`}
      data-testid="chat-calc"
    >
      <summary>
        <Calculator size={14} />
        <span>
          {result
            ? result.ok
              ? t("Cálculo en el entorno aislado")
              : t("El cálculo ha fallado")
            : t("Calculando…")}
        </span>
        {result?.ms != null && <small>{formatNumber(result.ms, 0)} ms</small>}
        <ChevronDown size={14} className="chat-calc-chevron" />
      </summary>
      <div className="chat-calc-body">
        <span className="chat-calc-label">{t("Código")}</span>
        <pre>
          <code>{code}</code>
        </pre>
        {result && (
          <>
            <span className="chat-calc-label">
              {t(result.ok ? "Resultado" : "Error")}
            </span>
            <pre>
              <code>{result.ok ? pretty : t(result.error ?? "")}</code>
            </pre>
          </>
        )}
      </div>
    </details>
  );
}
