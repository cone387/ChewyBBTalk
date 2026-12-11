/**
 * 独立图片大图预览窗口：按屏幕工作区自适应大小，支持拖拽缩放、最大化、滚轮缩放与平移。
 */
import { BrowserWindow, screen } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { appIconPath } from '../icons';
import { suspendBallForWindow } from './ballWindow';
import type { ImagePreviewPayload } from '../../shared/ipc-types';

let previewWindow: BrowserWindow | null = null;
let currentPayload: ImagePreviewPayload | null = null;

const __dirname = dirname(fileURLToPath(import.meta.url));

export function getPreviewPayload(): ImagePreviewPayload | null {
  return currentPayload;
}

export function showImagePreviewWindow(payload: ImagePreviewPayload): void {
  currentPayload = payload;

  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.setTitle(payload.title || '图片预览');
    previewWindow.webContents.send('preview:image-changed', payload);
    if (previewWindow.isMinimized()) previewWindow.restore();
    previewWindow.show();
    previewWindow.focus();
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  const width = Math.max(480, Math.min(1040, Math.round(area.width * 0.78)));
  const height = Math.max(360, Math.min(760, Math.round(area.height * 0.78)));
  const x = Math.round(area.x + (area.width - width) / 2);
  const y = Math.round(area.y + (area.height - height) / 2);

  previewWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    minWidth: 480,
    minHeight: 360,
    title: payload.title || '图片预览',
    frame: false,
    transparent: false,
    resizable: true,
    maximizable: true,
    alwaysOnTop: false,
    icon: appIconPath(),
    skipTaskbar: false,
    show: false,
    backgroundColor: '#111318',
    roundedCorners: true,
    webPreferences: {
      preload: resolve(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  suspendBallForWindow(previewWindow);
  previewWindow.once('ready-to-show', () => {
    previewWindow?.show();
    previewWindow?.focus();
  });

  previewWindow.on('closed', () => {
    previewWindow = null;
    currentPayload = null;
  });

  if (process.env['ELECTRON_RENDERER_URL']) {
    void previewWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/preview/index.html`);
  } else {
    void previewWindow.loadFile(resolve(__dirname, '../renderer/preview/index.html'));
  }
}

export function closeImagePreviewWindow(): void {
  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.close();
  }
}
