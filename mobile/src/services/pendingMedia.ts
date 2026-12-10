import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { attachmentApi } from './api/mediaApi';
import { isCurrentSession, type Session } from './session';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitForDraftWrites } from './drafts';
import { waitForOutboxWrites } from './outboxWrites';

export interface PendingMedia {
  id: string;
  uri: string;
  name: string;
  mime: string;
  size?: number;
  width?: number;
  height?: number;
  addedAt?: string;
  error?: string;
}

const DRAFT_MEDIA_SEGMENT = 'draft-media/';

/**
 * Re-anchor stored `draft-media/...` paths to the current `FileSystem.documentDirectory`.
 * On iOS, app updates or reinstalls can rotate the sandbox container UUID while keeping
 * files intact inside `Documents/draft-media/`.
 */
export function resolvePendingMediaUri(uri: string): string {
  if (Platform.OS === 'web' || !uri || !FileSystem.documentDirectory) return uri;
  const idx = uri.indexOf(DRAFT_MEDIA_SEGMENT);
  if (idx === -1) return uri;
  const relative = uri.slice(idx);
  const base = FileSystem.documentDirectory.endsWith('/')
    ? FileSystem.documentDirectory
    : `${FileSystem.documentDirectory}/`;
  return `${base}${relative}`;
}

export async function retainMedia(
  uri: string,
  name: string,
  mime: string,
  session: Session,
  meta?: { width?: number; height?: number },
): Promise<PendingMedia> {
  if (!session.scope || !isCurrentSession(session)) throw new Error('请重新登录后添加附件');
  const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  let retained: string;
  let size: number | undefined;
  if (Platform.OS === 'web') {
    const blob = await (await fetch(uri)).blob();
    if (blob.size > 8 * 1024 * 1024) throw new Error('网页预览暂支持 8MB 内的草稿附件，请使用原生 App 添加大文件');
    size = blob.size;
    retained = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('无法保留附件，请重新选择'));
      reader.readAsDataURL(blob);
    });
  } else {
    const directory = `${FileSystem.documentDirectory}draft-media/${encodeURIComponent(session.scope)}/`;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    retained = `${directory}${id}.${name.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '') || 'bin'}`;
    await FileSystem.copyAsync({ from: uri, to: retained });
    try {
      const info = await FileSystem.getInfoAsync(retained);
      if (info.exists && typeof (info as any).size === 'number') size = (info as any).size;
    } catch { /* File size is advisory; copy already succeeded. */ }
  }
  if (!isCurrentSession(session)) throw new Error('账号已切换');
  const result: PendingMedia = { id, uri: retained, name, mime, addedAt: new Date().toISOString() };
  if (size !== undefined) result.size = size;
  if (typeof meta?.width === 'number' && meta.width > 0) result.width = meta.width;
  if (typeof meta?.height === 'number' && meta.height > 0) result.height = meta.height;
  return result;
}

export async function uploadRetainedMedia(media: PendingMedia, session: Session, signal?: AbortSignal) {
  if (!isCurrentSession(session)) throw new Error('账号已切换');
  if (Platform.OS === 'web') {
    const blob = await (await fetch(media.uri)).blob();
    if (!isCurrentSession(session)) throw new Error('账号已切换');
    return attachmentApi.uploadFile(new File([blob], media.name, { type: media.mime }), { signal, size: media.size ?? blob.size });
  }
  let targetUri = resolvePendingMediaUri(media.uri);
  let size = media.size;
  if (typeof FileSystem.getInfoAsync === 'function' && /^file:\/\//.test(targetUri)) {
    let info: any;
    try {
      info = await FileSystem.getInfoAsync(targetUri);
    } catch {
      info = null;
    }
    if (info && info.exists === false && targetUri !== media.uri && /^file:\/\//.test(media.uri)) {
      try {
        const fallbackInfo = await FileSystem.getInfoAsync(media.uri);
        if (fallbackInfo && fallbackInfo.exists) {
          targetUri = media.uri;
          info = fallbackInfo;
        }
      } catch { /* keep resolved check result */ }
    }
    if (info && info.exists === false) {
      throw Object.assign(new Error(`本机附件文件已丢失（${media.name}），请修改记录并重新选择或移除该附件`), {
        code: 'local_file_missing',
        retryable: false,
      });
    }
    if (info && typeof info.size === 'number') size = info.size;
  }
  if (signal !== undefined || size !== undefined) {
    return attachmentApi.upload(targetUri, media.name, media.mime, { signal, size });
  }
  return attachmentApi.upload(targetUri, media.name, media.mime);
}

/** Remove only our unreferenced copies, after a grace period for active saves. */
export async function pruneRetainedMedia(session: Session) {
  if (Platform.OS === 'web' || !session.scope) return;
  try {
    const directory = `${FileSystem.documentDirectory}draft-media/${encodeURIComponent(session.scope)}/`;
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(`compose_draft:${session.scope}`) || key === `outbox:${session.scope}`);
    const drafts = (await AsyncStorage.multiGet(keys)).map(([, value]) => value || '').join('\n');
    for (const name of await FileSystem.readDirectoryAsync(directory)) {
      if (!isCurrentSession(session)) return;
      if (!/^\d+_[a-z0-9]+\.[a-zA-Z0-9]+$/.test(name)) continue;
      if (Number(name.split('_')[0]) > Date.now() - 86400000 || drafts.includes(name)) continue;
      await FileSystem.deleteAsync(directory + name, { idempotent: true });
    }
  } catch { /* Cleanup must never block recording or remove referenced drafts. */ }
}

/** Used only after the server confirms account deletion. */
export async function removeAccountDrafts(scope: string | null) {
  if (!scope) return;
  await waitForDraftWrites(scope);
  await waitForOutboxWrites();
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(`compose_draft:${scope}`) || key === `outbox:${scope}` || key.startsWith(`calendar:${scope}:`) || key === `search_history:${scope}`);
  await AsyncStorage.multiRemove(keys);
  if (Platform.OS !== 'web') {
    await FileSystem.deleteAsync(`${FileSystem.documentDirectory}draft-media/${encodeURIComponent(scope)}/`, { idempotent: true });
  }
}
