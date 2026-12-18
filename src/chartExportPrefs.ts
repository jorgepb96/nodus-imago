// How charts leave Imago on this device: the look last used (font, colours,
// size, format) for any statistic, and everything chosen for each saved one.
// Figures corrected by hand are never kept: they belong to one export.
import { CHART_TYPES, PALETTES, type ChartFormat, type ChartOptions } from "../shared/chartExport";

export type ChartFile = ChartFormat | "csv";
export type ExportSettings = { format: ChartFile; dpi: number; native: boolean };
export const FILES: ChartFile[] = ["docx", "svg", "png", "jpeg", "tiff", "pdf", "xlsx", "csv"];
const LOOK = ["palette", "font", "fontSize", "width", "height", "transparent", "decimals"] as const;
const styleKey = "imago.chartExport.style",
  statisticKey = (id: string) => `imago.chartExport.${id}`;

const read = (key: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage may be unavailable; the export works the same. */
  }
};
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const texts = (value: unknown): value is Record<string, string> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((v) => typeof v === "string");
const within = (low: number, high: number) => (value: unknown) => typeof value === "number" && value >= low && value <= high;
const text = (value: unknown) => typeof value === "string";
const flag = (value: unknown) => typeof value === "boolean";
const orNull = (valid: (value: unknown) => boolean) => (value: unknown) => value === null || valid(value);
const oneOf = (list: readonly string[]) => (value: unknown) => typeof value === "string" && list.includes(value);
const VALID: Record<keyof ChartOptions, (value: unknown) => boolean> = {
  type: oneOf(CHART_TYPES),
  measures: strings,
  limit: within(1, 200),
  seriesLimit: within(1, 200),
  order: oneOf(["value", "alpha", "original", "manual"]),
  manual: strings,
  hidden: strings,
  names: texts,
  colors: (value) => texts(value) && Object.values(value).every((v) => /^#[0-9a-f]{6}$/i.test(v)),
  from: orNull(text),
  to: orNull(text),
  other: flag,
  empty: flag,
  swap: flag,
  title: text,
  subtitle: text,
  note: text,
  itemsTitle: orNull(text),
  valuesTitle: orNull(text),
  legend: oneOf(["auto", "none", "top", "bottom", "right"]),
  labels: flag,
  grid: flag,
  decimals: within(0, 4),
  palette: oneOf(Object.keys(PALETTES)),
  font: text,
  fontSize: within(5, 24),
  width: within(4, 60),
  height: orNull(within(3, 60)),
  transparent: flag,
};
/** Only what is still a valid choice: the rest falls back to the defaults. */
const valid = (value: unknown, keys: readonly string[] = Object.keys(VALID)): Partial<ChartOptions> =>
  Object.fromEntries(
    Object.entries(value && typeof value === "object" ? value : {}).filter(([k, v]) => keys.includes(k) && VALID[k as keyof ChartOptions](v)),
  );

export function readChartPrefs(statistic: string | null, signature: string): { options: Partial<ChartOptions>; settings: ExportSettings } {
  const style = read(styleKey),
    own = statistic ? read(statisticKey(statistic)) : {};
  return {
    options: {
      ...valid(style.options, LOOK),
      // Choices about other properties mean nothing for this one.
      ...(own.signature === signature ? valid(own.options) : {}),
    },
    settings: {
      format: FILES.includes(style.format as ChartFile) ? (style.format as ChartFile) : "docx",
      dpi: [150, 300, 600].includes(style.dpi as number) ? (style.dpi as number) : 300,
      native: style.native !== false,
    },
  };
}
export function writeChartPrefs(statistic: string | null, signature: string, options: Partial<ChartOptions>, settings: ExportSettings) {
  write(styleKey, { ...settings, options: Object.fromEntries(LOOK.map((k) => [k, options[k]])) });
  if (statistic) write(statisticKey(statistic), { signature, options });
}
export function forgetChartPrefs(statistic: string) {
  try {
    localStorage.removeItem(statisticKey(statistic));
  } catch {
    /* Nothing was kept. */
  }
}
