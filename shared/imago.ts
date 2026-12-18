import type {
  DatabaseColumn,
  DatabaseColumnConfig,
  DatabaseColumnType,
  DatabaseDetail,
  DatabaseRow,
  DatabaseSummary,
} from "./databases";
import type { CsvImportPlanData } from "./databaseCsv";
import type { ApiProfile, ApiProvider, ModelChoice } from "./aiConfig";
import type { GazetteerPlace } from "./places";
import type { DatabaseLocationValue } from "./databaseProperties";
import type { ModelPreparation } from "./modelPreparation";
import type { Language } from "./language";
import type {
  AgreementInput,
  AgreementResult,
  AgreementExperiment,
} from "./agreement";

export type MapRecord = {
  id: string;
  title: string;
  location: DatabaseLocationValue | null;
  image: { id: string; revision?: string } | null;
  imageCount: number;
  /** Placed by a heritage element (its own coordinates or its whole's). */
  placement?: { optionId: string; inherited: boolean } | null;
};
export type RecordStripItem = Pick<MapRecord, "id" | "title" | "image">;
export type MapRecordsInput = {
  databaseId: string;
  /** A location property, or a heritage property (records at their elements). */
  columnId: string;
  /** With a heritage property: the location used for records with no placed element. */
  fallbackColumnId?: string | null;
  filters?: PropertyFilter[];
  filterLogic?: "and" | "or";
  filterGroups?: PropertyFilterGroup[];
  sorts?: ViewSort[];
};

/** One element on the heritage map: where it is and how many records show it. */
export type HeritageMapElement = {
  optionId: string;
  label: string;
  latitude: number;
  longitude: number;
  inherited: boolean;
  /** Placed at the centre of its town only. */
  approximate?: boolean;
  group: string | null;
  type: string | null;
  parentId: string | null;
  /** Records of the view that show it (with its parts when asked). */
  count: number;
  rowIds: string[];
};
export type ImageAsset = {
  id: string;
  revision?: string;
  rowId: string;
  columnId: string;
  fileName: string;
  contentHash: string;
  bytes: number;
  width: number;
  height: number;
  position: number;
  missing: boolean;
  metadata: Record<string, unknown>;
  description: string | null;
  /** Validated tag regions visible in the current view and active dictionary. */
  validatedTagRegions?: number;
};
/** A region of an image, in fractions of its width and height (0–1). */
export type ImageAnnotation = {
  id: string;
  assetId: string;
  rowId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  note: string;
  tags: string[];
  color: string | null;
  createdAt: string;
  updatedAt: string;
  /** A region, or a point (w = h = 0). */
  kind?: "rect" | "point";
  /** The heritage element (option) this mark shows. */
  optionId?: string | null;
};
/** What an import from Tropy or IIIF created. */
export type StandardImport = { databaseId: string; records: number; photos: number; failed: number; annotations: number };
export type RecordRow = DatabaseRow & {
  images: ImageAsset[];
  /** Regions marked on the record's images, with their notes. */
  annotations?: ImageAnnotation[];
  databaseName: string;
  title: string;
  snippet?: string;
  score?: number;
};
export type EquivalenceGroup = {
  id: string;
  name: string;
  columnIds: string[];
};
export type PropertyFilter = {
  id?: string;
  disabled?: boolean;
  databaseId?: string;
  columnId: string;
  columnIds?: string[];
  groupId?: string;
  op: PropertyFilterOp;
  value: string | string[];
};
export type PropertyFilterOp =
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "equals"
  | "not_equals"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "any"
  | "all"
  | "none"
  | "empty"
  | "not_empty"
  | "checked"
  | "unchecked"
  | "relative_date"
  | "has_coordinates"
  | "no_coordinates"
  /** Heritage properties: elements of these types («grupo/tipo») or groups,
   * parts of these elements, marked on the photo, not linked to Wikidata. */
  | "heritage_type"
  | "heritage_group"
  | "part_of"
  | "heritage_marked"
  | "heritage_unlinked"
  /** «Etiquetas visuales»: records whose images were not all reviewed, or reviewed with nothing to tag. */
  | "visual_unreviewed"
  | "visual_reviewed_empty";
export type PropertyFilterGroup = {
  id: string;
  logic: "and" | "or";
  filters: PropertyFilter[];
  groups?: PropertyFilterGroup[];
};
export type ViewSort = {
  columnId: string;
  direction: "asc" | "desc";
  /** Where records without a value go. Defaults to the end in both directions. */
  empty?: "first" | "last";
  /** How option properties sort: by the option's name (natural order, so
   * A2 before A10), by the order of the options, or, for multiple
   * selection, by how many are set. Unset: see optionSortBy. */
  by?: "label" | "position" | "count";
};
export type SearchInput = {
  databaseIds?: string[];
  query?: string;
  mode?: "literal" | "semantic" | "hybrid";
  /** "any" (any significant word, ranked) is used by the lexical lane of hybrid search. */
  match?: "words" | "phrase" | "partial" | "any";
  filters?: PropertyFilter[];
  filterLogic?: "and" | "or";
  filterGroups?: PropertyFilterGroup[];
  sorts?: ViewSort[];
  limit?: number;
  offset?: number;
  sortColumn?: string;
  descending?: boolean;
  imageToken?: string;
  similarAssetId?: string;
  semanticWeight?: number;
  /** What a text query is compared with: images, the records' own text, or both (default). */
  semanticSources?: "both" | "images" | "text";
  /** Keep only the N closest records by meaning (a database's search box). */
  semanticLimit?: number;
};
export type Page = {
  rows: RecordRow[];
  total: number;
  indexed?: number;
  /** Records whose text has a vector for the current model. */
  textIndexed?: number;
};
export type ImageMatch = {
  pathToken: string;
  fileName: string;
  rowId: string | null;
  candidates: string[];
  status: "safe" | "ambiguous" | "unmatched";
  strategy?: string;
};
export type ImagePlan = {
  token: string;
  files: number;
  columnId?: string;
  matches: ImageMatch[];
};
export type Job = {
  id: string;
  label: string;
  kind: string;
  state: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  done: number;
  total: number;
  failed: number;
  skipped: number;
  message: string | null;
  createdAt: string;
  updatedAt: string;
  /** An indexing pass: how many records (their text) and images it holds. */
  indexRows?: number | null;
  indexAssets?: number | null;
  /** Passages of documents an indexing pass embeds. */
  indexChunks?: number | null;
};
export type Proposal = {
  id: string;
  rowId: string;
  columnId: string;
  before: string | null;
  value: string | null;
  model: string;
  revision: string;
  prompt: string;
  createdAt: string;
  state: string;
  title: string;
  columnName: string;
};
/** Which change batches an Undo or Redo button may touch. */
export type HistoryScope = "all" | "proposals";
/** How a change batch was made; null is a single edit. */
export type HistoryKind = "proposals" | "cleanup" | "locate" | "link" | "ai" | "clear" | null;
/** What the next Undo or Redo in a scope would change, shown before it runs. */
export type HistoryStep = {
  id: string;
  kind: HistoryKind;
  changes: number;
  columns: string[];
  createdAt: string;
};
export type Provenance = {
  id: string;
  columnId: string;
  columnName: string;
  value: string | null;
  model: string;
  revision: string;
  prompt: string;
  state: "pending" | "accepted" | "rejected";
  createdAt: string;
};
export type ModelInfo = {
  available?: boolean;
  unavailableReason?: string;
  experimental?: boolean;
  id: string;
  label: string;
  task: "embedding" | "vision" | "runtime" | "upscale" | "upscale-runtime";
  repository: string;
  revision: string;
  license: string;
  estimatedGB: number;
  installed: boolean;
  verified: boolean;
  status: string;
  files: number;
  bytes: number;
};
export type Settings = {
  embeddingModel: string;
  /** Provider and model when embeddingModel is "api-embedding". */
  embeddingApi?: import("./embeddingApi").EmbeddingApiChoice;
  /** Index new and edited content on its own; local on and API off when absent. */
  autoIndex?: { local?: boolean; api?: boolean };
  /** EmbeddingGemma 2 visual token budget (Gemma 4 sizes); 280 when absent. */
  visionBudget?: 70 | 140 | 280;
  /** The researcher chose the image quality when images were first indexed. */
  indexQualityChosen?: boolean;
  /** Introduction and guided tour already seen (their version). */
  welcomeVersion?: number;
  /** The last version whose news were shown after an update. */
  whatsNewVersion?: string;
  tourVersion?: number;
  mode: "light" | "dark" | "system";
  theme: string;
  accent: string;
  language: Language;
  profile: "light" | "balanced" | "advanced";
  dimensions: 256 | 512 | 768;
  python: string;
  device: "cpu" | "mps" | "cuda";
  visionModel: string;
  descriptionModel: ModelChoice;
  classificationModel: ModelChoice;
  remoteEnabled: boolean;
  apiProfiles: Partial<Record<ApiProvider, ApiProfile>>;
  apiDelayMs: number;
  parallelJobs: number;
  /** Cells sent at once to an API model (local models run one at a time); 1…API_PARALLEL_MAX. */
  apiParallel?: number;
  fieldEquivalences: EquivalenceGroup[];
  /** Image models of the restoration workshop ("provider|model") and the favourites. */
  imageModels?: string[];
  favoriteImageModels?: string[];
  /** AI property tasks the user saved. */
  aiUserPresets?: import("./databaseAi").AiUserPreset[];
  /** Citation template of each database (property names in braces). */
  citationTemplates?: Record<string, string>;
  /** Mark added to restored images when they are downloaded. */
  watermark?: import("./restoration").Watermark;
  /** Local AI upscaling: the memory profile, the last choices and this computer's timings. */
  upscale?: UpscaleSettings;
};
export type UpscaleSettings = {
  profile?: import("./upscale").UpscaleProfileChoice;
  scale?: import("./upscale").UpscaleScale;
  creativity?: number;
  fit?: boolean;
  maxOutputSide?: number;
  /** Seconds per tile measured here, by profile (a running average). */
  measured?: Partial<Record<import("./upscale").UpscaleProfile, number>>;
  /** Where to upscale: this computer or an online service. */
  engine?: "local" | "api";
  /** The online model chosen («service|id»), the starred ones and the most a run may cost per image (USD). */
  apiModel?: string;
  favorites?: string[];
  maxPrice?: number | null;
};
export type Status = {
  root: string;
  databases: number;
  rows: number;
  images: number;
  indexed: number;
  /** Records whose own text has a vector for the active model. */
  textIndexed: number;
  /** Whether the active embedding backend can answer semantic queries now. */
  semanticReady: boolean;
  autoIndex: import("../electron/autoIndex").AutoIndexState;
  platform: string;
  memoryGB: number;
  parallelCapacity: number;
  cpus: number;
  settings: Settings;
  models: ModelInfo[];
  jobs: Job[];
  /** Launched by a test driver: first-run screens stay out of the way. */
  automated?: boolean;
};
export type SavedSearch = { id: string; name: string; input: SearchInput };
export type Commands = {
  updateStatus:{input:void;result:import("./updates").UpdateStatus};
  updateConfigure:{input:import("./updates").UpdatePreferences;result:void};
  updateCheck:{input:void;result:import("./updates").UpdateStatus};
  updateDownload:{input:void;result:void};
  updateInstall:{input:{password?:string}|void;result:void};
  reloadInterface: {input:void;result:void};
  backupStatus:{input:void;result:import("./backups").BackupStatus};
  backupChooseFolder:{input:void;result:string|null};
  backupConfigure:{input:import("./backups").BackupPreferences;result:void};
  backupSetPassword:{input:{password:string};result:void};
  backupRun:{input:{password?:string}|void;result:import("./backups").BackupEntry|null};
  backupPickRestore:{input:void;result:{token:string;encrypted:boolean;passwordStored:boolean}|null};
  backupInspect:{input:{token:string;password?:string};result:{databases:number;rows:number;files:number;createdAt:string;legacy:boolean}};
  backupRestore:{input:{token:string;password?:string;replace:boolean;restoreCredentials:boolean};result:{databases:number;credentialsRestored:number;credentialsPreserved:number;warnings:string[]}|null};
  backupVerify:{input:{id:string;password?:string};result:{databases:number;rows:number;files:number;legacy:boolean}};
  backupArchive:{input:{id:string;archived:boolean};result:void};
  backupReveal:{input:{id?:string};result:void};
  automationList: {
    input: { databaseId: string };
    result: import("./automations").AutomationRule[];
  };
  automationHistory: {
    input: { databaseId: string };
    result: import("./automations").AutomationRun[];
  };
  automationSave: {
    input: import("./automations").AutomationRule;
    result: import("./automations").AutomationRule;
  };
  automationDelete: { input: { id: string }; result: void };
  automationRun: { input: { id: string }; result: number };
  pageDocument: {
    input: { rowId: string; columnId: string };
    result: import("./pageBlocks").PageDocument;
  };
  embeddingApiProbe: {
    input: import("./embeddingApi").EmbeddingApiChoice;
    result: { dimensions: number; multimodal: boolean; ms: number };
  };
  inferenceDiagnostics: {
    input: void;
    result: {
      backend: string;
      dimensions: number;
      contract: string;
      processId: number | null;
      serviceRss: number;
    };
  };
  modelPreparation: { input: void; result: ModelPreparation };
  prepareModels: { input: { consent: true }; result: string | null };
  openExternalLink: { input: { url: string }; result: void };
  openZotero: { input: { library: string; key: string; page?: number }; result: void };
  latestCitation: { input: void; result: { doi: string; version: string; year: string } | null };
  /** Notices published between releases (see docs/announcements.md). */
  announcementsList: { input: void; result: import("./announcements").AnnouncementsState };
  announcementsMarkRead: { input: { id: string }; result: import("./announcements").AnnouncementsState };
  announcementsClear: { input: void; result: import("./announcements").AnnouncementsState };
  announcementsConfigure: { input: { enabled: boolean }; result: import("./announcements").AnnouncementsState };
  announcementsRefresh: {
    input: void;
    result: import("./announcements").AnnouncementsState & { refresh: import("./announcements").AnnouncementRefreshResult };
  };
  agreementRun: { input: AgreementInput; result: AgreementResult };
  agreementList: {
    input: { databaseId: string };
    result: AgreementExperiment[];
  };
  /** The methodological decisions written down for a database, in Markdown. */
  decisionsGet: {
    input: { databaseId: string };
    result: { markdown: string; updatedAt: string | null };
  };
  decisionsSave: {
    input: { databaseId: string; markdown: string };
    result: { updatedAt: string | null };
  };
  agreementSave: {
    input: { token: string; name: string };
    result: AgreementExperiment;
  };
  agreementLoad: { input: { id: string }; result: AgreementResult };
  agreementDelete: { input: { id: string }; result: void };
  agreementExport: {
    input: { token: string; format: "json" | "csv" };
    result: boolean;
  };
  propertyChoices: {
    input: {
      columnIds: string[];
      query?: string;
      offset?: number;
      selected?: string[];
    };
    result: {
      choices: { value: string; label: string; count: number }[];
      selections: { value: string; label: string; count: number }[];
      more: boolean;
    };
  };
  mapRecords: {
    input: MapRecordsInput;
    result: { records: MapRecord[]; total: number };
  };
  heritageMap: {
    input: Omit<MapRecordsInput, "fallbackColumnId"> & { includeParts: boolean };
    result: { elements: HeritageMapElement[]; unplaced: number; records: number };
  };
  searchPlaces: { input: { query: string }; result: GazetteerPlace[] };
  openMapAttribution: { input: void; result: void };
  status: { input: void; result: Status };
  listDatabases: { input: void; result: DatabaseSummary[] };
  createDatabase: { input: { name: string; kind?: import("./databases").DatabaseKind }; result: DatabaseDetail };
  convertToRelation: {
    input: {
      id: string;
      targetDatabaseId: string;
      matchColumnId?: string | null;
      keepCopy?: boolean;
      createMissing?: boolean;
      inverseName?: string | null;
      apply: boolean;
    };
    result: {
      total: number;
      linked: number;
      ambiguous: number;
      unmatchedRows: number;
      unmatched: { value: string; rows: number }[];
      matchColumnId: string;
      applied?: boolean;
    };
  };
  pairRelation: { input: { columnId: string; name: string }; result: import("./databases").DatabaseColumn };
  unpairRelation: { input: { columnId: string }; result: void };
  linkedRecords: {
    input: { rowId: string; includePhotos?: boolean };
    result: {
      columnId: string;
      name: string;
      databaseName: string;
      direction: "out" | "in";
      total: number;
      rows: RecordRow[];
      /** All linked rows with photographs, in the group's order, when requested. */
      photoIds?: string[];
      /** All linked records, with their primary thumbnails, when requested. */
      stripItems?: RecordStripItem[];
      /** Whether the links record page, figure and caption. */
      place: boolean;
      /** What each link records, by the other record's id. */
      details: Record<string, import("./databases").LinkDetails>;
    }[];
  };
  /** What the link between a record and one it links to records; null clears it. One step of the history. */
  setLinkDetails: {
    input: { rowId: string; columnId: string; targetId: string; details: import("./databases").LinkDetails | null };
    result: import("./databases").LinkDetails | null;
  };
  /** Whether a relation's links record page, figure and caption (both sides of a two-way relation). */
  setRelationPlace: { input: { columnId: string; place: boolean }; result: void };
  setDatabaseKind: { input: { id: string; kind: import("./databases").DatabaseKind | null }; result: void };
  /** A drawn icon and its colour («Name» or «Name:colour»), or null for the kind's icon. */
  setDatabaseIcon: { input: { id: string; icon: string | null }; result: void };
  renameDatabase: { input: { id: string; name: string }; result: void };
  /** The databases in the order the researcher dragged them in the sidebar. */
  reorderDatabases: { input: { ids: string[] }; result: void };
  deleteDatabase: { input: { id: string }; result: void };
  detail: { input: { id: string }; result: DatabaseDetail };
  addColumn: {
    input: {
      databaseId: string;
      name: string;
      type: DatabaseColumnType;
      config?: DatabaseColumnConfig;
    };
    result: DatabaseColumn;
  };
  updateColumn: {
    input: { id: string; name?: string; config?: DatabaseColumnConfig };
    result: void;
  };
  deleteColumn: { input: { id: string }; result: void };
  convertColumn: {
    input: { id: string; type: DatabaseColumnType; apply: boolean };
    /** heritage: element records and photo marks a heritage property would lose. */
    result: { total: number; lost: number; heritage?: { elements: number; marks: number } | null };
  };
  duplicateColumn: {
    input: { id: string; copy?: string };
    result: DatabaseColumn;
  };
  statisticsList: {
    input: { databaseId: string };
    result: import("./statistics").SavedStatistic[];
  };
  statisticSave: {
    input: { id?: string; databaseId: string; name: string; spec: import("./statistics").StatSpec };
    result: import("./statistics").SavedStatistic;
  };
  statisticDelete: { input: { id: string }; result: void };
  savedViewsList: { input: { databaseId: string }; result: import("./savedViews").SavedView[] };
  savedViewSave: {
    input: { id?: string; databaseId: string; name: string; view: import("./savedViews").DatabaseViewId; criteria: import("./savedViews").SavedViewCriteria; copy?: string };
    result: import("./savedViews").SavedView;
  };
  savedViewDelete: { input: { id: string }; result: void };
  statisticCompute: {
    input: { search: SearchInput; spec: import("./statistics").StatSpec };
    result: import("./statistics").StatResult;
  };
  /** The property that most likely tells which work, source or container each record belongs to. */
  statisticGroupSuggestion: { input: { databaseId: string }; result: { columnId: string } | null };
  timelineCandidates: {
    input: { databaseId: string };
    result: { columnId: string; name: string; type: string; dated: number; share: number; score: number }[];
  };
  detailSearch: {
    input: { assetId: string; region: { x: number; y: number; w: number; h: number }; databaseIds?: string[]; inside?: boolean };
    result: import("./detailSearch").DetailMatch[];
  };
  neighbourSuggestions: {
    input: { databaseId: string; columnId: string; limit?: number };
    result: { items: import("./suggest").NeighbourSuggestion[]; withVectors: number; known: number; missing: number };
  };
  neighbourSuggestionsApply: { input: { items: { rowId: string; columnId: string; value: string }[] }; result: number };
  restorationsList: { input: { assetId?: string }; result: import("./restoration").Restoration[] };
  /** Local AI upscaling: hardware, recommended profile and what is installed. */
  upscaleStatus: { input: { refresh?: boolean } | undefined; result: import("./upscale").UpscaleStatus };
  /** Queues the download of the model and the preparation of its environment. */
  upscaleInstall: { input: void; result: string };
  upscaleUninstall: { input: void; result: void };
  webSearchStatus: { input: void; result: import("./websearch").WebSearchStatus };
  webSearchInstall: { input: void; result: string };
  webSearchUninstall: { input: void; result: void };
  /** Asks PyTorch what it sees (exact GPU memory) once the environment is installed. */
  upscaleProbe: { input: void; result: import("./upscale").UpscaleStatus };
  upscaleEnqueue: {
    input: { items: import("./upscale").UpscaleItem[]; scale: import("./upscale").UpscaleScale; creativity: number; fit: boolean; maxOutputSide: number; engine?: import("./upscale").UpscaleEngine };
    result: string;
  };
  upscalesList: { input: { assetId?: string }; result: import("./restoration").Restoration[] };
  /** Image workshop: a preview of operations on the original or a version. */
  workshopPreview: {
    input: { session: string; assetId: string; versionId: string | null; ops: import("./workshop").WorkshopOp[]; maxSide?: number };
    result: { name: string; width: number; height: number; histogram: number[]; low: number; high: number; mean: number; ms: number };
  };
  workshopAnalyze: { input: { assetId: string; versionId: string | null }; result: import("./workshop").WorkshopAnalysis };
  workshopSave: { input: { assetId: string; versionId: string | null; ops: import("./workshop").WorkshopOp[] }; result: import("./workshop").ImageVersion };
  workshopVersions: { input: { assetId: string }; result: import("./workshop").ImageVersion[] };
  workshopIntegrity: { input: { assetId: string }; result: { ok: boolean; sha256: string | null } };
  /** The upscale run still in the queue, if any, so the section can show it again. */
  upscaleActive: {
    input: void;
    result: { id: string; items: import("./upscale").UpscaleItem[]; scale: import("./upscale").UpscaleScale; creativity: number } | null;
  };
  restorationDelete: { input: { id: string }; result: void };
  /** Handled in the main process, which holds the keys. */
  restorationRun: {
    input: {
      assetId: string;
      region: { x: number; y: number; w: number; h: number } | null;
      /** An AI provider, or a specialised service (fal.ai, Replicate). */
      provider: ApiProvider | "fal" | "replicate";
      model: string;
      task: import("./restoration").RestorationTask;
      prompt: string;
      /** What is known about the photograph (the researcher's note and record fields), sent after the instructions. */
      context?: string;
      /** Start from an earlier version of the same image instead of the original. */
      baseId?: string | null;
      /** Colourising: keep the light and detail of the source, take only the colour. */
      keepDetail?: boolean;
    };
    result: import("./restoration").Restoration;
  };
  restorationCancel: { input: void; result: void };
  /** The fields of the record an image belongs to, to tell the model. */
  restorationContext: { input: { assetId: string }; result: { label: string; value: string }[] };
  /** How closely a version keeps the original's light and shapes. */
  restorationCheck: { input: { id: string }; result: import("./restoration").RestorationCheck };
  /** Handled in the main process: W3C Web Annotations of a database, saved as JSON-LD. */
  annotationsExport: { input: { databaseId: string }; result: { file: string; total: number } | null };
  /** Handled in the main process: a Tropy JSON-LD export, chosen in a dialog. */
  tropyImport: { input: void; result: StandardImport | null };
  iiifImport: { input: { url: string; perCanvas: boolean }; result: StandardImport };
  /** Handled in the main process: numbered figures with captions, as PDF. */
  /** Saves a CSV the interface composed (a circulation, a table) where the researcher chooses. */
  saveCsv: { input: { fileName: string; text: string }; result: string | null };
  /** Handled in the main process: a conversation as Markdown or JSON, saved where the researcher chooses. */
  saveText: { input: { fileName: string; format: "md" | "json"; text: string }; result: string | null };
  /** Handled in the main process: a statistic's chart, saved where the researcher chooses. */
  chartExport: { input: import("./chartExport").ChartExportInput; result: string | null };
  /** Handled in the main process: a chart in the clipboard, at its size on paper. */
  chartCopy: { input: { png: Uint8Array; dpi: number }; result: void };
  /** The facts of a methodology report for some databases, with the app's environment. */
  methodologyData: { input: { databaseIds: string[] }; result: import("./methodology").MethodologyData };
  /** Prints a methodology report (and saves its technical annex) where the researcher chooses. */
  methodologyPdf: { input: { html: string; fileName: string; annex: string | null }; result: { file: string; annex: string | null } | null };
  platesExport: {
    input: { rowIds: string[]; template: string; title: string; label: string; listTitle: string; start: number };
    result: { file: string; figures: number } | null;
  };
  /** Handled in the main process: candidates for a value in Wikidata or Iconclass. */
  authoritySearch: {
    input: { source: import("./authority").AuthoritySource; query: string; kind?: import("./authority").AuthorityKind | null };
    result: import("./authority").AuthorityLink[];
  };
  authorityLinks: { input: { columnId: string }; result: Record<string, import("./authority").AuthorityLink> };
  authoritySet: { input: { columnId: string; items: { optionId: string; link: import("./authority").AuthorityLink | null }[] }; result: number };
  authorityLocate: { input: { columnId: string; name: string }; result: { columnId: string; located: number } };
  heritageElements: { input: { columnId: string }; result: Record<string, import("./heritage").HeritageElement> };
  heritageSave: { input: { columnId: string; items: import("./heritage").HeritageElement[] }; result: number };
  /** Handled in the main process: Wikidata candidates for up to 20 elements. */
  heritageCandidates: {
    input: { items: { optionId: string; label: string }[] };
    result: { optionId: string; candidates: import("./heritage").HeritageCandidate[]; error?: string }[];
  };
  heritageApplyLinks: {
    input: {
      columnId: string;
      items: { optionId: string; link: import("./authority").AuthorityLink; group?: string | null; type?: string | null; parentId?: string | null }[];
    };
    result: { id: string; applied: number; createdAt: string; revertedAt: string | null };
  };
  heritageAddElement: { input: { columnId: string; label: string; link: import("./authority").AuthorityLink | null }; result: string };
  heritageSelectDictionary: { input: { databaseId: string; sourceId: string | null }; result: import("./databases").DatabaseColumn };
  /** A vision model's suggestions for the whole image and/or zones of it. */
  heritageSuggest: {
    input: {
      assetId: string;
      columnId: string;
      whole: boolean;
      zones: { x: number; y: number; w: number; h: number }[];
      choice: import("./aiConfig").ModelChoice;
      allowNew?: boolean;
    };
    result: {
      targets: { zone: { x: number; y: number; w: number; h: number } | null; suggestions: import("./heritage").HeritageRegionSuggestion[] }[];
      known: number;
      imageVersion: string;
    };
  };
  heritageApplySuggestions: {
    input: {
      assetId: string; columnId: string; imageVersion: string; allowNew: boolean;
      items: { optionId: string | null; name: string; place: string | null; box: import("./imageRotation").Region | null; link: import("./authority").AuthorityLink | null }[];
    };
    result: number;
  };
  /** Which of these records already show the element. */
  heritageRowsWith: { input: { columnId: string; optionId: string; rowIds: string[] }; result: string[] };
  heritageAddToRows: {
    input: { columnId: string; optionId: string; items: { rowId: string; assetId?: string; box?: { x: number; y: number; w: number; h: number } | null }[] };
    result: number;
  };
  heritageInferTypes: { input: { columnId: string }; result: { id: string; applied: number; createdAt: string; revertedAt: string | null } };
  heritageApplyPlaces: {
    input: {
      columnId: string;
      items: { optionId: string; latitude: number; longitude: number; osm?: string | null; town?: boolean; group?: string | null; type?: string | null }[];
    };
    result: { id: string; applied: number; createdAt: string; revertedAt: string | null };
  };
  /** Starts a background search (Wikidata, OpenStreetMap or towns) for what still needs it. */
  heritageIdentifyStart: { input: { columnId: string; source: "wikidata" | "osm" | "town" }; result: string | null };
  heritageJobs: {
    input: { columnId: string };
    result: { id: string; state: string; done: number; total: number; failed: number; message: string | null; source: "wikidata" | "osm" | "town" }[];
  };
  heritageProposals: {
    input: { columnId: string; source: "wikidata" | "osm" | "town" };
    result: { id: string; optionId: string; source: "wikidata" | "osm" | "town"; candidates: any[]; chosen: number; accepted: boolean }[];
  };
  heritageProposalUpdate: { input: { id: string; chosen?: number; accepted?: boolean }; result: null };
  heritageProposalsAccept: { input: { ids: string[]; accepted: boolean }; result: null };
  heritageProposalsDismiss: { input: { ids: string[] }; result: null };
  heritageProposalsApply: {
    input: { columnId: string; source: "wikidata" | "osm" | "town" };
    result: { id: string; applied: number; createdAt: string; revertedAt: string | null } | null;
  };
  heritageLinkBatches: { input: { columnId: string }; result: { id: string; applied: number; createdAt: string; revertedAt: string | null }[] };
  heritageRevertBatch: { input: { id: string }; result: number };
  valueClusters: { input: { columnId: string }; result: import("./cleanup").ValueCluster[] };
  valueCounts: { input: { columnId: string }; result: import("./cleanup").ValueCount[] };
  valueMerge: { input: { columnId: string; groups: { members: string[]; target: string }[] }; result: number };
  /** «Antes y ahora»: compositions of photographs of one place, aligned and compared. */
  thenNowList: { input: void; result: import("./thenNow").ThenNowSummary[] };
  thenNowGet: { input: { id: string }; result: import("./thenNow").ThenNowComposition };
  thenNowSave: {
    input: Omit<import("./thenNow").ThenNowComposition, "id" | "createdAt" | "updatedAt"> & { id?: string | null };
    result: import("./thenNow").ThenNowComposition;
  };
  thenNowDelete: { input: { id: string }; result: void };
  thenNowImages: { input: { sources: import("./thenNow").LayerSource[] }; result: (import("./thenNow").ThenNowImage | null)[] };
  /** Handled in the main process: asks for image files and keeps a copy of each. */
  thenNowAddFiles: { input: void; result: import("./thenNow").ThenNowFile[] };
  /** Handled in the main process: downloads a Wikimedia Commons photograph and keeps it. */
  thenNowCommons: { input: { photo: import("./commons").CommonsPhoto }; result: import("./thenNow").ThenNowFile };
  thenNowPreview: {
    input: { session: string; composition: import("./thenNow").ThenNowComposition; maxSide?: number };
    result: { name: string; width: number; height: number; ms: number };
  };
  thenNowRefine: {
    input: { composition: import("./thenNow").ThenNowComposition; layer: number };
    result: { points: import("./thenNow").PointPair[]; moved: (number | null)[] };
  };
  /** Handled in the main process: asks where to save the finished image. */
  thenNowExport: {
    input: { composition: import("./thenNow").ThenNowComposition; format: "png" | "jpeg" | "webp" | "gif"; animation?: "sweep" | "fade" | null };
    result: string | null;
  };
  /** Handled in the main process: present-day photographs near a place. */
  commonsNearby: {
    input: { latitude: number; longitude: number; radius?: number };
    result: import("./commons").CommonsPhoto[];
  };
  restorationExport: {
    input: { id: string; format: "png" | "jpeg"; watermark: import("./restoration").Watermark; xmp?: boolean; history?: boolean };
    result: string | null;
  };
  variantsStatus: { input: { databaseIds?: string[] }; result: import("./variants").VariantStatus };
  variantsPrepare: { input: { databaseIds?: string[] }; result: string | null };
  variantFamilies: {
    input: { databaseIds?: string[]; sensitivity: import("./variants").Sensitivity; search?: SearchInput };
    result: import("./variants").VariantFamily[];
  };
  /** The circulation of the families: the photographs reproduced most, when first published, how long after the taking. */
  circulationSummary: {
    input: { databaseIds?: string[]; sensitivity: import("./variants").Sensitivity; search?: SearchInput };
    result: import("./variants").CirculationSummary;
  };
  variantsOf: {
    input: { assetId: string; sensitivity?: import("./variants").Sensitivity };
    result: import("./variants").VariantFamily | null;
  };
  imageVariants: {
    input: { assetId: string; sensitivity?: import("./variants").Sensitivity };
    result: import("./variants").ImageVariants;
  };
  variantVerdict: {
    input: {
      assetId: string;
      otherAssetId: string;
      verdict: import("./variants").VariantVerdict | null;
      kind?: import("./variants").VariantKind | null;
    };
    result: boolean;
  };
  /** Where a photograph went: its taking and every use in date order. */
  imageCirculation: {
    input: { assetId: string; sensitivity?: import("./variants").Sensitivity; fields?: Record<string, import("./variants").AppearanceFields> };
    result: import("./variants").ImageCirculation;
  };
  /** «Procede de»: the image one was reproduced from; null clears it. */
  imageOrigin: { input: { assetId: string; sourceAssetId: string | null }; result: boolean };
  /** An image's regions and review in the active dictionary, and the database's «Etiquetas visuales». */
  visualTagsList: {
    input: { assetId: string };
    result: {
      regions: import("./visualTags").VisualTagRegion[];
      reviewed: boolean;
      canUndo: boolean;
      canRedo: boolean;
      column: import("./databases").DatabaseColumn | null;
      /** Applied options in the active tagging criterion. */
      optionIds: string[];
      /** The select property linked as the tags' dictionary, if any. */
      dictionary: import("./databases").DatabaseColumn | null;
    };
  };
  /** «visualTagsList» for several images at once (the viewer reads ahead); missing images are left out. */
  visualTagsListMany: { input: { assetIds: string[] }; result: Record<string, Commands["visualTagsList"]["result"]> };
  /** Saves a region. Tags can be existing options or new names, in display order. */
  visualTagSave: {
    input: {
      id?: string; assetId: string; dictionaryId?: string | null; x: number; y: number; w: number; h: number;
      tags?: import("./visualTags").VisualTagChoice[]; optionId?: string | null; label?: string | null;
    };
    result: import("./visualTags").VisualTagRegion & { column?: import("./databases").DatabaseColumn | null };
  };
  visualTagDelete: { input: { id: string }; result: boolean };
  /** Activates a tagging dictionary. Null selects the standalone tags. */
  visualTagDictionary: { input: { databaseId: string; columnId: string | null }; result: boolean };
  /** Marks an image as reviewed (also with nothing to tag) or not. */
  visualTagReview: { input: { assetId: string; reviewed: boolean; dictionaryId?: string | null }; result: boolean };
  visualTagPending: { input: { databaseId: string; dictionaryId: string | null; rowIds: string[] }; result: string[] };
  visualTagUndo: { input: { assetId: string; dictionaryId: string | null }; result: { kind: "region" | "review" | "suggestions" } | null };
  visualTagRedo: { input: { assetId: string; dictionaryId: string | null }; result: { kind: "region" | "review" | "suggestions" } | null };
  visualTagsSummary: {
    input: { databaseId: string };
    result: import("./visualTags").VisualTagsSummary;
  };
  visualTagModels: { input: void; result: import("./aiConfig").VisionCatalogModel[] };
  visualTagSuggest: {
    input: { assetId: string; dictionaryId: string; choice: ModelChoice };
    result: { imageVersion: string; regions: import("./visualTags").VisualTagSuggestion[] };
  };
  /** Suggestions kept for an image (from the viewer or a queued analysis), if still current. */
  visualTagStoredSuggestions: {
    input: { assetId: string; dictionaryId: string };
    result: {
      imageVersion: string; choice: ModelChoice;
      regions: { region: import("./visualTags").VisualTagSuggestion; applied: string[] }[];
    } | null;
  };
  /** Forgets the suggestions kept for an image; tags already added from them stay. */
  visualTagDiscardSuggestions: { input: { assetId: string; dictionaryId: string }; result: boolean };
  /** Images waiting in an AI tag queue or being analysed. */
  visualTagQueued: { input: void; result: string[] };
  /** Analyses these images in the background; returns the task. */
  visualTagQueue: { input: { dictionaryId: string; choice: ModelChoice; assetIds: string[] }; result: string };
  visualTagApplySuggestions: {
    input: { assetId: string; dictionaryId: string; choice: ModelChoice; imageVersion: string; regions: (import("./visualTags").VisualTagSuggestion & { choice?: ModelChoice })[] };
    result: number;
  };
  /** The work a record is linked to (in a works database), or null. */
  workOf: { input: { rowId: string }; result: import("./variants").WorkLink | null };
  /** Gathers an image's family into one work, created when the record has none. */
  createWorkFromFamily: {
    input: { assetId: string; sensitivity?: import("./variants").Sensitivity; databaseId?: string | null; title?: string | null };
    result: { workId: string; databaseId: string; linked: number; skipped: number; created: boolean };
  };
  imageAppearances: {
    input: {
      assetId: string;
      sensitivity?: import("./variants").Sensitivity;
      fields?: Record<string, import("./variants").AppearanceFields>;
    };
    result: import("./variants").ImageAppearance[];
  };
  appearanceSave: {
    input: {
      id?: string;
      assetId: string;
      work: string;
      author?: string | null;
      year?: number | null;
      page?: string | null;
      caption?: string | null;
      note?: string | null;
    };
    result: import("./variants").ManualAppearance;
  };
  appearanceDelete: { input: { id: string }; result: boolean };
  boardsList: { input: void; result: import("./compare").CompareBoard[] };
  boardGet: {
    input: { id: string };
    result: import("./compare").CompareBoard & { items: import("./compare").CompareItem[] };
  };
  boardSave: {
    input: { id?: string; name?: string; assetIds?: string[] };
    result: import("./compare").CompareBoard;
  };
  boardDelete: { input: { id: string }; result: void };
  compareItems: { input: { assetIds: string[] }; result: import("./compare").CompareItem[] };
  annotationsList: { input: { assetId?: string; rowId?: string }; result: ImageAnnotation[] };
  annotationSave: {
    input: {
      id?: string;
      assetId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      note: string;
      tags: string[];
      color?: string | null;
      kind?: "rect" | "point";
      optionId?: string | null;
    };
    result: ImageAnnotation;
  };
  annotationDelete: { input: { id: string }; result: void };
  annotationTags: { input: { databaseId: string }; result: string[] };
  chatList: {
    input: { includeArchived?: boolean };
    result: {
      conversations: import("./chat").ChatConversationSummary[];
      folders: import("./chat").ChatFolder[];
      archivedCount: number;
    };
  };
  chatGet: { input: { id: string }; result: import("./chat").ChatConversation };
  chatCreate: {
    input: {
      title?: string;
      databaseIds: string[];
      viewIds?: string[];
      folderId?: string | null;
      model?: import("./aiConfig").ModelChoice | null;
      mode?: import("./chat").ChatMode;
      systemPromptId?: string | null;
    };
    result: import("./chat").ChatConversation;
  };
  chatUpdate: {
    input: {
      ids: string[];
      title?: string;
      folderId?: string | null;
      pinned?: boolean;
      archived?: boolean;
      databaseIds?: string[];
      viewIds?: string[];
      model?: import("./aiConfig").ModelChoice | null;
      mode?: import("./chat").ChatMode;
      systemPromptId?: string | null;
    };
    result: void;
  };
  chatDelete: { input: { ids: string[] }; result: void };
  chatPrompts: { input: Record<string, never>; result: import("./chat").ChatSystemPrompt[] };
  /** Copies of the database taken before operations the history cannot undo, newest first. */
  restorePointsList: { input: undefined; result: import("./restorePoints").RestorePoint[] };
  /** Returns the collection to a point; the state left is saved as a point first. */
  restorePointRestore: {
    input: { id: string };
    result: { point: import("./restorePoints").RestorePoint; safety: import("./restorePoints").RestorePoint };
  };
  restorePointDelete: { input: { id: string }; result: void };
  chatPromptSave: {
    input: { id?: string; name: string; instructions: string };
    result: import("./chat").ChatSystemPrompt;
  };
  chatPromptDelete: { input: { id: string }; result: void };
  /** The saved views of each database, for the chat's views balloon. */
  chatViews: { input: { databaseIds: string[] }; result: Record<string, import("./savedViews").SavedView[]> };
  chatFolderSave: {
    input: { id?: string; parentId?: string | null; name?: string; color?: string | null; icon?: string | null };
    result: import("./chat").ChatFolder;
  };
  chatFolderDelete: { input: { id: string }; result: void };
  visualMap: {
    input: { search: SearchInput; colorColumnId?: string | null };
    result: import("./visualMap").VisualMap;
  };
  network: {
    input: {
      search: SearchInput;
      columnIds: string[];
      minWeight?: number;
      maxNodes?: number;
      yearColumnId?: string | null;
      from?: number | null;
      to?: number | null;
    };
    result: import("./network").Network;
  };
  timeline: {
    input: { search: SearchInput; columnId: string };
    result: {
      items: {
        id: string;
        title: string;
        year: number;
        /** First and last year the date covers (a period spans several). */
        start: number;
        end: number;
        imageId: string | null;
        revision?: string;
        period?: string;
        certainty?: string;
      }[];
      undated: number;
      total: number;
    };
  };
  columnSummary: {
    input: {
      search: SearchInput;
      columnId: string;
      fn: import("./databases").RollupFunction;
    };
    result: { value: string; records: number };
  };
  reorderColumns: {
    input: { databaseId: string; columnIds: string[] };
    result: DatabaseDetail;
  };
  saveOptions: {
    input: {
      columnId: string;
      options: { id?: string; label: string; color: string | null }[];
      /** Removed options still in use are taken out of the records that hold
       * them instead of refusing the change (the user confirmed it). */
      dropFromCells?: boolean;
    };
    result: void;
  };
  createRow: { input: { databaseId: string }; result: RecordRow };
  createRows: {
    input: { databaseId: string; count: number };
    result: string[];
  };
  getRow: { input: { id: string }; result: RecordRow };
  /** Rows in the requested order, with a slot for any row that was deleted. */
  getRows: { input: { ids: string[] }; result: (RecordRow | null)[] };
  setCell: {
    input: { rowId: string; columnId: string; value: string | null };
    result: void;
  };
  /** Several cells at once (pasted or emptied from the table), as one Undo step. */
  setCells: {
    input: { cells: { rowId: string; columnId: string; value: string | null }[] };
    result: number;
  };
  clearTableCells: {
    input: { databaseId: string; cells: { rowId: string; columnId: string }[] };
    result: { batchId: string | null; changes: number };
  };
  deleteRows: { input: { ids: string[] }; result: void };
  search: { input: SearchInput; result: Page };
  csvPreview: { input: void; result: CsvImportPlanData | null };
  csvImport: {
    input: {
      kind?: import("./databases").DatabaseKind;
      token: string;
      name: string;
      types: DatabaseColumnType[];
      headers: string[];
      nullMarkersAsEmpty?: boolean;
    };
    result: DatabaseDetail;
  };
  imagePreview: {
    input: {
      databaseId: string;
      columnId?: string;
      referenceColumnId?: string;
      source: "files" | "folder";
      pattern?: string;
      partial?: boolean;
    };
    result: ImagePlan | null;
  };
  rematchImages: {
    input: {
      token: string;
      referenceColumnId?: string;
      pattern?: string;
      partial?: boolean;
    };
    result: ImagePlan;
  };
  importImages: {
    input: {
      token: string;
      storage: "copy" | "link";
      createUnmatched: boolean;
      columnId?: string;
      assignments: { pathToken: string; rowId: string | null }[];
    };
    result: string;
  };
  queryImage: {
    input: void;
    result: { token: string; fileName: string } | null;
  };
  setPrimary: { input: { id: string }; result: void };
  deleteImage: { input: { id: string }; result: string };
  /** Opens the system dialog to choose documents for a record; null when cancelled. */
  addDocuments: { input: { rowId: string; columnId: string }; result: string | null };
  /** Opens a document's original in the system's own reader. */
  openDocument: { input: { id: string }; result: void };
  deleteDocument: { input: { id: string }; result: void };
  documentText: { input: { id: string }; result: import("./documents").DocumentText };
  searchPassages: { input: import("./documents").PassageSearchInput; result: import("./documents").PassagePage };
  readDocument: {
    input: { documentId: string; fromIndex?: number; toIndex?: number; page?: number; pages?: number };
    result: import("./documents").DocumentReading;
  };
  convertDocumentAgain: { input: { id: string }; result: string };
  deleteImages: { input: { ids: string[] }; result: number };
  reassignImages: {
    input: { ids: string[]; rowId: string; columnId?: string };
    result: number;
  };
  reassignImage: {
    input: { id: string; rowId: string; columnId: string };
    result: void;
  };
  relinkImage: { input: { id: string }; result: boolean };
  /** A quarter turn of the image as shown; the original file is never changed. */
  rotateImage: { input: { id: string; direction: "left" | "right" }; result: { rotation: 0 | 90 | 180 | 270 } };
  /** Reflects the image as shown, left to right or top to bottom; the original file is never changed. */
  flipImage: { input: { id: string; axis: "horizontal" | "vertical" }; result: { mirror: boolean } };
  /** Crop as shown (fractions), or `null` to show the whole image again. The original is never changed. */
  cropImage: {
    input: { id: string; crop: { x: number; y: number; w: number; h: number } | null };
    result: { crop: { x: number; y: number; w: number; h: number } | null };
  };
  export: {
    input: {
      databaseId: string;
      format: "csv" | "json" | "xlsx";
      rowIds?: string[];
    };
    result: boolean;
  };
  backup: { input: void; result: boolean };
  restore: { input: void; result: number | null };
  notionImport: {
    input: void;
    result: {
      databases: number;
      attachments: number;
      notices: string[];
    } | null;
  };
  nodusImport: {
    input: void;
    result: {
      databases: number;
      attachments: number;
      notices: string[];
    } | null;
  };
  probeExperimentalPython: {
    input: void;
    result: {
      torch: string;
      torchvision: string;
      transformers: string;
      sentence_transformers: string;
      pillow: string;
    };
  };
  probeRuntime: {
    input: void;
    result: {
      backend: string;
      pythonRequired: boolean;
      integratedRuntime: boolean;
      available: boolean;
    };
  };
  updateSettings: { input: Partial<Settings>; result: Settings };
  jobs: { input: void; result: Job[] };
  controlJob: {
    input: { id: string; action: "pause" | "resume" | "cancel" };
    result: void;
  };
  pauseAllJobs: { input: void; result: void };
  /** Remove finished tasks from the list; returns how many were removed. */
  clearJobs: { input: void; result: number };
  resumePausedJobs: { input: void; result: void };
  rebuildText: { input: void; result: number };
  /** Queues indexing of what is pending; `only` limits it to the records' text or to the images. */
  indexImages: { input: { databaseIds?: string[]; only?: "records" | "images" }; result: string };
  /** First indexing of images, at the image quality the researcher chose. */
  startIndexing: { input: { visionBudget: 70 | 140 | 280 }; result: string };
  downloadModel: { input: { id: string }; result: string };
  importModel: { input: { id: string }; result: boolean };
  deleteModel: { input: { id: string }; result: void };
  verifyModel: { input: { id: string }; result: boolean };
  modelLicense: {
    input: { id: string };
    result: { label: string; text: string; source: string };
  };
  analyze: {
    input: {
      rowIds?: string[];
      databaseId?: string;
      columnIds: string[];
      language: string;
      detailed: boolean;
      task?: "describe" | "transcribe";
      overwrite?: boolean;
    };
    result: string;
  };
  credentialsStatus: {
    input: void;
    result: {
      encryptionAvailable: boolean;
      providers: Record<string, boolean>;
    };
  };
  setApiKey: { input: { provider: ApiProvider; key: string }; result: void };
  /** Online upscaling services (fal.ai, Replicate, Stability AI): which have a key. */
  upscaleServicesStatus: { input: void; result: Record<import("./upscaleApi").UpscaleService, boolean> };
  setUpscaleKey: { input: { service: import("./upscaleApi").UpscaleService; key: string }; result: Record<import("./upscaleApi").UpscaleService, boolean> };
  clearUpscaleKey: { input: { service: import("./upscaleApi").UpscaleService }; result: Record<import("./upscaleApi").UpscaleService, boolean> };
  /** Tries the key and returns the balance where the service gives it. */
  checkUpscaleKey: { input: { service: import("./upscaleApi").UpscaleService }; result: { ok: true; balance?: string } };
  upscaleApiCatalog: { input: { refresh?: boolean; task?: import("./upscaleApi").ServiceTask } | undefined; result: import("./upscaleApi").ApiUpscaleModel[] };
  clearApiKey: { input: { provider: ApiProvider }; result: void };
  listProviderModels: { input: { provider: ApiProvider }; result: import("./aiConfig").ProviderModel[] };
  /** The image models of the providers with a saved key, read from their catalogues. */
  imageModelCatalog: { input: { refresh?: boolean }; result: import("./aiConfig").ImageCatalogModel[] };
  provenance: { input: { rowId: string }; result: Provenance[] };
  proposals: { input: void; result: Proposal[] };
  reviewProposals: {
    input: { ids: string[]; action: "accept" | "reject" };
    result: { applied: number; conflicts: number };
  };
  undo: { input: { scope: HistoryScope; databaseId?: string; batchId?: string }; result: number };
  redo: { input: { scope: HistoryScope; databaseId?: string; batchId?: string }; result: number };
  historyState: {
    input: { scope: HistoryScope; databaseId?: string };
    result: { undo: HistoryStep | null; redo: HistoryStep | null };
  };
  mcpStatus: { input: void; result: import("./mcp").McpStatus };
  mcpConfigure: { input: Partial<import("./mcp").McpConfig>; result: import("./mcp").McpStatus };
  mcpRegenerateToken: { input: void; result: import("./mcp").McpStatus };
  mcpTunnelStatus: { input: void; result: import("./mcpTunnel").McpTunnelStatus };
  mcpTunnelConnect: { input: import("./mcpTunnel").McpTunnelConnectInput; result: import("./mcpTunnel").McpTunnelStatus };
  mcpTunnelDisconnect: { input: void; result: import("./mcpTunnel").McpTunnelStatus };
  mcpTunnelForget: { input: void; result: import("./mcpTunnel").McpTunnelStatus };
  mcpTunnelDiagnostics: { input: void; result: void };
  savedSearches: { input: void; result: SavedSearch[] };
  /** Loads the search model ahead of the first query. */
  warmSearch: { input: void; result: void };
  /** Documents attached in the collection and passages of their converted text. */
  documentStats: { input: void; result: { documents: number; chunks: number } };
  saveSearch: { input: { name: string; input: SearchInput }; result: void };
  removeSearch: { input: { id: string }; result: void };
};
export interface ImagoApi {
  call<K extends keyof Commands>(
    command: K,
    ...args: Commands[K]["input"] extends void ? [] : [Commands[K]["input"]]
  ): Promise<Commands[K]["result"]>;
  /** «jobs»: only the queue moved; «data»: records the views show may differ;
   * «mcp»: the local MCP server's state or activity. */
  onChange(listener: (scope: "jobs" | "data" | "announcements" | "mcp") => void): () => void;
  /** Runs one chat turn in the main process; deltas arrive through onChatDelta. */
  chatSend(request: import("./chat").ChatTurnRequest): Promise<import("./chat").ChatTurnResult>;
  chatCancel(conversationId: string): Promise<void>;
  onChatDelta(listener: (delta: import("./chat").ChatDelta) => void): () => void;
  /** Text an AI property is writing into a cell; null when it is done. */
  onCellStream(
    listener: (delta: { rowId: string; columnId: string; text: string | null }) => void,
  ): () => void;
  setAppIcon(dataUrl: string): Promise<void>;
  onDrop(
    listener: (payload: {
      plan?: ImagePlan;
      queryImage?: { token: string; fileName: string };
      /** Files dropped on «Antes y ahora», kept, and the place they were dropped on. */
      thenNow?: { slot: string; files: import("./thenNow").ThenNowFile[] };
      error?: string;
    }) => void,
  ): () => void;
}
declare global {
  interface Window {
    imago: ImagoApi;
  }
}
