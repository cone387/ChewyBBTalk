/**
 * 全局快捷键（支持配置、重新注册与冲突检测）。
 */
import { globalShortcut } from 'electron';
import { getBallWindow } from './windows/ballWindow';
import { showComposeWindow, isComposeVisible, hideComposeWindow } from './windows/composeWindow';
import { addAppLog } from './logger';
import type { HotkeyConfig, HotkeyStatus } from '../shared/ipc-types';

export const DEFAULT_HOTKEYS: HotkeyConfig = {
  toggleCompose: 'Alt+B',
  toggleBall: 'CommandOrControl+Shift+B',
  newBBTalk: 'CommandOrControl+Shift+N',
};

let currentConfig: HotkeyConfig = { ...DEFAULT_HOTKEYS };
let currentStatus: HotkeyStatus = { toggleCompose: true, toggleBall: true, newBBTalk: true };

function tryRegister(accelerator: string, label: string, handler: () => void): boolean {
  const key = accelerator.trim();
  if (!key) return false;
  try {
    const result = globalShortcut.register(key, handler);
    // Some test mocks return undefined; treat only explicit false as failure.
    const ok = result !== false;
    if (!ok) addAppLog('warn', `快捷键「${label}」(${key}) 已被其他应用占用`);
    return ok;
  } catch (error) {
    addAppLog('warn', `快捷键「${label}」(${key}) 注册失败：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export function registerHotkeys(config?: Partial<HotkeyConfig>): HotkeyStatus {
  currentConfig = {
    toggleCompose: config?.toggleCompose?.trim() || DEFAULT_HOTKEYS.toggleCompose,
    toggleBall: config?.toggleBall?.trim() || DEFAULT_HOTKEYS.toggleBall,
    newBBTalk: config?.newBBTalk?.trim() || DEFAULT_HOTKEYS.newBBTalk,
  };

  const toggleBall = tryRegister(currentConfig.toggleBall, '切换悬浮球', () => {
    const win = getBallWindow();
    if (!win) return;
    if (win.isVisible()) win.hide();
    else win.show();
  });

  const newBBTalk = tryRegister(currentConfig.newBBTalk, '新建碎碎念', () => {
    showComposeWindow();
  });

  const toggleCompose = tryRegister(currentConfig.toggleCompose, '打开编辑框', () => {
    if (isComposeVisible()) {
      hideComposeWindow();
    } else {
      showComposeWindow();
    }
  });

  currentStatus = { toggleCompose, toggleBall, newBBTalk };
  return currentStatus;
}

export function reregisterHotkeys(config?: Partial<HotkeyConfig>): HotkeyStatus {
  unregisterHotkeys();
  return registerHotkeys(config);
}

export function getHotkeyConfig(): HotkeyConfig {
  return { ...currentConfig };
}

export function getHotkeyStatus(): HotkeyStatus {
  return { ...currentStatus };
}

export function unregisterHotkeys() {
  globalShortcut.unregisterAll();
}
