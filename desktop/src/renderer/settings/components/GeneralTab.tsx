import React from 'react';
import type { DesktopPreferences, HotkeyConfig } from '../../../shared/ipc-types';
import { ToggleSwitch } from './ToggleSwitch';

export type HotkeyField = keyof HotkeyConfig;

interface GeneralTabProps {
  apiUrl: string;
  onApiUrlChange: (value: string) => void;
  saved: boolean;
  saveError: string;
  onSaveServer: () => void;
  prefs: DesktopPreferences;
  onUpdatePref: (patch: Partial<Omit<DesktopPreferences, 'hotkeyStatus'>>) => void;
  recordingHotkey: HotkeyField | null;
  onToggleRecordHotkey: (field: HotkeyField) => void;
  onHotkeyKeyDown: (field: HotkeyField, e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onCancelRecordHotkey: () => void;
}

const HOTKEY_ROWS: Array<{ field: HotkeyField; label: string; desc: string }> = [
  { field: 'toggleCompose', label: '打开编辑框', desc: '全局快速唤起或收起记录窗口' },
  { field: 'toggleBall', label: '显示/隐藏悬浮球', desc: '切换桌面边缘悬浮球可见性' },
  { field: 'newBBTalk', label: '新建碎碎念', desc: '聚焦输入框并准备新记录' },
];

export function GeneralTab({
  apiUrl,
  onApiUrlChange,
  saved,
  saveError,
  onSaveServer,
  prefs,
  onUpdatePref,
  recordingHotkey,
  onToggleRecordHotkey,
  onHotkeyKeyDown,
  onCancelRecordHotkey,
}: GeneralTabProps) {
  const handleServerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onSaveServer();
    }
  };

  return (
    <div className="settings-pane">
      {/* 服务器连接 */}
      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">服务器连接</h2>
          <span className="settings-section-hint">自托管或官方服务地址</span>
        </div>
        <div className="settings-card settings-card-padded">
          <label className="settings-field-label" htmlFor="settings-api-url">API 地址</label>
          <div className="settings-input-row">
            <input
              id="settings-api-url"
              className="settings-input"
              value={apiUrl}
              onChange={(e) => onApiUrlChange(e.target.value)}
              onKeyDown={handleServerKeyDown}
              placeholder="https://bbtalk.cone387.top"
              spellCheck={false}
            />
            <button
              type="button"
              className={`settings-save-btn settings-save-inline ${saved ? 'is-saved' : ''}`}
              onClick={onSaveServer}
            >
              {saved ? '已保存 ✓' : '保存设置'}
            </button>
          </div>
          {saveError && (
            <p role="alert" className="settings-error-banner">
              {saveError}
            </p>
          )}
          <p className="settings-help">更换服务器后需要重新登录，原服务器草稿会保留。</p>
        </div>
      </section>

      {/* 行为与习惯 */}
      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">行为与习惯</h2>
        </div>
        <div className="settings-card">
          <label className="settings-row settings-row-interactive">
            <div className="settings-row-info">
              <span className="settings-row-title">开机自动启动</span>
              <span className="settings-row-desc">登录系统后自动在后台启动 BBTalk</span>
            </div>
            <ToggleSwitch
              checked={prefs.autoStart}
              onChange={(checked) => onUpdatePref({ autoStart: checked })}
              ariaLabel="开机自动启动"
            />
          </label>

          <label className="settings-row settings-row-interactive">
            <div className="settings-row-info">
              <span className="settings-row-title">显示桌面悬浮球</span>
              <span className="settings-row-desc">在屏幕边缘常驻悬浮球快捷入口</span>
            </div>
            <ToggleSwitch
              checked={prefs.ballVisible}
              onChange={(checked) => onUpdatePref({ ballVisible: checked })}
              ariaLabel="显示桌面悬浮球"
            />
          </label>

          <label className="settings-row settings-row-interactive">
            <div className="settings-row-info">
              <span className="settings-row-title">发布后自动收起编辑框</span>
              <span className="settings-row-desc">发送成功后自动隐藏快捷输入窗口</span>
            </div>
            <ToggleSwitch
              checked={prefs.autoHideAfterPublish}
              onChange={(checked) => onUpdatePref({ autoHideAfterPublish: checked })}
              ariaLabel="发布后自动收起编辑框"
            />
          </label>

          <label className="settings-row settings-row-interactive">
            <div className="settings-row-info">
              <span className="settings-row-title">发布成功系统通知</span>
              <span className="settings-row-desc">发布完成后推送系统桌面提示</span>
            </div>
            <ToggleSwitch
              checked={prefs.notifyOnPublish}
              onChange={(checked) => onUpdatePref({ notifyOnPublish: checked })}
              ariaLabel="发布成功系统通知"
            />
          </label>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">发布快捷键</span>
              <span className="settings-row-desc">
                {prefs.submitShortcut === 'enter'
                  ? '按 Enter 直接发送，Shift+Enter 换行'
                  : '按 Ctrl/⌘+Enter 发送，Enter 换行'}
              </span>
            </div>
            <div className="settings-segmented" role="group" aria-label="发布快捷键">
              <button
                type="button"
                className={`settings-seg-btn ${prefs.submitShortcut === 'enter' ? 'active' : ''}`}
                aria-pressed={prefs.submitShortcut === 'enter'}
                onClick={() => onUpdatePref({ submitShortcut: 'enter' })}
              >
                Enter
              </button>
              <button
                type="button"
                className={`settings-seg-btn ${prefs.submitShortcut === 'mod+enter' ? 'active' : ''}`}
                aria-pressed={prefs.submitShortcut === 'mod+enter'}
                onClick={() => onUpdatePref({ submitShortcut: 'mod+enter' })}
              >
                Ctrl/⌘+Enter
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 全局快捷键 */}
      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">全局快捷键</h2>
          <span className="settings-section-hint">点击按键录制，Esc 取消</span>
        </div>
        <div className="settings-card">
          {HOTKEY_ROWS.map(({ field, label, desc }) => {
            const isRecording = recordingHotkey === field;
            const registered = prefs.hotkeyStatus?.[field] !== false;
            return (
              <div key={field} className="settings-row settings-hotkey-row">
                <div className="settings-row-info">
                  <span className="settings-row-title settings-hotkey-label">
                    {label}
                    {!registered && (
                      <span className="settings-hotkey-conflict" title="已被其他应用占用">
                        冲突
                      </span>
                    )}
                  </span>
                  <span className="settings-row-desc">{desc}</span>
                </div>
                <button
                  type="button"
                  className={`settings-kbd-btn ${isRecording ? 'recording' : ''}`}
                  onClick={() => onToggleRecordHotkey(field)}
                  onKeyDown={(e) => onHotkeyKeyDown(field, e)}
                  onBlur={() => { if (isRecording) onCancelRecordHotkey(); }}
                >
                  <kbd className="settings-kbd">
                    {isRecording ? '请按组合键…' : prefs.hotkeys[field]}
                  </kbd>
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
