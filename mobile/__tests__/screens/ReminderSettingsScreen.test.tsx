jest.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Linking: { openSettings: jest.fn() },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (v: unknown) => v },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
jest.mock('../../src/theme/ThemeContext', () => ({
  useTheme: () => ({ theme: require('../../src/theme/themes').THEMES[0] }),
}));
jest.mock('../../src/services/reminders', () => ({
  loadSettings: jest.fn(),
  applySettings: jest.fn(),
}));

import React from 'react';
import ReminderSettingsScreen from '../../src/screens/ReminderSettingsScreen';
import { applySettings, loadSettings } from '../../src/services/reminders';

const { create, act } = require('react-test-renderer');

let tree: any;
const settle = async (rounds = 3) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
};

const childText = (children: any): string =>
  typeof children === 'string'
    ? children
    : typeof children === 'number'
      ? String(children)
      : Array.isArray(children)
        ? children.map(childText).join('')
        : '';

const byLabel = (type: string, label: string) =>
  tree.root.findAllByType(type).find((n: any) => n.props.accessibilityLabel === label);

const hasText = (s: string) =>
  tree.root.findAllByType('Text').some((t: any) => childText(t.props.children).includes(s));

const baseSettings = {
  delivery_enabled: true,
  enabled: true,
  start: 9 * 60,
  end: 21 * 60,
  minimum: 2,
  maximum: 4,
  timezone: 'Asia/Shanghai',
  revision: 1,
  receiver: 'dev-1',
  thisDevice: true,
};

beforeEach(() => {
  jest.clearAllMocks();
  (loadSettings as jest.Mock).mockResolvedValue(baseSettings);
  (applySettings as jest.Mock).mockImplementation(async (next: any) => next);
});

afterEach(() => {
  act(() => {
    tree?.unmount();
  });
  tree = undefined;
});

async function mount() {
  await act(async () => {
    tree = create(<ReminderSettingsScreen />);
  });
  await settle();
}

describe('ReminderSettingsScreen', () => {
  it('loads settings and renders presets, steppers, and device badge', async () => {
    await mount();
    expect(byLabel('Switch', '记录提醒开关')!.props.value).toBe(true);
    expect(byLabel('TextInput', '开始时间')!.props.value).toBe('09:00');
    expect(byLabel('TextInput', '结束时间')!.props.value).toBe('21:00');
    expect(hasText('本机接收')).toBe(true);
    expect(hasText('2–4 次')).toBe(true);
  });

  it('applies time preset and adjusts counts via steppers before saving', async () => {
    await mount();
    await act(async () => {
      byLabel('TouchableOpacity', '预设时段 10:00 – 22:00')!.props.onPress();
    });
    expect(byLabel('TextInput', '开始时间')!.props.value).toBe('10:00');
    expect(byLabel('TextInput', '结束时间')!.props.value).toBe('22:00');

    await act(async () => {
      byLabel('TouchableOpacity', '增加最少次数')!.props.onPress();
      byLabel('TouchableOpacity', '增加最多次数')!.props.onPress();
    });
    await act(async () => {
      byLabel('TouchableOpacity', '保存提醒设置')!.props.onPress();
    });
    await settle();

    expect(applySettings).toHaveBeenCalledWith(
      expect.objectContaining({ start: 600, end: 1320, minimum: 3, maximum: 5 }),
      false,
    );
    expect(hasText('已保存提醒设置')).toBe(true);
  });

  it('keeps minimum <= maximum when adjusting steppers', async () => {
    (loadSettings as jest.Mock).mockResolvedValue({ ...baseSettings, minimum: 3, maximum: 3 });
    await mount();
    await act(async () => {
      byLabel('TouchableOpacity', '增加最少次数')!.props.onPress();
    });
    expect(byLabel('Text', '最少次数数值')!.props.children.join('')).toBe('4 次');
    expect(byLabel('Text', '最多次数数值')!.props.children.join('')).toBe('4 次');
  });
});
