import colorsFromPicture from './colorGenerator';

interface ArtworkCacheEntry {
  url: string;
  isBlob: boolean;
  colors?: [string, string];
}

const MAX_CACHE_SIZE = 20;
const REVOKE_DELAY_MS = 1500;

const artworkCache = new Map<string, ArtworkCacheEntry>();
const inflightArtwork = new Map<string, Promise<ArtworkCacheEntry>>();
const inflightColors = new Map<string, Promise<[string, string]>>();

const touchEntry = (key: string, entry: ArtworkCacheEntry): void => {
  artworkCache.delete(key);
  artworkCache.set(key, entry);
  while (artworkCache.size > MAX_CACHE_SIZE) {
    const oldestKey = artworkCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = artworkCache.get(oldestKey);
    artworkCache.delete(oldestKey);
    if (oldest) {
      setTimeout(() => URL.revokeObjectURL(oldest.url), REVOKE_DELAY_MS);
    }
  }
};

const loadBlobImage = (blobUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode blob image: ${blobUrl}`));
    img.src = blobUrl;
  });

export const getCachedArtwork = (key: string): ArtworkCacheEntry | undefined => {
  const entry = artworkCache.get(key);
  if (entry) {
    touchEntry(key, entry);
  }
  return entry;
};

export const fetchAndCacheArtwork = (url: string): Promise<ArtworkCacheEntry> => {
  const cached = getCachedArtwork(url);
  if (cached) return Promise.resolve(cached);

  const pending = inflightArtwork.get(url);
  if (pending) return pending;

  const promise = (async (): Promise<ArtworkCacheEntry> => {
    try {
      const res = await fetch(new Request(url));
      if (res.ok) {
        const entry: ArtworkCacheEntry = { url: URL.createObjectURL(await res.blob()), isBlob: true };
        touchEntry(url, entry);
        return entry;
      }
    } catch {
      // Fall back to direct URL when fetch fails (e.g. CORS)
    }
    return { url, isBlob: false };
  })().finally(() => {
    inflightArtwork.delete(url);
  });

  inflightArtwork.set(url, promise);
  return promise;
};

export const extractAndCacheColors = (
  key: string,
  entry: ArtworkCacheEntry,
): Promise<[string, string]> => {
  if (entry.colors) return Promise.resolve(entry.colors);

  const pending = inflightColors.get(key);
  if (pending) return pending;

  const promise = (async (): Promise<[string, string]> => {
    try {
      const source = entry.isBlob ? await loadBlobImage(entry.url) : entry.url;
      const colors = (await colorsFromPicture(source)) as [string, string];
      if (artworkCache.get(key) === entry) {
        entry.colors = colors;
      }
      return colors;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Error getting Image Colors', err);
      return ['', ''];
    }
  })().finally(() => {
    inflightColors.delete(key);
  });

  inflightColors.set(key, promise);
  return promise;
};
