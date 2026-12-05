import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { getApiBaseUrl } from '../config';
import { getAccessToken, refreshAccessToken } from './auth';
import { createPrivacyOperation } from './privacyOperation';
import { getSession, isCurrentSession, onSessionChange } from './session';
import { subscribeHistoryPrivacy } from './historyPrivacy';
import { buildImageSource } from '../utils/imageSource';
import type { Attachment } from '../types';

export async function openAttachment(attachment: Attachment): Promise<void> {
  const session = getSession();
  const operation = createPrivacyOperation();
  operation.assertCurrent();
  const url = attachment.url;
  const filename = (attachment.originalFilename || attachment.filename || 'attachment').replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, '_').slice(-100);
  if (Platform.OS === 'web') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    const stop = subscribeHistoryPrivacy(() => { if (!operation.isCurrent()) controller.abort(); });
    let local: string | undefined;
    try {
      const source = buildImageSource(url);
      const response = await fetch(url, { headers: typeof source === 'string' ? undefined : source.headers, signal: controller.signal });
      if (!response.ok) throw new Error('附件下载失败，请检查网络后重试');
      const blob = await response.blob();
      operation.assertCurrent();
      local = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = local; anchor.download = filename; anchor.click();
    } finally {
      clearTimeout(timer); stop();
      if (local) { const retained = local; setTimeout(() => URL.revokeObjectURL(retained), 1000); }
    }
    return;
  }
  if (!await Sharing.isAvailableAsync()) throw new Error('此设备暂不支持打开文件');
  operation.assertCurrent();
  if (url.startsWith('file://')) {
    await Sharing.shareAsync(url, { mimeType: attachment.mimeType, dialogTitle: '打开附件' });
    return;
  }
  const providerFile = Platform.OS === 'android' && url.startsWith('content://');
  const target = providerFile ? undefined : new URL(url);
  if (target && !['http:', 'https:'].includes(target.protocol)) throw new Error('附件地址不可用');
  if (!FileSystem.cacheDirectory) throw new Error('无法访问本机缓存目录');
  const authenticated = target && target.origin === new URL(getApiBaseUrl()).origin && target.pathname.startsWith('/api/');
  const local = `${FileSystem.cacheDirectory}attachment_${Date.now()}_${Math.random().toString(36).slice(2)}_${filename}`;
  let download: ReturnType<typeof FileSystem.createDownloadResumable> | undefined;
  let rejectStopped!: (error: Error) => void;
  let stopped = false;
  const interrupted = new Promise<never>((_, reject) => { rejectStopped = reject; });
  const cancel = (message: string) => {
    if (stopped) return;
    stopped = true; rejectStopped(new Error(message));
    void download?.cancelAsync().catch(() => {});
  };
  const sessionStop = onSessionChange(() => cancel('账号已切换，请重新操作'));
  const privacyStop = subscribeHistoryPrivacy(() => { if (!operation.isCurrent()) cancel(isCurrentSession(session) ? '内容已锁定，请解锁后重试' : '账号已切换，请重新操作'); });
  const timer = setTimeout(() => cancel(providerFile ? '附件读取超时，请稍后重试' : '附件下载超时，请稍后重试'), 30_000);
  const work = async () => {
    if (providerFile) {
      await FileSystem.copyAsync({ from: url, to: local });
      return local;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = authenticated ? await getAccessToken() : null;
      operation.assertCurrent();
      if (stopped) return;
      download = FileSystem.createDownloadResumable(url, local, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
      const result = await download.downloadAsync();
      operation.assertCurrent();
      if (stopped) return;
      if (result?.status === 401 && authenticated && attempt === 0 && await refreshAccessToken()) continue;
      if (!result || result.status < 200 || result.status >= 300) throw new Error('附件下载失败，请检查网络或重新登录后重试');
      return result.uri;
    }
  };
  try {
    const uri = await Promise.race([work().finally(async () => {
      if (stopped) await FileSystem.deleteAsync(local, { idempotent: true }).catch(() => {});
    }), interrupted]);
    operation.assertCurrent();
    if (!uri || stopped) return;
    clearTimeout(timer);
    await Sharing.shareAsync(uri, { mimeType: attachment.mimeType, dialogTitle: '打开附件' });
  } finally {
    clearTimeout(timer); sessionStop(); privacyStop();
    await FileSystem.deleteAsync(local, { idempotent: true }).catch(() => {});
  }
}
