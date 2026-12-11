import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  tray: { on: vi.fn(), setToolTip: vi.fn(), setContextMenu: vi.fn() },
  buildFromTemplate: vi.fn((template: unknown[]) => ({ template })),
  resized: { setTemplateImage: vi.fn() },
  resize: vi.fn(),
  createFromPath: vi.fn(),
  quit: vi.fn(),
  openExternal: vi.fn(),
  showCompose: vi.fn(),
  hideCompose: vi.fn(),
  composeVisible: false,
  showSettings: vi.fn(),
  ballVisible: true,
  setBallVisible: vi.fn((v: boolean) => { state.ballVisible = v; }),
  storeData: { 'auth.apiUrl': 'https://bbtalk.example.com' } as Record<string, any>,
  storeSet: vi.fn((k: string, v: any) => { state.storeData[k] = v; }),
  updateState: { status: 'idle' } as { status: string; version?: string },
  installUpdate: vi.fn(() => Promise.resolve()),
  updateListeners: new Array<(s: any) => void>(),
}));

vi.mock('electron', () => ({
  Tray: vi.fn(() => state.tray),
  Menu: { buildFromTemplate: state.buildFromTemplate },
  nativeImage: {
    createFromPath: (path: string) => { state.createFromPath(path); return { resize: state.resize }; },
  },
  shell: { openExternal: state.openExternal },
  app: { quit: state.quit, _isQuitting: false },
}));
vi.mock('../windows/composeWindow', () => ({
  showComposeWindow: state.showCompose,
  hideComposeWindow: state.hideCompose,
  isComposeVisible: () => state.composeVisible,
}));
vi.mock('../windows/settingsWindow', () => ({ showSettingsWindow: state.showSettings }));
vi.mock('../windows/ballWindow', () => ({
  isBallUserVisible: () => state.ballVisible,
  setBallUserVisible: (v: boolean) => state.setBallVisible(v),
}));
vi.mock('../store', () => ({
  store: {
    get: (k: string) => state.storeData[k],
    set: (k: string, v: any) => state.storeSet(k, v),
  },
}));
vi.mock('../icons', () => ({ appIconPath: (name: string) => `/fake/resources/${name}` }));
vi.mock('../updater', () => ({
  getUpdateState: () => state.updateState,
  installUpdate: () => state.installUpdate(),
  onUpdateStateChange: (cb: (s: any) => void) => {
    state.updateListeners.push(cb);
    return () => { state.updateListeners = state.updateListeners.filter(fn => fn !== cb); };
  },
}));

const realPlatform = process.platform;
function withPlatform(platform: string, run: () => void) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try { run(); } finally { Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true }); }
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.composeVisible = false;
  state.ballVisible = true;
  state.storeData = { 'auth.apiUrl': 'https://bbtalk.example.com' };
  state.updateState = { status: 'idle' };
  state.updateListeners = [];
  state.resize.mockImplementation(() => state.resized);
});

it('builds the tray menu and wires every action', async () => {
  const { createTray } = await import('../tray');
  createTray();

  expect(state.createFromPath).toHaveBeenCalledWith(`/fake/resources/${realPlatform === 'darwin' ? 'trayTemplate.png' : 'tray.png'}`);
  expect(state.resize).toHaveBeenCalledWith({ width: realPlatform === 'darwin' ? 22 : 16, height: realPlatform === 'darwin' ? 22 : 16 });
  expect(state.tray.setToolTip).toHaveBeenCalledWith('BBTalk');
  expect(state.tray.setContextMenu).toHaveBeenCalledWith({ template: expect.anything() });

  const template = state.buildFromTemplate.mock.calls[0][0] as Array<{ label?: string; click?: () => void; type?: string }>;
  expect(template.find(item => item.type === 'separator')).toBeTruthy();
  template.find(item => item.label === '新建碎碎念')!.click!();
  expect(state.showCompose).toHaveBeenCalledTimes(1);
  template.find(item => item.label === '隐藏悬浮球')!.click!();
  expect(state.setBallVisible).toHaveBeenCalledWith(false);
  expect(state.storeSet).toHaveBeenCalledWith('ball.visible', false);
  template.find(item => item.label === '打开 Web 端')!.click!();
  expect(state.openExternal).toHaveBeenCalledWith('https://bbtalk.example.com');
  template.find(item => item.label === '设置')!.click!();
  expect(state.showSettings).toHaveBeenCalledTimes(1);
  template.find(item => item.label === '退出')!.click!();
  expect(state.quit).toHaveBeenCalledTimes(1);
  expect(((await import('electron')).app as unknown as { _isQuitting: boolean })._isQuitting).toBe(true);

  const trayClick = state.tray.on.mock.calls.find(call => call[0] === 'click')![1] as () => void;
  trayClick();
  expect(state.showCompose).toHaveBeenCalledTimes(2);
  state.composeVisible = true;
  trayClick();
  expect(state.hideCompose).toHaveBeenCalledTimes(1);
});

it('uses the mac template icon on darwin and a small icon elsewhere', async () => {
  const { createTray } = await import('../tray');
  withPlatform('darwin', () => createTray());
  expect(state.createFromPath).toHaveBeenCalledWith('/fake/resources/trayTemplate.png');
  expect(state.resize).toHaveBeenCalledWith({ width: 22, height: 22 });
  expect(state.resized.setTemplateImage).toHaveBeenCalledWith(true);

  vi.resetModules();
  const fresh = await import('../tray');
  withPlatform('win32', () => fresh.createTray());
  expect(state.createFromPath).toHaveBeenCalledWith('/fake/resources/tray.png');
  expect(state.resize).toHaveBeenCalledWith({ width: 16, height: 16 });
  expect(state.resized.setTemplateImage).toHaveBeenCalledTimes(1);
});

it('shows a top restart-to-update item in the tray menu when an update is downloaded', async () => {
  const { createTray } = await import('../tray');
  createTray();
  state.updateState = { status: 'downloaded', version: '0.3.0' };
  state.updateListeners.forEach(cb => cb(state.updateState));

  expect(state.tray.setToolTip).toHaveBeenLastCalledWith('BBTalk · v0.3.0 更新已就绪');
  const latestTemplate = state.buildFromTemplate.mock.calls.at(-1)![0] as Array<{ label?: string; click?: () => void }>;
  expect(latestTemplate[0].label).toBe('重启以更新 (v0.3.0)');
  latestTemplate[0].click!();
  expect(state.installUpdate).toHaveBeenCalledTimes(1);
});
