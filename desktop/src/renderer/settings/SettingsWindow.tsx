/**
 * 独立设置窗口 — 侧边栏导航 + 分组卡片内容区
 */
import { useEffect, useState } from 'react';
import type { AuthState, DesktopPreferences, LogEntry, UpdateState } from '../../shared/ipc-types';
import logoUrl from '../../../resources/icon.png';
import { GeneralTab, type HotkeyField } from './components/GeneralTab';
import { AccountTab } from './components/AccountTab';
import { LogsTab } from './components/LogsTab';
import { AboutTab } from './components/AboutTab';

type NavKey = 'general' | 'account' | 'logs' | 'about';

const DEFAULT_PREFS: DesktopPreferences = {
  autoStart: false,
  submitShortcut: 'enter',
  autoHideAfterPublish: false,
  notifyOnPublish: false,
  ballVisible: true,
  hotkeys: {
    toggleCompose: 'Alt+B',
    toggleBall: 'CommandOrControl+Shift+B',
    newBBTalk: 'CommandOrControl+Shift+N',
  },
  hotkeyStatus: { toggleCompose: true, toggleBall: true, newBBTalk: true },
};

const NAV_META: Record<NavKey, { title: string; subtitle: string }> = {
  general: { title: '通用设置', subtitle: '服务器连接、行为习惯与全局快捷键' },
  account: { title: '账号与连接', subtitle: '登录状态、会话管理与网页端入口' },
  logs: { title: '运行日志', subtitle: '查看、筛选与导出客户端诊断记录' },
  about: { title: '关于 BBTalk', subtitle: '版本信息与自动更新' },
};

function eventToAccelerator(e: React.KeyboardEvent): string | null {
  const key = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (!parts.length) return null;
  const normalized = key.length === 1 ? key.toUpperCase() : key;
  parts.push(normalized);
  return parts.join('+');
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`;
}

export function SettingsWindow() {
  const [activeNav, setActiveNav] = useState<NavKey>('general');
  const [apiUrl, setApiUrl] = useState('');
  const [loggedIn, setLoggedIn] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [authState, setAuthState] = useState<AuthState | null>(null);
  const [version, setVersion] = useState('');
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' });
  const [prefs, setPrefs] = useState<DesktopPreferences>(DEFAULT_PREFS);
  const [recordingHotkey, setRecordingHotkey] = useState<HotkeyField | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [copiedLogs, setCopiedLogs] = useState(false);

  // Esc closes settings window (unless recording a hotkey)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (recordingHotkey) {
          setRecordingHotkey(null);
          return;
        }
        e.preventDefault();
        void window.desktop.settings.hide();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [recordingHotkey]);

  useEffect(() => {
    const off = window.desktop.updates.onChanged(setUpdateState);
    void window.desktop.updates.getState().then(setUpdateState);
    return off;
  }, []);

  useEffect(() => {
    void window.desktop.compose.getApiUrl().then(setApiUrl);
    void window.desktop.settings.getVersion().then(setVersion);
    void window.desktop.settings.getPreferences?.().then((p) => { if (p) setPrefs(p); }).catch(() => {});
    const offPrefs = window.desktop.settings.onPreferencesChanged?.((p) => { if (p) setPrefs(p); });
    const update = (state: AuthState) => {
      setAuthState(state);
      setLoggedIn(state.status === 'authenticated' || state.status === 'offline');
    };
    void window.desktop.auth.getState().then(update);
    const offAuth = window.desktop.auth.onStateChanged(update);
    return () => { offAuth(); offPrefs?.(); };
  }, []);

  // Load & subscribe logs when logs tab is active
  useEffect(() => {
    if (activeNav !== 'logs') return;
    let active = true;
    const readLocalLogs = (): LogEntry[] => {
      try {
        const stored = localStorage.getItem('__bbtalk_logs');
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    };
    const mergeLogs = (mainLogs: LogEntry[]) => {
      if (!active) return;
      const localLogs = readLocalLogs();
      const combined = [...mainLogs, ...localLogs].sort((a, b) => a.timestamp - b.timestamp);
      setLogs(combined);
    };
    if (window.desktop.settings.getLogs) {
      void window.desktop.settings.getLogs().then(mergeLogs).catch(() => mergeLogs([]));
    } else {
      mergeLogs([]);
    }
    const off = window.desktop.settings.onLogsChanged?.((mainLogs) => mergeLogs(mainLogs));
    return () => { active = false; off?.(); };
  }, [activeNav]);

  const updatePref = async (patch: Partial<Omit<DesktopPreferences, 'hotkeyStatus'>>) => {
    try {
      const next = await window.desktop.settings.updatePreferences?.(patch);
      if (next) setPrefs(next);
    } catch { /* ignore */ }
  };

  const handleSave = async () => {
    setSaveError('');
    setSaved(false);
    try {
      await window.desktop.settings.saveServer(apiUrl);
      setApiUrl(await window.desktop.compose.getApiUrl());
      setSaved(true);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : '保存失败');
    }
  };

  const handleLogout = async () => {
    await window.desktop.auth.logout();
    setLoggedIn(false);
  };

  const handleCheckUpdate = async () => {
    try {
      if (updateState.status === 'downloaded') await window.desktop.updates.install();
      else if (updateState.status === 'available') await window.desktop.updates.download();
      else await window.desktop.updates.check();
    } catch {
      setUpdateState({ status: 'error', message: '更新操作失败，请重试。' });
    }
  };

  const handleClearLogs = () => {
    localStorage.removeItem('__bbtalk_logs');
    void window.desktop.settings.clearLogs?.();
    setLogs([]);
  };

  const handleCopyLogs = async () => {
    const text = logs
      .map((l) => `[${formatTime(l.timestamp)}] [${l.level.toUpperCase()}] ${l.message}`)
      .join('\n');
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedLogs(true);
      window.setTimeout(() => setCopiedLogs(false), 1800);
    } catch { /* ignore */ }
  };

  const handleHotkeyKeyDown = (field: HotkeyField, e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (recordingHotkey !== field) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      setRecordingHotkey(null);
      return;
    }
    const accelerator = eventToAccelerator(e);
    if (!accelerator) return;
    setRecordingHotkey(null);
    void updatePref({ hotkeys: { ...prefs.hotkeys, [field]: accelerator } });
  };

  const currentMeta = NAV_META[activeNav];
  const sidebarAccountText = loggedIn
    ? authState?.username || '已登录'
    : '未登录';

  return (
    <div className="settings-root">
      <div className="settings-layout">
        {/* Left sidebar */}
        <aside className="settings-sidebar">
          <div className="settings-brand">
            <img src={logoUrl} alt="" width="20" height="20" className="settings-brand-icon" />
            <div className="settings-brand-text">
              <span className="settings-brand-name">BBTalk</span>
              <span className="settings-brand-tag">设置</span>
            </div>
          </div>

          <nav className="settings-nav" aria-label="设置分类">
            <button
              type="button"
              className={`settings-nav-item ${activeNav === 'general' ? 'active' : ''}`}
              onClick={() => setActiveNav('general')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="8" r="2.2" />
                <path d="M8 2v1.8M8 12.2V14M2 8h1.8M12.2 8H14M3.8 3.8l1.3 1.3M10.9 10.9l1.3 1.3M12.2 3.8l-1.3 1.3M5.1 10.9l-1.3 1.3" />
              </svg>
              <span>通用</span>
            </button>

            <button
              type="button"
              className={`settings-nav-item ${activeNav === 'account' ? 'active' : ''}`}
              onClick={() => setActiveNav('account')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="5.5" r="2.8" />
                <path d="M2.8 13.8c0-2.7 2.3-4.6 5.2-4.6s5.2 1.9 5.2 4.6" />
              </svg>
              <span>账号</span>
            </button>

            <button
              type="button"
              className={`settings-nav-item ${activeNav === 'logs' ? 'active' : ''}`}
              onClick={() => setActiveNav('logs')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 4h11M2.5 8h8M2.5 12h5.5" />
              </svg>
              <span>日志</span>
            </button>

            <button
              type="button"
              className={`settings-nav-item ${activeNav === 'about' ? 'active' : ''}`}
              onClick={() => setActiveNav('about')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 5.2v3.3M8 10.8v.4" />
              </svg>
              <span>关于</span>
              {updateState.status === 'downloaded' && (
                <span className="settings-nav-dot" title="有新版本可安装" aria-label="可更新" />
              )}
            </button>
          </nav>

          <div className="settings-sidebar-footer">
            <button
              type="button"
              className="settings-sidebar-status"
              onClick={() => setActiveNav('account')}
              title={sidebarAccountText}
            >
              <span className={`settings-mini-dot ${loggedIn ? 'active' : ''}`} />
              <span className="settings-sidebar-user">{sidebarAccountText}</span>
            </button>
            {version && <span className="settings-sidebar-version">v{version}</span>}
          </div>
        </aside>

        {/* Right main panel */}
        <div className="settings-main">
          <header className="settings-titlebar">
            <div className="settings-title-group">
              <h1 className="settings-title">{currentMeta.title}</h1>
              <span className="settings-subtitle">{currentMeta.subtitle}</span>
            </div>
            <div className="settings-titlebar-spacer" />
            <button
              type="button"
              className="settings-close-btn"
              onClick={() => window.desktop.settings.hide()}
              aria-label="关闭"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6" />
              </svg>
            </button>
          </header>

          <main className="settings-content">
            {activeNav === 'general' && (
              <GeneralTab
                apiUrl={apiUrl}
                onApiUrlChange={(val) => {
                  setApiUrl(val);
                  if (saved) setSaved(false);
                  if (saveError) setSaveError('');
                }}
                saved={saved}
                saveError={saveError}
                onSaveServer={() => { void handleSave(); }}
                prefs={prefs}
                onUpdatePref={(patch) => { void updatePref(patch); }}
                recordingHotkey={recordingHotkey}
                onToggleRecordHotkey={(field) => setRecordingHotkey(recordingHotkey === field ? null : field)}
                onHotkeyKeyDown={handleHotkeyKeyDown}
                onCancelRecordHotkey={() => setRecordingHotkey(null)}
              />
            )}

            {activeNav === 'account' && (
              <AccountTab
                authState={authState}
                loggedIn={loggedIn}
                apiUrl={apiUrl}
                onLogout={() => { void handleLogout(); }}
                onLogin={() => { void window.desktop.login.show(); }}
                onOpenWeb={() => { void window.desktop.shell?.openExternal?.(apiUrl || 'https://bbtalk.cone387.top'); }}
              />
            )}

            {activeNav === 'logs' && (
              <LogsTab
                logs={logs}
                copiedLogs={copiedLogs}
                onCopyLogs={() => { void handleCopyLogs(); }}
                onClearLogs={handleClearLogs}
                formatTime={formatTime}
              />
            )}

            {activeNav === 'about' && (
              <AboutTab
                logoUrl={logoUrl}
                version={version}
                updateState={updateState}
                onCheckUpdate={() => { void handleCheckUpdate(); }}
                onOpenReleases={() => {
                  void window.desktop.shell.openExternal('https://github.com/cone387/ChewyBBTalk/releases/tag/desktop-stable');
                }}
              />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
