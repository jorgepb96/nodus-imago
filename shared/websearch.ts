// The optional web search engine of the research chat: SearXNG, prepared on
// this computer when the user asks for it, and run only on the loopback.

/** The prepared environment; built by a «prepare» job of its own. */
export const WEBSEARCH_ENV_ID = "websearch-env";
/** Bumped whenever runtime/searxng changes, so the environment is rebuilt. */
export const WEBSEARCH_ENV_VERSION = "1";
export const WEBSEARCH_INSTALL_LABEL = "Instalar el buscador web";
/** What the download and the folder take, roughly. */
export const WEBSEARCH_DOWNLOAD_BYTES = 75e6;
export const WEBSEARCH_DISK_BYTES = 140e6;

export type WebSearchStatus = {
  /** Whether this system can have it (uv is offered for it). */
  available: boolean;
  ready: boolean;
  /** The installation under way, with its progress. */
  installing: { id: string; state: string; done: number; total: number; message: string | null } | null;
  usedBytes: number;
  downloadBytes: number;
  diskBytes: number;
};

/** Where the main process finds the prepared engine. */
export type WebSearchRuntime = { python: string; serve: string; root: string };
