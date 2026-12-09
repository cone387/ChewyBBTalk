import { normalizeAttachmentUrl } from '../attachmentUrl';
import { createFileRequest } from '../fileRequest';
import { Platform } from 'react-native';
import { getApiBaseUrl } from '../../config';
import type { Attachment } from '../../types';

function transformAttachment(data: any): Attachment {
  // file_url 对本地存储返回的是存储路径（非 URL），需要用 preview_url
  // preview_url 的 host 可能是后端内网地址，需要替换成用户配置的 apiBaseUrl
  const rawUrl = data.preview_url || data.download_url || data.url || data.file || '';
  let url = rawUrl;

  if (url) {
    const apiBase = getApiBaseUrl();
    if (url.startsWith('/')) {
      // 相对路径：拼接 apiBase
      url = apiBase + url;
    } else if (url.startsWith('http://') || url.startsWith('https://')) {
      // 绝对 URL：替换 host 为用户配置的 apiBase（防止后端返回内网/localhost 地址）
      try {
        const parsed = new URL(url);
        const base = new URL(apiBase);
        if (/^\/api\/v1\/attachments\/files\/[^/]+\/(preview|download|content)\/?$/.test(parsed.pathname)) {
          parsed.protocol = base.protocol;
          parsed.host = base.host;
          parsed.port = base.port;
          url = parsed.toString();
        }
      } catch {}
    } else {
      // 裸路径（如 "2026/05/05/xxx.jpg"）：不是可访问 URL，跳过
      url = '';
    }
  }

  let type = data.media_type || data.type || 'file';
  const mimeType = data.mime_type || '';
  if (!data.media_type && !data.type && mimeType) {
    if (mimeType.startsWith('image/')) type = 'image';
    else if (mimeType.startsWith('video/')) type = 'video';
    else if (mimeType.startsWith('audio/')) type = 'audio';
  }

  return {
    uid: data.uid || data.id || '',
    url: normalizeAttachmentUrl(url, getApiBaseUrl()),
    type,
    filename: data.filename || data.original_name,
    originalFilename: data.original_filename || data.original_name,
    fileSize: data.file_size || data.size,
    mimeType,
  };
}

const STANDARD_UPLOAD_TIMEOUT_MS = 60_000;
const HEAVY_UPLOAD_TIMEOUT_MS = 180_000;
const HEAVY_UPLOAD_SIZE_BYTES = 5 * 1024 * 1024;

export function uploadTimeoutForMedia(mimeType: string, size?: number): number {
  if (mimeType.startsWith('video/') || (typeof size === 'number' && size > HEAVY_UPLOAD_SIZE_BYTES)) {
    return HEAVY_UPLOAD_TIMEOUT_MS;
  }
  return STANDARD_UPLOAD_TIMEOUT_MS;
}

export const attachmentApi = {
  async upload(uri: string, fileName: string, mimeType: string, options?: { signal?: AbortSignal; size?: number }): Promise<Attachment> {
    const operation = createFileRequest();
    // Web 平台：RN 风格的 { uri, name, type } 对象不被浏览器 FormData 识别，
    // 会被 toString() 成 "[object Object]"。需要先 fetch 成 Blob 再用 File 包装。
    if (Platform.OS === 'web') {
      const resp = await fetch(uri, options?.signal ? { signal: options.signal } : undefined);
      const blob = await resp.blob();
      operation.assertCurrent();
      const file = new File([blob], fileName, { type: mimeType || blob.type });
      return this.uploadFile(file, { signal: options?.signal, size: options?.size ?? blob.size });
    }

    const formData = new FormData();

    formData.append('file', {
      uri,
      name: fileName,
      type: mimeType,
    } as any);
    formData.append('is_public', 'false');

    const timeoutMs = uploadTimeoutForMedia(mimeType, options?.size);
    const data = await operation.request(
      '/api/v1/attachments/files',
      { method: 'POST', body: formData, ...(options?.signal ? { signal: options.signal } : {}) },
      response => response.json(),
      timeoutMs,
      '上传失败',
      `上传超时（${Math.round(timeoutMs / 1000)}秒），附件仍保留，请检查网络或文件大小后重试`
    );
    operation.assertCurrent();
    return transformAttachment(data);
  },

  /** Web-only: upload a File/Blob object directly */
  async uploadFile(file: File, options?: { signal?: AbortSignal; size?: number }): Promise<Attachment> {
    const operation = createFileRequest();
    const formData = new FormData();
    formData.append('file', file, file.name || 'upload');
    formData.append('is_public', 'false');

    const timeoutMs = uploadTimeoutForMedia(file.type || '', options?.size ?? file.size);
    const data = await operation.request(
      '/api/v1/attachments/files',
      { method: 'POST', body: formData, ...(options?.signal ? { signal: options.signal } : {}) },
      response => response.json(),
      timeoutMs,
      '上传失败',
      `上传超时（${Math.round(timeoutMs / 1000)}秒），附件仍保留，请检查网络或文件大小后重试`
    );
    operation.assertCurrent();
    return transformAttachment(data);
  },
};
