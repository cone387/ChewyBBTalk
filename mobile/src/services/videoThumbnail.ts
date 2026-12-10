import { Platform } from 'react-native';
import * as ExpoVideo from 'expo-video';
import type { VideoThumbnail } from 'expo-video';
import { buildImageSource } from '../utils/imageSource';
import { getSession, isCurrentSession, onSessionChange } from './session';

const MAX_CACHE_ENTRIES = 30;
const MAX_CONCURRENT = 2;

const cache = new Map<string, VideoThumbnail | null>();
const inflight = new Map<string, Promise<VideoThumbnail | null>>();

let activeCount = 0;
const waitQueue: Array<() => void> = [];

function clearThumbnailCache() {
  for (const item of cache.values()) {
    try {
      (item as any)?.release?.();
    } catch {
      /* ignore native release errors */
    }
  }
  cache.clear();
  inflight.clear();
}

onSessionChange(() => {
  clearThumbnailCache();
});

function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT) {
    activeCount += 1;
    return Promise.resolve();
  }
  return new Promise(resolve => {
    waitQueue.push(() => {
      activeCount += 1;
      resolve();
    });
  });
}

function releaseSlot() {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function setCache(key: string, value: VideoThumbnail | null) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    try {
      (oldest as any)?.release?.();
    } catch {
      /* ignore native release errors */
    }
  }
}

export function getCachedVideoThumbnail(url: string): VideoThumbnail | null | undefined {
  const session = getSession();
  return cache.get(`${session.generation}:${url}`);
}

/**
 * Extracts a single preview frame using a short-lived native VideoPlayer and
 * releases the decoder immediately so scrolling feeds hold no idle decoders.
 */
export async function loadVideoThumbnail(url: string): Promise<VideoThumbnail | null> {
  if (Platform.OS === 'web' || !url) return null;
  const createPlayer = (ExpoVideo as any).createVideoPlayer;
  if (typeof createPlayer !== 'function') return null;

  const session = getSession();
  const key = `${session.generation}:${url}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<VideoThumbnail | null> => {
    await acquireSlot();
    let tempPlayer: any = null;
    try {
      if (!isCurrentSession(session)) return null;
      const source = buildImageSource(url);
      tempPlayer = createPlayer(source);
      if (!tempPlayer || typeof tempPlayer.generateThumbnailsAsync !== 'function') {
        return null;
      }
      const frames = await tempPlayer.generateThumbnailsAsync([0], { maxWidth: 720 });
      const thumb = Array.isArray(frames) && frames.length > 0 ? frames[0] : null;
      if (!isCurrentSession(session)) {
        try {
          (thumb as any)?.release?.();
        } catch {
          /* ignore */
        }
        return null;
      }
      setCache(key, thumb);
      return thumb;
    } catch {
      return null;
    } finally {
      try {
        tempPlayer?.release?.();
      } catch {
        /* ignore */
      }
      inflight.delete(key);
      releaseSlot();
    }
  })();

  inflight.set(key, task);
  return task;
}
