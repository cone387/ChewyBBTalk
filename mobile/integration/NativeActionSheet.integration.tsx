import React from 'react';
import { Modal, Platform, ScrollView, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import NativeActionSheet from '../src/components/NativeActionSheet';
import { dismissNativeActionSheet, getNativeActionSheet, xActionSheet } from '../src/utils/crossAlert';
import { clearSession, setSession } from '../src/services/session';
import { setHistoryLocked, setHistoryPrivacyReady } from '../src/services/historyPrivacy';
import { THEMES } from '../src/theme/themes';

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 24 }) }));
jest.mock('../src/theme/ThemeContext', () => ({ useTheme: () => ({ theme: require('../src/theme/themes').THEMES[0] }) }));
jest.mock('../src/theme/GlassPreferences', () => ({ useGlassPreferences: () => ({ reduceMotion: true }) }));

const originalOS = Platform.OS;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  clearSession(); setSession('https://sheet.example', 1);
  setHistoryPrivacyReady(true); setHistoryLocked(false);
  dismissNativeActionSheet();
});
afterEach(() => {
  act(() => dismissNativeActionSheet());
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
});

const options = ['编辑', '置顶', '分享', '复制', '删除', '设为私密'].map(text => ({ text, destructive: text === '删除' }));
test('renders a scrollable complete Android menu and preserves original action indexes', () => {
  const select = jest.fn();
  const screen = render(<NativeActionSheet />);
  act(() => xActionSheet('操作', options, select));
  options.forEach(option => expect(screen.getByRole('button', { name: option.text })).toBeTruthy());
  expect(screen.UNSAFE_getByType(ScrollView)).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByText('删除').props.style).color).toBe(THEMES[0].colors.danger);
  expect(screen.UNSAFE_getByType(Modal).props.animationType).toBe('none');
  fireEvent.press(screen.getByRole('button', { name: '设为私密' }));
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith(5);
  expect(getNativeActionSheet()).toBeNull();
});

test.each(['cancel', 'back', 'lock'])('dismisses on %s without invoking a business action', reason => {
  const select = jest.fn();
  const screen = render(<NativeActionSheet />);
  act(() => xActionSheet('操作', options, select));
  if (reason === 'cancel') fireEvent.press(screen.getByText('取消'));
  else if (reason === 'back') act(() => screen.UNSAFE_getByType(Modal).props.onRequestClose());
  else act(() => setHistoryLocked(true));
  expect(getNativeActionSheet()).toBeNull();
  expect(select).not.toHaveBeenCalled();
});
