/**
 * 独立设置窗口 — 现代桌面分层卡片式 UI（左侧品牌侧栏 + 右侧分组设置画布）
 */
import { useEffect, useMemo, useState } from 'react';
import type { AuthState, DesktopPreferences, HotkeyConfig, LogEntry, UpdateState } from '../../shared/ipc-types';
import logoUrl from '../../../resources/icon.png';

type NavKey = 'general' | 'account' | 'logs' | 'about';
type HotkeyField = keyof HotkeyConfig;
type LogFilter = 'all' | 'error' | 'warn' | 'info';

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
  general: { title: '通用设置', subtitle: '配置服务器连接、桌面行为习惯与全局快捷键' },
  account: { title: '账号与连接', subtitle: '管理当前登录状态与快速访问 Web 端' },
  logs: { title: '运行日志', subtitle: '查看登录、上传、同步与更新过程中的诊断记录' },
  about: { title: '关于 BBTalk', subtitle: '版本信息与桌面客户端自动更新' },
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

function ToggleSwitch({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <label className="settings-row settings-row-interactive">
      <div className="settings-row-info">
        <span className="settings-row-title">{label}</span>
        <span className="settings-row-desc">{description}</span>
      </div>
      <span className={`settings-switch ${checked ? 'checked' : ''}`}>
        <input
          type="checkbox"
          className="settings-switch-input"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="settings-switch-track" aria-hidden="true">
          <span className="settings-switch-thumb" />
        </span>
      </span>
    </label>
  );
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
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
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
    const offNav = window.desktop.settings.onNavigate?.(tab => {
      if (tab === 'general' || tab === 'account' || tab === 'logs' || tab === 'about') setActiveNav(tab);
    });
    const update = (state: AuthState) => { setAuthState(state); setLoggedIn(state.status === 'authenticated' || state.status === 'offline'); };
    void window.desktop.auth.getState().then(update);
    const offAuth = window.desktop.auth.onStateChanged(update);
    return () => { offAuth(); offPrefs?.(); offNav?.(); };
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
    const text = filteredLogs.map(l => `[${formatTime(l.timestamp)}] [${l.level.toUpperCase()}] ${l.message}`).join('\n');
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

  const filteredLogs = useMemo(() => {
    const list = logFilter === 'all' ? logs : logs.filter(item => item.level === logFilter);
    return [...list].reverse();
  }, [logs, logFilter]);

  const hotkeyRows: Array<{ field: HotkeyField; label: string; desc: string }> = [
    { field: 'toggleCompose', label: '打开 / 收起编辑框', desc: '全局快速呼出或隐藏快捷记录窗口' },
    { field: 'toggleBall', label: '显示 / 隐藏悬浮球', desc: '临时隐藏或恢复桌面悬浮入口' },
    { field: 'newBBTalk', label: '新建碎碎念', desc: '直接拉起并聚焦到输入框' },
  ];

  const statusTone = authState?.status === 'offline'
    ? 'offline'
    : authState?.status === 'restoring'
      ? 'restoring'
      : loggedIn
        ? 'online'
        : 'signed-out';

  const accountLabel = loggedIn ? (authState?.displayName || authState?.email || '') : '';
  const accountEmail = loggedIn ? (authState?.email || '') : '';

  const statusText = authState?.status === 'offline'
    ? '离线 · 会话已保留'
    : authState?.status === 'restoring'
      ? '恢复登录中…'
      : loggedIn
        ? (accountLabel ? `已登录 · ${accountLabel}` : '已登录')
        : '未登录';

  const avatarInitial = (accountLabel || 'B').slice(0, 1).toUpperCase();
  const meta = NAV_META[activeNav];

  return (
    <div className="settings-root">
      <div className="settings-layout">
        {/* Left sidebar */}
        <aside className="settings-sidebar">
          <div className="settings-brand">
            <img src={logoUrl} alt="" width="24" height="24" className="settings-brand-logo" draggable={false} />
            <div className="settings-brand-text">
              <span className="settings-brand-name">BBTalk</span>
              <span className="settings-brand-sub">Desktop 设置</span>
            </div>
          </div>

          <nav className="settings-nav" aria-label="设置导航">
            <button className={`settings-nav-item ${activeNav === 'general' ? 'active' : ''}`} onClick={() => setActiveNav('general')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="8" r="2.2" />
                <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6L11 5M5 11l-1.4 1.4" />
              </svg>
              <span>通用</span>
            </button>
            <button className={`settings-nav-item ${activeNav === 'account' ? 'active' : ''}`} onClick={() => setActiveNav('account')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="5.5" r="3" />
                <path d="M2.5 14c0-2.8 2.4-5 5.5-5s5.5 2.2 5.5 5" />
              </svg>
              <span>账号</span>
            </button>
            <button className={`settings-nav-item ${activeNav === 'logs' ? 'active' : ''}`} onClick={() => setActiveNav('logs')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 4h11M2.5 8h8M2.5 12h6" />
              </svg>
              <span>日志</span>
              {logs.length > 0 && <span className="settings-nav-count">{logs.length}</span>}
            </button>
            <button className={`settings-nav-item ${activeNav === 'about' ? 'active' : ''}`} onClick={() => setActiveNav('about')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 5v3.2M8 11v.4" />
              </svg>
              <span>关于</span>
              {updateState.status === 'downloaded' && <span className="settings-nav-dot" title="有新版本可安装" aria-label="可更新" />}
            </button>
          </nav>

          <div className="settings-sidebar-footer">
            <span className={`settings-sidebar-dot ${loggedIn ? 'active' : ''} tone-${statusTone}`} />
            <span className="settings-sidebar-ver">{version ? `v${version}` : 'Desktop'}</span>
          </div>
        </aside>

        {/* Right main canvas */}
        <div className="settings-main">
          <header className="settings-header">
            <div className="settings-header-text">
              <h1 className="settings-header-title settings-title">{meta.title}</h1>
              <p className="settings-header-sub">{meta.subtitle}</p>
            </div>
            <button className="settings-close-btn" onClick={() => window.desktop.settings.hide()} aria-label="关闭" title="关闭 (Esc)">
              <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          </header>

          <div className="settings-content">
            {activeNav === 'general' && (
              <div className="settings-pane">
                <section className="settings-section">
                  <h2 className="settings-section-title">服务器连接</h2>
                  <div className="settings-card">
                    <div className="settings-card-body">
                      <label className="settings-label" htmlFor="settings-api-url">API 地址</label>
                      <div className="settings-inline-form">
                        <input
                          id="settings-api-url"
                          className="settings-input"
                          value={apiUrl}
                          onChange={(e) => { setApiUrl(e.target.value); if (saved) setSaved(false); if (saveError) setSaveError(''); }}
                          placeholder="https://bbtalk.space"
                        />
                        <button className={`settings-save-btn ${saved ? 'saved' : ''}`} onClick={handleSave}>
                          {saved ? '已保存 ✓' : '保存设置'}
                        </button>
                      </div>
                      {saveError && <p className="settings-alert" role="alert">{saveError}</p>}
                      <p className="settings-help">更换服务器后需要重新登录，原服务器的本地草稿与附件仍会保留。</p>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <h2 className="settings-section-title">桌面行为</h2>
                  <div className="settings-card">
                    <ToggleSwitch
                      checked={prefs.autoStart}
                      onChange={(v) => { void updatePref({ autoStart: v }); }}
                      label="开机自动启动"
                      description="登录系统后自动在后台运行并常驻托盘"
                    />
                    <ToggleSwitch
                      checked={prefs.ballVisible}
                      onChange={(v) => { void updatePref({ ballVisible: v }); }}
                      label="显示桌面悬浮球"
                      description="关闭后仍可通过全局快捷键或系统托盘打开编辑框"
                    />
                    <ToggleSwitch
                      checked={prefs.autoHideAfterPublish}
                      onChange={(v) => { void updatePref({ autoHideAfterPublish: v }); }}
                      label="发布后自动收起编辑框"
                      description="适合快速记下灵感后立即回到当前工作窗口"
                    />
                    <ToggleSwitch
                      checked={prefs.notifyOnPublish}
                      onChange={(v) => { void updatePref({ notifyOnPublish: v }); }}
                      label="发布成功系统通知"
                      description="发布完成时在系统通知中心弹出提示"
                    />
                  </div>
                </section>

                <section className="settings-section">
                  <h2 className="settings-section-title">输入与快捷键</h2>
                  <div className="settings-card">
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span className="settings-row-title">发布快捷键</span>
                        <span className="settings-row-desc">
                          {prefs.submitShortcut === 'enter' ? '按 Enter 直接发布，Shift+Enter 换行' : '按 Ctrl/⌘+Enter 发布，Enter 正常换行'}
                        </span>
                      </div>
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

                    {hotkeyRows.map(({ field, label, desc }) => {
                      const isRecording = recordingHotkey === field;
                      const registered = prefs.hotkeyStatus?.[field] !== false;
                      return (
                        <div key={field} className="settings-row">
                          <div className="settings-row-info">
                            <span className="settings-row-title">
                              {label}
                              {!registered && <span className="settings-hotkey-conflict" title="已被其他应用占用">冲突</span>}
                            </span>
                            <span className="settings-row-desc">{isRecording ? '请按下新的组合键，按 Esc 取消录制' : desc}</span>
                          </div>
                          <button
                            type="button"
                            className={`settings-kbd-btn ${isRecording ? 'recording' : ''}`}
                            onClick={() => setRecordingHotkey(isRecording ? null : field)}
                            onKeyDown={(e) => handleHotkeyKeyDown(field, e)}
                            onBlur={() => { if (isRecording) setRecordingHotkey(null); }}
                          >
                            <kbd className="settings-kbd">{isRecording ? '等待按键…' : prefs.hotkeys[field]}</kbd>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}

            {activeNav === 'account' && (
              <div className="settings-pane">
                <section className="settings-section">
                  <div className="settings-card settings-profile-card">
                    <div className={`settings-avatar ${loggedIn ? 'active' : ''}`}>{avatarInitial}</div>
                    <div className="settings-profile-info">
                      <div className="settings-profile-name">{accountLabel || (loggedIn ? '已登录账号' : '未登录账号')}</div>
                      {accountEmail && accountEmail !== accountLabel && (
                        <div className="settings-profile-email" title={accountEmail}>{accountEmail}</div>
                      )}
                      <div className="settings-profile-server" title={apiUrl}>{apiUrl || 'https://bbtalk.space'}</div>
                      <div className="settings-status-row">
                        <span className={`settings-dot ${loggedIn ? 'active' : ''} tone-${statusTone}`} />
                        <span>{statusText}</span>
                      </div>
                    </div>
                  </div>
                </section>

                {authState && !authState.persistent && (
                  <div className="settings-banner-warn settings-help" role="status">
                    系统安全存储不可用，本次登录仅保留到退出应用。
                  </div>
                )}

                <section className="settings-section">
                  <h2 className="settings-section-title">账号操作</h2>
                  <div className="settings-card">
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span className="settings-row-title">在浏览器中打开</span>
                        <span className="settings-row-desc">访问 Web 端查看完整时间线、搜索与标签管理</span>
                      </div>
                      <button
                        type="button"
                        className="settings-secondary-btn"
                        onClick={() => { void window.desktop.shell?.openExternal?.(apiUrl || 'https://bbtalk.space'); }}
                      >
                        打开 Web 端
                      </button>
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <span className="settings-row-title">{loggedIn ? '退出当前账号' : '登录 BBTalk'}</span>
                        <span className="settings-row-desc">{loggedIn ? '退出后将清除本机登录态，草稿仍按账号保留' : '支持浏览器一键授权或邮箱密码登录'}</span>
                      </div>
                      {loggedIn ? (
                        <button className="settings-danger-btn" onClick={handleLogout}>退出登录</button>
                      ) : (
                        <button className="settings-save-btn" onClick={() => window.desktop.login.show()}>去登录</button>
                      )}
                    </div>
                  </div>
                </section>
              </div>
            )}

            {activeNav === 'logs' && (
              <div className="settings-pane">
                <div className="settings-logs-toolbar">
                  <div className="settings-segmented" role="group" aria-label="日志级别筛选">
                    {([
                      ['all', '全部'],
                      ['error', '错误'],
                      ['warn', '警告'],
                      ['info', '信息'],
                    ] as Array<[LogFilter, string]>).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={`settings-seg-btn settings-filter-pill ${logFilter === key ? 'active' : ''}`}
                        onClick={() => setLogFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {logs.length > 0 && (
                    <div className="settings-logs-actions">
                      <button className="settings-copy-btn" onClick={() => { void handleCopyLogs(); }}>{copiedLogs ? '已复制 ✓' : '复制'}</button>
                      <button className="settings-clear-btn" onClick={handleClearLogs}>清空</button>
                    </div>
                  )}
                </div>

                <div className="settings-card settings-logs-card">
                  {filteredLogs.length === 0 ? (
                    <div className="settings-logs-empty">暂无日志</div>
                  ) : (
                    <div className="settings-logs-list">
                      {filteredLogs.map((log, i) => (
                        <div key={`${log.timestamp}-${i}`} className={`settings-log-item ${log.level}`}>
                          <span className={`settings-log-badge ${log.level}`}>
                            {log.level === 'error' ? 'ERR' : log.level === 'warn' ? 'WRN' : 'INF'}
                          </span>
                          <span className="settings-log-time">{formatTime(log.timestamp)}</span>
                          <span className="settings-log-msg">{log.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeNav === 'about' && (
              <div className="settings-pane">
                <div className="settings-card settings-about">
                  <div className="settings-about-icon-wrap">
                    <img src={logoUrl} alt="BBTalk" width="56" height="56" draggable={false} />
                  </div>
                  <div className="settings-about-title">BBTalk Desktop</div>
                  <div className="settings-about-version">Desktop {version && `v${version}`}</div>
                  <div className="settings-about-desc">轻量常驻桌面悬浮球，随时捕捉一闪而过的灵感</div>
                </div>

                <section className="settings-section">
                  <h2 className="settings-section-title">软件更新</h2>
                  <div className="settings-card">
                    <div className="settings-card-body settings-update-box">
                      <p role="status" className="settings-help settings-update-status">
                        {updateState.message || (updateState.status === 'current'
                          ? '当前已是最新版本'
                          : updateState.status === 'downloaded'
                            ? `v${updateState.version} 已就绪，安装后将重新打开应用。`
                            : updateState.status === 'downloading'
                              ? `正在下载 v${updateState.version} · ${Math.floor(updateState.percent || 0)}%`
                              : '启动后自动检查并下载更新，安装前会征求你的操作。')}
                      </p>
                      {updateState.status === 'downloading' && (
                        <progress className="settings-progress" aria-label="更新下载进度" value={updateState.percent || 0} max={100} />
                      )}
                      <div className="settings-update-actions">
                        <button
                          className="settings-update-btn"
                          onClick={handleCheckUpdate}
                          disabled={['checking', 'downloading', 'installing', 'unsupported'].includes(updateState.status)}
                        >
                          {updateState.status === 'downloaded'
                            ? '保存草稿并重启安装'
                            : updateState.status === 'available'
                              ? '下载更新'
                              : updateState.status === 'checking'
                                ? '正在检查…'
                                : updateState.status === 'downloading'
                                  ? '正在下载…'
                                  : updateState.status === 'installing'
                                    ? '正在保存并安装…'
                                    : '检查更新'}
                        </button>
                        <button
                          className="settings-clear-btn"
                          onClick={() => { void window.desktop.shell.openExternal('https://bbtalk.space/about'); }}
                        >
                          打开桌面下载页
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
