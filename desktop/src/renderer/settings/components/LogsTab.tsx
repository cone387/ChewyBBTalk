import { useMemo, useState } from 'react';
import type { LogEntry } from '../../../shared/ipc-types';

type LevelFilter = 'all' | 'error' | 'warn' | 'info';

interface LogsTabProps {
  logs: LogEntry[];
  copiedLogs: boolean;
  onCopyLogs: () => void;
  onClearLogs: () => void;
  formatTime: (ts: number) => string;
}

const LEVEL_LABELS: Record<LogEntry['level'], string> = {
  error: 'ERR',
  warn: 'WARN',
  info: 'INFO',
};

export function LogsTab({
  logs,
  copiedLogs,
  onCopyLogs,
  onClearLogs,
  formatTime,
}: LogsTabProps) {
  const [filter, setFilter] = useState<LevelFilter>('all');

  const counts = useMemo(() => {
    const c = { all: logs.length, error: 0, warn: 0, info: 0 };
    for (const item of logs) {
      c[item.level] += 1;
    }
    return c;
  }, [logs]);

  const visibleLogs = useMemo(() => {
    const reversed = [...logs].reverse();
    if (filter === 'all') return reversed;
    return reversed.filter((l) => l.level === filter);
  }, [logs, filter]);

  const filterTabs: Array<{ key: LevelFilter; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'error', label: '错误' },
    { key: 'warn', label: '警告' },
    { key: 'info', label: '信息' },
  ];

  return (
    <div className="settings-pane settings-logs-pane">
      <div className="settings-logs-toolbar">
        <div className="settings-filter-group" role="group" aria-label="日志级别筛选">
          {filterTabs.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className={`settings-filter-pill ${filter === key ? 'active' : ''}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              <span>{label}</span>
              {counts[key] > 0 && <span className="settings-filter-count">{counts[key]}</span>}
            </button>
          ))}
        </div>

        {logs.length > 0 && (
          <div className="settings-logs-actions">
            <button type="button" className="settings-copy-btn" onClick={onCopyLogs}>
              {copiedLogs ? '已复制 ✓' : '复制'}
            </button>
            <button type="button" className="settings-clear-btn" onClick={onClearLogs}>
              清空
            </button>
          </div>
        )}
      </div>

      <div className="settings-card settings-logs-card">
        {logs.length === 0 ? (
          <div className="settings-logs-empty-wrap">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 6h14M5 12h10M5 18h7" />
            </svg>
            <div className="settings-logs-empty">暂无日志</div>
          </div>
        ) : visibleLogs.length === 0 ? (
          <div className="settings-logs-empty-wrap">
            <div className="settings-logs-empty">当前筛选条件下暂无日志</div>
          </div>
        ) : (
          <div className="settings-logs-list">
            {visibleLogs.map((log, i) => (
              <div key={`${log.timestamp}-${i}`} className={`settings-log-item ${log.level}`}>
                <span className="settings-log-time">{formatTime(log.timestamp)}</span>
                <span className={`settings-log-badge ${log.level}`}>{LEVEL_LABELS[log.level]}</span>
                <span className="settings-log-msg">{log.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
