/**
 * Compose 相关 IPC：打开/关闭窗口、发布 BBTalk、草稿读写。
 */
import { ipcMain, dialog, app, BrowserWindow, Notification } from 'electron';
import { showComposeWindow, hideComposeWindow, isComposeVisible, resizeComposeWindow } from '../windows/composeWindow';
import { showLoginWindow, hideLoginWindow } from '../windows/loginWindow';
import { showSettingsWindow, hideSettingsWindow } from '../windows/settingsWindow';
import { showImagePreviewWindow, closeImagePreviewWindow, getPreviewPayload } from '../windows/imagePreviewWindow';
import { isBallUserVisible, setBallUserVisible } from '../windows/ballWindow';
import { refreshTrayMenu } from '../tray';
import { store } from '../store';
import { assertSession, submissionSnapshot, publishSubmission, recoverSubmission, forgetSubmission } from '../submissions';
import type { DesktopPreferences, LogEntry, SubmissionPayload, SubmissionSession } from '../../shared/ipc-types';
import { listUploads, stageUpload, retryUpload, removeUpload, clearUploads, previewUpload } from '../uploads';
import { normalizeServer, getApiUrl, logout, getAuthState, authEvents, authenticatedFetch, getSubmissionSession } from '../auth';
import { cancelBrowserLogin } from '../browserAuth';
import { getComposeWindow } from '../windows/composeWindow';
import { DEFAULT_HOTKEYS, getHotkeyStatus, reregisterHotkeys } from '../hotkey';
import { addAppLog, clearAppLogs, getAppLogs } from '../logger';

function readPreferences(): DesktopPreferences {
  const general = store.get('general') || { autoStart: false, notifyOnPublish: true, webUrl: 'https://bbtalk.space' };
  const hotkey = store.get('hotkey') || DEFAULT_HOTKEYS;
  const ball = store.get('ball');
  return {
    autoStart: Boolean(general.autoStart),
    submitShortcut: general.submitShortcut === 'mod+enter' ? 'mod+enter' : 'enter',
    autoHideAfterPublish: Boolean(general.autoHideAfterPublish),
    notifyOnPublish: Boolean(general.notifyOnPublish),
    ballVisible: ball?.visible !== false && isBallUserVisible(),
    hotkeys: {
      toggleCompose: hotkey.toggleCompose || DEFAULT_HOTKEYS.toggleCompose,
      toggleBall: hotkey.toggleBall || DEFAULT_HOTKEYS.toggleBall,
      newBBTalk: hotkey.newBBTalk || DEFAULT_HOTKEYS.newBBTalk,
    },
    hotkeyStatus: getHotkeyStatus(),
  };
}

function broadcastPreferences(prefs: DesktopPreferences) {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('settings:preferences-changed', prefs);
    }
  } catch { /* ignore in partial mocks */ }
}

export function registerComposeIpc() {
  ipcMain.handle('settings:get-version', () => app.getVersion());
  ipcMain.handle('settings:get-preferences', () => readPreferences());
  ipcMain.handle('settings:update-preferences', (_, patch: Partial<Omit<DesktopPreferences, 'hotkeyStatus'>>) => {
    const general = { ...(store.get('general') || { autoStart: false, notifyOnPublish: true, webUrl: getApiUrl() }) };
    if (typeof patch.autoStart === 'boolean') {
      general.autoStart = patch.autoStart;
      try {
        if (typeof app.setLoginItemSettings === 'function') {
          app.setLoginItemSettings({ openAtLogin: patch.autoStart });
        }
      } catch (error) {
        addAppLog('warn', `设置开机自启失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (patch.submitShortcut === 'enter' || patch.submitShortcut === 'mod+enter') {
      general.submitShortcut = patch.submitShortcut;
    }
    if (typeof patch.autoHideAfterPublish === 'boolean') {
      general.autoHideAfterPublish = patch.autoHideAfterPublish;
    }
    if (typeof patch.notifyOnPublish === 'boolean') {
      general.notifyOnPublish = patch.notifyOnPublish;
    }
    store.set('general', general);

    if (typeof patch.ballVisible === 'boolean') {
      setBallUserVisible(patch.ballVisible);
      store.set('ball.visible', patch.ballVisible);
      refreshTrayMenu();
    }

    if (patch.hotkeys) {
      const prev = store.get('hotkey') || DEFAULT_HOTKEYS;
      const nextHotkeys = {
        toggleCompose: patch.hotkeys.toggleCompose?.trim() || prev.toggleCompose || DEFAULT_HOTKEYS.toggleCompose,
        toggleBall: patch.hotkeys.toggleBall?.trim() || prev.toggleBall || DEFAULT_HOTKEYS.toggleBall,
        newBBTalk: patch.hotkeys.newBBTalk?.trim() || prev.newBBTalk || DEFAULT_HOTKEYS.newBBTalk,
      };
      store.set('hotkey', nextHotkeys);
      reregisterHotkeys(nextHotkeys);
    }

    const updated = readPreferences();
    broadcastPreferences(updated);
    return updated;
  });
  ipcMain.handle('logs:list', () => getAppLogs());
  ipcMain.handle('logs:add', (_, level: LogEntry['level'], message: string) => addAppLog(level, message));
  ipcMain.handle('logs:clear', () => clearAppLogs());
  ipcMain.handle('compose:list-tags', async () => {
    const session = getSubmissionSession();
    if (!session) return [];
    try {
      const response = await authenticatedFetch('/api/v1/bbtalk/tags', { method: 'GET' }, session.generation);
      if (!response.ok) return [];
      const data = await response.json().catch(() => []);
      if (!Array.isArray(data)) return [];
      return data
        .map((item: unknown) => (typeof item === 'string' ? item : (item as { name?: string })?.name))
        .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
    } catch {
      return [];
    }
  });
  ipcMain.handle('compose:notify-publish', (_, message: string) => {
    if (!store.get('general.notifyOnPublish')) return;
    try {
      if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
        new Notification({ title: 'BBTalk', body: message || '碎碎念已发布' }).show();
      }
    } catch { /* ignore notification errors */ }
  });
  ipcMain.handle('compose:open-image-preview', async (_, session: SubmissionSession, id: string, title?: string) => {
    const data = await previewUpload(session, id);
    showImagePreviewWindow({
      bytes: data.bytes,
      mimeType: data.mimeType,
      title: title || '图片预览',
    });
  });
  ipcMain.handle('preview:get-image', () => getPreviewPayload());
  ipcMain.handle('preview:close', () => closeImagePreviewWindow());
  ipcMain.handle('uploads:list', (_, session) => listUploads(session));
  ipcMain.handle('uploads:stage', (_, session, file) => stageUpload(session, file));
  ipcMain.handle('uploads:retry', (_, session, id) => retryUpload(session, id));
  ipcMain.handle('uploads:remove', (_, session, id) => removeUpload(session, id));
  ipcMain.handle('uploads:clear', (_, session) => clearUploads(session));
  ipcMain.handle('uploads:preview', (_, session, id) => previewUpload(session, id));
  ipcMain.handle('compose:get-pinned', () => store.get('compose.pinned') ?? false);
  ipcMain.handle('compose:set-pinned', (_, value: boolean) => {
    store.set('compose.pinned', Boolean(value)); getComposeWindow()?.setAlwaysOnTop(Boolean(value));
  });
  ipcMain.handle('settings:save-server', (_, value: string) => {
    const url = normalizeServer(value);
    if (url !== getApiUrl()) { cancelBrowserLogin(); logout(); store.set('auth', { apiUrl: url, email: '', displayName: '' }); }
    store.set('general.webUrl', url);
    authEvents.emit('change', getAuthState());
  });
  ipcMain.handle('compose:show', (_, ballX?: number, ballY?: number) => {
    showComposeWindow(ballX, ballY);
  });

  ipcMain.handle('compose:hide', () => {
    hideComposeWindow();
  });

  ipcMain.handle('compose:toggle', (_, ballX?: number, ballY?: number) => {
    if (isComposeVisible()) {
      hideComposeWindow();
    } else {
      showComposeWindow(ballX, ballY);
    }
  });

  ipcMain.handle('compose:submission-snapshot', () => submissionSnapshot());
  ipcMain.handle('compose:publish-submission', (_, session: SubmissionSession, payload: SubmissionPayload) => publishSubmission(session, payload));
  ipcMain.handle('compose:recover-submission', (_, session: SubmissionSession, retry: boolean) => recoverSubmission(session, retry));
  ipcMain.handle('compose:forget-submission', (_, session: SubmissionSession, key: string) => forgetSubmission(session, key));
  ipcMain.handle('compose:get-draft', (_, session: SubmissionSession) => {
    assertSession(session);
    return store.get('compose.drafts')?.[session.scope] ?? '';
  });
  ipcMain.handle('compose:save-draft', (_, draft: string, session: SubmissionSession) => {
    assertSession(session);
    store.set('compose.drafts', { ...store.get('compose.drafts'), [session.scope]: draft });
  });
  ipcMain.handle('compose:clear-draft', (_, session: SubmissionSession) => {
    assertSession(session);
    const drafts = { ...store.get('compose.drafts') };
    delete drafts[session.scope];
    store.set('compose.drafts', drafts);
  });

  ipcMain.handle('compose:get-api-url', () => {
    return store.get('auth.apiUrl') ?? 'https://bbtalk.space';
  });

  ipcMain.handle('compose:resize', (_, width: number, height: number) => {
    resizeComposeWindow(width, height);
  });

  ipcMain.handle('compose:get-visibility', () => {
    return store.get('compose.visibility') ?? 'private';
  });

  ipcMain.handle('compose:set-visibility', (_, visibility: string) => {
    store.set('compose.visibility', visibility as 'public' | 'private');
  });

  ipcMain.handle('compose:open-file-dialog', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled) return [];
    return result.filePaths;
  });

  ipcMain.handle('login:show', () => {
    showLoginWindow();
  });

  ipcMain.handle('login:hide', () => {
    hideLoginWindow();
  });

  ipcMain.handle('settings:show', () => {
    showSettingsWindow();
  });

  ipcMain.handle('settings:hide', () => {
    hideSettingsWindow();
  });
}
