import { PassageResults } from "./components/PassageResults";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BookOpen,
  Camera,
  CalendarDays,
  Users,
  Database,
  Image as ImageIcon,
  Search,
  Settings as SettingsIcon,
  Settings2,
  Plus,
  Upload,
  ShieldCheck,
  ChevronRight,
  ChevronLeft,
  LayoutGrid,
  List as ListIcon,
  Table2,
  ListTree,
  CalendarRange,
  ChartColumn,
  SlidersHorizontal,
  SquareSplitHorizontal,
  FolderInput,
  ImagePlus,
  ArrowUpRight,
  Palette,
  Maximize2,
  Download,
  X,
  Bookmark,
  ScanSearch,
  Sparkles,
  Loader2,
  FileText,
  ChartScatter,
  Trash2,
  Check,
  MoreHorizontal,
  RefreshCw,
  Home as HomeIcon,
  Moon,
  Sun,
  Clock3,
  Bell,
  KeyRound,
  Map as MapIcon,
  BarChart3,
  GripVertical,
  MessageSquare,
  SquareDashedMousePointer,
  Columns2,
  Copy,
  Eraser,
  InfinityIcon,
  Wand2,
  ImageUpscale,
  GraduationCap,
  Lightbulb,
  FileImage,
  Globe,
  Images,
  Share2,
  Star,
  StarOff,
  BookmarkPlus,
  EyeOff,
  Pencil,
  NotebookPen,
} from "lucide-react";
import type {
  DatabaseColumn,
  DatabaseColumnType,
  DatabaseDetail,
  DatabaseKind,
  DatabaseSummary,
} from "../shared/databases";
import { decodeMultiSelect, isAiColumn, linkPlace } from "../shared/databases";
import type { CsvImportPlanData } from "../shared/databaseCsv";
import { legacyNotionImagePaths } from "../shared/notionAttachments";
import type {
  ImagePlan,
  Page,
  Proposal,
  PropertyFilter,
  PropertyFilterGroup,
  ViewSort,
  RecordRow,
  RecordStripItem,
  SavedSearch,
  SearchInput,
  Settings as Preferences,
  Status,
  StandardImport,
} from "../shared/imago";
import { LanguageContext, uiLocale, useT } from "./i18n";
import { LANGUAGE_NAMES, type Language } from "../shared/language";
import { UpdateBanner } from "./components/UpdateBanner";
import { applyTheme, switchTheme } from "./theme/apply";
import { applyAppIcon } from "./theme/appIcon";
import { Button, Empty, Modal, Spinner, Thumbnail } from "./components/ui";
import { Cell } from "./components/Cell";
import { Properties, type Perform } from "./components/Properties";
import { AddPropertyMenu } from "./components/AddPropertyMenu";
import { AiColumnMenu } from "./components/AiColumnMenu";
import { ColumnTypeIcon } from "./components/ColumnTypeIcon";
import { isHeritageColumn } from "../shared/heritage";
import { HistoryButtons } from "./components/HistoryButtons";
import { CsvImport, ImageImport } from "./components/ImportDialogs";
import { CriteriaBar, ViewControls } from "./components/ViewControls";
import { CriteriaPopover, CriteriaSelect } from "./components/CriteriaSelect";
import { askIndexQuality, IndexQualityDialog } from "./components/IndexQualityDialog";
import { ChatView } from "./components/chat/ChatView";
import { CompareView } from "./components/CompareView";
import { useDragEdgeScroll } from "./edgeScroll";
import { NotificationsPanel, useAnnouncements } from "./components/NotificationsPanel";
import { ConvertRelationDialog, LookupDialog, type LinkedRecordList } from "./components/RelationTools";
import { SidebarDatabases } from "./components/SidebarDatabases";
import { DataSourcePicker, SavedViewDialog, ViewColorPicker, ViewVisibility, VIEW_INFO } from "./components/SavedViews";
import { DATABASE_VIEWS, combineCriteria, moveViewKey, orderViewKeys, savedIdOf, savedViewKey, type SavedView, type ViewColor } from "../shared/savedViews";
import { VariantsView } from "./components/VariantsView";
import { RestorationsView } from "./components/RestorationsView";
import { UpscaleView } from "./components/UpscaleView";
import { WorkshopView } from "./components/WorkshopView";
import { SuggestDialog } from "./components/SuggestDialog";
import { PlatesDialog } from "./components/PlatesDialog";
import { DecisionsDialog } from "./components/DecisionsDialog";
import { MethodologyDialog } from "./components/MethodologyDialog";
import { VisualTagsCell } from "./components/VisualTagsCell";
import { Toast, type ToastAction } from "./components/Toast";
import type { BrowseList } from "./components/ViewerStrip";
import { isVisualTagsColumn } from "../shared/visualTags";
import { IiifDialog } from "./components/IiifDialog";
import { NetworkView } from "./components/NetworkView";
import { VisualMapView } from "./components/VisualMapView";
import { CleanupDialog } from "./components/CleanupDialog";
import { AuthorityDialog } from "./components/AuthorityDialog";
import { HeritageDialog } from "./components/HeritageDialog";
import { refreshHeritage } from "./heritageStore";
import { citationTemplate } from "../shared/citation";
import {
  filterOperators,
  pruneViewCriteria,
  restoreViewCriteria,
} from "../shared/viewCriteria";
import { ColumnMenu } from "./components/ColumnMenu";
import { ColumnVisibility } from "./components/ColumnVisibility";
import { StickyScrollbar } from "./components/StickyScrollbar";
import { Welcome, WELCOME_VERSION } from "./components/Welcome";
import { WhatsNewModal } from "./components/WhatsNewModal";
import { RELEASE_NOTES, releaseNotesUpTo } from "../shared/releaseNotes";
import { version as APP_VERSION } from "../package.json";
import { GuidedTour, TOUR_VERSION, type TourArea } from "./components/GuidedTour";
import { markTutorialDone, readDoneTutorials, TutorialsView } from "./components/TutorialsView";
import type { Tutorial } from "./tutorials";
import { TimelineView } from "./components/TimelineView";
import { StatisticsView } from "./components/StatisticsView";
import {
  DatabaseSearch,
  EMPTY_DATABASE_SEARCH,
  DATABASE_SEARCH_MODE_KEY,
  SEARCH_MODE_KEY,
  saveSearchMode,
  storedSearchMode,
  warmSearch,
  type DatabaseSearchState,
} from "./components/DatabaseSearch";
import {
  readColumnPrefs,
  useColumnPrefs,
  visibleColumns,
  writeColumnPrefs,
  type ColumnPrefs,
  type DatabaseViewId,
} from "./columnPrefs";
import { decodeDatabaseDate } from "../shared/databaseProperties";
import { clearCells, copyCells, PasteValueError, pasteCells, type CellClip, type CellWrite } from "../shared/cellClipboard";
import { typingElsewhere, useCellSelection } from "./cellSelection";
import { hasOpenDialog } from "./undoKeys";
import { ROLLUP_FUNCTIONS } from "../shared/databases";
import { RecordPanel } from "./components/RecordPanel";
import { DatabaseIcon, DatabaseIconPicker, OptionIcon } from "./components/DatabaseIcon";
import { optionIconValue } from "../shared/databaseIcons";
import { Settings, Jobs } from "./components/Settings";
import { Home } from "./components/Home";
import { ImagoMark } from "./components/ImagoMark";
import { ImagoAbout } from "./components/ImagoAbout";
import { buildHierarchy, type HierarchyNode } from "../shared/hierarchy";
import { QueuePopover, type QueueFilter } from "./components/QueuePopover";
import { DatabaseMap } from "./components/DatabaseMap";
import { ThenNowView } from "./components/ThenNowView";
import type { CommonsPhoto } from "../shared/commons";
import { AgreementWorkbench } from "./components/AgreementWorkbench";
import { Automations } from "./components/Automations";

/** Whether a title contains the filter, ignoring case and accents. */
function matchesTitle(title: string, filter: string) {
  const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return !filter.trim() || fold(title).includes(fold(filter.trim()));
}
type LinkedRecordSession = { list: LinkedRecordList; back: () => void };
type RecordOpenOptions = { viewer: boolean; linked?: LinkedRecordSession };

export default function App() {
  const [language, setLanguage] = useState<Language>("es");
  // Numbers and dates follow the interface language, not the system's.
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return (
    <LanguageContext.Provider value={language}>
      <Workspace onLanguage={setLanguage} />
    </LanguageContext.Provider>
  );
}
/** A stored date (YYYY-MM-DD…) as the reader's short date. */
function formatDay(value: string) {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
  if (!day) return value;
  const date = new Date(`${day}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(uiLocale());
}
/** The sections of the side menu's «Tools» group. */
const TOOL_AREAS: string[] = ["workshop", "restorations", "colorize", "upscale", "thennow", "compare"];
/** The editor and the AI engines it leads to (a section opened from the editor offers the way back). */
const WORKSHOP_AREAS: string[] = ["workshop", "restorations", "colorize", "upscale", "thennow"];
/** «Carga continua» is remembered, and adds this many records each time the end of the list shows. */
const CONTINUOUS_KEY = "imago.continuousRows";
const CONTINUOUS_STEP = 100;
/** The most rows kept on screen at once with «Carga continua»: beyond them the window slides. */
const CONTINUOUS_MAX = 500;
function Workspace({ onLanguage }: { onLanguage: (v: Language) => void }) {
  const t = useT(),
    api = window.imago;
  const [area, setArea] = useState<
      "home" | "databases" | "search" | "settings" | "chat" | "compare" | "workshop" | "restorations" | "colorize" | "upscale" | "thennow" | "tutorials"
    >("home"),
    [databases, setDatabases] = useState<DatabaseSummary[]>([]),
    [databaseId, setDatabaseId] = useState(""),
    [detail, setDetail] = useState<DatabaseDetail | null>(null),
    [status, setStatus] = useState<Status | null>(null),
    // The quality choice before the first indexing: shown once on its own
    // per session, and whenever the researcher asks to index.
    [qualityDismissed, setQualityDismissed] = useState(false),
    [qualityAsked, setQualityAsked] = useState(false),
    [tick, setTick] = useState(0),
    // The queue and status alone: job progress, without reloading the views.
    [statusTick, setStatusTick] = useState(0),
    [busy, setBusy] = useState(0),
    [toast, setToast] = useState<{ message: string; error: boolean; action?: ToastAction } | null>(
      null,
    );
  const [collapsed, setCollapsed] = useState(false),
    [settingsTab, setSettingsTab] = useState("api"),
    [queueFilter, setQueueFilter] = useState<QueueFilter | null>(null);
  const [page, setPage] = useState<Page>({ rows: [], total: 0 }),
    // The query whose answer is on screen, and the one asked last: a refresh of
    // the same query (a running job refreshes every 2 s) keeps the count visible.
    [pageKey, setPageKey] = useState(""),
    [requestKey, setRequestKey] = useState(""),
    [loading, setLoading] = useState(false),
    // Search starts in the gallery; a database sets its own view on opening.
    [view, setView] = useState<DatabaseViewId>("gallery"),
    // The saved view on screen, if any (its filters replace the database's own).
    [activeSaved, setActiveSaved] = useState<string | null>(null),
    [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState(""),
    // Search starts as Hybrid (words and meaning together); it is Literal
    // while no model is ready for semantic search.
    // Hybrid by default; the user's choice is remembered.
    [chosenMode, setMode] = useState<"literal" | "semantic" | "hybrid">(() => storedSearchMode(SEARCH_MODE_KEY)),
    [match, setMatch] = useState<"words" | "phrase" | "partial">("words"),
    [sources, setSources] = useState<"both" | "images" | "text">("both"),
    [scope, setScope] = useState<string[] | undefined>(),
    [imageQuery, setImageQuery] = useState<{
      token: string;
      fileName: string;
    } | null>(null),
    [similarId, setSimilarId] = useState<string | undefined>(),
    [weight, setWeight] = useState(0.5),
    [offset, setOffset] = useState(0),
    // «Carga continua»: the list grows as it is scrolled instead of in pages.
    [continuous, setContinuous] = useState(() => localStorage.getItem(CONTINUOUS_KEY) === "1"),
    // The rows on screen with «Carga continua»: a window that slides along
    // the list, so a long one never keeps more than CONTINUOUS_MAX rows.
    [rowWindow, setRowWindow] = useState({ key: "", start: 0, count: 0 }),
    [sorts, setSorts] = useState<ViewSort[]>([]),
    // The words and weight being searched: they follow the form after a short
    // pause in the typing; every other control applies at once.
    [settled, setSettled] = useState({ query: "", weight: 0.5 }),
    [filters, setFilters] = useState<PropertyFilter[]>([]),
    [filterGroups, setFilterGroups] = useState<PropertyFilterGroup[]>([]),
    [logic, setLogic] = useState<"and" | "or">("and"),
    [criteriaContext, setCriteriaContext] = useState(""),
    [allDetails, setAllDetails] = useState<DatabaseDetail[]>([]),
    [saved, setSaved] = useState<SavedSearch[]>([]),
    // Search also looks in the text of attached documents, unless turned off.
    [searchDocuments, setSearchDocuments] = useState(() => localStorage.getItem("imago.searchDocuments") !== "off"),
    [documentPassages, setDocumentPassages] = useState(0);
  const mode = status?.semanticReady ? chosenMode : "literal";
  useEffect(() => {
    if (query === settled.query && weight === settled.weight) return;
    // An emptied box goes back to the whole list at once; a semantic query
    // waits longer than a literal one because the model embeds it.
    const timer = setTimeout(
      () => setSettled({ query, weight }),
      !query.trim() ? 0 : mode === "literal" ? 250 : 500,
    );
    return () => clearTimeout(timer);
  }, [query, weight, settled, mode]);
  useEffect(() => {
    if (area !== "search") return;
    let cancelled = false;
    void window.imago
      .call("documentStats")
      .then((stats) => !cancelled && setDocumentPassages(stats.chunks))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [area, tick]);
  // Entering Search, or leaving Literal in it, loads the model before the first query.
  useEffect(() => {
    if (area === "search" && mode !== "literal") warmSearch();
  }, [area, mode]);
  // What Search shows: every record in scope until there is something to look for.
  const searchedWords = settled.query.trim(),
    // The weight only matters when words are compared both ways.
    searchedWeight = searchedWords && mode === "hybrid" ? settled.weight : undefined,
    imageToken = imageQuery?.token;
  const executed = useMemo<SearchInput>(() => {
    const base: SearchInput = { databaseIds: scope, filters, filterLogic: logic, filterGroups, sorts };
    const byImage = !!(imageToken || similarId);
    if (!searchedWords && !byImage) return base;
    return {
      ...base,
      query: searchedWords,
      mode: byImage ? chosenMode : mode,
      match,
      imageToken,
      similarAssetId: similarId,
      semanticWeight: searchedWeight,
      semanticSources: sources,
    };
  }, [searchedWords, searchedWeight, imageToken, similarId, chosenMode, mode, match, scope, filters, logic, filterGroups, sorts, sources]);
  // Another search starts from its first page, with nothing selected.
  const executedKey = JSON.stringify(executed),
    [shownSearch, setShownSearch] = useState(executedKey);
  if (area === "search" && shownSearch !== executedKey) {
    setShownSearch(executedKey);
    setOffset(0);
    setSelected(new Set());
  }
  const [modal, setModal] = useState<
      | "create"
      | "rename"
      | "properties"
      | "agreement"
      | "automations"
      | "decisions"
      | "suggest"
      | "plates"
      | "methodology"
      | "iiif"
      | "cleanup"
      | "authorities"
      | "heritage"
      | "convertRelation"
      | "lookup"
      | "deleteRows"
      | "deleteDatabase"
      | "saveSearch"
      | "analyze"
      | "proposals"
      | "jobs"
      | "bulkAdd"
      | null
    >(null),
    [name, setName] = useState(""),
    // What a new database is for: it chooses its starting properties.
    [newKind, setNewKind] = useState<DatabaseKind>("images"),
    [newIcon, setNewIcon] = useState<string | null>(null),
    [toolColumn, setToolColumn] = useState<string | null>(null),
    [bulkCount, setBulkCount] = useState(5),
    [csv, setCsv] = useState<CsvImportPlanData | null>(null),
    [imagePlan, setImagePlan] = useState<ImagePlan | null>(null),
    [draggingFiles, setDraggingFiles] = useState(false),
    [openRow, setOpenRow] = useState<RecordRow | null>(null),
    [recordDetail, setRecordDetail] = useState<DatabaseDetail | null>(null),
    [proposals, setProposals] = useState<Proposal[]>([]),
    [analysisColumns, setAnalysisColumns] = useState<string[]>([]),
    [analysisLanguage, setAnalysisLanguage] = useState("Español"),
    [detailed, setDetailed] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(),
    sequence = useRef(0),
    pendingFeatured = useRef<{ databaseId: string; viewId: string } | null>(null);
  // Records opened together (a point of the map), shown as a strip in the
  // record panel, and whether the panel fills the window (kept on this device).
  const [recordStrip, setRecordStrip] = useState<{ label: string; items: RecordStripItem[] } | null>(null),
    /** The list the open record came from: the viewer's strip moves along it. */
    [recordBrowse, setRecordBrowse] = useState<BrowseList | null>(null),
    [recordFullscreen, setRecordFullscreen] = useState(() => {
      try {
        return localStorage.getItem("imago.recordPanel.fullscreen") === "1";
      } catch {
        return false;
      }
    });
  const viewerBrowse = useMemo(() => recordBrowse && { ...recordBrowse, revision: tick }, [recordBrowse, tick]);
  const fillRecordPanel = (on: boolean) => {
    setRecordFullscreen(on);
    try {
      localStorage.setItem("imago.recordPanel.fullscreen", on ? "1" : "0");
    } catch {
      /* Local interface preference. */
    }
  };
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  const refreshStatus = useCallback(() => setStatusTick((n) => n + 1), []);
  // Data changes announced from the background (an import, a filled column)
  // reload the views at most once every 1.5 s: a statistic or a network that
  // takes longer than the interval between notifications would otherwise be
  // cancelled before it answers and never appear.
  const dataRefreshAt = useRef(0),
    dataRefreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshFromBackground = useCallback(() => {
    if (dataRefreshTimer.current) return;
    const wait = Math.max(0, 1500 - (Date.now() - dataRefreshAt.current));
    dataRefreshTimer.current = setTimeout(() => {
      dataRefreshTimer.current = undefined;
      dataRefreshAt.current = Date.now();
      refresh();
    }, wait);
  }, [refresh]);
  useEffect(() => () => clearTimeout(dataRefreshTimer.current), []);
  // The database's own search box (literal, semantic or both).
  // Hybrid by default; the mode the user picks is remembered.
  // The bell: notices published between releases, unread until read one by one.
  const notices = useAnnouncements();
  const [noticesAnchor, setNoticesAnchor] = useState<HTMLElement | null>(null);
  // The databases page: a filter by title, and cards in a grid or a list (kept on this device).
  const [databaseFilter, setDatabaseFilter] = useState("");
  const [databaseLayout, setDatabaseLayout] = useState<"grid" | "list">(() => {
    try {
      return localStorage.getItem("imago.databases.layout") === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const chooseDatabaseLayout = (layout: "grid" | "list") => {
    setDatabaseLayout(layout);
    try {
      localStorage.setItem("imago.databases.layout", layout);
    } catch {
      /* A preference only. */
    }
  };
  const [dbSearch, setDbSearch] = useState<DatabaseSearchState>(() => ({
    ...EMPTY_DATABASE_SEARCH,
    mode: storedSearchMode(DATABASE_SEARCH_MODE_KEY),
  }));
  useEffect(() => {
    setDbSearch((current) => (current.query ? { ...current, query: "" } : current));
  }, [databaseId]);
  const criteriaKey =
    area === "databases" && databaseId
      ? `database:${databaseId}`
      : area === "search"
        ? "search"
        : "";
  const columnSignature = allDetails
    .flatMap((detail) => detail.columns.map((column) => column.id))
    .sort()
    .join("|");
  useEffect(() => {
    if (criteriaKey === criteriaContext) return;
    if (!criteriaKey) {
      setCriteriaContext("");
      return;
    }
    if (allDetails.length !== databases.length || !status) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(`imago.criteria.${criteriaKey}`);
    } catch {
      /* Storage may be unavailable. */
    }
    const restored = pruneViewCriteria(
      restoreViewCriteria(raw),
      new Set(columnSignature.split("|")),
    );
    setFilters(restored.filters);
    setFilterGroups(restored.groups);
    setLogic(restored.logic);
    setSorts(restored.sorts);
    setOffset(0);
    setSelected(new Set());
    setCriteriaContext(criteriaKey);
  }, [
    criteriaKey,
    criteriaContext,
    columnSignature,
    allDetails.length,
    databases.length,
    status,
  ]);
  useEffect(() => {
    // A saved view keeps its own criteria: the database's are those it had before.
    if (!criteriaKey || criteriaContext !== criteriaKey || activeSaved) return;
    try {
      localStorage.setItem(
        `imago.criteria.${criteriaKey}`,
        JSON.stringify({ filters, groups: filterGroups, logic, sorts }),
      );
    } catch {
      /* Local interface preference. */
    }
  }, [criteriaKey, criteriaContext, filters, filterGroups, logic, sorts, activeSaved]);
  useEffect(() => {
    if (
      !criteriaKey ||
      criteriaKey !== criteriaContext ||
      allDetails.length !== databases.length
    )
      return;
    const previous = { filters, groups: filterGroups, logic, sorts };
    const pruned = pruneViewCriteria(
      previous,
      new Set(columnSignature.split("|")),
    );
    if (JSON.stringify(previous) !== JSON.stringify(pruned)) {
      setFilters(pruned.filters);
      setFilterGroups(pruned.groups);
      setSorts(pruned.sorts);
    }
  }, [
    columnSignature,
    criteriaContext,
    criteriaKey,
    allDetails.length,
    databases.length,
    filters,
    filterGroups,
    logic,
    sorts,
  ]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      for (const details of document.querySelectorAll("details[open]"))
        if (!details.contains(target) || target.closest(".actions-menu button"))
          details.removeAttribute("open");
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  useEffect(() => {
    const ask = () => setQualityAsked(true);
    window.addEventListener("imago:index-quality", ask);
    return () => window.removeEventListener("imago:index-quality", ask);
  }, []);
  const notify = useCallback((message: string, error = false, action?: ToastAction) => {
    setToast({ message, error, action });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), error ? 14000 : action ? 10000 : 6000);
  }, []);
  const updateInstallLock = useRef(false),
    [updateInstallRequested, setUpdateInstallRequested] = useState(false);
  const updateInstallation = {
    requested: updateInstallRequested,
    request: async (password?: string) => {
      if (updateInstallLock.current) return;
      updateInstallLock.current = true;
      setUpdateInstallRequested(true);
      try {
        // The installer can accept the request before the window has closed.
        await api.call("updateInstall", password ? { password } : undefined);
      } catch (error) {
        updateInstallLock.current = false;
        setUpdateInstallRequested(false);
        notify(error instanceof Error ? error.message : String(error), true);
      }
    },
  };
  const perform: Perform = useCallback(
    async (work, message) => {
      setBusy((n) => n + 1);
      try {
        await work();
        if (message) notify(message);
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true);
      } finally {
        setBusy((n) => n - 1);
      }
    },
    [notify],
  );
  useEffect(() => {
    if (!api) return;
    return api.onChange((scope) =>
      scope === "jobs" ? refreshStatus() : scope === "data" ? refreshFromBackground() : undefined,
    );
  }, [api, refreshStatus, refreshFromBackground]);
  useEffect(() => {
    if (!api) return;
    return api.onDrop((result) => {
      setDraggingFiles(false);
      if (result.error) notify(result.error, true);
      else if (result.plan) {
        // Images dropped on a database: one new record per image, at once.
        const plan = result.plan;
        if (!plan.matches.length) {
          notify(t("No hay imágenes compatibles entre los archivos soltados."), true);
          return;
        }
        void perform(async () => {
          await api.call("importImages", {
            token: plan.token,
            storage: "copy",
            createUnmatched: true,
            columnId: plan.columnId,
            assignments: plan.matches.map((m) => ({
              pathToken: m.pathToken,
              rowId: null,
            })),
          });
          refresh();
        }, plan.matches.length === 1
          ? "Creando un registro con la imagen…"
          : "Creando un registro por cada imagen…");
      }
      else if (result.queryImage) {
        setImageQuery(result.queryImage);
        setSimilarId(undefined);
      }
    });
  }, [api, notify, perform, refresh, t]);
  // Job progress (statusTick) asks for the status alone; a data change (tick)
  // also lists the databases and saved searches again (and so their details).
  const listedAt = useRef(-1);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const withLists = listedAt.current !== tick;
    void Promise.all([
      api.call("status"),
      withLists ? api.call("listDatabases") : null,
      withLists ? api.call("savedSearches") : null,
    ])
      .then(([s, ds, ss]) => {
        if (cancelled) return;
        listedAt.current = tick;
        setStatus(s);
        if (ds) setDatabases(ds);
        if (ss) setSaved(ss);
        onLanguage(s.settings.language);
        applyTheme(s.settings);
        void applyAppIcon(
          document.documentElement.classList.contains("dark"),
        ).catch(() => {});
      })
      .catch((e) => notify(e.message, true));
    return () => {
      cancelled = true;
    };
  }, [api, tick, statusTick, notify, onLanguage]);
  // While jobs run, their progress is polled; the views reload only when the
  // data change (a notification of scope «data» or a job finishing).
  const jobsActive = !!status?.jobs.some((j) => ["queued", "running"].includes(j.state));
  useEffect(() => {
    if (!jobsActive) return;
    const timer = setInterval(refreshStatus, 2000);
    return () => clearInterval(timer);
  }, [jobsActive, refreshStatus]);
  useEffect(() => {
    if (!status) return;
    const media = matchMedia("(prefers-color-scheme: dark)"),
      listener = () => {
        applyTheme(status.settings);
        void applyAppIcon(
          document.documentElement.classList.contains("dark"),
        ).catch(() => {});
      };
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [status]);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void Promise.all(databases.map((d) => api.call("detail", { id: d.id })))
      .then((ds) => {
        if (!cancelled) setAllDetails(ds);
      })
      .catch((e) => notify(e.message, true));
    return () => {
      cancelled = true;
    };
  }, [api, databases, notify]);
  useEffect(() => {
    setDetail(allDetails.find((d) => d.database.id === databaseId) ?? null);
  }, [databaseId, allDetails]);
  useEffect(() => {
    setSelected(new Set());
    setOffset(0);
  }, [area, databaseId]);
  // Saved views of the open database (and the database they were listed for),
  // and the open database's view preferences on this device.
  const [savedViews, setSavedViews] = useState<SavedView[]>([]),
    [savedViewsFor, setSavedViewsFor] = useState<string | null>(null);
  const [prefs, updatePrefs] = useColumnPrefs(detail?.database.id ?? null);
  // Where the views other than the table take their records from: the main
  // table (the whole database), or the records a saved view keeps. The table
  // always shows the whole database; a saved view on screen uses its own.
  const sourceOffered = area === "databases" && !activeSaved && view !== "table";
  const sourceView = sourceOffered
    ? (savedViews.find((v) => savedViewKey(v.id) === prefs.dataSource) ?? null)
    : null;
  const effectiveCriteria = useMemo(
    () => combineCriteria(sourceView?.criteria, { filters, filterLogic: logic, filterGroups }),
    [sourceView, filters, logic, filterGroups],
  );
  // What a database view shows: its filters (on top of its data source) plus
  // its search box. The table, gallery, timeline, statistics, network, visual
  // map, variants and column calculations all use it.
  const viewSearch = useMemo<SearchInput>(() => {
    const query = dbSearch.query.trim(),
      semantic = query && dbSearch.mode !== "literal" && !!status?.semanticReady;
    return {
      databaseIds: [databaseId],
      filters: effectiveCriteria.filters,
      filterLogic: effectiveCriteria.filterLogic,
      filterGroups: effectiveCriteria.filterGroups,
      ...(query
        ? semantic
          ? {
              query,
              mode: dbSearch.mode,
              semanticSources: dbSearch.sources,
              semanticLimit: dbSearch.limit,
              match: "words" as const,
            }
          : { query, match: "words" as const }
        : {}),
    };
  }, [databaseId, effectiveCriteria, dbSearch, status?.semanticReady]);
  const viewSearchKey = JSON.stringify(viewSearch);
  const hierarchyColumn = detail?.columns.find(
    (column) =>
      column.type === "relation" &&
      column.config.relationTargetDatabaseId === detail.database.id,
  );
  const effectiveView =
    (view === "tree" && (!hierarchyColumn || area !== "databases")) ||
    (["map", "timeline", "stats", "variants", "network", "visualmap"].includes(view) && area !== "databases")
      ? "table"
      : view;
  const showsRecordList = ["table", "gallery", "tree"].includes(effectiveView),
    continuousList = continuous && showsRecordList && (area === "databases" || area === "search");
  // The last pages seen, by query: coming back to a database (from the
  // comparison table, say) shows its rows at once while they are refreshed,
  // instead of an empty table until the query answers.
  const pageCache = useRef(new Map<string, typeof page>());
  // With «Carga continua» the window of rows follows the scroll; a new
  // query, filter or order starts again from the first ones.
  const listKey = JSON.stringify(area === "search" ? executed : { ...viewSearch, sorts }),
    sameList = rowWindow.key === listKey,
    continuousStart = sameList ? rowWindow.start : 0,
    continuousCount = sameList ? rowWindow.count : CONTINUOUS_STEP,
    // Where the rows on screen begin in the whole list.
    rowsOffset = continuousList ? continuousStart : offset,
    rowsLimit = continuousList ? continuousCount : 100;
  // A search answers at most 200 records: a longer window is read in parts,
  // one after another, so a refresh never floods the database.
  const searchAll = useCallback(
    async (input: SearchInput & { offset: number; limit: number }): Promise<Page> => {
      if (input.limit <= 200) return api.call("search", input);
      let first: Page | null = null;
      const rows: RecordRow[] = [];
      for (let at = 0; at < input.limit; at += 200) {
        const part: Page = await api.call("search", { ...input, offset: input.offset + at, limit: Math.min(200, input.limit - at) });
        first ??= part;
        rows.push(...part.rows);
        if (part.rows.length < Math.min(200, input.limit - at)) break;
      }
      return { ...first!, rows };
    },
    [api],
  );
  useEffect(() => {
    const id = ++sequence.current;
    if (
      !api ||
      area === "settings" ||
      area === "home" ||
      area === "chat" ||
      area === "compare" ||
      area === "workshop" ||
      area === "restorations" ||
      area === "colorize" ||
      area === "upscale" ||
      area === "thennow" ||
      area === "tutorials" ||
      (area === "databases" && !databaseId) ||
      criteriaContext !== criteriaKey
    ) {
      setPage({ rows: [], total: 0 });
      setPageKey("");
      setRequestKey("");
      setLoading(false);
      return;
    }
    setLoading(true);
    const base = area === "search" ? { ...executed } : { ...viewSearch, sorts },
      input = { ...base, offset: rowsOffset, limit: rowsLimit };
    const cacheKey = JSON.stringify(input),
      cached = pageCache.current.get(cacheKey);
    setRequestKey(cacheKey);
    // The cached page answers exactly this query: show it until the fresh one.
    if (cached) {
      setPage(cached);
      setPageKey(cacheKey);
    }
    void searchAll(input)
      .then((p) => {
        pageCache.current.delete(cacheKey);
        pageCache.current.set(cacheKey, p);
        if (pageCache.current.size > 12) pageCache.current.delete(pageCache.current.keys().next().value!);
        if (id === sequence.current) {
          setPage(p);
          setPageKey(cacheKey);
        }
      })
      .catch((e) => {
        if (id === sequence.current) notify(e.message, true);
      })
      .finally(() => {
        if (id === sequence.current) setLoading(false);
      });
  }, [
    api,
    area,
    databaseId,
    executed,
    criteriaContext,
    criteriaKey,
    filters,
    logic,
    filterGroups,
    sorts,
    tick,
    viewSearch,
    notify,
    rowsOffset,
    rowsLimit,
    searchAll,
  ]);
  useEffect(() => {
    // Deleting rows or a changed result set can leave the page beyond the end.
    if (offset > 0 && offset >= page.total) setOffset(0);
  }, [offset, page.total]);
  const openRowId = openRow?.id;
  useEffect(() => {
    let cancelled = false;
    if (openRowId)
      void api
        .call("getRow", { id: openRowId })
        .then((row) => {
          if (!cancelled)
            setOpenRow((current) =>
              current?.id === openRowId ? row : current,
            );
        })
        .catch(() => {
          if (!cancelled)
            setOpenRow((current) =>
              current?.id === openRowId ? null : current,
            );
        });
    return () => {
      cancelled = true;
    };
  }, [api, openRowId, tick]);
  // First run: introduction (language, what Imago does, models), then the
  // guided tour. Test drivers never see them unless a test asks.
  const [welcomeOpen, setWelcomeOpen] = useState(false),
    [tourOpen, setTourOpen] = useState(false),
    [afterTour, setAfterTour] = useState<"api" | null>(null),
    // The tutorial being followed, and those finished on this computer.
    [tutorial, setTutorial] = useState<Tutorial | null>(null),
    [doneTutorials, setDoneTutorials] = useState(readDoneTutorials),
    // The tutorials window of the top bar, and the tutorial just finished
    // (it opens the window to congratulate and point to the next one).
    [tutorialsOpen, setTutorialsOpen] = useState(false),
    [justFinished, setJustFinished] = useState<Tutorial | null>(null),
    welcomeChecked = useRef(false);
  // After an update: what is new, once (as in Nodus Research). A first
  // installation sees the introduction instead and starts from this version.
  const [whatsNew, setWhatsNew] = useState<"startup" | "settings" | null>(null);
  useEffect(() => {
    if (!status || welcomeChecked.current) return;
    welcomeChecked.current = true;
    if (status.automated) return;
    if ((status.settings.welcomeVersion ?? 0) < WELCOME_VERSION) {
      setWelcomeOpen(true);
      if (!status.settings.welcomeVersion) void api.call("updateSettings", { whatsNewVersion: APP_VERSION }).catch(() => {});
      return;
    }
    if (status.settings.whatsNewVersion !== APP_VERSION) {
      if (RELEASE_NOTES.some((n) => n.version === APP_VERSION.split("-")[0])) setWhatsNew("startup");
      else void api.call("updateSettings", { whatsNewVersion: APP_VERSION }).catch(() => {});
    }
  }, [status, api]);
  const [compareSeed, setCompareSeed] = useState<string[] | null>(null);
  const finishStandardImport = (result: StandardImport) => {
    notify(
      t("Importados {r} registros con {p} imágenes y {a} anotaciones.")
        .replace("{r}", String(result.records))
        .replace("{p}", String(result.photos))
        .replace("{a}", String(result.annotations)) +
        (result.failed ? " " + t("{n} imágenes no se pudieron leer.").replace("{n}", String(result.failed)) : ""),
      result.failed > 0,
    );
    refresh();
    navigate(result.databaseId);
  };
  const [analysisTask, setAnalysisTask] = useState<"describe" | "transcribe">("describe");
  const [restoreSeed, setRestoreSeed] = useState<{ assetId: string; baseId?: string | null; task?: "restore" | "colorize" } | null>(null);
  const clearRestoreSeed = useCallback(() => setRestoreSeed(null), [setRestoreSeed]);
  const [colorSeed, setColorSeed] = useState<{ assetId: string; baseId?: string | null } | null>(null);
  const clearColorSeed = useCallback(() => setColorSeed(null), [setColorSeed]);
  // The «Tools» group of the side menu folds like Nodus's groups and stays as left.
  const [toolsCollapsed, setToolsCollapsed] = useState(() => {
    try {
      return localStorage.getItem("imago.nav.toolsCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleTools = (value: boolean) => {
    setToolsCollapsed(value);
    try {
      localStorage.setItem("imago.nav.toolsCollapsed", value ? "1" : "0");
    } catch {
      /* A preference only. */
    }
  };
  // Opening one of its sections from elsewhere (a record, the tour) unfolds it.
  useEffect(() => {
    if (TOOL_AREAS.includes(area)) setToolsCollapsed(false);
  }, [area]);
  const [upscaleSeed, setUpscaleSeed] = useState<{ assetId: string; baseId?: string | null } | null>(null);
  const clearUpscaleSeed = useCallback(() => setUpscaleSeed(null), [setUpscaleSeed]);
  const [workshopSeed, setWorkshopSeed] = useState<{ assetId: string; versionId?: string | null } | null>(null);
  const [thenNowSeed, setThenNowSeed] = useState<{ assetId: string; photo?: CommonsPhoto | null } | null>(null);
  const clearThenNowSeed = useCallback(() => setThenNowSeed(null), [setThenNowSeed]);
  /** Where files dropped on «Antes y ahora» go (the old image, the recent one, one more). */
  const [thenNowDrop, setThenNowDrop] = useState("thennow:then");
  const clearWorkshopSeed = useCallback(() => setWorkshopSeed(null), [setWorkshopSeed]);
  /** An AI section opened from the workshop offers the way back to it. */
  const [fromWorkshop, setFromWorkshop] = useState(false);
  useEffect(() => {
    if (!WORKSHOP_AREAS.includes(area)) setFromWorkshop(false);
  }, [area]);
  const clearCompareSeed = useCallback(() => setCompareSeed(null), [setCompareSeed]);
  const openApiSettings = () => {
    setSettingsTab("api");
    setArea("settings");
  };
  // The chat beside a database: open or closed, and its width, are remembered.
  const [chatPanel, setChatPanel] = useState(() => {
    try {
      return localStorage.getItem("imago.chat.panelOpen") === "1";
    } catch {
      return false;
    }
  });
  const [chatWidth, setChatWidth] = useState(() => {
    try {
      return Number(localStorage.getItem("imago.chat.panelWidth")) || 440;
    } catch {
      return 440;
    }
  });
  const toggleChatPanel = (open: boolean) => {
    setChatPanel(open);
    try {
      localStorage.setItem("imago.chat.panelOpen", open ? "1" : "0");
    } catch {
      /* A preference only. */
    }
  };
  const resizeChat = (width: number, save = true) => {
    const next = Math.round(Math.max(340, Math.min(width, window.innerWidth * 0.7)));
    setChatWidth(next);
    if (save)
      try {
        localStorage.setItem("imago.chat.panelWidth", String(next));
      } catch {
        /* A preference only. */
      }
  };
  const openEmbeddingSettings = () => {
    setSettingsTab("models");
    setArea("settings");
  };
  const tourArea = useCallback(
    (target: TourArea, tab?: string) => {
      setArea(target);
      if (target === "settings") setSettingsTab(tab ?? "api");
      if (target === "databases") {
        const first = databaseId || databases[0]?.id;
        if (first && first !== databaseId) setDatabaseId(first);
        setView("table");
      }
    },
    [databaseId, databases],
  );
  /** The database's layout again, after its properties or options changed. */
  const reloadDetail = async (id: string) => {
    const next = await api.call("detail", { id });
    setDetail((current) => (current?.database.id === id ? next : current));
    setAllDetails((all) => all.map((d) => (d.database.id === id ? next : d)));
    setRecordDetail((current) => (current?.database.id === id ? next : current));
    refreshHeritage();
    refresh();
  };
  // A heritage element added from a cell or the viewer: the property's options changed.
  const openDatabaseId = detail?.database.id;
  useEffect(() => {
    if (!openDatabaseId) return;
    const reload = () => void reloadDetail(openDatabaseId);
    window.addEventListener("imago:reload-detail", reload);
    return () => window.removeEventListener("imago:reload-detail", reload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDatabaseId]);
  const navigate = (id: string) => {
    setArea("databases");
    setDatabaseId(id);
    // A database opens in Table, or in the view the researcher featured: a
    // featured saved view opens once its database's saved views are listed.
    const featured = readColumnPrefs(id).defaultView ?? null,
      featuredSaved = savedIdOf(featured);
    pendingFeatured.current = featuredSaved ? { databaseId: id, viewId: featuredSaved } : null;
    setView(featuredSaved ? "table" : ((featured as DatabaseViewId | null) ?? "table"));
    setQuery("");
    setFilters([]);
    setSimilarId(undefined);
  };
  /**
   * Opens a record with its list. The viewer can follow the database view
   * or search results on screen, or a list supplied by the caller.
   */
  /** A record cited by the chat, opened in its panel on its own. */
  const openCitedRecord = (rowId: string) =>
    void perform(async () => open(await api.call("getRow", { id: rowId }), null));
  const recordOpenRequest = useRef(0);
  const [linkedRecord, setLinkedRecord] = useState<LinkedRecordSession | null>(null);
  /** The record was opened straight into its image viewer, without showing its panel first. */
  const [viewerOnly, setViewerOnly] = useState(false);
  const open = async (row: RecordRow, browse?: BrowseList | null, options?: RecordOpenOptions) => {
    const request = ++recordOpenRequest.current;
    const at = page.rows.findIndex((r) => r.id === row.id);
    const knownDetail = browse !== undefined
      ? (recordDetail?.database.id === row.databaseId ? recordDetail : allDetails.find((d) => d.database.id === row.databaseId))
      : undefined;
    const nextDetail = knownDetail ?? await api.call("detail", { id: row.databaseId });
    // Search results are already hydrated. The open-row effect refreshes
    // the displayed record in the background after a strip navigation.
    const nextRow = browse !== undefined ? row : await api.call("getRow", { id: row.id });
    if (request !== recordOpenRequest.current) return;
    setRecordDetail(nextDetail);
    if (browse === undefined || options) {
      setViewerOnly(options?.viewer ?? false);
      setLinkedRecord(options?.linked ?? null);
      if (options?.linked) setRecordStrip(null);
    }
    setOpenRow(nextRow);
    setRecordBrowse(
      browse !== undefined
        ? browse
        : (area === "databases" || area === "search") && at >= 0
          ? {
              input: area === "search" ? { ...executed } : { ...viewSearch, sorts },
              index: rowsOffset + at,
              total: page.total,
              label: area === "search" ? t("Resultados de la búsqueda") : (detail?.database.name ?? ""),
            }
          : null,
    );
  };
  const openLinkedRow = async (rowId: string, list: LinkedRecordList, options?: RecordOpenOptions) => {
    const request = ++recordOpenRequest.current;
    const row = await api.call("getRow", { id: rowId });
    if (request !== recordOpenRequest.current) return;
    const index = list.photoIds.indexOf(rowId);
    const browse = index < 0 ? null : {
      rowIds: list.photoIds, index, total: list.photoIds.length, label: list.label,
    };
    await open(row, browse, options);
  };
  const backToLinkedOrigin = linkedRecord ? () => {
    ++recordOpenRequest.current;
    linkedRecord.back();
  } : undefined;
  // The last box ticked or unticked: Shift+click applies the same to every
  // record between it and the one clicked, as in a file manager.
  const selectAnchor = useRef<string | null>(null);
  const select = (id: string, range = false) => {
    const anchor = selectAnchor.current;
    selectAnchor.current = id;
    setSelected((old) => {
      const next = new Set(old),
        on = !old.has(id);
      const from = range && anchor ? page.rows.findIndex((r) => r.id === anchor) : -1,
        to = page.rows.findIndex((r) => r.id === id);
      const ids = from >= 0 && to >= 0 ? page.rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.id) : [id];
      for (const rowId of ids) {
        if (on) next.add(rowId);
        else next.delete(rowId);
      }
      return next;
    });
  };
  /** A checkbox change, with Shift held when it came from a Shift+click. */
  const selectFrom = (id: string, event: React.ChangeEvent<HTMLInputElement>) =>
    select(id, (event.nativeEvent as MouseEvent).shiftKey === true);
  const startCsv = () =>
    void perform(async () => {
      const p = await api.call("csvPreview");
      if (p) setCsv(p);
    });
  const startImages = (source: "files" | "folder") => {
    if (!detail) return;
    void perform(async () => {
      const plan = await api.call("imagePreview", {
        databaseId: detail.database.id,
        source,
      });
      if (plan) setImagePlan(plan);
    });
  };
  const attachImage = (row: RecordRow, columnId?: string) => {
    const target =
      allDetails.find((entry) => entry.database.id === row.databaseId) ??
      (detail?.database.id === row.databaseId ? detail : undefined);
    if (!target) return;
    const targetColumn = columnId ?? target.columns.find(
      (column) => column.type === "attachment" || column.type === "files",
    )?.id;
    void perform(async () => {
      const plan = await api.call("imagePreview", {
        databaseId: target.database.id,
        columnId: targetColumn,
        source: "files",
      });
      if (!plan) return;
      if (!plan.matches.length) {
        notify(t("No hay imágenes válidas."), true);
        return;
      }
      await api.call("importImages", {
        token: plan.token,
        storage: "copy",
        createUnmatched: true,
        columnId: targetColumn,
        assignments: plan.matches.map((match) => ({
          pathToken: match.pathToken,
          rowId: row.id,
        })),
      });
      refresh();
      notify(
        `${plan.matches.length.toLocaleString()} ${t(
          plan.matches.length === 1 ? "imagen en cola" : "imágenes en cola",
        )}`,
      );
    });
  };
  const importExternal = (command: "nodusImport" | "notionImport") =>
    void perform(async () => {
      const result = await api.call(command);
      if (result) {
        refresh();
        notify(
          `${result.databases} bases · ${result.attachments} adjuntos. ${result.notices.join(" ")}`,
        );
      }
    });
  // Enter or «Buscar»: without waiting for the pause, or again if already searched.
  const searchNow = () => {
    if (query === settled.query && weight === settled.weight) refresh();
    else setSettled({ query, weight });
  };
  const similar = (id: string) => {
    setOpenRow(null);
    setArea("search");
    setMode("semantic");
    setQuery("");
    setSimilarId(id);
    setImageQuery(null);
    setSettled((current) => ({ ...current, query: "" }));
  };
  const modelReady = !!status?.semanticReady;
  // Notion-style table columns: drag a header to move it (the order is saved
  // with the database, so the record panel and exports follow it), drag its
  // right edge to resize (width kept per database on this device), or move it
  // with Alt+←/→ from the keyboard.
  const [dragColumn, setDragColumn] = useState<string | null>(null),
    [dropColumn, setDropColumn] = useState<{
      id: string;
      side: "before" | "after";
    } | null>(null),
    [columnMenu, setColumnMenu] = useState<string | null>(null),
    [menuView, setMenuView] = useState<"main" | "calc">("main"),
    [viewMenuAt, setViewMenuAt] = useState<{ id: string; saved?: boolean; tab: HTMLElement } | null>(null),
    // Naming or editing a saved view.
    [viewDialog, setViewDialog] = useState<SavedView | "new" | null>(null),
    [editColumn, setEditColumn] = useState<string | null>(null),
    [createType, setCreateType] = useState<DatabaseColumnType | null>(null),
    [addPropertyOpen, setAddPropertyOpen] = useState(false),
    [aiMenu, setAiMenu] = useState<string | null>(null),
    [aiPending, setAiPending] = useState<Set<string>>(() => new Set()),
    [cellStream, setCellStream] = useState<Record<string, string>>({}),
    [filterRequest, setFilterRequest] = useState(0),
    [sortRequest, setSortRequest] = useState(0),
    [summaries, setSummaries] = useState<Record<string, string>>({}),
    [stickyLeft, setStickyLeft] = useState<Record<string, number>>({});
  const columnWidths = prefs.widths,
    menuAnchor = useRef<HTMLElement | null>(null),
    addPropertyAnchor = useRef<HTMLElement | null>(null),
    aiMenuAnchor = useRef<HTMLElement | null>(null),
    tableRef = useRef<HTMLTableElement>(null),
    tableScrollRef = useRef<HTMLDivElement>(null),
    shownColumns = detail ? visibleColumns(detail.columns, prefs) : [],
    // Frozen columns: the selection box and every shown column up to the one
    // chosen stay put while the table scrolls sideways.
    frozenAt = shownColumns.findIndex((c) => c.id === prefs.freezeThrough),
    frozenIds = frozenAt < 0 ? [] : shownColumns.slice(0, frozenAt + 1).map((c) => c.id),
    frozenKey = frozenIds.join("|");
  // Dragging a column towards an edge scrolls the table gently.
  useDragEdgeScroll(tableScrollRef, !!dragColumn);
  // Cells selected as in a spreadsheet (database tables): copy, paste, empty.
  const cellTable =
    area === "databases" &&
    !!detail &&
    (view === "table" ||
      (view === "tree" &&
        !detail.columns.some((c) => c.type === "relation" && c.config.relationTargetDatabaseId === detail.database.id)));
  const cells = useCellSelection(
    cellTable ? page.rows.length : 0,
    cellTable ? shownColumns.length : 0,
    [databaseId, listKey, view, rowsOffset, shownColumns.map((c) => c.id).join("|")].join("·"),
    tableScrollRef,
  );
  const cellClip = useRef<CellClip | null>(null);
  const selectedCells = () => {
    const b = cells.bounds;
    return b
      ? { rows: page.rows.slice(b.r0, b.r1 + 1), columns: shownColumns.slice(b.c0, b.c1 + 1) }
      : { rows: [], columns: [] };
  };
  const cellCount = cells.bounds ? (cells.bounds.r1 - cells.bounds.r0 + 1) * (cells.bounds.c1 - cells.bounds.c0 + 1) : 0;
  const copySelectedCells = (clipboard?: DataTransfer | null) => {
    const { rows, columns } = selectedCells();
    if (!rows.length) return;
    const clip = copyCells(rows, columns);
    cellClip.current = clip;
    if (clipboard) clipboard.setData("text/plain", clip.text);
    else void navigator.clipboard.writeText(clip.text);
    notify(`${(rows.length * columns.length).toLocaleString(uiLocale())} ${t("celdas copiadas")}`);
  };
  const skippedCells = (skipped: number) => skipped ? ` · ${skipped.toLocaleString(uiLocale())} ${t("sin cambiar: Imago las calcula o guardan archivos o relaciones")}` : "";
  const writeCells = (writes: CellWrite[], skipped: number) => {
    const note = skippedCells(skipped);
    if (!writes.length) return notify(t("Nada que cambiar") + note);
    void perform(async () => {
      await api.call("setCells", { cells: writes });
      refresh();
      notify(`${writes.length.toLocaleString(uiLocale())} ${t("celdas pegadas")}${note}`);
    });
  };
  const pasteSelectedCells = (text: string) => {
    const b = cells.bounds;
    if (!b) return;
    try {
      const { writes, skipped } = pasteCells(text, cellClip.current, page.rows.slice(b.r0), shownColumns.slice(b.c0), {
        rows: b.r1 - b.r0 + 1,
        cols: b.c1 - b.c0 + 1,
      });
      writeCells(writes, skipped);
    } catch (error) {
      if (!(error instanceof PasteValueError)) throw error;
      notify(`${t("No se ha pegado nada: un valor no encaja en")} «${error.column}» («${error.value}»). ${error.message}`, true);
    }
  };
  const clearHistoryBusy = useRef(false);
  const showClearNotice = (message: string, databaseId: string, batchId: string, next: "undo" | "redo") => {
    notify(message, false, {
      label: next === "undo" ? "Deshacer" : "Rehacer",
      onClick: () => {
        if (clearHistoryBusy.current) return;
        clearHistoryBusy.current = true;
        void perform(async () => {
          const changes = await api.call(next, { scope: "all", databaseId, batchId });
          refresh();
          const result = t(next === "undo" ? "cambios deshechos" : "cambios rehechos");
          showClearNotice(`${changes.toLocaleString(uiLocale())} ${result}`, databaseId, batchId, next === "undo" ? "redo" : "undo");
        }).finally(() => { clearHistoryBusy.current = false; });
      },
    });
  };
  const emptySelectedCells = () => {
    if (!detail || clearHistoryBusy.current) return;
    const id = detail.database.id;
    const { rows, columns } = selectedCells();
    const { writes, skipped } = clearCells(rows, columns);
    const note = skippedCells(skipped);
    if (!writes.length) {
      if (!toast?.action) notify(t("Nada que cambiar") + note);
      return;
    }
    clearHistoryBusy.current = true;
    void perform(async () => {
      const { batchId, changes } = await api.call("clearTableCells", {
        databaseId: id,
        cells: writes.map(({ rowId, columnId }) => ({ rowId, columnId })),
      });
      if (!batchId) {
        if (!toast?.action) notify(t("Nada que cambiar") + note);
        return;
      }
      refresh();
      const message = changes === 1 ? t("1 celda vaciada") : `${changes.toLocaleString(uiLocale())} ${t("celdas vaciadas")}`;
      showClearNotice(message + note, id, batchId, "undo");
    }).finally(() => { clearHistoryBusy.current = false; });
  };
  const cellActions = useRef({ copy: copySelectedCells, paste: pasteSelectedCells, empty: emptySelectedCells });
  useLayoutEffect(() => {
    cellActions.current = { copy: copySelectedCells, paste: pasteSelectedCells, empty: emptySelectedCells };
  });
  const hasCellSelection = !!cells.bounds,
    clearCellSelection = cells.clear;
  useEffect(() => {
    if (!hasCellSelection) return;
    // Keys reach the table only while nothing else has them: a field, an
    // editor, a dialog or the record panel.
    const busyElsewhere = () =>
      typingElsewhere() || hasOpenDialog() || !!document.querySelector(".record-panel");
    const onCopy = (e: ClipboardEvent) => {
      if (busyElsewhere() || window.getSelection()?.toString()) return;
      e.preventDefault();
      cellActions.current.copy(e.clipboardData);
    };
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData("text/plain");
      if (busyElsewhere() || !text) return;
      e.preventDefault();
      cellActions.current.paste(text);
    };
    const onKey = (e: KeyboardEvent) => {
      if (busyElsewhere() || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") clearCellSelection();
      else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        cellActions.current.empty();
      }
    };
    // A click outside the table (and its selection bar) lets the cells go.
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.(".data-table, .cell-selection-bar, .toast")) clearCellSelection();
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [hasCellSelection, clearCellSelection]);
  // «Carga continua»: when the end of the list comes into sight the next
  // records load, and when its start does (after scrolling back up) the
  // earlier ones. Past CONTINUOUS_MAX rows the window slides: rows far above
  // or below are let go, and the browser keeps the rows in view where they
  // are (scroll anchoring). One load at a time; the observers are renewed
  // after each, so a list still too short to scroll keeps growing.
  const moreRows = useRef<HTMLDivElement>(null),
    earlierRows = useRef<HTMLDivElement>(null);
  const slide = useRef((_direction: "down" | "up") => {});
  useLayoutEffect(() => {
    slide.current = (direction) => {
      if (!continuousList || loading || pageKey !== requestKey) return;
      const start = continuousStart,
        end = start + page.rows.length;
      if (direction === "down") {
        if (end >= page.total) return;
        const count = Math.min(CONTINUOUS_MAX, page.rows.length + CONTINUOUS_STEP);
        setRowWindow({ key: listKey, start: end + CONTINUOUS_STEP - count, count });
      } else {
        if (start <= 0) return;
        const from = Math.max(0, start - CONTINUOUS_STEP);
        setRowWindow({ key: listKey, start: from, count: Math.min(CONTINUOUS_MAX, end - from) });
      }
    };
  });
  const atListEnd = rowsOffset + page.rows.length >= page.total;
  useEffect(() => {
    if (!continuousList || loading) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) return slide.current(entry.target === earlierRows.current ? "up" : "down");
      },
      { rootMargin: "600px 0px" },
    );
    for (const el of [moreRows.current, earlierRows.current]) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, [continuousList, loading, page.rows.length, page.total, continuousStart, atListEnd]);
  const saveWidths = (next: Record<string, number>) =>
    updatePrefs((p) => ({ ...p, widths: next }));
  // AI properties write into their cells live; the saved value replaces it.
  useEffect(
    () =>
      api.onCellStream?.(({ rowId, columnId, text }) => {
        const key = rowId + ":" + columnId;
        setCellStream((current) => {
          if (text != null) return { ...current, [key]: text };
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
        if (text == null) {
          setAiPending((current) => {
            if (!current.has(key)) return current;
            const next = new Set(current);
            next.delete(key);
            return next;
          });
          refresh();
        }
      }),
    [api, refresh],
  );
  useEffect(() => {
    // The cell spinners last while an analysis is waiting or running.
    if (
      !status?.jobs.some(
        (j) => j.kind === "analyze" && ["queued", "running"].includes(j.state),
      )
    )
      setAiPending((current) => (current.size ? new Set() : current));
  }, [status?.jobs]);
  /** One table cell for a property: images as a thumbnail, relations as a
   * link to the record and everything else as an editable cell. */
  const renderCell = (row: RecordRow, c: DatabaseColumn) => {
    if (["attachment", "files"].includes(c.type)) {
      const images = row.images.filter((a) => a.columnId === c.id);
      return (
        <button
          className="cell-images"
          onClick={() => void perform(() => open(row))}
        >
          <Thumbnail revision={images[0]?.revision} id={images[0]?.id} />
          <span>{images.length || "—"}</span>
        </button>
      );
    }
    if (c.type === "documents") {
      // The documents by name, with a mark while they convert; the record panel reads them.
      const documents = (row.documents ?? []).filter((d) => d.columnId === c.id);
      const busy = documents.some((d) => d.state === "pending" || d.state === "running");
      return (
        <button
          className="cell-documents"
          title={documents.map((d) => d.fileName).join("\n")}
          onClick={() => void perform(() => open(row))}
        >
          {documents.length ? (
            <>
              <FileText size={14} aria-hidden="true" />
              <span>{documents.length === 1 ? documents[0].fileName : `${documents.length} ${t("documentos")}`}</span>
              {busy && <Loader2 size={12} className="spin" aria-label={t("Convirtiendo")} />}
            </>
          ) : (
            <span className="muted">—</span>
          )}
        </button>
      );
    }
    if (c.type === "relation") {
      // The linked records by title, with where each link places the record.
      const links = row.links?.[c.id] ?? [];
      return (
        <button
          className="cell-relation"
          data-testid="relation-cell"
          title={links.map((l) => (linkPlace(l) ? `${l.title} (${linkPlace(l)})` : l.title)).join("\n")}
          onClick={() => void perform(() => open(row))}
        >
          {links.length ? (
            links.slice(0, 3).map((l) => (
              <span key={l.id} className="relation-pill">
                {l.title}
                {linkPlace(l) && <small>{linkPlace(l)}</small>}
              </span>
            ))
          ) : (
            <span className="muted">—</span>
          )}
          {links.length > 3 && <span className="relation-more">+{links.length - 3}</span>}
        </button>
      );
    }
    // «Etiquetas visuales»: read here, filled from the regions drawn in the viewer.
    if (isVisualTagsColumn(c))
      return (
        <button className="cell-visual-tags" onClick={() => void perform(() => open(row))} aria-label={`${c.name}: ${row.title}`}>
          <VisualTagsCell column={c} value={row.cells[c.id] ?? null} tags={row.visualTags} compact />
        </button>
      );
    const importPaths = legacyNotionImagePaths(c, row.databaseName, row.cells[c.id]);
    if (importPaths.length)
      return (
        <span className="snippet-cell" title={importPaths.join("\n")}>
          {importPaths.map((path) => path.split("/").at(-1)).join(", ")}
        </span>
      );
    const cell = (
      <Cell
        compact
        wrap={area !== "search" && prefs.wrap.includes(c.id)}
        column={c}
        value={row.cells[c.id] ?? null}
        onOptionsChanged={() => void perform(() => reloadDetail(c.databaseId))}
        onSave={(v) =>
          perform(async () => {
            await api.call("setCell", {
              rowId: row.id,
              columnId: c.id,
              value: v,
            });
            refresh();
          })
        }
      />
    );
    if (!isAiColumn(c) || area === "search") return cell;
    const key = row.id + ":" + c.id,
      live = cellStream[key],
      pending = aiPending.has(key) || live !== undefined;
    return (
      <div className="ai-cell">
        <div className="ai-cell-value">
          {live !== undefined && c.type !== "ai" ? (
            // A selection being filled shows its tags as chips as they arrive.
            <span className="chips ai-cell-live-chips" aria-live="polite">
              {live
                .split(", ")
                .filter(Boolean)
                .map((label, i) => (
                  <span
                    className="chip"
                    key={i}
                    style={
                      {
                        "--chip":
                          c.options.find(
                            (o) => o.label.toLowerCase() === label.toLowerCase(),
                          )?.color ?? "#7c3aed",
                      } as React.CSSProperties
                    }
                  >
                    {label}
                  </span>
                ))}
            </span>
          ) : live !== undefined ? (
            <span className="ai-cell-live" aria-live="polite">
              {live}
            </span>
          ) : (
            cell
          )}
        </div>
        <button
          type="button"
          className={"ai-cell-button" + (pending ? " pending" : "")}
          disabled={pending}
          aria-label={t("Generar con IA")}
          data-tooltip={
            pending
              ? t("En cola…")
              : row.cells[c.id]
                ? t("Regenerar con IA")
                : t("Generar con IA")
          }
          onClick={(e) => {
            e.stopPropagation();
            void perform(async () => {
              await api.call("analyze", {
                rowIds: [row.id],
                columnIds: [c.id],
                language: status?.settings.language ?? "es",
                detailed: true,
                overwrite: true,
              });
              setAiPending((current) => new Set(current).add(key));
              refresh();
            });
          }}
        >
          {pending ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <Sparkles size={13} />
          )}
        </button>
      </div>
    );
  };
  const columnStyle = (id: string): React.CSSProperties | undefined => {
    const width = columnWidths[id],
      left = stickyLeft[id];
    if (!width && left === undefined) return undefined;
    return {
      ...(width ? { width, minWidth: width, maxWidth: width } : {}),
      ...(left !== undefined ? { left } : {}),
    };
  };
  useLayoutEffect(() => {
    const table = tableRef.current;
    const ids = frozenKey ? frozenKey.split("|") : [];
    if (!table || !ids.length) {
      setStickyLeft((current) => (Object.keys(current).length ? {} : current));
      return;
    }
    const measure = () => {
      // Each frozen column sticks after the widths before it (offsetLeft
      // would include the sticky shift while the table is scrolled).
      const next: Record<string, number> = {};
      let left =
        table.querySelector<HTMLElement>("thead th.select-col")?.getBoundingClientRect().width ?? 0;
      for (const id of ids) {
        const th = table.querySelector<HTMLElement>(`th[data-column="${id}"]`);
        if (!th) continue;
        next[id] = Math.round(left * 100) / 100;
        left += th.getBoundingClientRect().width;
      }
      setStickyLeft((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    table.querySelectorAll("thead th").forEach((th) => observer.observe(th));
    return () => observer.disconnect();
  }, [frozenKey, columnWidths, page.rows]);
  // Column calculations follow the rows the table shows: same filters,
  // every page.
  const summaryKey = JSON.stringify([
    detail?.database.id,
    prefs.calc,
    viewSearchKey,
    tick,
    area,
  ]);
  useEffect(() => {
    const entries = Object.entries(prefs.calc).filter(([id]) =>
      detail?.columns.some((c) => c.id === id),
    );
    if (!api || !detail || area !== "databases" || !entries.length) {
      setSummaries({});
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void Promise.all(
        entries.map(([columnId, fn]) =>
          api
            .call("columnSummary", {
              search: viewSearch,
              columnId,
              fn,
            })
            .then((r) => [columnId, r.value] as const)
            .catch(() => [columnId, ""] as const),
        ),
      ).then((results) => {
        if (!cancelled) setSummaries(Object.fromEntries(results));
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // summaryKey carries every input that changes the result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, summaryKey]);
  const summaryText = (fn: string, value: string) => {
    if (!value) return "—";
    if (fn === "date_range") {
      const range = decodeDatabaseDate(value);
      return range
        ? `${formatDay(range.start)} → ${formatDay(range.end ?? range.start)}`
        : value;
    }
    if (fn === "earliest_date" || fn === "latest_date") return formatDay(value);
    const number = Number(value);
    return Number.isFinite(number) && /^-?[\d.]+$/.test(value)
      ? number.toLocaleString(uiLocale())
      : value;
  };
  // ── Views shown and saved views ────────────────────────────────────────
  // The filters and sort the database had before a saved view was opened:
  // they come back when another tab is chosen.
  const baseCriteria = useRef<{ filters: PropertyFilter[]; groups: PropertyFilterGroup[]; logic: "and" | "or"; sorts: ViewSort[] } | null>(null);
  const prefsDatabaseId = detail?.database.id ?? null;
  const savedDatabaseId = area === "databases" ? prefsDatabaseId : null;
  const viewContext = useRef({ savedDatabaseId, prefsDatabaseId });
  const viewsRequest = useRef(0);
  useLayoutEffect(() => {
    viewContext.current = { savedDatabaseId, prefsDatabaseId };
  }, [savedDatabaseId, prefsDatabaseId]);
  const loadSavedViews = useCallback(() => {
    if (!api || !savedDatabaseId) return;
    const request = ++viewsRequest.current;
    void api
      .call("savedViewsList", { databaseId: savedDatabaseId })
      .then((list) => {
        if (viewContext.current.savedDatabaseId !== savedDatabaseId || request !== viewsRequest.current) return;
        setSavedViews(list);
        setSavedViewsFor(savedDatabaseId);
      })
      .catch(() => {});
  }, [api, savedDatabaseId]);
  useEffect(() => {
    setSavedViews([]);
    setSavedViewsFor(null);
    setActiveSaved(null);
    baseCriteria.current = null;
    loadSavedViews();
  }, [loadSavedViews]);
  // Views saved, changed or deleted by an assistant over MCP show up at once.
  useEffect(() => (api ? api.onChange((scope) => scope === "data" && loadSavedViews()) : undefined), [api, loadSavedViews]);
  const hiddenViews = prefs.hiddenViews ?? [],
    shownView = (key: string) => !hiddenViews.includes(key);
  /** The criteria on screen, in the shape a saved view keeps. */
  const currentCriteria = () => ({ filters, filterLogic: logic, filterGroups, sorts });
  const hasCriteria = filters.length + filterGroups.length + sorts.length > 0;
  const activeSavedView = savedViews.find((v) => v.id === activeSaved) ?? null;
  const savedChanged =
    !!activeSavedView && JSON.stringify(activeSavedView.criteria) !== JSON.stringify(currentCriteria());
  // What the chat beside the database reads by default: the saved view open,
  // as saved, or else the filters on screen.
  const chatScope = useMemo(
    () => ({
      savedViewId: activeSavedView && !savedChanged ? activeSavedView.id : null,
      criteria:
        (!activeSavedView || savedChanged) && filters.length + filterGroups.length
          ? { filters, filterLogic: logic, filterGroups }
          : null,
    }),
    [activeSavedView, savedChanged, filters, filterGroups, logic],
  );
  const applyCriteria = (c: { filters: PropertyFilter[]; groups: PropertyFilterGroup[]; logic: "and" | "or"; sorts: ViewSort[] }) => {
    const pruned = pruneViewCriteria(c, new Set(columnSignature.split("|")));
    setFilters(pruned.filters);
    setFilterGroups(pruned.groups);
    setLogic(pruned.logic);
    setSorts(pruned.sorts);
    setOffset(0);
    setSelected(new Set());
  };
  const enterSaved = (v: SavedView) => {
    if (!activeSaved) baseCriteria.current = { filters, groups: filterGroups, logic, sorts };
    applyCriteria({ filters: v.criteria.filters, groups: v.criteria.filterGroups, logic: v.criteria.filterLogic, sorts: v.criteria.sorts });
    setView(v.view);
    setActiveSaved(v.id);
  };
  // A featured saved view opens once its database's views are listed and its
  // own criteria restored.
  useEffect(() => {
    const pending = pendingFeatured.current;
    if (!pending || savedViewsFor !== pending.databaseId || criteriaKey !== `database:${pending.databaseId}` || criteriaContext !== criteriaKey) return;
    pendingFeatured.current = null;
    const featured = savedViews.find((v) => v.id === pending.viewId);
    if (featured) enterSaved(featured);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedViews, savedViewsFor, criteriaKey, criteriaContext]);
  const leaveSaved = () => {
    if (!activeSaved) return;
    applyCriteria(baseCriteria.current ?? { filters: [], groups: [], logic: "and", sorts: [] });
    baseCriteria.current = null;
    setActiveSaved(null);
  };
  // The open view changed or went away elsewhere (an assistant over MCP): show
  // the new version unless the researcher has changed it on screen; leave it
  // when it was deleted.
  const seenSaved = useRef<SavedView | null>(null);
  useEffect(() => {
    if (!activeSaved || savedViewsFor !== savedDatabaseId) {
      seenSaved.current = null;
      return;
    }
    const now = savedViews.find((v) => v.id === activeSaved),
      seen = seenSaved.current?.id === activeSaved ? seenSaved.current : null;
    if (!now) {
      if (seen) leaveSaved();
      return;
    }
    seenSaved.current = now;
    if (!seen || seen.updatedAt === now.updatedAt) return;
    const untouched = JSON.stringify(seen.criteria) === JSON.stringify(currentCriteria());
    if (untouched) enterSaved(now);
    else if (now.view !== seen.view) setView(now.view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedViews, savedViewsFor, activeSaved]);
  /** A built-in tab: leaves a saved view, if one is open. */
  const pickView = (id: DatabaseViewId) => {
    leaveSaved();
    setView(id);
  };
  const saveView = async (input: { name: string; view: DatabaseViewId; useCurrent: boolean }, editing: SavedView | null) => {
    const saved = await api!.call("savedViewSave", {
      ...(editing ? { id: editing.id } : {}),
      databaseId: savedDatabaseId!,
      name: input.name,
      view: input.view,
      criteria: editing && !input.useCurrent ? editing.criteria : currentCriteria(),
    });
    loadSavedViews();
    if (!editing) {
      // A new view opens; the database itself goes back to no filters.
      baseCriteria.current = { filters: [], groups: [], logic: "and", sorts: [] };
      setActiveSaved(saved.id);
      setView(saved.view);
    } else if (activeSaved === saved.id) enterSaved(saved);
  };
  /** The built-in views on offer: all in a database, Table and Gallery in search. */
  const offeredViews = (): DatabaseViewId[] =>
    area === "databases"
      ? DATABASE_VIEWS.filter((id) => id !== "tree" || !!hierarchyColumn)
      : ["table", "gallery"];
  const inDatabase = area === "databases" && !!detail;
  /** Every tab, built-in and saved, in the order the researcher dragged them. */
  // A function: the tree tab depends on the hierarchy property, found later.
  const tabKeys = () =>
    inDatabase
      ? orderViewKeys(prefs.viewOrder, [...offeredViews(), ...savedViews.map((v) => savedViewKey(v.id))])
      : offeredViews();
  const duplicateView = async (target: SavedView | DatabaseViewId) => {
    if (!savedDatabaseId) return;
    const original = typeof target === "string" ? null : target;
    const kind = typeof target === "string" ? target : target.view;
    const key = original ? savedViewKey(original.id) : kind;
    const color = prefs.viewColors?.[key];
    const keys = tabKeys();
    const base = baseCriteria.current;
    const builtIn: SavedView["criteria"] = activeSaved
      ? { filters: base?.filters ?? [], filterLogic: base?.logic ?? "and", filterGroups: base?.groups ?? [], sorts: base?.sorts ?? [] }
      : currentCriteria();
    const source = kind === "table" ? null : savedViews.find((saved) => savedViewKey(saved.id) === prefs.dataSource);
    const copy = await api.call("savedViewSave", {
      databaseId: savedDatabaseId,
      name: original?.name ?? t(VIEW_INFO[kind].label),
      view: kind,
      criteria: original?.criteria ?? { ...combineCriteria(source?.criteria, builtIn), sorts: builtIn.sorts },
      copy: t("(copia)").replace(/[()]/g, ""),
    });
    const copyKey = savedViewKey(copy.id);
    const placeCopy = (current: ColumnPrefs): ColumnPrefs => ({
      ...current,
      viewOrder: moveViewKey(
        current.viewOrder,
        [...new Set([...keys, ...(current.viewOrder ?? []), copyKey])],
        copyKey,
        key,
        "after",
      ),
      ...(color ? { viewColors: { ...current.viewColors, [copyKey]: color } } : {}),
    });
    if (viewContext.current.prefsDatabaseId === savedDatabaseId) updatePrefs(placeCopy);
    else writeColumnPrefs(savedDatabaseId, placeCopy(readColumnPrefs(savedDatabaseId)));
    if (viewContext.current.savedDatabaseId === savedDatabaseId) loadSavedViews();
  };
  const visibleViewCount = () => tabKeys().filter((key) => shownView(key)).length;
  /** After hiding the view on screen: the first tab still shown. */
  const leaveToFirstShown = (hiddenKey: string) => {
    const keys = [...hiddenViews, hiddenKey];
    const next = tabKeys().find((key) => !keys.includes(key));
    if (!next) return;
    const saved = savedViews.find((v) => savedViewKey(v.id) === next);
    if (saved) enterSaved(saved);
    else pickView(next as DatabaseViewId);
  };
  const hideView = (key: string) => updatePrefs((current) => ({ ...current, hiddenViews: [...(current.hiddenViews ?? []), key] }));
  /** The view a database opens in («saved:<id>» for a saved view); right-clicking a tab features another. */
  const featuredView = inDatabase ? (prefs.defaultView ?? null) : null;
  const viewMenu = viewMenuAt?.id ?? null,
    viewMenuSaved = viewMenuAt?.saved ? (savedViews.find((v) => v.id === viewMenuAt.id) ?? null) : null,
    viewMenuKey = viewMenuSaved ? savedViewKey(viewMenuSaved.id) : viewMenu,
    // A stable anchor: the popover repositions whenever its anchor changes.
    viewMenuAnchor = useMemo(() => ({ current: viewMenuAt?.tab ?? null }), [viewMenuAt]);
  const openViewMenu = (id: string, tab: HTMLElement, saved = false) => setViewMenuAt({ id, tab, saved });
  // Tabs move like table columns: drag one, or Alt+←/→ from the keyboard.
  const tabsRef = useRef<HTMLDivElement>(null);
  const [dragTab, setDragTab] = useState<string | null>(null),
    [dropTab, setDropTab] = useState<{ key: string; side: "before" | "after" } | null>(null);
  const moveTab = (key: string, target: string, side: "before" | "after") =>
    updatePrefs((current) => ({ ...current, viewOrder: moveViewKey(current.viewOrder, tabKeys(), key, target, side) }));
  /**
   * Where a dragged tab would land, from the pointer: before the first other
   * tab whose middle lies to its right, or after the last one. The whole bar
   * accepts the drop, the gaps between tabs (where the line shows) included,
   * so any tab, built-in or saved, can go anywhere.
   */
  const dropTarget = (bar: HTMLElement, x: number): { key: string; side: "before" | "after" } | null => {
    const tabs = [...bar.querySelectorAll<HTMLElement>("button[data-view-key]")].filter(
      (tab) => !tab.hidden && tab.dataset.viewKey !== dragTab,
    );
    for (const tab of tabs) {
      const box = tab.getBoundingClientRect();
      if (x < box.left + box.width / 2) return { key: tab.dataset.viewKey!, side: "before" };
    }
    const last = tabs[tabs.length - 1];
    return last ? { key: last.dataset.viewKey!, side: "after" } : null;
  };
  const setViewColor = (key: string, color: ViewColor | null) =>
    updatePrefs((current) => {
      const viewColors = { ...(current.viewColors ?? {}) };
      if (color) viewColors[key] = color;
      else delete viewColors[key];
      return { ...current, viewColors };
    });
  const featuredMark = (key: string) =>
    featuredView === key ? (
      <Star
        size={11}
        className="view-featured"
        fill="currentColor"
        aria-label={t("Vista destacada")}
        data-tooltip={t("Vista destacada: la base de datos se abre en ella")}
      />
    ) : null;
  const TAB_TOOLTIPS: Partial<Record<DatabaseViewId, string>> = {
    variants: "La misma imagen en varios registros: copias, reproducciones y recortes",
    network: "Qué fotógrafos, lugares y temas aparecen juntos en los mismos registros",
    visualmap: "Las imágenes colocadas por parecido: las que se parecen aparecen juntas",
  };
  /** One view tab: a built-in view or a saved one, with its colour and mark. */
  const tabButton = (key: string) => {
    const saved = savedViews.find((v) => savedViewKey(v.id) === key) ?? null;
    if (!saved && !(DATABASE_VIEWS as readonly string[]).includes(key)) return null;
    const id = (saved?.view ?? key) as DatabaseViewId,
      { label, Icon } = VIEW_INFO[id],
      active = saved ? activeSaved === saved.id : !activeSaved && effectiveView === id,
      color = inDatabase ? prefs.viewColors?.[key] : undefined,
      [tone, hue] = color?.split(":") ?? [],
      tooltip = saved ? "Vista guardada: sus filtros y su orden sobre esta misma base de datos" : TAB_TOOLTIPS[id],
      menu = (tab: HTMLElement) => openViewMenu(saved ? saved.id : id, tab, !!saved);
    return (
      <button
        key={key}
        className={[
          active && "active",
          saved && "saved-view-tab",
          color && `has-color tone-${tone}`,
          dragTab === key && "dragging",
          dropTab?.key === key && `drop-${dropTab.side}`,
        ]
          .filter(Boolean)
          .join(" ")}
        style={hue ? ({ "--view-hue": `var(--view-${hue})` } as React.CSSProperties) : undefined}
        hidden={!shownView(key)}
        data-view-key={key}
        data-tour={inDatabase && !saved ? `view-${id}` : undefined}
        data-testid={saved ? "saved-view-tab" : undefined}
        data-tooltip={tooltip ? t(tooltip) : undefined}
        aria-haspopup={inDatabase ? "menu" : undefined}
        draggable={inDatabase}
        onClick={() => {
          if (saved) return enterSaved(saved);
          pickView(id);
          if (!["table", "gallery", "tree"].includes(id)) setSelected(new Set());
        }}
        onContextMenu={
          inDatabase
            ? (event) => {
                event.preventDefault();
                menu(event.currentTarget);
              }
            : undefined
        }
        onKeyDown={
          inDatabase
            ? (event) => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault();
                  menu(event.currentTarget);
                  return;
                }
                if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                event.preventDefault();
                const left = event.key === "ArrowLeft",
                  shown = tabKeys().filter((k) => shownView(k)),
                  neighbour = shown[shown.indexOf(key) + (left ? -1 : 1)];
                if (neighbour) moveTab(key, neighbour, left ? "before" : "after");
              }
            : undefined
        }
        onDragStart={(event) => {
          setDragTab(key);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", saved?.name ?? t(label));
        }}
        onDragEnd={() => {
          setDragTab(null);
          setDropTab(null);
        }}
      >
        <Icon size={15} />
        {saved ? saved.name : t(label)}
        {featuredMark(key)}
      </button>
    );
  };
  const openColumnMenu = (columnId: string, header: HTMLElement) => {
    menuAnchor.current = header;
    if (!header.matches("button")) setMenuView("main");
    setColumnMenu(columnId);
  };
  const filterColumn = (columnId: string) => {
    const column = detail?.columns.find((c) => c.id === columnId);
    if (!column) return;
    const op = filterOperators(column)[0];
    if (op)
      setFilters((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          columnId,
          databaseId: column.databaseId,
          op,
          value: ["any", "all", "none"].includes(op) ? [] : "",
        },
      ]);
    setFilterRequest((n) => n + 1);
  };
  const changeCriteria = (
    nextFilters: PropertyFilter[],
    nextGroups: PropertyFilterGroup[],
    nextLogic: "and" | "or",
  ) => {
    setFilters(nextFilters);
    setFilterGroups(nextGroups);
    setLogic(nextLogic);
    setOffset(0);
    setSelected(new Set());
  };
  const changeSorts = (nextSorts: ViewSort[]) => {
    setSorts(nextSorts);
    setOffset(0);
    setSelected(new Set());
  };
  const sortColumn = (columnId: string, direction: "asc" | "desc" | null) => {
    setSorts((current) => {
      const rest = current.filter((s) => s.columnId !== columnId);
      return direction ? [{ columnId, direction }, ...rest] : rest;
    });
    setOffset(0);
  };
  const moveColumn = (id: string, target: string, side: "before" | "after") => {
    if (!detail || id === target) return;
    const ids = detail.columns.map((c) => c.id).filter((c) => c !== id);
    ids.splice(ids.indexOf(target) + (side === "after" ? 1 : 0), 0, id);
    if (ids.every((c, i) => detail.columns[i].id === c)) return;
    const byId = new Map(detail.columns.map((c) => [c.id, c]));
    setDetail({ ...detail, columns: ids.map((c) => byId.get(c)!) });
    void perform(async () => {
      setDetail(
        await api.call("reorderColumns", {
          databaseId: detail.database.id,
          columnIds: ids,
        }),
      );
      refresh();
    });
  };
  // Dragging a column edge resizes that column's cells directly, frame by
  // frame, and saves the width once on release: re-rendering the whole table
  // on every pointer move froze large databases. Two vertical guides span the
  // table while dragging (where the edge was and where it is), with the width
  // in pixels; Escape puts the column back as it was.
  const startResize = (id: string, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const header = (event.currentTarget as HTMLElement).parentElement!,
      startX = event.clientX,
      box = header.getBoundingClientRect(),
      startWidth = Math.round(box.width),
      cells = tableRef.current
        ? [...tableRef.current.querySelectorAll<HTMLElement>(`[data-column="${CSS.escape(id)}"]`)]
        : [header],
      before = cells.map((cell) => [cell.style.width, cell.style.minWidth, cell.style.maxWidth]),
      area = (tableScrollRef.current ?? header).getBoundingClientRect(),
      top = Math.max(0, area.top),
      height = Math.max(0, Math.min(window.innerHeight, area.bottom) - top);
    const guide = (className: string, left: number) => {
      const line = document.createElement("div");
      line.className = className;
      line.setAttribute("aria-hidden", "true");
      Object.assign(line.style, { top: `${top}px`, height: `${height}px`, left: `${left}px` });
      document.body.append(line);
      return line;
    };
    const origin = guide("column-resize-guide is-origin", box.right),
      edge = guide("column-resize-guide", box.right),
      label = document.createElement("span");
    label.className = "column-resize-width";
    edge.append(label);
    let latest = startWidth,
      frame = 0;
    const paint = () => {
      frame = 0;
      for (const cell of cells) {
        cell.style.width = cell.style.minWidth = cell.style.maxWidth = `${latest}px`;
      }
      edge.style.left = `${header.getBoundingClientRect().right}px`;
      label.textContent = `${latest} px`;
    };
    paint();
    const move = (e: MouseEvent) => {
      latest = Math.round(Math.min(800, Math.max(80, startWidth + e.clientX - startX)));
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const finish = (keep: boolean) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", up);
      if (frame) cancelAnimationFrame(frame);
      origin.remove();
      edge.remove();
      document.body.classList.remove("resizing-column");
      if (!keep) {
        cells.forEach((cell, i) => {
          [cell.style.width, cell.style.minWidth, cell.style.maxWidth] = before[i];
        });
        return;
      }
      if (latest !== startWidth || columnWidths[id] !== undefined)
        updatePrefs((p) => ({ ...p, widths: { ...p.widths, [id]: latest } }));
    };
    const up = () => finish(true);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    document.body.classList.add("resizing-column");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", up);
  };
  const visibleDetails =
    area === "search"
      ? allDetails.filter(
          (d) => scope === undefined || scope.includes(d.database.id),
        )
      : detail
        ? [detail]
        : [];
  // Search results span databases: show each one's visible properties in its
  // own order, merging same-named properties of the same type into one column.
  const searchColumns = useMemo(() => {
    if (area !== "search") return [];
    const merged = new Map<
      string,
      { key: string; name: string; byDatabase: Map<string, DatabaseColumn> }
    >();
    for (const d of allDetails) {
      if (scope !== undefined && !scope.includes(d.database.id)) continue;
      for (const c of visibleColumns(d.columns, readColumnPrefs(d.database.id))) {
        if (c.type === "title") continue;
        const key = `${c.type}:${c.name.trim().toLocaleLowerCase()}`;
        const entry = merged.get(key) ?? {
          key,
          name: c.name,
          byDatabase: new Map<string, DatabaseColumn>(),
        };
        entry.byDatabase.set(d.database.id, c);
        merged.set(key, entry);
      }
    }
    return [...merged.values()];
  }, [area, allDetails, scope]);
  const searchDatabases = new Set(page.rows.map((row) => row.databaseId)).size;
  const searchMatches = page.rows.some(
    (row) => row.snippet || row.score !== undefined,
  );
  const exportRows = (format: "csv" | "json" | "xlsx") =>
    void perform(async () => {
      const rows = selected.size
          ? await Promise.all(
              [...selected].map((id) => api.call("getRow", { id })),
            )
          : [],
        dbIds = selected.size
          ? [...new Set(rows.map((r) => r.databaseId))]
          : databaseId
            ? [databaseId]
            : [];
      for (const id of dbIds)
        await api.call("export", {
          databaseId: id,
          format,
          rowIds: selected.size
            ? [...selected].filter((rowId) =>
                rows.some((r) => r.id === rowId && r.databaseId === id),
              )
            : undefined,
        });
    });
  const proposalValue = (p: Proposal) => {
    const column = allDetails
      .flatMap((d) => d.columns)
      .find((c) => c.id === p.columnId);
    if (!column) return p.value ?? "—";
    if (column.type === "multi_select") {
      try {
        const ids = JSON.parse(p.value ?? "[]") as string[];
        return (
          ids
            .map((id) => column.options.find((o) => o.id === id)?.label ?? id)
            .join(", ") || "—"
        );
      } catch {
        return p.value ?? "—";
      }
    }
    if (["select", "status"].includes(column.type))
      return (
        column.options.find((o) => o.id === p.value)?.label ?? p.value ?? "—"
      );
    return p.value?.trim() ? p.value : "—";
  };
  const tags = (row: RecordRow) => {
    const d = allDetails.find((d) => d.database.id === row.databaseId);
    return (
      d?.columns
        .filter(
          (c) =>
            ["multi_select", "select", "status"].includes(c.type) &&
            !(area === "databases" && prefs.hidden.includes(c.id)),
        )
        .flatMap((c) => {
          const selected =
            c.type === "multi_select"
              ? decodeMultiSelect(row.cells[c.id] ?? null)
              : [row.cells[c.id]];
          return c.options
            .filter((o) => selected.includes(o.id))
            .map((o) => ({ ...o, icon: optionIconValue(c.config, o.id) }));
        })
        .slice(0, 4) ?? []
    );
  };
  // At most one page of rows: cheap, and the React compiler keeps it.
  const hierarchy =
      hierarchyColumn && effectiveView === "tree"
        ? buildHierarchy(page.rows, hierarchyColumn.id)
        : [],
    activeJobs =
      status?.jobs.filter((job) =>
        ["running", "queued", "paused", "failed"].includes(job.state),
      ).length ?? 0;
  // The tabs stay on one row and scroll sideways: the mouse wheel scrolls
  // them too, the tab on screen is brought into view, a dragged tab carries
  // the row near its edges, and faded edges say more tabs lie beyond.
  useDragEdgeScroll(tabsRef, !!dragTab);
  useEffect(() => {
    const row = tabsRef.current;
    if (!row) return;
    const edges = () => {
      row.classList.toggle("more-left", row.scrollLeft > 1);
      row.classList.toggle("more-right", row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    const wheel = (event: WheelEvent) => {
      if (row.scrollWidth <= row.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      row.scrollLeft += event.deltaY;
    };
    edges();
    const observer = new ResizeObserver(edges);
    observer.observe(row);
    row.addEventListener("scroll", edges, { passive: true });
    row.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", edges);
      row.removeEventListener("wheel", wheel);
    };
  }, [area, databaseId, savedViews.length]);
  useEffect(() => {
    tabsRef.current
      ?.querySelector<HTMLElement>(":scope > button.active")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [effectiveView, activeSaved, databaseId, savedViews.length]);
  if (!api)
    return (
      <div className="desktop-required">
        <ImagoMark size={56} />
        <h1>Nodus Imago</h1>
        <p>{t("Abre la aplicación de escritorio para acceder a tu colección local.")}</p>
        <code>npm run dev</code>
      </div>
    );
  const renderHierarchy = (
    nodes: HierarchyNode<Page["rows"][number]>[],
    depth = 0,
  ) => (
    <ul className="hierarchy-level">
      {nodes.map((node) => (
        <li key={node.row.id}>
          <button
            type="button"
            className="hierarchy-row"
            style={{ "--depth": depth } as React.CSSProperties}
            onClick={() => void perform(() => open(node.row))}
          >
            <span className="hierarchy-dot" />
            <span>{node.row.title}</span>
            {node.row.images.length > 0 && (
              <small>{node.row.images.length}</small>
            )}
          </button>
          {node.children.length > 0 &&
            renderHierarchy(node.children, depth + 1)}
        </li>
      ))}
    </ul>
  );
  /** Page controls and the proposals review, above and below the records. */
  const pager = (top = false) => (
    <div className={"pagination" + (top ? " is-top" : "")} data-testid={top ? "pagination-top" : undefined}>
      {showsRecordList && (
        <>
          {continuous ? (
            <span data-testid={top ? "continuous-count" : undefined}>
              {page.total ? rowsOffset + 1 : 0}–{(rowsOffset + page.rows.length).toLocaleString()} {t("de")}{" "}
              {page.total.toLocaleString()}
            </span>
          ) : (
            <>
              <Button
                icon
                aria-label={t("Anterior")}
                disabled={!offset}
                onClick={() => setOffset(Math.max(0, offset - 100))}
              >
                <ChevronLeft size={16} />
              </Button>
              <span>
                {page.total ? offset + 1 : 0}–
                {Math.min(offset + 100, page.total)} {t("de")}{" "}
                {page.total.toLocaleString()}
              </span>
              <Button
                icon
                aria-label={t("Siguiente")}
                disabled={offset + 100 >= page.total}
                onClick={() => setOffset(offset + 100)}
              >
                <ChevronRight size={16} />
              </Button>
            </>
          )}
          {top && (
            <Button
              icon
              data-testid="continuous-toggle"
              className={continuous ? "active" : undefined}
              aria-pressed={continuous}
              aria-label={t("Carga continua")}
              data-tooltip={t("Carga continua: los registros siguientes se cargan solos al llegar al final de la lista, sin páginas")}
              onClick={() => {
                const next = !continuous;
                localStorage.setItem(CONTINUOUS_KEY, next ? "1" : "0");
                setContinuous(next);
                setOffset(0);
                setRowWindow({ key: "", start: 0, count: 0 });
              }}
            >
              <InfinityIcon size={16} />
            </Button>
          )}
        </>
      )}
      <span className="spacer" />
      <Button
        data-tour={top ? "review-proposals" : undefined}
        onClick={() =>
          void perform(async () => {
            setProposals(await api.call("proposals"));
            setModal("proposals");
          })
        }
      >
        <Sparkles size={14} />
        {t("Revisar propuestas")}
      </Button>
    </div>
  );
  return (
    <div
      className={
        "app-shell nodus-layout " + (collapsed ? "sidebar-collapsed" : "")
      }
    >
      <header className="nodus-header app-titlebar">
        <button
          className="nodus-header-brand"
          data-tour="header-sidebar"
          title={
            collapsed ? t("Mostrar menú lateral") : t("Ocultar menú lateral")
          }
          aria-label={t("Menú lateral")}
          onClick={() => setCollapsed(!collapsed)}
        >
          <ImagoMark size={28} />
          {collapsed ? (
            <ChevronRight size={14} className="collapse-chevron" />
          ) : (
            <ChevronLeft size={14} className="collapse-chevron" />
          )}
        </button>
        <ImagoAbout onError={(message) => notify(message, true)} />
        <div className="nodus-header-actions" data-tour="header-actions">
          {!!busy && <Spinner />}
          <Button
            icon
            data-tour="header-tutorials"
            className={tutorialsOpen ? "is-active" : ""}
            title={t("Tutoriales")}
            aria-label={t("Tutoriales")}
            onClick={() => setTutorialsOpen(true)}
          >
            <GraduationCap size={18} />
          </Button>
          <Button
            icon
            title={t("Búsqueda")}
            aria-label={t("Búsqueda")}
            onClick={() => setArea("search")}
          >
            <Search size={18} />
          </Button>
          <Button
            icon
            title={t("Cambiar tema")}
            aria-label={t("Cambiar tema")}
            onClick={() => {
              if (!status) return;
              // Painted at once; saved in the background (no reload of the views).
              const mode: "light" | "dark" = document.documentElement.classList.contains("dark") ? "light" : "dark";
              const next = { ...status.settings, mode };
              switchTheme(next);
              setStatus((current) => (current ? { ...current, settings: next } : current));
              void perform(async () => {
                await api.call("updateSettings", { mode });
              });
            }}
          >
            {document.documentElement.classList.contains("dark") ? (
              <Sun size={18} />
            ) : (
              <Moon size={18} />
            )}
          </Button>
          <span className="header-queue-action">
            <Button
              icon
              data-notifications-trigger
              aria-label={t("Notificaciones")}
              title={t("Notificaciones")}
              aria-expanded={!!noticesAnchor}
              onClick={(event) => setNoticesAnchor(noticesAnchor ? null : event.currentTarget)}
              data-testid="header-notifications"
            >
              <Bell size={18} />
            </Button>
            {notices.unread > 0 && <small data-testid="header-notifications-count">{notices.unread}</small>}
          </span>
          {noticesAnchor && (
            <NotificationsPanel
              anchor={noticesAnchor}
              onClose={() => setNoticesAnchor(null)}
              announcements={notices.announcements}
              enabled={notices.enabled}
              onMarkRead={notices.markRead}
              onRefresh={notices.refresh}
              onClear={notices.clear}
              onOpenSettings={() => {
                setSettingsTab("updates");
                setArea("settings");
              }}
            />
          )}
          <span className="header-queue-action" data-tour="header-queue">
            <Button
              icon
              data-queue-trigger
              aria-label={t("Colas y tareas")}
              title={t("Colas y tareas")}
              onClick={() => setQueueFilter(queueFilter ? null : "all")}
            >
              <Clock3 size={18} />
            </Button>
            {activeJobs > 0 && <small>{activeJobs}</small>}
          </span>
          <span className="header-divider" />
          <Button
            icon
            title={t("Ajustes")}
            aria-label={t("Ajustes")}
            onClick={() => {
              setSettingsTab("api");
              setArea("settings");
            }}
          >
            <SettingsIcon size={19} />
          </Button>
        </div>
      </header>
      {api && (
        <UpdateBanner
          installation={updateInstallation}
          onRecovery={() => {
            setSettingsTab("storage");
            setArea("settings");
          }}
        />
      )}
      <div className="app-body">
        <aside className="sidebar">
          <nav>
            <button
              title={t("Inicio")}
              data-tour="nav-home"
              className={area === "home" ? "active" : ""}
              onClick={() => setArea("home")}
            >
              <HomeIcon size={18} />
              <span className="nav-title">{t("Inicio")}</span>
            </button>
            <button
              title={t("Bases de datos")}
              className={area === "databases" ? "active" : ""}
              onClick={() => {
                setArea("databases");
                setDatabaseId("");
                setQuery("");
                setFilters([]);
              }}
            >
              <Database size={18} />
              <span className="nav-title">{t("Bases de datos")}</span>
              <span className="nav-count">{databases.length}</span>
            </button>
            <button
              title={t("Búsqueda")}
              data-tour="nav-search"
              className={area === "search" ? "active" : ""}
              onClick={() => {
                setArea("search");
                setOffset(0);
              }}
            >
              <Search size={18} />
              <span className="nav-title">{t("Búsqueda")}</span>
            </button>
            <button
              title={t("Chat")}
              data-tour="nav-chat"
              className={area === "chat" ? "active" : ""}
              onClick={() => setArea("chat")}
            >
              <MessageSquare size={18} />
              <span className="nav-title">{t("Chat")}</span>
            </button>
            <div className={`nav-group-label ${toolsCollapsed && TOOL_AREAS.includes(area) ? "has-active" : ""}`}>
              <button
                type="button"
                className="nav-group-toggle"
                aria-expanded={!toolsCollapsed}
                title={t(toolsCollapsed ? "Mostrar grupo" : "Plegar grupo")}
                data-testid="nav-tools-toggle"
                onClick={() => toggleTools(!toolsCollapsed)}
              >
                <ChevronRight size={11} className={toolsCollapsed ? "" : "is-open"} />
                {t("HERRAMIENTAS")}
              </button>
            </div>
            {(!toolsCollapsed || collapsed) && (<>
            {/* The tools, each a section of its own, in the order they are used. */}
            <button
              title={t("Editor")}
              data-tour="nav-workshop"
              data-testid="nav-workshop"
              className={area === "workshop" ? "active" : ""}
              onClick={() => setArea("workshop")}
            >
              <SlidersHorizontal size={18} />
              <span className="nav-title">{t("Editor")}</span>
            </button>
            <button
              title={t("Restauración IA")}
              data-tour="nav-restorations"
              data-testid="nav-restorations"
              className={area === "restorations" ? "active" : ""}
              onClick={() => setArea("restorations")}
            >
              <Wand2 size={18} />
              <span className="nav-title">{t("Restauración IA")}</span>
            </button>
            <button
              title={t("Colorización IA")}
              data-testid="nav-colorize"
              className={area === "colorize" ? "active" : ""}
              onClick={() => setArea("colorize")}
            >
              <Palette size={18} />
              <span className="nav-title">{t("Colorización IA")}</span>
            </button>
            <button
              title={t("Escalado IA")}
              data-tour="nav-upscale"
              data-testid="nav-upscale"
              className={area === "upscale" ? "active" : ""}
              onClick={() => setArea("upscale")}
            >
              <ImageUpscale size={18} />
              <span className="nav-title">{t("Escalado IA")}</span>
            </button>
            <button
              title={t("Antes y ahora")}
              data-testid="nav-thennow"
              className={area === "thennow" ? "active" : ""}
              onClick={() => setArea("thennow")}
            >
              <SquareSplitHorizontal size={18} />
              <span className="nav-title">{t("Antes y ahora")}</span>
            </button>
            <button
              title={t("Mesa de comparación")}
              data-tour="nav-compare"
              data-testid="nav-compare"
              className={area === "compare" ? "active" : ""}
              onClick={() => setArea("compare")}
            >
              <Columns2 size={18} />
              <span className="nav-title">{t("Mesa de comparación")}</span>
            </button>
            </>)}
          </nav>
          <div className="sidebar-databases" data-tour="collections" data-tour-fit="content">
            <div className="row">
              <span className="nav-label">{t("COLECCIONES")}</span>
              <Button
                icon
                data-tour="db-new"
                aria-label={t("Nueva base de datos")}
                onClick={() => {
                  setName("");
                  setNewIcon(null);
                  setModal("create");
                }}
              >
                <Plus size={14} />
              </Button>
            </div>
            <SidebarDatabases
              databases={databases}
              activeId={area === "databases" ? databaseId : null}
              onOpen={navigate}
              onRename={(id, newName) =>
                perform(async () => {
                  await api.call("renameDatabase", { id, name: newName });
                  if (allDetails.some((d) => d.database.id === id)) await reloadDetail(id);
                  else refresh();
                })
              }
              onIcon={(id, icon) =>
                perform(async () => {
                  await api.call("setDatabaseIcon", { id, icon });
                  if (allDetails.some((d) => d.database.id === id)) await reloadDetail(id);
                  else refresh();
                })
              }
              onReorder={async (ids) => {
                try {
                  await api.call("reorderDatabases", { ids });
                  refresh();
                } catch (error) {
                  notify(error instanceof Error ? error.message : String(error), true);
                  throw error;
                }
              }}
              onEdit={(id) => {
                const d = databases.find((x) => x.id === id);
                if (!d) return;
                if (area !== "databases" || databaseId !== id) navigate(id);
                setName(d.name);
                setNewKind(d.kind ?? "custom");
                setNewIcon(d.icon);
                setModal("rename");
              }}
            />
          </div>
          <div className="sidebar-bottom">
            <button
              title={t("Tutoriales")}
              data-tour="nav-tutorials"
              className={area === "tutorials" ? "active" : ""}
              onClick={() => setArea("tutorials")}
            >
              <GraduationCap size={18} />
              <span className="nav-title">{t("Tutoriales")}</span>
            </button>
            <button
              title={t("Ajustes")}
              data-tour="nav-settings"
              className={area === "settings" ? "active" : ""}
              onClick={() => {
                setSettingsTab("api");
                setArea("settings");
              }}
            >
              <SettingsIcon size={18} />
              <span className="nav-title">{t("Ajustes")}</span>
            </button>
          </div>
        </aside>
        <main
          className={"workspace" + (draggingFiles ? " dropping-files" : "")}
          onDragOver={(e) => {
            if (
              area === "databases" &&
              detail &&
              e.dataTransfer.types.includes("Files") &&
              !draggingFiles
            )
              setDraggingFiles(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDraggingFiles(false);
          }}
          onDrop={() => setDraggingFiles(false)}
          data-drop-target={
            area === "thennow"
              ? thenNowDrop
              : area === "search" && mode !== "literal"
              ? "search"
              : area === "databases" && detail
                ? databaseId
                : ""
          }
        >
          {draggingFiles && area !== "thennow" && (
            <div className="drop-files-hint" role="status">
              <ImagePlus size={18} />
              {t("Suelta las imágenes: se creará un registro por cada una")}
            </div>
          )}
          {area === "home" ? (
            <Home
              status={status}
              databases={databases}
              onCreate={() => {
                setName("");
                setNewIcon(null);
                setModal("create");
              }}
              onImport={startCsv}
              onDatabase={navigate}
              onModels={() => {
                setSettingsTab("models");
                setArea("settings");
              }}
              onSearch={() => setArea("search")}
              onQueue={() => setQueueFilter("all")}
            />
          ) : area === "tutorials" ? (
            <TutorialsView
              done={doneTutorials}
              onStart={(next) => {
                setTourOpen(false);
                setTutorial(next);
              }}
              onTour={() => {
                setTutorial(null);
                setTourOpen(true);
              }}
            />
          ) : area === "upscale" ? (
            status && (
              <UpscaleView
                settings={status.settings}
                databases={databases}
                jobs={status.jobs}
                seed={upscaleSeed}
                onSeedUsed={clearUpscaleSeed}
                onSettings={async (patch) => {
                  await api.call("updateSettings", patch);
                  refresh();
                }}
                onOpenSettings={openEmbeddingSettings}
                onOpenProviders={openApiSettings}
                onBack={fromWorkshop ? () => setArea("workshop") : undefined}
              />
            )
          ) : area === "thennow" ? (
            status && (
              <ThenNowView
                settings={status.settings}
                databases={databases}
                seed={thenNowSeed}
                onSeedUsed={clearThenNowSeed}
                onDropTarget={setThenNowDrop}
              />
            )
          ) : area === "workshop" ? (
            status && (
              <WorkshopView
                settings={status.settings}
                databases={databases}
                seed={workshopSeed}
                onSeedUsed={clearWorkshopSeed}
                onSettings={async (patch) => {
                  await api.call("updateSettings", patch);
                  refresh();
                }}
                onOpenAi={(kind, assetId, versionId) => {
                  setFromWorkshop(true);
                  if (kind === "upscale") {
                    setUpscaleSeed({ assetId, baseId: versionId });
                    setArea("upscale");
                  } else if (kind === "colorize") {
                    setColorSeed({ assetId, baseId: versionId });
                    setArea("colorize");
                  } else {
                    setRestoreSeed({ assetId, baseId: versionId, task: kind });
                    setArea("restorations");
                  }
                }}
              />
            )
          ) : area === "colorize" ? (
            status && (
              <RestorationsView
                key="colorize"
                mode="colorize"
                settings={status.settings}
                databases={databases}
                seed={colorSeed}
                onSeedUsed={clearColorSeed}
                onSettings={async (patch) => {
                  await api.call("updateSettings", patch);
                  refresh();
                }}
                onOpenSettings={openApiSettings}
                onBack={fromWorkshop ? () => setArea("workshop") : undefined}
              />
            )
          ) : area === "restorations" ? (
            status && (
              <RestorationsView
                key="restore"
                settings={status.settings}
                databases={databases}
                seed={restoreSeed}
                onSeedUsed={clearRestoreSeed}
                onSettings={async (patch) => {
                  await api.call("updateSettings", patch);
                  refresh();
                }}
                onOpenSettings={openApiSettings}
                onBack={fromWorkshop ? () => setArea("workshop") : undefined}
              />
            )
          ) : area === "compare" ? (
            <CompareView
              databases={databases}
              seed={compareSeed}
              onSeedUsed={clearCompareSeed}
              equivalences={status?.settings.fieldEquivalences ?? []}
              onOpenRecord={(rowId) =>
                void perform(async () => {
                  const row = await api.call("getRow", { id: rowId });
                  await open(row);
                })
              }
            />
          ) : area === "chat" ? (
            status && (
              <div className="chat-page">
                <ChatView
                  settings={status.settings}
                  databases={databases}
                  initialDatabaseIds={databaseId ? [databaseId] : undefined}
                  onOpenSettings={openApiSettings}
                  onOpenRecord={openCitedRecord}
                />
              </div>
            )
          ) : area === "settings" ? (
            status && (
              <Settings
                status={status}
                updateInstallation={updateInstallation}
                onReplayWelcome={() => setWelcomeOpen(true)}
                onWhatsNew={() => setWhatsNew("settings")}
                onReplayTour={() => setTourOpen(true)}
                initialTab={settingsTab}
                onOpenAiTask={setArea}
                onChanged={refresh}
                perform={perform}
                notify={notify}
                details={allDetails}
              />
            )
          ) : (
            <>
              {area === "databases" && !detail ? (
                <div className="collection-home">
                  <div className="page-heading">
                    <div>
                      <span className="eyebrow">{t("Colección local")}</span>
                      <h1>{t("Bases de datos")}</h1>
                      <p>
                        {t(
                          "Un espacio para investigar a través de las imágenes.",
                        )}
                      </p>
                    </div>
                    <Button
                      primary
                      onClick={() => {
                        setName("");
                        setNewIcon(null);
                        setModal("create");
                      }}
                    >
                      <Plus size={16} />
                      {t("Nueva base de datos")}
                    </Button>
                  </div>
                  <div className="home-summary">
                    <span>
                      <b>{databases.length}</b> {t("bases de datos")}
                    </span>
                    <span>
                      <b>{status?.rows.toLocaleString() ?? 0}</b>{" "}
                      {t("registros")}
                    </span>
                    <span>
                      <b>{status?.images.toLocaleString() ?? 0}</b>{" "}
                      {t("imágenes")}
                    </span>
                  </div>
                  {databases.length > 0 && (
                    <div className="database-list-tools">
                      <label className="database-filter">
                        <Search size={14} />
                        <input
                          type="search"
                          value={databaseFilter}
                          placeholder={t("Filtrar por título…")}
                          aria-label={t("Filtrar bases de datos por título")}
                          onChange={(e) => setDatabaseFilter(e.target.value)}
                          data-testid="database-filter"
                        />
                        {databaseFilter && (
                          <button type="button" aria-label={t("Borrar el filtro")} onClick={() => setDatabaseFilter("")}>
                            <X size={13} />
                          </button>
                        )}
                      </label>
                      <div className="segmented" role="group" aria-label={t("Vista de las bases de datos")}>
                        <button
                          type="button"
                          className={databaseLayout === "grid" ? "active" : ""}
                          aria-pressed={databaseLayout === "grid"}
                          aria-label={t("Cuadrícula")}
                          data-tooltip={t("Cuadrícula")}
                          onClick={() => chooseDatabaseLayout("grid")}
                        >
                          <LayoutGrid size={14} />
                        </button>
                        <button
                          type="button"
                          className={databaseLayout === "list" ? "active" : ""}
                          aria-pressed={databaseLayout === "list"}
                          aria-label={t("Lista")}
                          data-tooltip={t("Lista")}
                          onClick={() => chooseDatabaseLayout("list")}
                        >
                          <ListIcon size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                  {databases.length ? (
                    <div className={`database-cards${databaseLayout === "list" ? " is-list" : ""}`}>
                      {databases.filter((d) => matchesTitle(d.name, databaseFilter)).map((d) => (
                        <button key={d.id} onClick={() => navigate(d.id)}>
                          <span className="database-card-icon">
                            <DatabaseIcon icon={d.icon} kind={d.kind} size={23} />
                          </span>
                          <h3>{d.name}</h3>
                          <p>
                            {d.rowCount.toLocaleString()} {t("registros")}
                          </p>
                          <span className="database-card-footer">
                            <code>{d.shortId}</code>
                            <ArrowUpRight size={16} />
                          </span>
                        </button>
                      ))}
                      {!databases.some((d) => matchesTitle(d.name, databaseFilter)) && (
                        <p className="database-filter-empty">
                          {t("Ninguna base de datos coincide con «{q}».").replace("{q}", databaseFilter.trim())}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="collection-welcome">
                      <div className="welcome-art">
                        <div />
                        <div />
                        <div>
                          <ImagoMark size={48} />
                        </div>
                      </div>
                      <span className="eyebrow">{t("Iniciar colección")}</span>
                      <h2>{t("Investigar empieza por mirar.")}</h2>
                      <p>
                        {t("Importa, describe y conecta tus fuentes visuales.")}
                      </p>
                      <div className="row center">
                        <Button primary onClick={startCsv}>
                          <Upload size={16} />
                          {t("Importar")} CSV
                        </Button>
                        <Button
                          onClick={() => {
                            setName("");
                            setNewIcon(null);
                            setModal("create");
                          }}
                        >
                          <Plus size={16} />
                          {t("Nueva base de datos")}
                        </Button>
                      </div>
                    </div>
                  )}
                  <div className="import-sources">
                    <button onClick={startCsv}>
                      <Upload size={19} />
                      <span>
                        <strong>{t("CSV o TSV")}</strong>
                        <small>{t("Columnas, opciones y registros")}</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button onClick={() => importExternal("nodusImport")}>
                      <Database size={19} />
                      <span>
                        <strong>{t("Copiar datos de Nodus")}</strong>
                        <small>{t("Importación segura desde SQLite")}</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button onClick={() => importExternal("notionImport")}>
                      <FolderInput size={19} />
                      <span>
                        <strong>{t("ZIP de Notion")}</strong>
                        <small>{t("Tablas y archivos de imagen")}</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button
                      data-testid="import-tropy"
                      onClick={() =>
                        void perform(async () => {
                          const result = await api.call("tropyImport");
                          if (result) finishStandardImport(result);
                        })
                      }
                    >
                      <Images size={19} />
                      <span>
                        <strong>{t("Proyecto de Tropy")}</strong>
                        <small>{t("Metadatos, notas, etiquetas, fotos y selecciones (JSON-LD)")}</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                    <button data-testid="import-iiif" onClick={() => setModal("iiif")}>
                      <Globe size={19} />
                      <span>
                        <strong>{t("Manifiesto IIIF")}</strong>
                        <small>{t("Objetos de bibliotecas y archivos digitales (BNE, Gallica, Europeana…)")}</small>
                      </span>
                      <ArrowUpRight size={16} />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="data-page">
                  {area === "search" ? (
                    <>
                      <div className="page-heading search-heading">
                        <div>
                          <span className="eyebrow">
                            {t("Explorar colección")}
                          </span>
                          <h1>{t("Búsqueda")}</h1>
                          <p>
                            {t(
                              "Encuentra conexiones entre tus imágenes, textos y metadatos.",
                            )}
                          </p>
                        </div>
                        <Button
                          onClick={() => {
                            setName("");
                            setModal("saveSearch");
                          }}
                        >
                          <Bookmark size={15} />
                          {t("Guardar búsqueda")}
                        </Button>
                      </div>
                      <form
                        className="search-box"
                        onSubmit={(e) => {
                          e.preventDefault();
                          searchNow();
                        }}
                      >
                        <div className="search-input-row">
                          <Search size={21} />
                          <input
                            data-tour="search-input"
                            aria-label={t("Buscar")}
                            placeholder={t(
                              mode === "literal"
                                ? "Buscar en títulos, etiquetas y propiedades…"
                                : "Describe las imágenes que quieres encontrar…",
                            )}
                            value={query}
                            onFocus={() => mode !== "literal" && warmSearch()}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key !== "Escape" || !query) return;
                              e.stopPropagation();
                              setQuery("");
                            }}
                          />
                          {query && (
                            <button
                              type="button"
                              className="database-search-clear"
                              aria-label={t("Borrar búsqueda")}
                              onClick={(e) => {
                                setQuery("");
                                e.currentTarget.parentElement?.querySelector("input")?.focus();
                              }}
                            >
                              <X size={15} />
                            </button>
                          )}
                          <Button
                            icon
                            data-tour="search-image"
                            aria-label={t("Adjuntar imagen")}
                            disabled={mode === "literal"}
                            onClick={() =>
                              void perform(async () => {
                                const image = await api.call("queryImage");
                                if (image) {
                                  setImageQuery(image);
                                  setSimilarId(undefined);
                                }
                              })
                            }
                            type="button"
                          >
                            <ImagePlus size={19} />
                          </Button>
                          <Button primary type="submit">
                            {t("Buscar")}
                            <ArrowUpRight size={14} />
                          </Button>
                        </div>
                        <div className="search-options">
                          <div className="segmented" data-tour="search-modes">
                            {(["hybrid", "semantic", "literal"] as const).map(
                              (m) => (
                                <button
                                  key={m}
                                  type="button"
                                  disabled={m !== "literal" && !modelReady}
                                  className={mode === m ? "active" : ""}
                                  onClick={() => {
                                    setMode(m);
                                    saveSearchMode(SEARCH_MODE_KEY, m);
                                    if (m === "literal") {
                                      setImageQuery(null);
                                      setSimilarId(undefined);
                                    }
                                  }}
                                >
                                  {m !== "literal" && <Sparkles size={12} />}{" "}
                                  {t(
                                    m === "literal"
                                      ? "Literal"
                                      : m === "semantic"
                                        ? "Semántica"
                                        : "Híbrida",
                                  )}
                                </button>
                              ),
                            )}
                          </div>
                          {mode !== "literal" && (
                            <div
                              className="segmented semantic-sources"
                              role="group"
                              aria-label={t("Comparar la consulta con")}
                              title={t(
                                "Las imágenes muestran lo que se ve; la ficha, lo que el registro dice (título y propiedades). Ambas se combinan por posición, no por puntuación.",
                              )}
                            >
                              {(["both", "images", "text"] as const).map(
                                (s) => (
                                  <button
                                    key={s}
                                    type="button"
                                    className={sources === s ? "active" : ""}
                                    onClick={() => setSources(s)}
                                  >
                                    {t(
                                      s === "both"
                                        ? "Imagen + ficha"
                                        : s === "images"
                                          ? "Solo imagen"
                                          : "Solo ficha",
                                    )}
                                  </button>
                                ),
                              )}
                            </div>
                          )}
                          {documentPassages > 0 && (
                            <button
                              type="button"
                              className={searchDocuments ? "search-documents-toggle active" : "search-documents-toggle"}
                              aria-pressed={searchDocuments}
                              title={t("Busca también en el texto de los documentos adjuntos (PDF, EPUB, Word…).")}
                              onClick={() => {
                                const next = !searchDocuments;
                                setSearchDocuments(next);
                                localStorage.setItem("imago.searchDocuments", next ? "on" : "off");
                              }}
                            >
                              <FileText size={13} /> {t("Documentos")}
                            </button>
                          )}
                          <div className="scope-picker">
                            <CriteriaSelect
                              label={t("Bases de datos de la búsqueda")}
                              options={databases.map((database) => ({
                                value: database.id,
                                label: database.name,
                                description: `${database.rowCount} ${t("registros")}`,
                              }))}
                              values={
                                scope ??
                                databases.map((database) => database.id)
                              }
                              multiple
                              placeholder={t("Seleccionar bases de datos…")}
                              onChange={(values) =>
                                setScope(
                                  values.length === databases.length
                                    ? undefined
                                    : values,
                                )
                              }
                            />
                          </div>
                        </div>
                        {(imageQuery || similarId) && (
                          <div className="query-image">
                            <ScanSearch size={15} />
                            <span>
                              {imageQuery?.fileName ??
                                t("Buscar imágenes similares")}
                            </span>
                            <Button
                              type="button"
                              icon
                              aria-label={t("Quitar imagen")}
                              onClick={() => {
                                setImageQuery(null);
                                setSimilarId(undefined);
                              }}
                            >
                              <X size={13} />
                            </Button>
                            <small>
                              {t(
                                "Texto + imagen: media de vectores normalizados, con el mismo peso.",
                              )}
                            </small>
                          </div>
                        )}
                        {mode === "hybrid" && (
                          <label className="hybrid-weight">
                            Literal{" "}
                            <input
                              aria-label={t("Peso semántico")}
                              type="range"
                              min="0"
                              max="1"
                              step=".05"
                              value={weight}
                              onChange={(e) =>
                                setWeight(Number(e.target.value))
                              }
                            />
                            {t("Semántica")} {Math.round(weight * 100)}%
                          </label>
                        )}
                      </form>
                      {searchDocuments && documentPassages > 0 && searchedWords && (
                        <PassageResults
                          query={searchedWords}
                          mode={mode}
                          databaseIds={scope}
                          revision={tick}
                          onOpenRecord={(rowId) =>
                            void perform(async () => open(await api.call("getRow", { id: rowId })))
                          }
                        />
                      )}
                      {!modelReady && (
                        <p className="search-note">
                          <ShieldCheck size={14} />
                          {t(
                            "La búsqueda literal está lista. Instala un modelo local en",
                          )}{" "}
                          <button onClick={() => setArea("settings")}>
                            {t("Configuración")}
                          </button>{" "}
                          {t("para activar la búsqueda multimodal.")}
                        </p>
                      )}
                      {modelReady && status?.autoIndex.quality && (
                        <p className="search-note" role="status">
                          <RefreshCw size={14} />
                          {status.autoIndex.quality.assets.toLocaleString()}{" "}
                          {t("imágenes sin indexar para la búsqueda semántica.")}{" "}
                          <button onClick={askIndexQuality}>{t("Elegir calidad e indexar")}</button>
                        </p>
                      )}
                      {!!saved.length && (
                        <div className="saved-searches">
                          <Bookmark size={13} />
                          {saved.map((s) => (
                            <span key={s.id}>
                              <button
                                onClick={() => {
                                  const i = s.input;
                                  setQuery(i.query ?? "");
                                  setSettled({ query: i.query ?? "", weight: i.semanticWeight ?? 0.5 });
                                  setMode(i.mode ?? "literal");
                                  setScope(i.databaseIds);
                                  setFilters(i.filters ?? []);
                                  setLogic(i.filterLogic ?? "and");
                                  setFilterGroups(i.filterGroups ?? []);
                                  setSorts(
                                    i.sorts ??
                                      (i.sortColumn
                                        ? [
                                            {
                                              columnId: i.sortColumn,
                                              direction: i.descending
                                                ? "desc"
                                                : "asc",
                                            },
                                          ]
                                        : []),
                                  );
                                  setMatch(
                                    !i.match || i.match === "any"
                                      ? "words"
                                      : i.match,
                                  );
                                  setWeight(i.semanticWeight ?? 0.5);
                                  setSources(i.semanticSources ?? "both");
                                  setImageQuery(null);
                                  setSimilarId(i.similarAssetId);
                                }}
                              >
                                {s.name}
                              </button>
                              <button
                                aria-label={t("Eliminar")}
                                onClick={() =>
                                  void perform(async () => {
                                    await api.call("removeSearch", {
                                      id: s.id,
                                    });
                                    refresh();
                                  })
                                }
                              >
                                <X size={11} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    detail && (
                      <div className="page-heading database-heading">
                        <div>
                          <span className="eyebrow">
                            {detail.database.shortId}
                          </span>
                          <div className="database-title">
                            <button
                              type="button"
                              className="database-title-icon"
                              aria-label={t("Cambiar el icono")}
                              data-tooltip={t("Cambiar el icono")}
                              data-testid="database-title-icon"
                              onClick={() => {
                                setName(detail.database.name);
                                setNewKind(detail.database.kind ?? "custom");
                                setNewIcon(detail.database.icon);
                                setModal("rename");
                              }}
                            >
                              <DatabaseIcon icon={detail.database.icon} kind={detail.database.kind} size={26} />
                            </button>
                            <h1>{detail.database.name}</h1>
                          </div>
                          <p>
                            {detail.database.rowCount.toLocaleString()}{" "}
                            {t("registros")} · {t("Colección local")}
                          </p>
                        </div>
                        <div className="row">
                          <Button
                            data-tour="db-chat"
                            aria-pressed={chatPanel}
                            className={chatPanel ? "is-active" : ""}
                            data-tooltip={t(chatPanel ? "Cerrar el chat" : "Abrir el chat junto a la base de datos")}
                            onClick={() => toggleChatPanel(!chatPanel)}
                          >
                            <MessageSquare size={15} />
                            {t("Chat")}
                          </Button>
                          <Button data-tour="db-properties" onClick={() => setModal("properties")}>
                            <SlidersHorizontal size={15} />
                            {t("Propiedades")}
                          </Button>
                          <details className="actions-menu">
                            <summary
                              className="button"
                              aria-label={t("Más acciones de la base")}
                              title={t("Más acciones de la base")}
                            >
                              <MoreHorizontal size={18} />
                            </summary>
                            <div className="option-menu">
                              <button onClick={startCsv}>
                                {t("Importar")} CSV
                              </button>
                              <button
                                onClick={() => {
                                  setName(detail.database.name);
                                  setNewKind(detail.database.kind ?? "custom");
                                  setNewIcon(detail.database.icon);
                                  setModal("rename");
                                }}
                              >
                                {t("Nombre, icono y tipo")}
                              </button>
                              <button
                                onClick={() =>
                                  void perform(async () => {
                                    const result = await api.call("annotationsExport", { databaseId: detail.database.id });
                                    if (result)
                                      notify(t("{n} anotaciones exportadas.").replace("{n}", String(result.total)));
                                  })
                                }
                              >
                                {t("Exportar anotaciones (W3C)")}
                              </button>
                              <button data-testid="methodology-open" onClick={() => setModal("methodology")}>
                                {t("Informe metodológico")}
                              </button>
                              <button
                                onClick={() => setModal("deleteDatabase")}
                              >
                                {t("Eliminar")}
                              </button>
                            </div>
                          </details>
                        </div>
                      </div>
                    )
                  )}
                  <div className="data-toolbar">
                    <div
                      className="view-tabs"
                      data-tour="db-views"
                      ref={tabsRef}
                      onDragOver={(event) => {
                        if (!dragTab) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        const next = dropTarget(event.currentTarget, event.clientX);
                        if (next?.key !== dropTab?.key || next?.side !== dropTab?.side) setDropTab(next);
                      }}
                      onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTab(null);
                      }}
                      onDrop={(event) => {
                        if (!dragTab) return;
                        event.preventDefault();
                        const target = dropTarget(event.currentTarget, event.clientX);
                        if (target) moveTab(dragTab, target.key, target.side);
                        setDragTab(null);
                        setDropTab(null);
                      }}
                    >
                      {tabKeys().map((key) => tabButton(key))}
                    </div>
                    <div
                      className="row toolbar-actions"
                      data-tour={area === "databases" ? "db-toolbar" : undefined}
                    >
                      {area === "databases" && detail && (
                        <Button
                          disabled={
                            criteriaContext !== criteriaKey ||
                            detail.database.id !== databaseId
                          }
                          data-tour="db-agreement"
                          onClick={() => setModal("agreement")}
                        >
                          <BarChart3 size={14} />
                          {t("Concordancia")}
                        </Button>
                      )}
                      {area === "databases" && detail && (
                        <Button
                          data-tour="db-suggest"
                          data-tooltip={t("Propone valores para los registros vacíos a partir de las imágenes más parecidas")}
                          onClick={() => setModal("suggest")}
                        >
                          <Lightbulb size={14} />
                          {t("Completar")}
                        </Button>
                      )}
                      {area === "databases" && detail && (
                        <Button data-tour="db-automations" onClick={() => setModal("automations")}>
                          <Sparkles size={14} />
                          {t("Automatizaciones")}
                        </Button>
                      )}
                      {area === "databases" && detail && (
                        <Button
                          data-tour="db-decisions"
                          data-tooltip={t("Los criterios con los que se codifica esta base de datos; la IA conectada por MCP también los sigue")}
                          onClick={() => setModal("decisions")}
                        >
                          <NotebookPen size={14} />
                          {t("Decisiones")}
                        </Button>
                      )}
                      {area === "databases" &&
                        detail &&
                        ["table", "gallery", "tree"].includes(effectiveView) && (
                          <ColumnVisibility
                            detail={detail}
                            prefs={prefs}
                            onPrefs={updatePrefs}
                          />
                        )}
                      {area === "databases" && detail && (
                        <ViewVisibility
                          views={offeredViews()}
                          saved={savedViews}
                          hidden={hiddenViews}
                          onHidden={(next) => {
                            const offTab = activeSaved ? next.includes(savedViewKey(activeSaved)) : next.includes(effectiveView);
                            updatePrefs((current) => ({ ...current, hiddenViews: next }));
                            if (offTab) leaveToFirstShown(activeSaved ? savedViewKey(activeSaved) : effectiveView);
                          }}
                        />
                      )}
                      {area === "search" ? (
                        <CriteriaSelect
                          label={t("Tipo de coincidencia")}
                          options={[
                            { value: "words", label: t("Palabras") },
                            { value: "phrase", label: t("Frase exacta") },
                            {
                              value: "partial",
                              label: t("Coincidencia parcial"),
                            },
                          ]}
                          values={[match]}
                          onChange={(values) =>
                            setMatch(values[0] as typeof match)
                          }
                        />
                      ) : (
                        <>
                          <details className="actions-menu" data-tour="db-import">
                            <summary className="button">
                              <Upload size={14} />
                              {t("Importar")}
                            </summary>
                            <div className="option-menu">
                              <button onClick={() => startImages("files")}>
                                {t("Importar imágenes")}
                              </button>
                              <button onClick={() => startImages("folder")}>
                                {t("Importar carpeta")}
                              </button>
                              <button onClick={startCsv}>
                                {t("CSV o TSV")}
                              </button>
                              <span className="option-menu-label">{t("Como base de datos nueva")}</span>
                              <button
                                data-testid="menu-import-tropy"
                                onClick={() =>
                                  void perform(async () => {
                                    const result = await api.call("tropyImport");
                                    if (result) finishStandardImport(result);
                                  })
                                }
                              >
                                {t("Proyecto de Tropy")}
                              </button>
                              <button data-testid="menu-import-iiif" onClick={() => setModal("iiif")}>
                                {t("Manifiesto IIIF")}
                              </button>
                            </div>
                          </details>
                        </>
                      )}
                    </div>
                  </div>
                  {/* Keys carry a prefix: the search box and the view below are
                      siblings, and two siblings with the same key left a second
                      search box on screen after some changes of view. */}
                  {area === "databases" && detail && effectiveView !== "map" && (
                    <DatabaseSearch
                      key={`search:${detail.database.id}`}
                      value={dbSearch}
                      onChange={(next) => {
                        if (next.mode !== dbSearch.mode) saveSearchMode(DATABASE_SEARCH_MODE_KEY, next.mode);
                        setDbSearch(next);
                        setOffset(0);
                        setSelected(new Set());
                      }}
                      modelReady={modelReady}
                    />
                  )}
                  <CriteriaBar
                    details={visibleDetails}
                    filters={filters}
                    groups={filterGroups}
                    logic={logic}
                    sorts={sorts}
                    onChange={changeCriteria}
                    onSorts={changeSorts}
                    onOpenFilters={() => setFilterRequest((n) => n + 1)}
                    onOpenSorts={() => setSortRequest((n) => n + 1)}
                  />
                  <div className="result-meta">
                    {sourceOffered && detail && (
                      <DataSourcePicker
                        saved={savedViews}
                        source={sourceView ? prefs.dataSource ?? null : null}
                        onSource={(key) => {
                          updatePrefs((current) => ({ ...current, dataSource: key }));
                          setOffset(0);
                          setSelected(new Set());
                        }}
                      />
                    )}
                    <span>
                      {loading && pageKey !== requestKey ? (
                        <Spinner />
                      ) : (
                        <>
                          <b>{page.total.toLocaleString()}</b>{" "}
                          {t(area === "search" ? "Resultados" : "registros")}
                        </>
                      )}
                      {page.indexed !== undefined && (
                        <small>
                          {" "}
                          · {page.indexed.toLocaleString()}{" "}
                          {t("imágenes indexadas")}
                          {page.textIndexed !== undefined &&
                            ` · ${page.textIndexed.toLocaleString()} ${t("fichas indexadas")}`}{" "}
                          {!!status?.autoIndex.pending &&
                            ` · ${status.autoIndex.pending.toLocaleString()} ${t("pendientes de indexar (solo en la búsqueda literal)")}`}{" "}
                          · {t("similitud ≠ certeza")}
                        </small>
                      )}
                    </span>
                    <div className="row result-actions">
                      {area === "databases" && detail && (
                        <HistoryButtons
                          key={detail.database.id}
                          scope="all"
                          databaseId={detail.database.id}
                          tick={tick}
                          perform={perform}
                          onDone={(message, direction, step) => {
                            refresh();
                            if (step.kind === "clear") showClearNotice(message, detail.database.id, step.id, direction === "undo" ? "redo" : "undo");
                            else notify(message);
                          }}
                        />
                      )}
                      <ViewControls
                        openRequest={filterRequest}
                        sortRequest={sortRequest}
                        inSearch={area === "search"}
                        details={visibleDetails}
                        filters={filters}
                        groups={filterGroups}
                        logic={logic}
                        sorts={sorts}
                        equivalences={status?.settings.fieldEquivalences ?? []}
                        onChange={changeCriteria}
                        onSorts={changeSorts}
                      />
                      {area === "databases" && detail && savedChanged && activeSavedView && (
                        <Button
                          data-testid="saved-view-update"
                          data-tooltip={t("Guarda en la vista los filtros y el orden que hay ahora")}
                          onClick={() =>
                            void perform(() =>
                              saveView({ name: activeSavedView.name, view: activeSavedView.view, useCurrent: true }, activeSavedView),
                            )
                          }
                        >
                          <BookmarkPlus size={14} />
                          {t("Actualizar vista")}
                        </Button>
                      )}
                      {area === "databases" && detail && hasCriteria && !activeSaved && (
                        <Button data-testid="saved-view-new" onClick={() => setViewDialog("new")}>
                          <BookmarkPlus size={14} />
                          {t("Guardar vista")}
                        </Button>
                      )}
                      {(area === "databases" || selected.size > 0) && (
                        <details className="actions-menu" data-tour="db-export">
                          <summary className="button export-button">
                            <Download size={14} />
                            {t("Exportar")}
                          </summary>
                          <div className="option-menu">
                            {(["csv", "json", "xlsx"] as const).map((f) => (
                              <button key={f} onClick={() => exportRows(f)}>
                                {f.toUpperCase()}
                              </button>
                            ))}
                          </div>
                        </details>
                      )}
                      {area === "databases" && detail && (
                        <Button
                          primary
                          onClick={() => {
                            setBulkCount(5);
                            setModal("bulkAdd");
                          }}
                        >
                          <Plus size={15} />
                          {t("Añadir registros")}
                        </Button>
                      )}
                    </div>
                  </div>
                  {!!selected.size && (
                    <div className="selection-bar">
                      <Check size={15} />
                      <strong>
                        {selected.size} {t("seleccionados")}
                      </strong>
                      <Button
                        data-tour="selection-analyze"
                        onClick={() => {
                          setAnalysisColumns([]);
                          setAnalysisLanguage(LANGUAGE_NAMES[status?.settings.language ?? "es"]);
                          setModal("analyze");
                        }}
                      >
                        <Sparkles size={14} />
                        {t("Analizar")}
                      </Button>
                      <Button
                        data-tour="selection-compare"
                        data-tooltip={t("Abre las imágenes principales en una mesa de comparación (hasta seis)")}
                        onClick={() =>
                          void perform(async () => {
                            const ids = [...selected].slice(0, 6);
                            const rows = await Promise.all(
                              ids.map(
                                (id) =>
                                  page.rows.find((r) => r.id === id) ??
                                  api.call("getRow", { id }),
                              ),
                            );
                            const assets = rows
                              .map((r) => r.images.find((i) => i.width > 0)?.id)
                              .filter((id): id is string => !!id);
                            if (!assets.length)
                              throw new Error("Los registros seleccionados no tienen imágenes.");
                            setCompareSeed(assets);
                            setArea("compare");
                          })
                        }
                      >
                        <Columns2 size={14} />
                        {t("Comparar")}
                      </Button>
                      {area === "databases" && detail && (
                        <Button
                          data-tour="selection-plates"
                          data-tooltip={t("PDF con las imágenes numeradas y sus pies, para un trabajo académico, un artículo o un libro")}
                          onClick={() => setModal("plates")}
                        >
                          <FileImage size={14} />
                          {t("Láminas")}
                        </Button>
                      )}
                      <Button onClick={() => setModal("deleteRows")}>
                        <Trash2 size={14} />
                        {t("Eliminar")}
                      </Button>
                      {area === "search" && (
                        <HistoryButtons scope="all" tick={tick} perform={perform} onDone={(message) => {
                          notify(message);
                          refresh();
                        }} />
                      )}
                      <span className="spacer" />
                      <Button
                        icon
                        aria-label={t("Borrar selección")}
                        onClick={() => setSelected(new Set())}
                      >
                        <X size={15} />
                      </Button>
                    </div>
                  )}
                  {showsRecordList && pager(true)}
                  {continuousList && rowsOffset > 0 && (
                    <div ref={earlierRows} className="rows-more" data-testid="rows-earlier">
                      {loading ? t("Cargando más registros…") : ""}
                    </div>
                  )}
                  {effectiveView === "timeline" && detail && criteriaContext === criteriaKey ? (
                    <TimelineView
                      key={`timeline:${detail.database.id}`}
                      detail={detail}
                      search={viewSearch}
                      prefs={prefs}
                      onPrefs={updatePrefs}
                      revision={tick}
                      onOpen={(id) => void perform(async () => open(await api.call("getRow", { id })))}
                      onProperties={() => setModal("properties")}
                    />
                  ) : effectiveView === "visualmap" && detail && criteriaContext === criteriaKey ? (
                    <VisualMapView
                      key={`visualmap:${detail.database.id}`}
                      detail={detail}
                      search={viewSearch}
                      revision={tick}
                      onOpen={(id) => void perform(async () => open(await api.call("getRow", { id })))}
                      onSelect={(ids) => setSelected(new Set(ids))}
                    />
                  ) : effectiveView === "network" && detail && criteriaContext === criteriaKey ? (
                    <NetworkView
                      key={`network:${detail.database.id}`}
                      detail={detail}
                      search={viewSearch}
                      revision={tick}
                      onFilter={(node) => {
                        setFilters((current) => [
                          ...current,
                          node.optionId
                            ? { columnId: node.columnId, op: "any", value: [node.optionId] }
                            : { columnId: node.columnId, op: "equals", value: node.label },
                        ]);
                        setView("gallery");
                      }}
                    />
                  ) : effectiveView === "variants" && detail ? (
                    <VariantsView
                      key={`variants:${detail.database.id}`}
                      databaseId={detail.database.id}
                      search={viewSearch}
                      jobs={status?.jobs ?? []}
                      onOpenRecord={(id) => void perform(async () => open(await api.call("getRow", { id })))}
                      onCompare={(assets) => {
                        setCompareSeed(assets);
                        setArea("compare");
                      }}
                    />
                  ) : effectiveView === "stats" && detail && criteriaContext === criteriaKey ? (
                    <StatisticsView
                      key={`stats:${detail.database.id}`}
                      detail={detail}
                      search={viewSearch}
                      prefs={prefs}
                      onPrefs={updatePrefs}
                      revision={tick}
                      perform={perform}
                    />
                  ) : effectiveView === "map" &&
                  detail &&
                  criteriaContext === criteriaKey ? (
                    <DatabaseMap
                      key={`map:${detail.database.id}`}
                      detail={detail}
                      onCompare={(assets) => {
                        setCompareSeed(assets);
                        setArea("compare");
                      }}
                      onThenNow={(assetId, photo) => {
                        setThenNowSeed({ assetId, photo });
                        setArea("thennow");
                      }}
                      filters={effectiveCriteria.filters}
                      groups={effectiveCriteria.filterGroups}
                      sorts={sorts}
                      logic={effectiveCriteria.filterLogic}
                      revision={tick}
                      onOpen={(id, group) => {
                        setRecordStrip(
                          group && group.length > 1
                            ? { label: t("{n} registros en este punto").replace("{n}", group.length.toLocaleString()), items: group }
                            : null,
                        );
                        void perform(async () => open(await api.call("getRow", { id })));
                      }}
                      onProperties={() => setModal("properties")}
                    />
                  ) : !page.rows.length && !loading ? (
                    <Empty
                      title={t(
                        area === "search"
                          ? "No se han encontrado resultados"
                          : "No hay registros todavía",
                      )}
                      description={t(
                        area === "search"
                          ? "Prueba otra consulta o revisa los filtros."
                          : "Importa una tabla o añade tus primeras imágenes.",
                      )}
                    >
                      {area === "databases" && (
                        <Button primary onClick={() => startImages("folder")}>
                          <FolderInput size={16} />
                          {t("Importar carpeta")}
                        </Button>
                      )}
                    </Empty>
                  ) : effectiveView === "tree" && hierarchyColumn ? (
                    <div className="hierarchy-view">
                      <p className="muted">
                        {t("Jerarquía según la relación de la base.")}{" "}
                        {page.total > page.rows.length &&
                          t("Mostrando solo la página actual.")}
                      </p>
                      {hierarchy.length ? (
                        renderHierarchy(hierarchy)
                      ) : (
                        <p className="muted">{t("Sin relaciones todavía.")}</p>
                      )}
                    </div>
                  ) : effectiveView === "gallery" ? (
                    <div className="gallery">
                      {page.rows.map((row) => (
                        <article
                          key={row.id}
                          className={
                            "gallery-card " +
                            (selected.has(row.id) ? "is-selected" : "")
                          }
                        >
                          <div className="gallery-image">
                            <button
                              className="image-open"
                              aria-label={t("Abrir registro") + " " + row.title}
                              onClick={() => void perform(() => open(row))}
                            >
                              <Thumbnail
                                id={row.images.find((a) => a.width > 0)?.id}
                                revision={
                                  row.images.find((a) => a.width > 0)?.revision
                                }
                                alt={row.title}
                              />
                            </button>
                            <input
                              type="checkbox"
                              aria-label={t("seleccionar") + " " + row.title}
                              checked={selected.has(row.id)}
                              onChange={(event) => selectFrom(row.id, event)}
                            />
                            <button
                              type="button"
                              className="image-add"
                              aria-label={t("Añadir imagen")}
                              title={t("Añadir imagen")}
                              onClick={(event) => {
                                event.stopPropagation();
                                attachImage(row);
                              }}
                            >
                              <ImagePlus size={13} />
                            </button>
                            {row.images.length > 1 && (
                              <span className="image-count">
                                <ImagePlus size={11} />
                                {row.images.length}
                              </span>
                            )}
                            {!!row.annotations?.length && (
                              <span
                                className="image-regions"
                                data-tooltip={t("Zonas anotadas")}
                              >
                                <SquareDashedMousePointer size={11} />
                                {row.annotations.length}
                              </span>
                            )}
                          </div>
                          <button
                            className="card-text"
                            onClick={() => void perform(() => open(row))}
                          >
                            <h3>{row.title}</h3>
                            {area === "search" && (
                              <p>
                                <Database size={11} />
                                {row.databaseName}
                              </p>
                            )}
                            <div className="chips">
                              {tags(row).map((o) => (
                                <span
                                  className="chip"
                                  key={o.id}
                                  style={
                                    {
                                      "--chip": o.color ?? "#6366f1",
                                    } as React.CSSProperties
                                  }
                                >
                                  <OptionIcon value={o.icon} size={11} />
                                  {o.label}
                                </span>
                              ))}
                            </div>
                            {row.snippet && (
                              <p className="result-snippet">{row.snippet}</p>
                            )}
                            {row.score !== undefined && (
                              <small className="similarity">
                                {t("Similitud")} {row.score.toFixed(3)}
                              </small>
                            )}
                          </button>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <>
                    <div className="table-scroll data-table" ref={tableScrollRef}>
                      <table ref={tableRef}>
                        <thead data-tour={area === "databases" ? "db-columns" : undefined}>
                          <tr>
                            <th
                              className={
                                "select-col" + (frozenIds.length ? " frozen" : "")
                              }
                            >
                              <input
                                type="checkbox"
                                aria-label={t("Incluir todas")}
                                checked={
                                  page.rows.length > 0 &&
                                  page.rows.every((r) => selected.has(r.id))
                                }
                                onChange={() =>
                                  setSelected(
                                    page.rows.every((r) => selected.has(r.id))
                                      ? new Set()
                                      : new Set(page.rows.map((r) => r.id)),
                                  )
                                }
                              />
                            </th>
                            {area === "search" ? (
                              <>
                                <th>{t("Título")}</th>
                                {searchDatabases > 1 && (
                                  <th>{t("Base de datos")}</th>
                                )}
                                {searchColumns.map((column) => (
                                  <th key={column.key}>{column.name}</th>
                                ))}
                                {searchMatches && <th>{t("Coincidencia")}</th>}
                              </>
                            ) : (
                              shownColumns.map((c, index, all) => (
                                <th
                                  key={c.id}
                                  data-column={c.id}
                                  className={
                                    "column-header" +
                                    (frozenIds.includes(c.id) ? " frozen" : "") +
                                    (frozenIds.at(-1) === c.id ? " frozen-edge" : "") +
                                    (columnMenu === c.id ? " menu-open" : "") +
                                    (cells.colSelected(index) ? " col-selected" : "") +
                                    (dragColumn === c.id ? " dragging" : "") +
                                    (dropColumn?.id === c.id
                                      ? " drop-" + dropColumn.side
                                      : "")
                                  }
                                  style={columnStyle(c.id)}
                                  tabIndex={0}
                                  aria-label={`${c.name} · ${t("Arrastra para mover la columna o usa Alt + flechas")}`}
                                  aria-haspopup="menu"
                                  onClick={cellTable ? (e) => cells.headerClick(e, index) : undefined}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    openColumnMenu(c.id, e.currentTarget);
                                  }}
                                  onKeyDown={(e) => {
                                    if (
                                      e.key === "ContextMenu" ||
                                      (e.shiftKey && e.key === "F10")
                                    ) {
                                      e.preventDefault();
                                      openColumnMenu(c.id, e.currentTarget);
                                      return;
                                    }
                                    if (
                                      !e.altKey ||
                                      !["ArrowLeft", "ArrowRight"].includes(e.key)
                                    )
                                      return;
                                    e.preventDefault();
                                    const left = e.key === "ArrowLeft",
                                      neighbour = all[index + (left ? -1 : 1)];
                                    if (neighbour)
                                      moveColumn(c.id, neighbour.id, left ? "before" : "after");
                                  }}
                                  onDragOver={(e) => {
                                    if (!dragColumn || dragColumn === c.id) return;
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = "move";
                                    const box = e.currentTarget.getBoundingClientRect(),
                                      side =
                                        e.clientX < box.left + box.width / 2
                                          ? "before"
                                          : "after";
                                    if (dropColumn?.id !== c.id || dropColumn.side !== side)
                                      setDropColumn({ id: c.id, side });
                                  }}
                                  onDrop={(e) => {
                                    e.preventDefault();
                                    if (dragColumn && dropColumn)
                                      moveColumn(dragColumn, dropColumn.id, dropColumn.side);
                                    setDragColumn(null);
                                    setDropColumn(null);
                                  }}
                                >
                                  <span
                                    className="column-header-label"
                                    draggable
                                    onDragStart={(e) => {
                                      setDragColumn(c.id);
                                      e.dataTransfer.effectAllowed = "move";
                                      e.dataTransfer.setData("text/plain", c.name);
                                    }}
                                    onDragEnd={() => {
                                      setDragColumn(null);
                                      setDropColumn(null);
                                    }}
                                  >
                                    <GripVertical size={10} className="column-grip" />
                                    <ColumnTypeIcon
                                      type={c.type}
                                      heritage={isHeritageColumn(c)}
                                      ai={c.type !== "ai" && isAiColumn(c)}
                                    />
                                    <span>{c.name}</span>
                                  </span>
                                  {isAiColumn(c) && (
                                    <button
                                      type="button"
                                      className="column-ai-button"
                                      aria-label={`${t("Generar con IA")} · ${c.name}`}
                                      data-tooltip={t("Generar con IA")}
                                      aria-haspopup="menu"
                                      aria-expanded={aiMenu === c.id}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        aiMenuAnchor.current = e.currentTarget;
                                        setAiMenu((open) => (open === c.id ? null : c.id));
                                      }}
                                    >
                                      <Sparkles size={13} />
                                    </button>
                                  )}
                                  <span
                                    className="column-resize"
                                    role="separator"
                                    aria-orientation="vertical"
                                    aria-label={t("Cambiar el ancho de la columna")}
                                    title={t("Arrastra para cambiar el ancho; doble clic para restablecerlo")}
                                    onMouseDown={(e) => startResize(c.id, e)}
                                    onDoubleClick={() => {
                                      const next = { ...columnWidths };
                                      delete next[c.id];
                                      saveWidths(next);
                                    }}
                                  />
                                </th>
                              ))
                            )}
                            <th className="add-property-col">
                              {area === "databases" && detail && (
                                <button
                                  type="button"
                                  className="add-property-button"
                                  data-tour="add-property-column"
                                  aria-label={t("Añadir propiedad")}
                                  data-tooltip={t("Añadir propiedad")}
                                  aria-haspopup="menu"
                                  aria-expanded={addPropertyOpen}
                                  onClick={(e) => {
                                    addPropertyAnchor.current = e.currentTarget;
                                    setAddPropertyOpen((open) => !open);
                                  }}
                                >
                                  <Plus size={14} />
                                </button>
                              )}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {page.rows.map((row, rowIndex) => (
                            <tr
                              key={row.id}
                              className={
                                selected.has(row.id) ? "is-selected" : ""
                              }
                            >
                              <td
                                className={
                                  (frozenIds.length ? "frozen" : "") + (cellTable && cells.rowSelected(rowIndex) ? " row-selected" : "") ||
                                  undefined
                                }
                                onMouseDown={cellTable ? (e) => cells.rowDown(e, rowIndex) : undefined}
                                onMouseEnter={cellTable ? (e) => cells.cellEnter(e, { row: rowIndex, col: 0 }) : undefined}
                              >
                                <input
                                  type="checkbox"
                                  data-tour={rowIndex === 0 ? "row-select" : undefined}
                                  aria-label={
                                    t("seleccionar") + " " + row.title
                                  }
                                  checked={selected.has(row.id)}
                                  onChange={(event) => selectFrom(row.id, event)}
                                />
                              </td>
                              {area === "search" ? (
                                <>
                                  <td>
                                    <button
                                      className="text-link"
                                      onClick={() =>
                                        void perform(() => open(row))
                                      }
                                    >
                                      {row.title}
                                    </button>
                                  </td>
                                  {searchDatabases > 1 && (
                                    <td>{row.databaseName}</td>
                                  )}
                                  {searchColumns.map((column) => {
                                    const c = column.byDatabase.get(
                                      row.databaseId,
                                    );
                                    return (
                                      <td key={column.key}>
                                        {c ? (
                                          renderCell(row, c)
                                        ) : (
                                          <span className="muted">—</span>
                                        )}
                                      </td>
                                    );
                                  })}
                                  {searchMatches && (
                                    <td className="snippet-cell">
                                      {row.snippet ??
                                        (row.score !== undefined
                                          ? row.score.toFixed(3)
                                          : "—")}
                                    </td>
                                  )}
                                </>
                              ) : (
                                shownColumns.map((c, colIndex) => (
                                  <td
                                    key={c.id}
                                    data-column={c.id}
                                    style={columnStyle(c.id)}
                                    className={
                                      (frozenIds.includes(c.id) ? "frozen" : "") +
                                      (frozenIds.at(-1) === c.id ? " frozen-edge" : "") +
                                      (prefs.wrap.includes(c.id) ? " wrap" : "") +
                                      (cellTable ? cells.cellClass(rowIndex, colIndex) : "")
                                    }
                                    onMouseDown={cellTable ? (e) => cells.cellDown(e, { row: rowIndex, col: colIndex }) : undefined}
                                    onMouseEnter={cellTable ? (e) => cells.cellEnter(e, { row: rowIndex, col: colIndex }) : undefined}
                                  >
                                    {renderCell(row, c)}
                                  </td>
                                ))
                              )}
                              <td className="row-actions">
                                <Button
                                  icon
                                  data-tour={rowIndex === 0 ? "row-image-add" : undefined}
                                  aria-label={t("Añadir imagen")}
                                  title={t("Añadir imagen")}
                                  onClick={() => attachImage(row)}
                                >
                                  <ImagePlus size={14} />
                                </Button>
                                <Button
                                  icon
                                  data-testid="row-view-image"
                                  aria-label={t("Ver imagen")}
                                  data-tooltip={t("Abre la imagen en el visor, para ampliarla, anotarla o etiquetarla")}
                                  disabled={!row.images.some((i) => i.width > 0)}
                                  onClick={() => void perform(() => open(row, undefined, { viewer: true }))}
                                >
                                  <Maximize2 size={14} />
                                </Button>
                                <Button
                                  icon
                                  data-tour={rowIndex === 0 ? "row-open" : undefined}
                                  aria-label={t("Abrir registro")}
                                  onClick={() => void perform(() => open(row))}
                                >
                                  <ArrowUpRight size={14} />
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        {area === "databases" && detail && (
                          <tfoot>
                            <tr className="column-calcs">
                              <td className={frozenIds.length ? "frozen" : undefined} />
                              {shownColumns.map((c) => {
                                const fn = prefs.calc[c.id],
                                  label = fn
                                    ? ROLLUP_FUNCTIONS.find((f) => f.id === fn)?.label
                                    : undefined;
                                return (
                                  <td
                                    key={c.id}
                                    data-column={c.id}
                                    style={columnStyle(c.id)}
                                    className={
                                      (frozenIds.includes(c.id) ? "frozen" : "") +
                                      (frozenIds.at(-1) === c.id ? " frozen-edge" : "")
                                    }
                                  >
                                    <button
                                      type="button"
                                      className={"column-calc" + (fn ? " active" : "")}
                                      aria-label={`${t("Calcular")} ${c.name}`}
                                      onClick={(e) => {
                                        setMenuView("calc");
                                        openColumnMenu(c.id, e.currentTarget);
                                      }}
                                    >
                                      {fn && label ? (
                                        <>
                                          <span>{t(label)}</span>
                                          <strong>
                                            {c.id in summaries
                                              ? summaryText(fn, summaries[c.id])
                                              : "…"}
                                          </strong>
                                        </>
                                      ) : (
                                        <span className="column-calc-hint">
                                          {t("Calcular")}
                                        </span>
                                      )}
                                    </button>
                                  </td>
                                );
                              })}
                              <td />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                    <StickyScrollbar target={tableScrollRef} />
                    </>
                  )}
                  {cellTable && cells.bounds && (
                    <div className="cell-selection-bar" role="toolbar" aria-label={t("Celdas seleccionadas")} data-testid="cell-selection-bar">
                      <strong>
                        {cellCount.toLocaleString(uiLocale())} {t(cellCount === 1 ? "celda" : "celdas")}
                      </strong>
                      <Button data-testid="cells-copy" data-tooltip="⌘C / Ctrl+C" onClick={() => copySelectedCells()}>
                        <Copy size={14} />
                        {t("Copiar")}
                      </Button>
                      <Button data-testid="cells-empty" data-tooltip={t("Supr o Retroceso")} onClick={emptySelectedCells}>
                        <Eraser size={14} />
                        {t("Vaciar")}
                      </Button>
                      <span className="muted">{t("Pegar: ⌘V / Ctrl+V")}</span>
                      <Button icon aria-label={t("Quitar la selección")} data-tooltip={t("Quitar la selección (Esc)")} onClick={cells.clear}>
                        <X size={14} />
                      </Button>
                    </div>
                  )}
                  {continuousList && !atListEnd && (
                    <div ref={moreRows} className="rows-more" data-testid="rows-more">
                      {loading ? t("Cargando más registros…") : ""}
                    </div>
                  )}
                  {pager()}
                </div>
              )}
            </>
          )}
        </main>
        {area === "databases" && detail && chatPanel && status && (
          <aside className="chat-side" style={{ width: chatWidth }} data-testid="chat-side">
            <div
              className="chat-side-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Cambiar el ancho del chat")}
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") resizeChat(chatWidth + 24);
                if (event.key === "ArrowRight") resizeChat(chatWidth - 24);
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                const start = event.clientX,
                  width = chatWidth,
                  handle = event.currentTarget;
                handle.classList.add("is-dragging");
                const move = (e: PointerEvent) => resizeChat(width + start - e.clientX, false);
                const up = (e: PointerEvent) => {
                  handle.classList.remove("is-dragging");
                  resizeChat(width + start - e.clientX);
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
              }}
            />
            <ChatView
              compact
              settings={status.settings}
              databases={databases}
              initialDatabaseIds={[detail.database.id]}
              current={chatScope}
              onClose={() => toggleChatPanel(false)}
              onExpand={() => setArea("chat")}
              onOpenSettings={openApiSettings}
              onOpenRecord={openCitedRecord}
            />
          </aside>
        )}
      </div>
      {queueFilter && (
        <QueuePopover
          jobs={status?.jobs ?? []}
          initialFilter={queueFilter}
          parallelJobs={status?.parallelCapacity ?? 1}
          onClose={() => setQueueFilter(null)}
          perform={perform}
          onChanged={refresh}
        />
      )}
      {status && welcomeOpen && (
        <Welcome
          language={status.settings.language}
          onLanguage={async (language) => {
            await api.call("updateSettings", { language });
            onLanguage(language);
            refresh();
          }}
          onFinish={({ tour, choice }) => {
            setWelcomeOpen(false);
            void api
              .call("updateSettings", { welcomeVersion: WELCOME_VERSION })
              .then(refresh)
              .catch(() => {});
            setAfterTour(choice === "api" ? "api" : null);
            if (tour) setTourOpen(true);
            else if (choice === "api") openEmbeddingSettings();
            else setArea("home");
          }}
        />
      )}
      {whatsNew && !welcomeOpen && (
        <WhatsNewModal
          current={APP_VERSION}
          notes={releaseNotesUpTo(APP_VERSION)}
          startup={whatsNew === "startup"}
          onClose={() => {
            setWhatsNew(null);
            void api.call("updateSettings", { whatsNewVersion: APP_VERSION }).then(refresh).catch(() => {});
          }}
        />
      )}
      {tutorial && !tourOpen && !welcomeOpen && (
        <GuidedTour
          key={tutorial.id}
          steps={tutorial.steps}
          label="Tutorial"
          strict
          onArea={tourArea}
          onClose={() => setTutorial(null)}
          onDone={() => {
            markTutorialDone(tutorial.id);
            setDoneTutorials((done) => (done.includes(tutorial.id) ? done : [...done, tutorial.id]));
            setJustFinished(tutorial);
            setTutorialsOpen(true);
          }}
        />
      )}
      {tutorialsOpen && (
        <Modal
          icon={GraduationCap}
          title={t("Tutoriales")}
          wide
          onClose={() => {
            setTutorialsOpen(false);
            setJustFinished(null);
          }}
        >
          <div className="modal-body tutorials-modal" data-testid="tutorials-modal">
            <TutorialsView
              compact
              done={doneTutorials}
              finished={justFinished}
              onStart={(next) => {
                setTutorialsOpen(false);
                setJustFinished(null);
                setTourOpen(false);
                setTutorial(next);
              }}
              onTour={() => {
                setTutorialsOpen(false);
                setJustFinished(null);
                setTutorial(null);
                setTourOpen(true);
              }}
            />
          </div>
        </Modal>
      )}
      {tourOpen && !welcomeOpen && (
        <GuidedTour
          onArea={tourArea}
          onClose={() => {
            setTourOpen(false);
            void api
              .call("updateSettings", { tourVersion: TOUR_VERSION })
              .then(refresh)
              .catch(() => {});
            if (afterTour === "api") openEmbeddingSettings();
            setAfterTour(null);
          }}
        />
      )}
      {toast && <Toast message={toast.message} error={toast.error} action={toast.action} onClose={() => setToast(null)} />}
      {modal === "bulkAdd" && detail && (
        <Modal icon={Plus} title={t("Añadir registros")} onClose={() => setModal(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void perform(async () => {
                const count = Number(bulkCount);
                const ids = await api.call("createRows", {
                  databaseId: detail.database.id,
                  count,
                });
                setModal(null);
                refresh();
                if (ids.length === 1) {
                  await open(await api.call("getRow", { id: ids[0] }));
                } else {
                  notify(`${ids.length} ${t("registros creados")}`);
                }
              });
            }}
          >
            <div className="modal-body stack">
              <label>
                {t("Número de registros")}
                <input
                  autoFocus
                  type="number"
                  min={1}
                  max={1000}
                  required
                  value={bulkCount}
                  onChange={(event) => setBulkCount(Number(event.target.value))}
                />
              </label>
              <p className="hint">
                {t("Puedes crear hasta 1.000 registros vacíos de una vez.")}
              </p>
            </div>
            <footer>
              <Button type="button" onClick={() => setModal(null)}>
                {t("Cancelar")}
              </Button>
              <Button primary type="submit">
                {t("Crear")} {Number(bulkCount) || ""}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
      {(modal === "create" || modal === "rename") && (
        <Modal icon={Database}
          title={t(
            modal === "rename"
              ? "Nombre, icono y tipo de la base de datos"
              : "Nueva base de datos",
          )}
          onClose={() => setModal(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                if (modal === "rename") {
                  await api.call("renameDatabase", { id: databaseId, name });
                  if ((detail?.database.icon ?? null) !== newIcon)
                    await api.call("setDatabaseIcon", { id: databaseId, icon: newIcon });
                  // The kind only says what the database is for: no property changes.
                  if ((detail?.database.kind ?? "custom") !== newKind)
                    await api.call("setDatabaseKind", { id: databaseId, kind: newKind });
                  void reloadDetail(databaseId);
                } else {
                  const d = await api.call("createDatabase", { name, kind: newKind });
                  if (newIcon) await api.call("setDatabaseIcon", { id: d.database.id, icon: newIcon });
                  navigate(d.database.id);
                }
                refresh();
                setModal(null);
              });
            }}
          >
            <div className="modal-body">
              <label>
                {t("Nombre")}
                <input
                  autoFocus
                  required
                  value={name}
                  placeholder={t("Archivo fotográfico")}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <div className="database-icon-field">
                <span className="field-label">{t("Icono")}</span>
                <DatabaseIconPicker value={newIcon} kind={newKind} onChange={setNewIcon} />
              </div>
              {(modal === "create" || modal === "rename") && (
                <fieldset className="database-kinds" data-testid="database-kinds">
                  <legend>{t("Tipo de base de datos")}</legend>
                  {([
                    ["images", ImageIcon, "Imágenes", "Fotografías, grabados o dibujos: título, imágenes, autor, fecha, ubicación, categorías y archivo."],
                    ["sources", BookOpen, "Fuentes", "Libros, revistas, álbumes y documentos: título, tipo, autor, editorial, lugar, año, identificador y cubierta."],
                    ["works", Camera, "Obras fotográficas", "Cada fotografía una sola vez, con su fotógrafo, fecha de toma y lugar. Sus copias, escaneos y reproducciones se enlazan a ella."],
                    ["people", Users, "Personas", "Fotógrafos, autores, editores o retratados: nombre, retrato, fechas, papel y Wikidata."],
                    ["events", CalendarDays, "Acontecimientos", "Guerras, visitas, fiestas o inauguraciones: nombre, imágenes, fecha, lugar y tipo."],
                    ["custom", Settings2, "Personalizada", "Título e imágenes: define tú el resto de las propiedades."],
                  ] as const).map(([kind, Icon, label, hint]) => (
                    <label key={kind} className={"database-kind" + (newKind === kind ? " is-chosen" : "")}>
                      <input type="radio" name="database-kind" value={kind} checked={newKind === kind} onChange={() => setNewKind(kind)} />
                      <Icon size={18} />
                      <span>
                        <strong>{t(label)}</strong>
                        <small>{t(hint)}</small>
                      </span>
                    </label>
                  ))}
                  <p className="hint">
                    {t(
                      modal === "rename"
                        ? "Cambiar el tipo no añade ni quita propiedades: indica para qué sirve la base (las Fuentes muestran primero sus registros enlazados)."
                        : "Todas las propiedades se pueden cambiar después. Cualquier base se puede relacionar con otra.",
                    )}
                  </p>
                </fieldset>
              )}
            </div>
            <footer>
              <Button type="button" onClick={() => setModal(null)}>
                {t("Cancelar")}
              </Button>
              <Button primary type="submit">
                {modal === "rename" ? t("Guardar") : t("Crear")}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
      {modal === "saveSearch" && (
        <Modal icon={Bookmark} title={t("Guardar búsqueda")} onClose={() => setModal(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                await api.call("saveSearch", {
                  name,
                  input: {
                    query,
                    mode,
                    match,
                    databaseIds: scope,
                    filters,
                    filterLogic: logic,
                    filterGroups,
                    sorts,
                    semanticWeight: weight,
                    semanticSources: sources,
                  },
                });
                refresh();
                setModal(null);
              });
            }}
          >
            <div className="modal-body">
              <label>
                {t("Nombre")}
                <input
                  autoFocus
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              {(imageQuery || similarId) && (
                <p className="hint">
                  {t(
                    "La imagen de consulta no se guarda en la búsqueda. Vuelve a adjuntarla o a elegir la imagen de referencia al recuperarla.",
                  )}
                </p>
              )}
            </div>
            <footer>
              <Button primary>{t("Guardar")}</Button>
            </footer>
          </form>
        </Modal>
      )}
      {(modal === "deleteRows" || modal === "deleteDatabase") && (
        <Modal icon={Trash2}
          title={t("Confirmar eliminación")}
          onClose={() => setModal(null)}
        >
          <div className="modal-body">
            <h3>
              {modal === "deleteRows"
                ? `${selected.size} ${t("registros")}`
                : detail?.database.name}
            </h3>
            <p>{t("Esta operación elimina sus datos y asociaciones.")}</p>
            <p className="hint">
              {t("Antes se guarda un punto de restauración: si te equivocas, puedes volver a este estado en Ajustes › Almacenamiento y copias.")}
            </p>
          </div>
          <footer>
            <Button onClick={() => setModal(null)}>{t("Cancelar")}</Button>
            <Button
              className="danger"
              onClick={() =>
                void perform(async () => {
                  if (modal === "deleteRows")
                    await api.call("deleteRows", { ids: [...selected] });
                  else {
                    await api.call("deleteDatabase", { id: databaseId });
                    setDatabaseId("");
                  }
                  setModal(null);
                  setSelected(new Set());
                  refresh();
                })
              }
            >
              {t("Eliminar")}
            </Button>
          </footer>
        </Modal>
      )}
      {status?.autoIndex.quality && (qualityAsked || !qualityDismissed) && (
        <IndexQualityDialog
          quality={status.autoIndex.quality}
          onClose={() => {
            setQualityAsked(false);
            setQualityDismissed(true);
          }}
          onStart={(visionBudget) =>
            perform(async () => {
              await api.call("startIndexing", { visionBudget });
              setQualityAsked(false);
              setQualityDismissed(true);
              notify(t("Indexación iniciada. Puedes seguirla en Tareas."));
              refresh();
            })
          }
        />
      )}
      {viewMenu && detail && area === "databases" && (
        <CriteriaPopover
          anchor={viewMenuAnchor as React.RefObject<HTMLElement>}
          onClose={() => setViewMenuAt(null)}
          // Wide enough for the nine colours of each tone on one line.
          width={314}
          label={t("Opciones de la vista")}
          className="column-menu view-menu"
        >
          <div role="menu" className="column-menu-group">
            {viewMenuSaved && (
              <button
                type="button"
                role="menuitem"
                className="column-menu-item"
                autoFocus
                data-testid="view-edit"
                onClick={() => {
                  setViewDialog(viewMenuSaved);
                  setViewMenuAt(null);
                }}
              >
                <Pencil size={15} />
                <span>{t("Editar vista")}</span>
              </button>
            )}
            {(viewMenuSaved || (DATABASE_VIEWS as readonly string[]).includes(viewMenu)) && (
              <button
                type="button"
                role="menuitem"
                className="column-menu-item"
                autoFocus={!viewMenuSaved}
                data-testid="view-duplicate"
                onClick={() => {
                  setViewMenuAt(null);
                  void perform(() => duplicateView(viewMenuSaved ?? (viewMenu as DatabaseViewId)), t("Vista duplicada"));
                }}
              >
                <Copy size={15} />
                <span>{t("Duplicar vista")}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="column-menu-item"
              data-testid="view-feature"
              onClick={() => {
                const next = featuredView === viewMenuKey ? null : (viewMenuKey as DatabaseViewId | `saved:${string}`);
                updatePrefs((current) => ({ ...current, defaultView: next }));
                setViewMenuAt(null);
              }}
            >
              {featuredView === viewMenuKey ? <StarOff size={15} /> : <Star size={15} />}
              <span>{t(featuredView === viewMenuKey ? "Quitar destacado" : "Destacar")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="column-menu-item"
              data-testid="view-hide"
              disabled={visibleViewCount() <= 1}
              onClick={() => {
                const key = viewMenuKey!;
                hideView(key);
                if (viewMenuSaved ? activeSaved === viewMenuSaved.id : !activeSaved && effectiveView === viewMenu) leaveToFirstShown(key);
                setViewMenuAt(null);
              }}
            >
              <EyeOff size={15} />
              <span>{t("Ocultar vista")}</span>
            </button>
          </div>
          <ViewColorPicker
            value={prefs.viewColors?.[viewMenuKey!] ?? null}
            onChange={(color) => setViewColor(viewMenuKey!, color)}
          />
          {viewMenuSaved && (
            <div role="menu" className="column-menu-group">
              <button
                type="button"
                role="menuitem"
                className="column-menu-item danger"
                data-testid="view-delete"
                onClick={() => {
                  const doomed = viewMenuSaved,
                    key = savedViewKey(doomed.id);
                  setViewMenuAt(null);
                  if (!window.confirm(t("¿Eliminar la vista «{name}»? Los registros no se tocan.").replace("{name}", doomed.name))) return;
                  void perform(async () => {
                    await api!.call("savedViewDelete", { id: doomed.id });
                    if (activeSaved === doomed.id) leaveSaved();
                    // Nothing keeps pointing at a view that is gone.
                    updatePrefs((current) => {
                      const viewColors = { ...(current.viewColors ?? {}) };
                      delete viewColors[key];
                      return {
                        ...current,
                        hiddenViews: (current.hiddenViews ?? []).filter((h) => h !== key),
                        viewOrder: (current.viewOrder ?? []).filter((h) => h !== key),
                        viewColors,
                        defaultView: current.defaultView === key ? null : current.defaultView,
                        dataSource: current.dataSource === key ? null : current.dataSource,
                      };
                    });
                    loadSavedViews();
                  });
                }}
              >
                <Trash2 size={15} />
                <span>{t("Eliminar vista")}</span>
              </button>
            </div>
          )}
          <p className="view-menu-note">
            {t("La vista destacada es la que se abre al entrar en esta base de datos. Sin ninguna, se abre la tabla. Arrastra las pestañas para cambiar su orden.")}
          </p>
        </CriteriaPopover>
      )}
      {viewDialog && detail && area === "databases" && (
        <SavedViewDialog
          view={viewDialog === "new" ? null : viewDialog}
          current={effectiveView}
          views={offeredViews()}
          hasCriteria={hasCriteria}
          onSave={(input) => saveView(input, viewDialog === "new" ? null : viewDialog)}
          onClose={() => setViewDialog(null)}
        />
      )}
      {columnMenu &&
        detail &&
        area === "databases" &&
        detail.columns.some((c) => c.id === columnMenu) && (
          <ColumnMenu
            key={columnMenu + menuView}
            detail={detail}
            column={detail.columns.find((c) => c.id === columnMenu)!}
            anchor={menuAnchor as React.RefObject<HTMLElement>}
            initialView={menuView}
            prefs={prefs}
            sort={sorts.find((s) => s.columnId === columnMenu)?.direction ?? null}
            perform={perform}
            onClose={() => {
              setColumnMenu(null);
              setMenuView("main");
            }}
            onDetail={(next) => {
              setDetail(next);
              setAllDetails((all) =>
                all.map((d) => (d.database.id === next.database.id ? next : d)),
              );
              refresh();
            }}
            onPrefs={updatePrefs}
            onFilter={() => filterColumn(columnMenu)}
            onSort={(direction) => sortColumn(columnMenu, direction)}
            onEdit={() => {
              setEditColumn(columnMenu);
              setModal("properties");
            }}
            onCleanup={() => {
              setToolColumn(columnMenu);
              setModal("cleanup");
            }}
            onAuthorities={() => {
              setToolColumn(columnMenu);
              setModal("authorities");
            }}
            onHeritage={() => {
              setToolColumn(columnMenu);
              setModal("heritage");
            }}
            onConvertToRelation={() => {
              setToolColumn(columnMenu);
              setModal("convertRelation");
            }}
            onLookup={() => {
              setToolColumn(columnMenu);
              setModal("lookup");
            }}
            onInserted={(id) =>
              // Wait for the new header to render, then name it from its menu.
              requestAnimationFrame(() => {
                const th = tableRef.current?.querySelector<HTMLElement>(
                  `th[data-column="${id}"]`,
                );
                if (th) {
                  th.scrollIntoView({ block: "nearest", inline: "nearest" });
                  openColumnMenu(id, th);
                }
              })
            }
          />
        )}
      {aiMenu &&
        detail &&
        area === "databases" &&
        detail.columns.some((c) => c.id === aiMenu) && (
          <AiColumnMenu
            detail={detail}
            column={detail.columns.find((c) => c.id === aiMenu)!}
            anchor={aiMenuAnchor as React.RefObject<HTMLElement>}
            language={status?.settings.language ?? "es"}
            perform={perform}
            onClose={() => setAiMenu(null)}
            onQueued={refresh}
          />
        )}
      {addPropertyOpen && detail && area === "databases" && (
        <AddPropertyMenu
          detail={detail}
          anchor={addPropertyAnchor as React.RefObject<HTMLElement>}
          perform={perform}
          language={status?.settings.language ?? "es"}
          onClose={() => setAddPropertyOpen(false)}
          onSetup={(type) => {
            setCreateType(type);
            setModal("properties");
          }}
          onCreated={async (id) => {
            const next = await window.imago.call("detail", {
              id: detail.database.id,
            });
            setDetail(next);
            setAllDetails((all) =>
              all.map((d) => (d.database.id === next.database.id ? next : d)),
            );
            refresh();
            // Wait for the new header to render, then name it from its menu.
            requestAnimationFrame(() => {
              const th = tableRef.current?.querySelector<HTMLElement>(
                `th[data-column="${id}"]`,
              );
              if (th) {
                th.scrollIntoView({ block: "nearest", inline: "nearest" });
                openColumnMenu(id, th);
              }
            });
          }}
        />
      )}
      {modal === "properties" && detail && (
        <Properties
          initialColumnId={editColumn}
          initialCreateType={createType}
          detail={detail}
          status={status!}
          perform={perform}
          onChanged={refresh}
          onClose={() => {
            setModal(null);
            setEditColumn(null);
            setCreateType(null);
          }}
        />
      )}
      {modal === "iiif" && (
        <IiifDialog
          onClose={() => setModal(null)}
          onImported={(result) => {
            setModal(null);
            finishStandardImport(result);
          }}
        />
      )}
      {modal === "cleanup" && detail && toolColumn && detail.columns.some((c) => c.id === toolColumn) && (
        <CleanupDialog
          column={detail.columns.find((c) => c.id === toolColumn)!}
          onClose={() => setModal(null)}
          onDone={(message) => {
            notify(message);
            setModal(null);
            void reloadDetail(detail.database.id);
          }}
        />
      )}
      {modal === "authorities" && detail && toolColumn && detail.columns.some((c) => c.id === toolColumn) && (
        <AuthorityDialog
          column={detail.columns.find((c) => c.id === toolColumn)!}
          onClose={() => setModal(null)}
          onDone={(message, changed) => {
            notify(message);
            if (changed) {
              setModal(null);
              void reloadDetail(detail.database.id);
            }
          }}
        />
      )}
      {modal === "convertRelation" && detail && toolColumn && detail.columns.some((c) => c.id === toolColumn) && (
        <ConvertRelationDialog
          column={detail.columns.find((c) => c.id === toolColumn)!}
          detail={detail}
          details={allDetails}
          perform={perform}
          onDone={() => void reloadDetail(detail.database.id)}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "lookup" && detail && toolColumn && detail.columns.some((c) => c.id === toolColumn) && (
        <LookupDialog
          relation={detail.columns.find((c) => c.id === toolColumn)!}
          details={allDetails}
          perform={perform}
          onDone={() => void reloadDetail(detail.database.id)}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "heritage" && detail && toolColumn && detail.columns.some((c) => c.id === toolColumn) && (
        <HeritageDialog
          column={detail.columns.find((c) => c.id === toolColumn)!}
          onClose={() => setModal(null)}
          onChanged={() => void reloadDetail(detail.database.id)}
        />
      )}
      {modal === "methodology" && detail && (
        <MethodologyDialog
          detail={detail}
          details={allDetails.length ? allDetails : [detail]}
          onClose={() => setModal(null)}
          onDone={(message) => {
            notify(message);
            setModal(null);
          }}
        />
      )}
      {modal === "plates" && detail && status && (
        <PlatesDialog
          detail={detail}
          rowIds={[...selected]}
          template={status.settings.citationTemplates?.[detail.database.id]}
          onTemplate={async (template) => {
            await api.call("updateSettings", {
              citationTemplates: { ...(status.settings.citationTemplates ?? {}), [detail.database.id]: template },
            });
            refresh();
          }}
          onClose={() => setModal(null)}
          onDone={(message) => {
            notify(message);
            setModal(null);
          }}
        />
      )}
      {modal === "suggest" && detail && (
        <SuggestDialog
          key={`suggest:${detail.database.id}`}
          detail={detail}
          onClose={() => setModal(null)}
          onApplied={(count) => {
            setModal(null);
            notify(t("{n} valores guardados. Puedes deshacerlo con «Deshacer».").replace("{n}", String(count)));
            refresh();
          }}
        />
      )}
      {modal === "decisions" && detail && (
        <DecisionsDialog
          key={`decisions:${detail.database.id}`}
          detail={detail}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "automations" && detail && (
        <Automations
          key={`automations:${detail.database.id}`}
          detail={detail}
          perform={perform}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "agreement" && detail && (
        <AgreementWorkbench
          key={`agreement:${detail.database.id}`}
          detail={detail}
          filters={effectiveCriteria.filters}
          groups={effectiveCriteria.filterGroups}
          logic={effectiveCriteria.filterLogic}
          perform={perform}
          onClose={() => setModal(null)}
          onOpen={async (id) => {
            await open(await api.call("getRow", { id }));
          }}
        />
      )}
      {csv && (
        <CsvImport
          plan={csv}
          perform={perform}
          onClose={() => setCsv(null)}
          onDone={(id) => {
            setCsv(null);
            refresh();
            navigate(id);
          }}
        />
      )}
      {imagePlan && detail && (
        <ImageImport
          initialPlan={imagePlan}
          detail={detail}
          perform={perform}
          onClose={() => setImagePlan(null)}
          onDone={() => {
            setImagePlan(null);
            refresh();
            setModal("jobs");
          }}
        />
      )}
      {modal === "jobs" && (
        <Modal icon={Clock3} title={t("Tareas")} wide onClose={() => setModal(null)}>
          <div className="modal-body" data-tour="jobs-list">
            <Jobs
              jobs={status?.jobs ?? []}
              perform={perform}
              onChanged={refresh}
            />
          </div>
        </Modal>
      )}
      {modal === "analyze" && (
        <Modal icon={Sparkles} title={t("Generar propuestas")} onClose={() => setModal(null)}>
          <div className="modal-body stack" data-tour="analyze-form">
            <p>
              {selected.size} {t("registros")} ·{" "}
              {t("Solo se proponen cambios en propiedades vacías.")}
            </p>
            {visibleDetails
              .flatMap((d) => d.columns)
              .filter((c) =>
                [
                  "text",
                  "rich_text",
                  "select",
                  "status",
                  "multi_select",
                  "ai",
                ].includes(c.type),
              )
              .map((c) => (
                <label className="check-label" key={c.id}>
                  <input
                    type="checkbox"
                    checked={analysisColumns.includes(c.id)}
                    onChange={() =>
                      setAnalysisColumns(
                        analysisColumns.includes(c.id)
                          ? analysisColumns.filter((id) => id !== c.id)
                          : [...analysisColumns, c.id],
                      )
                    }
                  />
                  {c.name}
                </label>
              ))}
            <label>
              {t("Idioma")}
              <input
                value={analysisLanguage}
                onChange={(e) => setAnalysisLanguage(e.target.value)}
              />
            </label>
            <fieldset className="analysis-task" data-tour="analyze-task">
              <legend>{t("Para las propiedades de texto")}</legend>
              <label className="check-label">
                <input
                  type="radio"
                  name="analysis-task"
                  checked={analysisTask === "describe"}
                  onChange={() => setAnalysisTask("describe")}
                />
                {t("Describir lo que se ve en la imagen")}
              </label>
              <label className="check-label">
                <input
                  type="radio"
                  name="analysis-task"
                  checked={analysisTask === "transcribe"}
                  onChange={() => setAnalysisTask("transcribe")}
                />
                {t("Transcribir el texto visible: reversos, sellos, inscripciones, firmas y pies de foto")}
              </label>
              <small className="hint">
                {t("La transcripción lee todas las imágenes del registro (por ejemplo, el anverso y el reverso), conserva la ortografía original y marca lo que no se puede leer como [ilegible].")}
              </small>
            </fieldset>
            {analysisTask === "describe" && (
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={detailed}
                  onChange={(e) => setDetailed(e.target.checked)}
                />
                {t("Descripción detallada")}
              </label>
            )}
          </div>
          <footer>
            <Button
              primary
              data-tour="analyze-run"
              disabled={!analysisColumns.length}
              onClick={() =>
                void perform(async () => {
                  await api.call("analyze", {
                    rowIds: [...selected],
                    columnIds: analysisColumns,
                    language: analysisLanguage,
                    detailed,
                    task: analysisTask,
                  });
                  refresh();
                  setModal("jobs");
                })
              }
            >
              {t("Generar propuestas")}
            </Button>
          </footer>
        </Modal>
      )}
      {modal === "proposals" && (
        <Modal icon={Sparkles}
          wide
          title={t("Revisar propuestas")}
          onClose={() => setModal(null)}
        >
          <div className="modal-body">
            <div className="row" data-tour="proposals-actions">
              <Button
                primary
                disabled={!proposals.length}
                onClick={() =>
                  void perform(async () => {
                    const r = await api.call("reviewProposals", {
                      ids: proposals.map((p) => p.id),
                      action: "accept",
                    });
                    notify(
                      `${r.applied} aceptadas · ${r.conflicts} conflictos.`,
                    );
                    setProposals(await api.call("proposals"));
                    refresh();
                  })
                }
              >
                {t("Aceptar todas")}
              </Button>
              <Button
                disabled={!proposals.length}
                onClick={() =>
                  void perform(async () => {
                    await api.call("reviewProposals", {
                      ids: proposals.map((p) => p.id),
                      action: "reject",
                    });
                    setProposals(await api.call("proposals"));
                    refresh();
                  })
                }
              >
                {t("Rechazar todas")}
              </Button>
              <HistoryButtons
                scope="proposals"
                tick={tick}
                perform={perform}
                onDone={(message) => {
                  notify(message);
                  void api.call("proposals").then(setProposals);
                  refresh();
                }}
              />
            </div>
            {!proposals.length && (
              <p className="muted">{t("No hay propuestas pendientes.")}</p>
            )}
            {proposals.map((p) => (
              <article className="proposal" key={p.id}>
                <span className="eyebrow">
                  {p.title} · {p.columnName}
                </span>
                <p>{proposalValue(p)}</p>
                <small className="muted">
                  {p.model} · {p.revision.slice(0, 10)} ·{" "}
                  {new Date(p.createdAt).toLocaleString()}
                </small>
                <details>
                  <summary>{t("Instrucciones")}</summary>
                  <p className="hint">{p.prompt}</p>
                </details>
                <div className="row">
                  <Button
                    primary
                    onClick={() =>
                      void perform(async () => {
                        const r = await api.call("reviewProposals", {
                          ids: [p.id],
                          action: "accept",
                        });
                        if (r.conflicts)
                          notify(
                            "El valor ha cambiado o contiene una anotación humana. No se sobrescribió.",
                            true,
                          );
                        setProposals(await api.call("proposals"));
                        refresh();
                      })
                    }
                  >
                    {t("Aceptar")}
                  </Button>
                  <Button
                    onClick={() =>
                      void perform(async () => {
                        await api.call("reviewProposals", {
                          ids: [p.id],
                          action: "reject",
                        });
                        setProposals(await api.call("proposals"));
                      })
                    }
                  >
                    {t("Rechazar")}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </Modal>
      )}
      {openRow && recordDetail && (
        <RecordPanel
          key={viewerOnly ? "viewer" : linkedRecord ? `linked-record:${linkedRecord.list.originId}` : "record"}
          row={openRow}
          detail={
            // The open database's detail follows column moves live.
            detail?.database.id === recordDetail.database.id
              ? detail
              : recordDetail
          }
          hidden={
            detail?.database.id === recordDetail.database.id
              ? prefs.hidden
              : readColumnPrefs(recordDetail.database.id).hidden
          }
          onClose={() => {
            if (viewerOnly && backToLinkedOrigin) {
              backToLinkedOrigin();
              return;
            }
            ++recordOpenRequest.current;
            setOpenRow(null);
            setRecordStrip(null);
            setRecordBrowse(null);
            setLinkedRecord(null);
            setViewerOnly(false);
          }}
          onBackToOrigin={backToLinkedOrigin}
          viewerOnly={viewerOnly}
          onChanged={refresh}
          onOptionsChanged={() => void perform(() => reloadDetail(recordDetail.database.id))}
          onAttachImage={(columnId) => attachImage(openRow, columnId)}
          onSimilar={similar}
          strip={linkedRecord?.list ?? recordStrip}
          onOpenStripRecord={linkedRecord
            ? (rowId) => void perform(() => openLinkedRow(rowId, linkedRecord.list))
            : undefined}
          browse={viewerBrowse}
          onBrowse={({ row, index }) => {
            if (recordBrowse) void open(row, { ...recordBrowse, index })
              .catch((error) => notify(error instanceof Error ? error.message : String(error), true));
          }}
          fullscreen={recordFullscreen}
          onFullscreen={fillRecordPanel}
          citation={
            status?.settings.citationTemplates?.[recordDetail.database.id] ??
            citationTemplate(recordDetail.columns, "chicago", [openRow])
          }
          onOpenRecord={(rowId) =>
            void perform(async () => open(await api.call("getRow", { id: rowId })))
          }
          onOpenLinkedRecord={(rowId, list, viewer) =>
            void perform(() => openLinkedRow(rowId, list, {
              viewer,
              linked: {
                list,
                back: () => {
                  setOpenRow(openRow);
                  setRecordDetail(recordDetail);
                  setRecordBrowse(recordBrowse);
                  setRecordStrip(recordStrip);
                  setLinkedRecord(linkedRecord);
                  setViewerOnly(false);
                },
              },
            }))
          }
          onCompare={(assets) => {
            setOpenRow(null);
            setCompareSeed(assets);
            setArea("compare");
          }}
          onRestore={(assetId) => {
            setOpenRow(null);
            setRestoreSeed({ assetId });
            setArea("restorations");
          }}
          onUpscale={(assetId) => {
            setOpenRow(null);
            setUpscaleSeed({ assetId });
            setArea("upscale");
          }}
          onWorkshop={(assetId, versionId) => {
            setOpenRow(null);
            setWorkshopSeed({ assetId, versionId });
            setArea("workshop");
          }}
          onThenNow={(assetId) => {
            setOpenRow(null);
            setThenNowSeed({ assetId });
            setArea("thennow");
          }}
          perform={perform}
        />
      )}
    </div>
  );
}
