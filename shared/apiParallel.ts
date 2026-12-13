// Settings › simultaneous API requests: how many cells an API model answers at
// once. Any whole number in range; the presets are only suggestions.
export const API_PARALLEL_MIN = 1;
export const API_PARALLEL_MAX = 200;
export const API_PARALLEL_DEFAULT = 10;
export const API_PARALLEL_PRESETS = [1, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];

/** What the user typed, as a value to save; null when it is not a number. */
export function parseApiParallel(text: string): number | null {
  const value = Number(text.trim());
  if (!text.trim() || !Number.isFinite(value)) return null;
  return Math.min(API_PARALLEL_MAX, Math.max(API_PARALLEL_MIN, Math.round(value)));
}
