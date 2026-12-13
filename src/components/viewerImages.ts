import { useEffect, useRef } from "react";

const MAX_IN_FLIGHT = 2;
const MAX_PREVIEWS = 8;

type PreviewQueue = { urls: string[]; loaded: Map<string, HTMLImageElement>; loading: Map<string, HTMLImageElement> };

/** Decode the nearest images ahead. Keep only a small moving queue while the viewer navigates. */
export function useWarmViewerPreviews(urls: string) {
  const queue = useRef<PreviewQueue | null>(null);
  useEffect(() => {
    const cache: PreviewQueue = { urls: [], loaded: new Map(), loading: new Map() };
    queue.current = cache;
    return () => {
      cache.urls = [];
      for (const image of cache.loading.values()) image.removeAttribute("src");
      cache.loading.clear();
      cache.loaded.clear();
      queue.current = null;
    };
  }, []);
  useEffect(() => {
    const cache = queue.current;
    if (!cache) return;
    cache.urls = [...new Set(urls.split(" ").filter(Boolean))];
    for (const url of cache.urls) {
      const image = cache.loaded.get(url);
      if (image) {
        cache.loaded.delete(url);
        cache.loaded.set(url, image);
      }
    }
    const fill = () => {
      while (cache.urls.length && cache.loading.size < MAX_IN_FLIGHT) {
        const url = cache.urls.shift()!;
        if (cache.loaded.has(url) || cache.loading.has(url)) continue;
        const image = new Image();
        image.fetchPriority = "low";
        image.src = url;
        cache.loading.set(url, image);
        void image.decode().then(() => {
          if (cache.loading.get(url) !== image) return;
          cache.loaded.set(url, image);
          if (cache.loaded.size > MAX_PREVIEWS) cache.loaded.delete(cache.loaded.keys().next().value!);
        }).catch(() => {}).finally(() => {
          if (cache.loading.get(url) !== image) return;
          cache.loading.delete(url);
          fill();
        });
      }
    };
    fill();
  }, [urls]);
}

/** Use the frame of the usual preview while the smaller image is on screen. */
export function thumbnailFrame(width: number, height: number, thumbWidth: number, thumbHeight: number) {
  const originalLong = Math.max(width, height);
  const thumbLong = Math.max(thumbWidth, thumbHeight);
  const thumbShort = Math.min(thumbWidth, thumbHeight);
  const long = Math.min(2200, originalLong || thumbLong);
  const storedRatio = originalLong ? Math.min(width, height) / originalLong : 0;
  // The thumbnail records the EXIF orientation even if the stored dimensions predate it.
  const ratio = storedRatio && Math.abs(thumbShort - Math.round(thumbLong * storedRatio)) <= 1
    ? storedRatio : thumbShort / thumbLong;
  const short = Math.max(1, Math.round(long * ratio));
  return thumbWidth >= thumbHeight ? { w: long, h: short } : { w: short, h: long };
}
