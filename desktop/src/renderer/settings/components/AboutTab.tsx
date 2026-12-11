import type { UpdateState } from '../../../shared/ipc-types';

interface AboutTabProps {
  logoUrl: string;
  version: string;
  updateState: UpdateState;
  onCheckUpdate: () => void;
  onOpenReleases: () => void;
}

export function AboutTab({
  logoUrl,
  version,
  updateState,
  onCheckUpdate,
  onOpenReleases,
}: AboutTabProps) {
  const isBusy = ['checking', 'downloading', 'installing', 'unsupported'].includes(updateState.status);

  const actionText =
    updateState.status === 'downloaded'
      ? '保存草稿并重启安装'
      : updateState.status === 'available'
        ? '下载更新'
        : updateState.status === 'checking'
          ? '正在检查…'
          : updateState.status === 'downloading'
            ? '正在下载…'
            : updateState.status === 'installing'
              ? '正在保存并安装…'
              : '检查更新';

  const statusText =
    updateState.message ||
    (updateState.status === 'current'
      ? '当前已是最新版本'
      : updateState.status === 'downloaded'
        ? `v${updateState.version} 已就绪，安装后将重新打开应用。`
        : updateState.status === 'downloading'
          ? `v${updateState.version} · ${Math.floor(updateState.percent || 0)}%`
          : '启动后自动检查并下载更新，安装前会征求你的操作。');

  const isPrimaryAction = updateState.status === 'downloaded' || updateState.status === 'available';

  return (
    <div className="settings-pane settings-about">
      <div className="settings-card settings-about-hero">
        <div className="settings-about-icon-wrap">
          <img src={logoUrl} alt="BBTalk" width="52" height="52" className="settings-about-logo" />
        </div>
        <h2 className="settings-about-name">BBTalk</h2>
        <div className="settings-about-version">Desktop {version && `v${version}`}</div>
        <div className="settings-about-desc">桌面悬浮球，快速记录碎碎念</div>
      </div>

      <section className="settings-section settings-about-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">软件更新</h2>
        </div>
        <div className="settings-card settings-card-padded settings-update-card">
          <div className="settings-update-row">
            <div className="settings-update-info">
              <div className="settings-row-title">
                {updateState.status === 'downloaded'
                  ? '新版本已就绪'
                  : updateState.status === 'available'
                    ? `发现新版本 v${updateState.version || ''}`
                    : updateState.status === 'current'
                      ? '已是最新版本'
                      : '自动更新'}
              </div>
              <p role="status" className="settings-help">
                {statusText}
              </p>
            </div>
            <button
              type="button"
              className={`settings-update-btn ${isPrimaryAction ? 'is-primary' : ''}`}
              onClick={onCheckUpdate}
              disabled={isBusy}
            >
              {actionText}
            </button>
          </div>

          {updateState.status === 'downloading' && (
            <div className="settings-progress-wrap">
              <progress
                className="settings-progress"
                aria-label="更新下载进度"
                value={updateState.percent || 0}
                max={100}
              />
            </div>
          )}
        </div>
      </section>

      <div className="settings-about-footer">
        <button type="button" className="settings-clear-btn settings-link-btn" onClick={onOpenReleases}>
          <span>打开桌面发布页</span>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4.5 2.5h5v5M9.5 2.5 3 9" />
          </svg>
        </button>
      </div>
    </div>
  );
}
