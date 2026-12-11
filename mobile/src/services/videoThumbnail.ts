import { Platform } from 'react-native';
import * as ExpoVideo from 'expo-video';
import type { VideoThumbnail } from 'expo-video';
import { buildImageSource } from '../utils/imageSource';
import { getSession, isCurrentSession, onSessionChange } from './session';

const MAX_CACHE_ENTRIES = 30;
const MAX_CONCURRENT = 2;
const READY_TIMEOUT_MS = 8000;

const cache = new Map<string, VideoThumbnail>();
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

function setCache(key: string, value: VideoThumbnail) {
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

function waitUntilReady(player: any): Promise<boolean> {
  if (!player || player.status === 'readyToPlay') return Promise.resolve(true);
  if (player.status === 'error') return Promise.resolve(false);
  if (typeof player.addListener !== 'function') return Promise.resolve(true);
  return new Promise<boolean>(resolve => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscription: { remove?: () => void } | undefined;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        subscription?.remove?.();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    timer = setTimeout(() => finish(true), READY_TIMEOUT_MS);
    try {
      subscription = player.addListener('statusChange', ({ status }: { status?: string }) => {
        if (status === 'readyToPlay') finish(true);
        else if (status === 'error') finish(false);
      });
    } catch {
      finish(true);
    }
  });
}

export function getCachedVideoThumbnail(url: string): VideoThumbnail | undefined {
  const session = getSession();
  return cache.get(`${session.generation}:${url}`);
}

/**
 * Extracts a single preview frame using a short-lived native VideoPlayer.
 * Awaits `replaceAsync` + player readiness so `currentItem.asset` is populated
 * on iOS/Android before generating the thumbnail, then immediately releases
 * the temporary decoder so scrolling feeds hold no idle decoders.
 */
export async function loadVideoThumbnail(url: string): Promise<VideoThumbnail | null> {
  if (Platform.OS === 'web' || !url) return null;
  const createPlayer = (ExpoVideo as any).createVideoPlayer;
  if (typeof createPlayer !== 'function') return null;

  const session = getSession();
  const key = `${session.generation}:${url}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<VideoThumbnail | null> => {
    await acquireSlot();
    let tempPlayer: any = null;
    try {
      if (!isCurrentSession(session)) return null;
      const source = buildImageSource(url);
      tempPlayer = createPlayer(null);
      if (!tempPlayer || typeof tempPlayer.generateThumbnailsAsync !== 'function') {
        return null;
      }
      if (typeof tempPlayer.replaceAsync === 'function') {
        await tempPlayer.replaceAsync(source);
      } else {
        try {
          tempPlayer.release?.();
        } catch {
          /* ignore */
        }
        tempPlayer = createPlayer(source);
      }
      if (!isCurrentSession(session)) return null;
      const ready = await waitUntilReady(tempPlayer);
      if (!ready || !isCurrentSession(session)) return null;

      let thumb: VideoThumbnail | null = null;
      for (const time of [0, 0.2]) {
        try {
          const frames = await tempPlayer.generateThumbnailsAsync([time], { maxWidth: 720 });
          if (Array.isArray(frames) && frames.length > 0 && frames[0]) {
            thumb = frames[0];
            break;
          }
        } catch {
          /* try fallback timestamp */
        }
      }
      if (!thumb) return null;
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
