jest.mock('react-native', () => {
  const state = { os: 'ios' as string | null | undefined };
  return {
    __esModule: true,
    Alert: { alert: jest.fn() },
    ActionSheetIOS: { showActionSheetWithOptions: jest.fn() },
    get Platform() {
      if (state.os === null) return undefined;
      return { get OS() { return state.os; } };
    },
    __state: state,
  };
});
jest.mock('../../src/utils/webAlert', () => ({
  webAlert: jest.fn(),
  webConfirm: jest.fn(),
  webActionSheet: jest.fn(),
}));

import { xAlert, xConfirm, xActionSheet, getNativeActionSheet, dismissNativeActionSheet, selectNativeActionSheet } from '../../src/utils/crossAlert';
import { setDialogColorScheme } from '../../src/theme/dialogTheme';
import { setSession } from '../../src/services/session';
import { setHistoryLocked, setHistoryPrivacyReady, setHistoryPrivacySuspended } from '../../src/services/historyPrivacy';

const RN: any = require('react-native');
const { Alert, ActionSheetIOS } = RN;
const { webAlert, webConfirm, webActionSheet } = require('../../src/utils/webAlert');

const enableWeb = (on: boolean) => {
  (global as any).window = on ? {} : undefined;
  (global as any).document = on ? {} : undefined;
};

beforeEach(() => {
  jest.clearAllMocks();
  RN.__state.os = 'ios';
  setDialogColorScheme(undefined);
  enableWeb(false);
  dismissNativeActionSheet();
  setSession('https://sheet.example', 1);
  setHistoryPrivacyReady(true); setHistoryLocked(false); setHistoryPrivacySuspended(false);
});

afterEach(() => enableWeb(false));

describe('xAlert', () => {
  it.each(['light', 'dark'] as const)('uses the app %s appearance for iOS alerts and action sheets', scheme => {
    setDialogColorScheme(scheme);
    xAlert('Message');
    expect(Alert.alert).toHaveBeenLastCalledWith('Message', undefined, undefined, { userInterfaceStyle: scheme });
    xConfirm('Confirm', 'Details', jest.fn());
    expect(Alert.alert.mock.calls.at(-1)[3]).toEqual({ userInterfaceStyle: scheme });
    xActionSheet('Actions', [{ text: 'Edit' }], jest.fn());
    expect(ActionSheetIOS.showActionSheetWithOptions.mock.calls.at(-1)[0].userInterfaceStyle).toBe(scheme);
  });
  it('uses the native alert off web', () => {
    xAlert('标题', '内容');
    expect(Alert.alert).toHaveBeenCalledWith('标题', '内容');
    expect(webAlert).not.toHaveBeenCalled();
  });

  it('uses the web dialog on web with a dom', () => {
    RN.__state.os = 'web';
    enableWeb(true);
    xAlert('标题');
    expect(webAlert).toHaveBeenCalledWith('标题', undefined);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('falls back to the native alert on web without a dom', () => {
    RN.__state.os = 'web';
    xAlert('标题');
    expect(Alert.alert).toHaveBeenCalledWith('标题', undefined);
  });

  it('treats a missing platform as native', () => {
    RN.__state.os = undefined;
    xAlert('标题');
    expect(Alert.alert).toHaveBeenCalledWith('标题', undefined);
  });

  it('treats a nullish platform as native', () => {
    RN.__state.os = null;
    xAlert('标题');
    expect(Alert.alert).toHaveBeenCalledWith('标题', undefined);
  });
});

describe('xConfirm', () => {
  it('wires default buttons and forwards both callbacks', () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    xConfirm('删除？', '确定删除这条记录吗', onConfirm, onCancel);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    const buttons: Array<{ text: string; style: string; onPress?: () => void }> = Alert.alert.mock.calls[0]![2];
    expect(buttons).toEqual([
      expect.objectContaining({ text: '取消', style: 'cancel' }),
      expect.objectContaining({ text: '确定', style: 'default' }),
    ]);
    buttons[1]!.onPress!();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    buttons[0]!.onPress!();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('honors custom texts and the destructive style', () => {
    xConfirm('清空', '全部清除', jest.fn(), jest.fn(), { confirmText: '清空', cancelText: '保留', destructive: true });
    const buttons: Array<{ text: string; style: string }> = Alert.alert.mock.calls[0]![2];
    expect(buttons).toEqual([
      expect.objectContaining({ text: '保留', style: 'cancel' }),
      expect.objectContaining({ text: '清空', style: 'destructive' }),
    ]);
  });

  it('delegates to the web confirm dialog', () => {
    RN.__state.os = 'web';
    enableWeb(true);
    const opts = { confirmText: '好' };
    xConfirm('标题', '内容', jest.fn(), undefined, opts);
    expect(webConfirm).toHaveBeenCalledWith('标题', '内容', expect.any(Function), undefined, opts);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

describe('xActionSheet', () => {
  it('delegates to the web action sheet', () => {
    RN.__state.os = 'web';
    enableWeb(true);
    const onSelect = jest.fn();
    xActionSheet('操作', [{ text: '编辑' }], onSelect, '关闭');
    expect(webActionSheet).toHaveBeenCalledWith('操作', [{ text: '编辑' }], onSelect, '关闭');
  });

  it('builds the ios sheet without a destructive index', () => {
    const onSelect = jest.fn();
    xActionSheet('操作', [{ text: '编辑' }, { text: '移动' }], onSelect);
    expect(ActionSheetIOS.showActionSheetWithOptions).toHaveBeenCalledWith(
      {
        title: '操作',
        options: ['编辑', '移动', '取消'],
        destructiveButtonIndex: undefined,
        cancelButtonIndex: 2,
      },
      expect.any(Function),
    );
    const cb: (idx: number) => void = ActionSheetIOS.showActionSheetWithOptions.mock.calls[0]![1];
    cb(0);
    cb(1);
    cb(2); // cancel — must not select
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenNthCalledWith(1, 0);
    expect(onSelect).toHaveBeenNthCalledWith(2, 1);
  });

  it('marks the destructive option on ios', () => {
    xActionSheet('操作', [{ text: '编辑' }, { text: '删除', destructive: true }], jest.fn(), '不了');
    expect(ActionSheetIOS.showActionSheetWithOptions.mock.calls[0]![0]).toEqual({
      title: '操作',
      options: ['编辑', '删除', '不了'],
      destructiveButtonIndex: 1,
      cancelButtonIndex: 2,
    });
  });

  it.each(['lock', 'account', 'background'])('dismisses Android menus and ignores stale selection after %s', reason => {
    RN.__state.os = 'android';
    const select = jest.fn();
    xActionSheet('操作', [{ text: '删除', destructive: true }], select);
    const sheet = getNativeActionSheet()!;
    if (reason === 'lock') setHistoryLocked(true);
    else if (reason === 'account') setSession('https://sheet.example', 2);
    else setHistoryPrivacySuspended(true);
    expect(getNativeActionSheet()).toBeNull();
    selectNativeActionSheet(sheet, 0);
    expect(select).not.toHaveBeenCalled();
  });

  it('retains every Android action instead of truncating it to three Alert buttons', () => {
    RN.__state.os = 'android';
    const onSelect = jest.fn();
    const options = ['编辑', '置顶', '分享', '复制', '删除', '可见性'].map(text => ({ text, destructive: text === '删除' }));
    xActionSheet('操作', options, onSelect);
    expect(Alert.alert).not.toHaveBeenCalled();
    const sheet = getNativeActionSheet()!;
    expect(sheet.options).toEqual(options);
    selectNativeActionSheet(sheet, 4);
    expect(onSelect).toHaveBeenCalledWith(4);
    expect(getNativeActionSheet()).toBeNull();
    xActionSheet('操作', options, onSelect);
    dismissNativeActionSheet();
    selectNativeActionSheet(sheet, 5);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
