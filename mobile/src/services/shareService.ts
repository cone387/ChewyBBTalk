/**
 * 分享服务模块
 * 负责将 BBTalk 内容组装并调用系统分享接口
 * - 纯文本组装（正文 + 标签）
 * - 图片下载到本地缓存
 * - 平台判断 + 系统分享面板 + 剪贴板降级
 */
import { Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { BBTalk } from '../types';
import { logError } from '../utils/errorHandler';
import { xAlert, xConfirm } from '../utils/crossAlert';
import { createPrivacyOperation } from './privacyOperation';
import { buildImageSource } from '../utils/imageSource';
type PrivacyOperation = ReturnType<typeof createPrivacyOperation>;

/**
 * 组装 BBTalk 的分享文本
 * 格式：正文内容 + 换行 + #标签1 #标签2
 * 纯函数，不包含非图片附件信息
 */
export function buildShareText(item: BBTalk): string {
  let text = item.content;
  if (item.tags.length > 0) {
    text += '\n\n' + item.tags.map(t => `#${t.name}`).join(' ');
  }
  return text;
}

/**
 * 下载远程图片到本地临时目录
 * 返回成功下载的本地 URI 列表（失败的跳过）
 */
export async function downloadImages(urls: string[], operation?: PrivacyOperation): Promise<string[]> {
  const localUris: string[] = [];
  for (const url of urls) {
    if (operation && !operation.isCurrent()) break;
    try {
      const filename = (url.split('?')[0].split('/').pop() || 'image.jpg').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
      const localUri = `${FileSystem.cacheDirectory}share_${Date.now()}_${Math.random().toString(36).slice(2)}_${filename}`;
      const source = buildImageSource(url);
      const result = typeof source !== 'string' && source.headers
        ? await FileSystem.downloadAsync(url, localUri, { headers: source.headers })
        : await FileSystem.downloadAsync(url, localUri);
      if (operation && !operation.isCurrent()) {
        try { await FileSystem.deleteAsync(result.uri || localUri, { idempotent: true }); } catch {}
        break;
      }
      if (result.status === 200) {
        localUris.push(result.uri);
      }
    } catch (e) {
      logError(e, 'downloadImages');
    }
  }
  return localUris;
}

/**
 * 复制文本到剪贴板并显示提示
 */
export async function copyToClipboard(text: string, operation = createPrivacyOperation()): Promise<void> {
  if (!operation.isCurrent()) return;
  await Clipboard.setStringAsync(text);
  if (operation.isCurrent()) xAlert('已复制', '内容已复制到剪贴板');
}

/**
 * 分享 BBTalk 主函数
 * 整合平台判断、图片下载、系统分享面板调用、降级剪贴板复制
 *
 * Web 平台：优先 navigator.share，不可用时直接复制
 * iOS/Android：使用 expo-sharing 分享本地文件（文本+首张图片），失败/取消时降级为剪贴板
 */
export async function shareBBTalk(item: BBTalk): Promise<void> {
  const operation = createPrivacyOperation();
  if (!operation.isCurrent()) return;
  const text = buildShareText(item);

  // 筛选图片附件
  const imageAttachments = item.attachments.filter(a => a.type === 'image');

  try {
    if (Platform.OS === 'web') {
      await shareOnWeb(text, operation);
    } else {
      await shareOnNative(text, imageAttachments.map(a => a.url), operation);
    }
  } catch (e) {
    logError(e, 'shareBBTalk');
    // 最终降级：复制到剪贴板
    await copyToClipboard(text, operation);
  }
}

/**
 * Web 平台分享
 * 优先使用 Web Share API，不可用时直接复制到剪贴板
 */
async function shareOnWeb(text: string, operation: PrivacyOperation): Promise<void> {
  if (!operation.isCurrent()) return;
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (e: any) {
      // 用户取消分享不算错误
      if (e?.name === 'AbortError') {
        return;
      }
      logError(e, 'Web Share API');
    }
  }
  // Web Share API 不可用或调用失败，降级为剪贴板
  await copyToClipboard(text, operation);
}

/**
 * iOS/Android 原生平台分享
 * 有图片时：下载首张图片到本地，使用 expo-sharing 分享文件
 * 无图片或下载失败时：使用 RN Share 分享纯文本
 * 分享失败/取消时：降级为剪贴板复制
 */
async function shareOnNative(text: string, imageUrls: string[], operation: PrivacyOperation): Promise<void> {
  // 尝试下载图片
  let localImageUris: string[] = [];
  if (imageUrls.length > 0) {
    try {
      localImageUris = await downloadImages(imageUrls, operation);
    } catch (e) {
      logError(e, 'download images for share');
    }
  }

  try {
    if (!operation.isCurrent()) return;
    // 有本地图片时，使用 expo-sharing 分享首张图片
    if (localImageUris.length > 0) {
      try {
        const isAvailable = await Sharing.isAvailableAsync();
        if (!operation.isCurrent()) return;
        if (isAvailable) {
          await Sharing.shareAsync(localImageUris[0], {
            dialogTitle: text,
            mimeType: 'image/*',
          });
          return;
        }
      } catch (e) {
        logError(e, 'expo-sharing');
      }
    }

    // 无图片或 expo-sharing 失败，使用 RN Share 分享纯文本
    try {
      if (!operation.isCurrent()) return;
      const result = await Share.share({ message: text });
      if (operation.isCurrent() && result.action === Share.dismissedAction) {
        // 用户取消分享，提供复制选项
        xConfirm('分享', '已取消分享，是否复制到剪贴板？', () => copyToClipboard(text, operation), undefined, { confirmText: '复制' });
      }
    } catch (e) {
      logError(e, 'RN Share');
      // 降级为剪贴板
      await copyToClipboard(text, operation);
    }
  } finally {
    for (const uri of localImageUris) {
      try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch {}
    }
  }
}
