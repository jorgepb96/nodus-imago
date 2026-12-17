// Searching the open web for the research chat. Filled in with a local
// SearXNG; until one is found, the chat keeps to OpenAlex, Crossref and pages.
export type WebResult = {
  url: string;
  title: string;
  snippet: string;
  date: string | null;
};

export async function webSearchAvailable(): Promise<boolean> {
  return false;
}

export async function webSearch(
  _query: string,
  _options: { site?: string; page: number; scholarly: boolean },
  _signal?: AbortSignal,
): Promise<WebResult[]> {
  return [];
}
