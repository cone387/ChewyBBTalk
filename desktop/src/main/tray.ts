/**
 * 系统托盘。
 */
import { Tray, Menu, nativeImage, app, shell } from 'electron';
import { showComposeWindow, hideComposeWindow, isComposeVisible } from './windows/composeWindow';
import { showSettingsWindow } from './windows/settingsWindow';
import { isBallUserVisible, setBallUserVisible } from './windows/ballWindow';
import { store } from './store';
import { appIconPath } from './icons';
import { getUpdateState, installUpdate, onUpdateStateChange } from './updater';

let tray: Tray | null = null;
let offUpdateListener: (() => void) | null = null;

function buildMenu() {
  const ballVisible = isBallUserVisible();
  const updateState = getUpdateState();
  const items: Electron.MenuItemConstructorOptions[] = [];

  if (updateState.status === 'downloaded') {
    items.push(
      {
        label: updateState.version ? `重启以更新 (v${updateState.version})` : '重启以更新',
        click: () => { void installUpdate(); },
      },
      { type: 'separator' },
    );
  }

  items.push(
    { label: '新建碎碎念', click: () => showComposeWindow() },
    {
      label: ballVisible ? '隐藏悬浮球' : '显示悬浮球',
      click: () => {
        const next = !isBallUserVisible();
        setBallUserVisible(next);
        store.set('ball.visible', next);
        refreshTrayMenu();
      },
    },
    {
      label: '打开 Web 端',
      click: () => {
        const url = store.get('auth.apiUrl') || store.get('general.webUrl') || 'https://bbtalk.cone387.top';
        void shell.openExternal(url);
      },
    },
    { type: 'separator' },
    { label: '设置', click: () => showSettingsWindow() },
    { type: 'separator' },
    { label: '退出', click: () => { (app as any)._isQuitting = true; app.quit(); } },
  );

  return Menu.buildFromTemplate(items);
}

export function refreshTrayMenu() {
  if (!tray) return;
  const updateState = getUpdateState();
  tray.setToolTip(
    updateState.status === 'downloaded'
      ? `BBTalk · ${updateState.version ? `v${updateState.version} ` : ''}更新已就绪`
      : 'BBTalk',
  );
  tray.setContextMenu(buildMenu());
}

export function createTray() {
  const iconPath = appIconPath(process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');

  let icon = nativeImage.createFromPath(iconPath);
  icon = icon.resize({ width: process.platform === 'darwin' ? 22 : 16, height: process.platform === 'darwin' ? 22 : 16 });
  if (process.platform === 'darwin') icon.setTemplateImage(true);

  tray = new Tray(icon);
  refreshTrayMenu();
  offUpdateListener?.();
  offUpdateListener = onUpdateStateChange(() => refreshTrayMenu());

  // 左键点击切换 Compose 显隐
  tray.on('click', () => {
    if (isComposeVisible()) hideComposeWindow();
    else showComposeWindow();
  });
}
