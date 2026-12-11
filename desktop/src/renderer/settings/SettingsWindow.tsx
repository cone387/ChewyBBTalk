/**
 * 独立设置窗口 — 左侧导航 + 右侧内容
 */
import { useEffect, useState } from 'react';
import type { AuthState, DesktopPreferences, HotkeyConfig, LogEntry, UpdateState } from '../../shared/ipc-types';
import logoUrl from '../../../resources/icon.png';

type NavKey = 'general' | 'account' | 'logs' | 'about';
type HotkeyField = keyof HotkeyConfig;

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
    void window.desktop.settings.getPreferences?.().then(p => { if (p) setPrefs(p); }).catch(() => {});
    const offPrefs = window.desktop.settings.onPreferencesChanged?.(p => { if (p) setPrefs(p); });
    const update = (state: AuthState) => { setAuthState(state); setLoggedIn(state.status === 'authenticated' || state.status === 'offline'); };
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
    const off = window.desktop.settings.onLogsChanged?.(mainLogs => mergeLogs(mainLogs));
    return () => { active = false; off?.(); };
  }, [activeNav]);

  const updatePref = async (patch: Partial<Omit<DesktopPreferences, 'hotkeyStatus'>>) => {
    try {
      const next = await window.desktop.settings.updatePreferences?.(patch);
      if (next) setPrefs(next);
    } catch { /* ignore */ }
  };

  const handleSave = async () => {
    setSaveError(''); setSaved(false);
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
    const text = logs.map(l => `[${formatTime(l.timestamp)}] [${l.level.toUpperCase()}] ${l.message}`).join('\n');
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

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`;
  };

  const hotkeyRows: Array<{ field: HotkeyField; label: string }> = [
    { field: 'toggleCompose', label: '打开编辑框' },
    { field: 'toggleBall', label: '显示/隐藏悬浮球' },
    { field: 'newBBTalk', label: '新建碎碎念' },
  ];

  return (
    <div className="settings-root">
      <header className="settings-titlebar">
        <span className="settings-title">设置</span>
        <div className="settings-titlebar-spacer" />
        <button className="settings-close-btn" onClick={() => window.desktop.settings.hide()} aria-label="关闭">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M2 2l8 8M10 2l-8 8" />
          </svg>
        </button>
      </header>

      <div className="settings-layout">
        {/* Left nav */}
        <nav className="settings-nav">
          <button className={`settings-nav-item ${activeNav === 'general' ? 'active' : ''}`} onClick={() => setActiveNav('general')}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="7" cy="7" r="2" />
              <path d="M7 1.5v2M7 10.5v2M1.5 7h2M10.5 7h2M3 3l1.4 1.4M9.6 9.6l1.4 1.4M11 3l-1.4 1.4M4.4 9.6L3 11" />
            </svg>
            <span>通用</span>
          </button>
          <button className={`settings-nav-item ${activeNav === 'account' ? 'active' : ''}`} onClick={() => setActiveNav('account')}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="7" cy="5" r="3" />
              <path d="M2 13c0-2.8 2.2-5 5-5s5 2.2 5 5" />
            </svg>
            <span>账号</span>
          </button>
          <button className={`settings-nav-item ${activeNav === 'logs' ? 'active' : ''}`} onClick={() => setActiveNav('logs')}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 3h10M2 7h7M2 11h5" />
            </svg>
            <span>日志</span>
          </button>
          <button className={`settings-nav-item ${activeNav === 'about' ? 'active' : ''}`} onClick={() => setActiveNav('about')}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="7" cy="7" r="5.5" />
              <path d="M7 4v3M7 9.5v.5" />
            </svg>
            <span>关于</span>
            {updateState.status === 'downloaded' && <span className="settings-nav-dot" title="有新版本可安装" aria-label="可更新" />}
          </button>
        </nav>

        {/* Right content */}
        <div className="settings-content">
          {activeNav === 'general' && (
            <div className="settings-pane">
              <div className="settings-field">
                <label className="settings-label">API 地址</label>
                <input
                  className="settings-input"
                  value={apiUrl}
                  onChange={(e) => { setApiUrl(e.target.value); if (saved) setSaved(false); if (saveError) setSaveError(''); }}
                  placeholder="https://bbtalk.cone387.top"
                />
              </div>
              <button className="settings-save-btn" onClick={handleSave}>
                {saved ? '已保存 ✓' : '保存设置'}
              </button>
              {saveError && <p role="alert">{saveError}</p>}
              <p className="settings-help">更换服务器后需要重新登录，原服务器草稿会保留。</p>

              <div className="settings-divider" />

              <div className="settings-field">
                <label className="settings-label">行为与习惯</label>
                <label className="settings-toggle-row">
                  <span>开机自动启动</span>
                  <input type="checkbox" checked={prefs.autoStart} onChange={(e) => { void updatePref({ autoStart: e.target.checked }); }} />
                </label>
                <label className="settings-toggle-row">
                  <span>显示桌面悬浮球</span>
                  <input type="checkbox" checked={prefs.ballVisible} onChange={(e) => { void updatePref({ ballVisible: e.target.checked }); }} />
                </label>
                <label className="settings-toggle-row">
                  <span>发布后自动收起编辑框</span>
                  <input type="checkbox" checked={prefs.autoHideAfterPublish} onChange={(e) => { void updatePref({ autoHideAfterPublish: e.target.checked }); }} />
                </label>
                <label className="settings-toggle-row">
                  <span>发布成功系统通知</span>
                  <input type="checkbox" checked={prefs.notifyOnPublish} onChange={(e) => { void updatePref({ notifyOnPublish: e.target.checked }); }} />
                </label>
                <div className="settings-toggle-row">
                  <span>发布快捷键</span>
                  <div className="settings-segmented" role="group" aria-label="发布快捷键">
                    <button
                      type="button"
                      className={`settings-seg-btn ${prefs.submitShortcut === 'enter' ? 'active' : ''}`}
                      aria-pressed={prefs.submitShortcut === 'enter'}
                      onClick={() => { void updatePref({ submitShortcut: 'enter' }); }}
                    >Enter</button>
                    <button
                      type="button"
                      className={`settings-seg-btn ${prefs.submitShortcut === 'mod+enter' ? 'active' : ''}`}
                      aria-pressed={prefs.submitShortcut === 'mod+enter'}
                      onClick={() => { void updatePref({ submitShortcut: 'mod+enter' }); }}
                    >Ctrl/⌘+Enter</button>
                  </div>
                </div>
              </div>

              <div className="settings-divider" />

              <div className="settings-field">
                <label className="settings-label">全局快捷键（点击可录制修改）</label>
                {hotkeyRows.map(({ field, label }) => {
                  const isRecording = recordingHotkey === field;
                  const registered = prefs.hotkeyStatus?.[field] !== false;
                  return (
                    <div key={field} className="settings-hotkey-row">
                      <span className="settings-hotkey-label">
                        {label}
                        {!registered && <span className="settings-hotkey-conflict" title="已被其他应用占用">（冲突）</span>}
                      </span>
                      <button
                        type="button"
                        className={`settings-kbd-btn ${isRecording ? 'recording' : ''}`}
                        onClick={() => setRecordingHotkey(isRecording ? null : field)}
                        onKeyDown={(e) => handleHotkeyKeyDown(field, e)}
                        onBlur={() => { if (isRecording) setRecordingHotkey(null); }}
                      >
                        <kbd className="settings-kbd">{isRecording ? '请按组合键…' : prefs.hotkeys[field]}</kbd>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeNav === 'account' && (
            <div className="settings-pane">
              <div className="settings-field">
                <label className="settings-label">登录状态</label>
                <div className="settings-status-row">
                  <span className={`settings-dot ${loggedIn ? 'active' : ''}`} />
                  <span>{authState?.status === 'offline' ? '离线 · 会话已保留' : authState?.status === 'restoring' ? '恢复登录中…' : loggedIn ? `已登录 · ${authState?.username || ''}` : '未登录'}</span>
                </div>
              </div>
              {authState && !authState.persistent && <p role="status" className="settings-help">系统安全存储不可用，本次登录仅保留到退出应用。</p>}
              {loggedIn ? (
                <button className="settings-danger-btn" onClick={handleLogout}>退出登录</button>
              ) : (
                <button className="settings-save-btn" onClick={() => window.desktop.login.show()}>去登录</button>
              )}
              <button
                type="button"
                className="settings-update-btn"
                onClick={() => { void window.desktop.shell?.openExternal?.(apiUrl || 'https://bbtalk.cone387.top'); }}
              >
                打开 Web 端
              </button>
            </div>
          )}

          {activeNav === 'logs' && (
            <div className="settings-pane">
              <div className="settings-logs-header">
                <label className="settings-label">运行与错误日志</label>
                {logs.length > 0 && (
                  <div className="settings-logs-actions">
                    <button className="settings-copy-btn" onClick={() => { void handleCopyLogs(); }}>{copiedLogs ? '已复制' : '复制'}</button>
                    <button className="settings-clear-btn" onClick={handleClearLogs}>清空</button>
                  </div>
                )}
              </div>
              {logs.length === 0 ? (
                <div className="settings-logs-empty">暂无日志</div>
              ) : (
                <div className="settings-logs-list">
                  {[...logs].reverse().map((log, i) => (
                    <div key={i} className={`settings-log-item ${log.level}`}>
                      <span className="settings-log-time">{formatTime(log.timestamp)}</span>
                      <span className="settings-log-msg">{log.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeNav === 'about' && (
            <div className="settings-pane settings-about">
              <img src={logoUrl} alt="BBTalk" width="48" height="48" />
              <div className="settings-about-version">Desktop {version && `v${version}`}</div>
              <div className="settings-about-desc">桌面悬浮球，快速记录碎碎念</div>
              <button className="settings-update-btn" onClick={handleCheckUpdate} disabled={['checking', 'downloading', 'installing', 'unsupported'].includes(updateState.status)}>
                {updateState.status === 'downloaded' ? '保存草稿并重启安装' : updateState.status === 'available' ? '下载更新' : updateState.status === 'checking' ? '正在检查…' : updateState.status === 'downloading' ? '正在下载…' : updateState.status === 'installing' ? '正在保存并安装…' : '检查更新'}
              </button>
              <p role="status" className="settings-help">
                {updateState.message || (updateState.status === 'current' ? '当前已是最新版本' : updateState.status === 'downloaded' ? `v${updateState.version} 已就绪，安装后将重新打开应用。` : updateState.status === 'downloading' ? `v${updateState.version} · ${Math.floor(updateState.percent || 0)}%` : '启动后自动检查并下载更新，安装前会征求你的操作。')}
              </p>
              {updateState.status === 'downloading' && <progress className="settings-progress" aria-label="更新下载进度" value={updateState.percent || 0} max={100} />}
              <button className="settings-clear-btn" onClick={() => { void window.desktop.shell.openExternal('https://github.com/cone387/ChewyBBTalk/releases/tag/desktop-stable'); }}>打开桌面发布页</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
