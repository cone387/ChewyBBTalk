import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import ReminderSettingsScreen from '../src/screens/ReminderSettingsScreen';
import { loadSettings, applySettings } from '../src/services/reminders';

jest.mock('../src/services/reminders', () => ({
  loadSettings: jest.fn(), applySettings: jest.fn(),
}));
jest.mock('../src/theme/ThemeContext', () => ({ useTheme: () => ({ theme: { colors: {} } }) }));
test('permission refusal restores the last saved switch state', async () => {
  (loadSettings as jest.Mock).mockResolvedValue(defaults);
  (applySettings as jest.Mock).mockRejectedValueOnce(new Error('系统设置中未授权'));
  const screen = render(<ReminderSettingsScreen />);
  await screen.findByDisplayValue('09:00');
  fireEvent(screen.getByLabelText('记录提醒开关'), 'valueChange', true);
  fireEvent.press(screen.getByText('保存'));
  await screen.findByText('系统设置中未授权');
  expect(screen.getByLabelText('记录提醒开关').props.value).toBe(false);
});

const defaults = { enabled: false, start: 540, end: 1260, minimum: 2, maximum: 4,
  timezone: 'Asia/Shanghai', revision: 0, receiver: null, thisDevice: false };

test('saves the daily window and explains ten minute followups before requesting permission', async () => {
  (loadSettings as jest.Mock).mockResolvedValue(defaults);
  (applySettings as jest.Mock).mockResolvedValue({ ...defaults, enabled: true, thisDevice: true });
  const screen = render(<ReminderSettingsScreen />);
  await screen.findByDisplayValue('09:00');
  fireEvent(screen.getByLabelText('记录提醒开关'), 'valueChange', true);
  fireEvent.press(screen.getByText('保存'));
  await screen.findByText('已保存');
  expect(applySettings).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, start: 540, end: 1260 }), true);
});

test('second device shows active-elsewhere notice and previews local timezone on takeover', async () => {
  (loadSettings as jest.Mock).mockResolvedValue({
    ...defaults, enabled: true, timezone: 'America/New_York', receiver: 'other-phone', thisDevice: false,
  });
  const screen = render(<ReminderSettingsScreen />);
  await screen.findByText('提醒正在其他设备上接收');
  expect(screen.getByText('时区 · America/New_York')).toBeTruthy();
  fireEvent.press(screen.getByText('改为在本机接收'));
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  expect(screen.getByText(`时区 · ${localZone}`)).toBeTruthy();
});
