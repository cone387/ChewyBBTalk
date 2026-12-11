/**
 * Ball 右键弹出的快捷菜单。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

interface BallMenuProps {
  visible: boolean;
  /** Ball 当前视觉位置（overlay 坐标系） */
  ballX: number;
  ballY: number;
  /** overlay 尺寸 */
  overlayWidth: number;
  overlayHeight: number;
  /** 可选：Ball 所在单个显示器的工作区边界（overlay 坐标系），防止多屏异形布局越界 */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  /** 后台下载完成的新版本（VS Code 式一键重启更新入口） */
  updateReady?: boolean;
  updateVersion?: string;
  onClose: () => void;
}

const MENU_WIDTH = 136;
const MENU_ITEM_HEIGHT = 34;
const BALL_SIZE = 56;
const GAP = 8;

interface MenuItem {
  id: string;
  label: string;
  highlight?: boolean;
  action: () => void;
}

const baseItems: MenuItem[] = [
  {
    id: 'compose',
    label: '新建碎碎念',
    action: () => { void window.desktop.compose?.show?.(); },
  },
  {
    id: 'web',
    label: '打开 Web 端',
    action: () => {
      void Promise.resolve(window.desktop.compose?.getApiUrl?.()).then((url) => {
        void window.desktop.shell?.openExternal?.(url || 'https://bbtalk.cone387.top');
      });
    },
  },
  {
    id: 'hide',
    label: '隐藏悬浮球',
    action: () => { void window.desktop.ball?.setVisible?.(false); },
  },
  {
    id: 'settings',
    label: '设置',
    action: () => { void window.desktop.settings.show(); },
  },
  {
    id: 'quit',
    label: '退出',
    action: () => { void window.desktop.quit(); },
  },
];

function MenuIcon({ id }: { id: string }) {
  return (
    <svg className="ball-menu-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      {id === 'update' && <><path d="M7 2v7M4.2 6.5L7 9.3l2.8-2.8" /><path d="M2.5 11.5h9" /></>}
      {id === 'compose' && <path d="M7 2.5v9M2.5 7h9" />}
      {id === 'web' && <><circle cx="7" cy="7" r="5.2" /><path d="M2 7h10M7 1.8c1.4 1.4 2.2 3.2 2.2 5.2s-.8 3.8-2.2 5.2C5.6 10.8 4.8 9 4.8 7s.8-3.8 2.2-5.2z" /></>}
      {id === 'hide' && <><path d="M1.5 7s2-3.5 5.5-3.5S12.5 7 12.5 7s-2 3.5-5.5 3.5S1.5 7 1.5 7z" /><path d="M2 2l10 10" /></>}
      {id === 'settings' && <><circle cx="7" cy="7" r="2" /><path d="M7 1.5v2M7 10.5v2M1.5 7h2M10.5 7h2M3 3l1.4 1.4M9.6 9.6l1.4 1.4M11 3l-1.4 1.4M4.4 9.6L3 11" /></>}
      {id === 'quit' && <path d="M5 1H3a2 2 0 00-2 2v8a2 2 0 002 2h2M8 9l3-3-3-3M4 6h7" />}
    </svg>
  );
}

export function BallMenu({
  visible,
  ballX,
  ballY,
  overlayWidth,
  overlayHeight,
  bounds,
  updateReady = false,
  updateVersion,
  onClose,
}: BallMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  const items = useMemo<MenuItem[]>(() => {
    if (!updateReady) return baseItems;
    return [
      {
        id: 'update',
        label: updateVersion ? `更新 v${updateVersion}` : '重启更新',
        highlight: true,
        action: () => { void window.desktop.updates?.install?.(); },
      },
      ...baseItems,
    ];
  }, [updateReady, updateVersion]);

  // 点击菜单外关闭
  useEffect(() => {
    if (!visible) return;
    const handler = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    requestAnimationFrame(() => {
      window.addEventListener('pointerdown', handler, true);
    });
    return () => window.removeEventListener('pointerdown', handler, true);
  }, [visible, onClose]);

  // Esc 关闭
  useEffect(() => {
    if (!visible) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [visible, onClose]);

  const handleItemClick = useCallback(
    (action: () => void) => {
      action();
      onClose();
    },
    [onClose],
  );

  if (!visible) return null;

  const minX = bounds ? bounds.minX : 0;
  const minY = bounds ? bounds.minY : 0;
  const maxX = bounds ? bounds.maxX : overlayWidth;
  const maxY = bounds ? bounds.maxY : overlayHeight;

  const menuHeight = items.length * MENU_ITEM_HEIGHT + 8;
  let left = ballX + BALL_SIZE + GAP;
  let top = ballY + (BALL_SIZE - menuHeight) / 2;

  if (left + MENU_WIDTH > maxX) {
    left = ballX - MENU_WIDTH - GAP;
  }
  if (left < minX + 8 && maxX - minX > MENU_WIDTH + 16) {
    left = minX + 8;
  }
  if (top < minY + 8) top = minY + 8;
  if (top + menuHeight > maxY - 8) top = maxY - menuHeight - 8;

  return (
    <div
      ref={menuRef}
      className="ball-menu"
      style={{ left, top, width: MENU_WIDTH }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          className={`ball-menu-item ${item.highlight ? 'highlight' : ''}`}
          onClick={() => handleItemClick(item.action)}
        >
          <MenuIcon id={item.id} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}
