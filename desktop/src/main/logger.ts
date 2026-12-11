/**
 * 主进程统一日志缓存（供设置页「日志」查看与复制）。
 */
import { BrowserWindow } from 'electron';
import type { LogEntry } from '../shared/ipc-types';

const MAX_LOGS = 100;
const logs: LogEntry[] = [];

function broadcast() {
  const snapshot = [...logs];
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('logs:changed', snapshot);
    }
  } catch {
    // Tests or headless environments may mock BrowserWindow partially.
  }
}

export function addAppLog(level: LogEntry['level'], message: string): void {
  const text = String(message || '').trim();
  if (!text) return;
  logs.push({ timestamp: Date.now(), level, message: text });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  broadcast();
}

export function getAppLogs(): LogEntry[] {
  return [...logs];
}

export function clearAppLogs(): void {
  logs.length = 0;
  broadcast();
}
