import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installMiniDom, type MiniDom, type FakeElement } from '../../__tests__/miniDom';
import { BallMenu } from '../BallMenu';

const desktop = vi.hoisted(() => ({
  compose: { show: vi.fn(), getApiUrl: vi.fn(() => Promise.resolve('https://bbtalk.example.com')) },
  shell: { openExternal: vi.fn() },
  ball: { setVisible: vi.fn() },
  settings: { show: vi.fn() },
  updates: { install: vi.fn(() => Promise.resolve()) },
  quit: vi.fn(),
}));

let dom: MiniDom;
let react: typeof import('react');
let client: typeof import('react-dom/client');
let root: import('react-dom/client').Root;
let onClose: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  dom = installMiniDom();
  react = await import('react');
  client = await import('react-dom/client');
  vi.clearAllMocks();
  onClose = vi.fn();
  (window as any).desktop = desktop;
});

afterEach(async () => {
  if (root) await act(() => root.unmount());
  root = undefined as unknown as import('react-dom/client').Root;
  dom.restore();
});

function mount(props: Partial<React.ComponentProps<typeof BallMenu>> = {}) {
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  root = client.createRoot(container as any);
  return act(() => root.render(react.createElement(BallMenu, {
    visible: true, ballX: 100, ballY: 200, overlayWidth: 1920, overlayHeight: 1080, onClose, ...props,
  }))).then(() => container);
}

async function act(fn: () => void) {
  const { act: run } = await import('react');
  let error: unknown;
  await run(async () => { try { fn(); } catch (e) { error = e; } });
  if (error) throw error;
}

it('renders nothing while hidden', async () => {
  const container = await mount({ visible: false });
  expect(container.children).toHaveLength(0);
});

it('positions the menu to the right of the ball by default', async () => {
  await mount();
  const menu = dom.document.querySelectorAll('.ball-menu')[0];
  expect(menu.style).toMatchObject({ left: '164px', top: '139px', width: '136px' });
  const spans = menu.querySelectorAll('span');
  expect(spans.map((span: FakeElement) => span.textContent).join('|')).toBe('新建碎碎念|打开 Web 端|隐藏悬浮球|设置|退出');
});

it('flips the menu to the left when the right side has no room and respects display bounds', async () => {
  await mount({ ballX: 180, overlayWidth: 250 });
  const menu = dom.document.querySelectorAll('.ball-menu')[0];
  expect(menu.style.left).toBe('36px');
  await act(() => root.unmount());

  await mount({ ballX: 1960, ballY: 100, overlayWidth: 3200, overlayHeight: 1080, bounds: { minX: 1920, minY: 0, maxX: 2100, maxY: 720 } });
  const bounded = dom.document.querySelectorAll('.ball-menu')[0];
  expect(bounded.style.left).toBe('1928px');
});

it('clamps the menu inside the vertical bounds', async () => {
  await mount({ ballY: -50, overlayHeight: 240 });
  const menu = dom.document.querySelectorAll('.ball-menu')[0];
  expect(menu.style.top).toBe('8px');
});

it('runs every menu action and closes', async () => {
  await mount();
  const buttons = dom.document.querySelectorAll('.ball-menu-item');
  await act(() => dom.dispatch(buttons[0], { type: 'click' }));
  expect(desktop.compose.show).toHaveBeenCalledTimes(1);
  await act(() => dom.dispatch(buttons[1], { type: 'click' }));
  await Promise.resolve();
  expect(desktop.shell.openExternal).toHaveBeenCalledWith('https://bbtalk.example.com');
  await act(() => dom.dispatch(buttons[2], { type: 'click' }));
  expect(desktop.ball.setVisible).toHaveBeenCalledWith(false);
  await act(() => dom.dispatch(buttons[3], { type: 'click' }));
  expect(desktop.settings.show).toHaveBeenCalledTimes(1);
  await act(() => dom.dispatch(buttons[4], { type: 'click' }));
  expect(desktop.quit).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(5);
});

it('closes when clicking outside after the menu opens', async () => {
  await mount();
  dom.window.runAnimationFrames();
  const outside = dom.document.createElement('div');
  dom.document.body.appendChild(outside);
  await act(() => dom.fireWindow('pointerdown', { target: outside }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('stays open when clicking inside the menu', async () => {
  await mount();
  dom.window.runAnimationFrames();
  const item = dom.document.querySelectorAll('.ball-menu-item')[0];
  await act(() => dom.fireWindow('pointerdown', { target: item }));
  expect(onClose).not.toHaveBeenCalled();
});

it('closes on Escape', async () => {
  await mount();
  await act(() => dom.fireWindow('keydown', { key: 'Escape' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(() => dom.fireWindow('keydown', { key: 'Enter' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('does not bind outside-click handling while the menu is closed', async () => {
  await mount({ visible: false });
  dom.window.runAnimationFrames();
  await act(() => dom.fireWindow('pointerdown', { target: dom.document.body }));
  expect(onClose).not.toHaveBeenCalled();
});

it('shows a highlighted update action at the top when an update is ready', async () => {
  await mount({ updateReady: true, updateVersion: '0.3.0' });
  const buttons = dom.document.querySelectorAll('.ball-menu-item');
  expect(buttons[0].textContent).toContain('更新 v0.3.0');
  await act(() => dom.dispatch(buttons[0], { type: 'click' }));
  expect(desktop.updates.install).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});
