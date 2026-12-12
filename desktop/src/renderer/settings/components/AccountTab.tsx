import type { AuthState } from '../../../shared/ipc-types';

interface AccountTabProps {
  authState: AuthState | null;
  loggedIn: boolean;
  apiUrl: string;
  onLogout: () => void;
  onLogin: () => void;
  onOpenWeb: () => void;
}

export function AccountTab({
  authState,
  loggedIn,
  apiUrl,
  onLogout,
  onLogin,
  onOpenWeb,
}: AccountTabProps) {
  const accountLabel = loggedIn ? (authState?.displayName || authState?.email || '') : '';
  const accountEmail = loggedIn ? (authState?.email || '') : '';
  const statusLabel =
    authState?.status === 'offline'
      ? '离线 · 会话已保留'
      : authState?.status === 'restoring'
        ? '恢复登录中…'
        : loggedIn
          ? (accountLabel ? `已登录 · ${accountLabel}` : '已登录')
          : '未登录';

  const avatarChar = accountLabel
    ? accountLabel.slice(0, 1).toUpperCase()
    : '';

  const targetUrl = apiUrl || 'https://bbtalk.space';

  return (
    <div className="settings-pane">
      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">当前账号</h2>
        </div>

        <div className="settings-card settings-account-card">
          <div className="settings-account-hero">
            <div className={`settings-avatar ${loggedIn ? 'is-online' : ''}`} aria-hidden="true">
              {avatarChar || (
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="10" cy="7" r="3.5" />
                  <path d="M3.5 17c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5" />
                </svg>
              )}
            </div>

            <div className="settings-account-meta">
              <div className="settings-status-row">
                <span className={`settings-dot ${loggedIn ? 'active' : ''}`} />
                <span className="settings-account-status-text">{statusLabel}</span>
              </div>
              {accountEmail && accountEmail !== accountLabel && (
                <div className="settings-account-email" title={accountEmail}>
                  {accountEmail}
                </div>
              )}
              <div className="settings-account-server" title={targetUrl}>
                {targetUrl}
              </div>
            </div>

            <div className="settings-account-action">
              {loggedIn ? (
                <button type="button" className="settings-danger-btn settings-btn-compact" onClick={onLogout}>
                  退出登录
                </button>
              ) : (
                <button type="button" className="settings-save-btn settings-btn-compact" onClick={onLogin}>
                  去登录
                </button>
              )}
            </div>
          </div>
        </div>

        {authState && !authState.persistent && (
          <div className="settings-callout settings-callout-warn">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 2.2 14 13H2L8 2.2Z" />
              <path d="M8 6.3v3.1M8 11.4v.3" />
            </svg>
            <p role="status" className="settings-help">
              系统安全存储不可用，本次登录仅保留到退出应用。
            </p>
          </div>
        )}
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">网页端入口</h2>
        </div>

        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">在浏览器中访问 BBTalk</span>
              <span className="settings-row-desc">查看完整时间线、标签管理、数据导出与更多设置</span>
            </div>
            <button type="button" className="settings-update-btn settings-btn-with-icon" onClick={onOpenWeb}>
              <span>打开 Web 端</span>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4.5 2.5h5v5M9.5 2.5 3 9" />
              </svg>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
