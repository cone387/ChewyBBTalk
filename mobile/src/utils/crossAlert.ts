import { Alert, ActionSheetIOS, Platform } from 'react-native';
import { webAlert, webConfirm, webActionSheet } from './webAlert';
import { getDialogColorScheme } from '../theme/dialogTheme';
import { onSessionChange } from '../services/session';
import { subscribeHistoryPrivacy } from '../services/historyPrivacy';

function nativeAlert(title: string, message?: string, buttons?: Parameters<typeof Alert.alert>[2]) {
  const userInterfaceStyle = getDialogColorScheme();
  if (userInterfaceStyle) Alert.alert(title, message, buttons, { userInterfaceStyle });
  else if (buttons) Alert.alert(title, message, buttons);
  else Alert.alert(title, message);
}

function getPlatformOS(): string {
  return Platform?.OS ?? 'native';
}

function canUseWebDialog(): boolean {
  return getPlatformOS() === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined';
}

/**
 * 跨平台通知弹窗（单按钮"确定"）
 * Web 端使用 iOS 风格弹窗，Native 端使用 Alert.alert
 */
export function xAlert(title: string, message?: string): void {
  if (canUseWebDialog()) {
    webAlert(title, message);
  } else {
    nativeAlert(title, message);
  }
}

/**
 * 跨平台确认弹窗（确定/取消双按钮）
 * Web 端使用 iOS 风格弹窗，Native 端使用 Alert.alert
 */
export function xConfirm(
  title: string,
  message: string,
  onConfirm: () => void,
  onCancel?: () => void,
  options?: { confirmText?: string; cancelText?: string; destructive?: boolean },
): void {
  if (canUseWebDialog()) {
    webConfirm(title, message, onConfirm, onCancel, options);
  } else {
    nativeAlert(title, message, [
      { text: options?.cancelText || '取消', style: 'cancel', onPress: onCancel },
      { text: options?.confirmText || '确定', style: options?.destructive ? 'destructive' : 'default', onPress: onConfirm },
    ]);
  }
}

interface ActionSheetOption {
  text: string;
  destructive?: boolean;
}

type NativeSheet = { title: string; options: ActionSheetOption[]; onSelect: (index: number) => void; cancelText: string };
let nativeSheet: NativeSheet | null = null;
const sheetListeners = new Set<() => void>();
export const getNativeActionSheet = () => nativeSheet;
export function subscribeNativeActionSheet(listener: () => void) {
  sheetListeners.add(listener);
  return () => { sheetListeners.delete(listener); };
}
export function dismissNativeActionSheet() {
  nativeSheet = null;
  sheetListeners.forEach(listener => listener());
}
export function selectNativeActionSheet(sheet: NativeSheet, index: number) {
  if (sheet !== nativeSheet) return;
  dismissNativeActionSheet();
  if (index >= 0 && index < sheet.options.length) sheet.onSelect(index);
}
onSessionChange(dismissNativeActionSheet);
subscribeHistoryPrivacy(dismissNativeActionSheet);

/**
 * 跨平台操作菜单
 * iOS 使用 ActionSheetIOS，Android 使用 Alert.alert，Web 使用 iOS 风格底部菜单
 */
export function xActionSheet(
  title: string,
  options: ActionSheetOption[],
  onSelect: (index: number) => void,
  cancelText = '取消',
): void {
  if (canUseWebDialog()) {
    webActionSheet(title, options, onSelect, cancelText);
  } else if (getPlatformOS() === 'ios') {
    const labels = [...options.map(o => o.text), cancelText];
    const destructiveIndex = options.findIndex(o => o.destructive);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: labels,
        destructiveButtonIndex: destructiveIndex >= 0 ? destructiveIndex : undefined,
        cancelButtonIndex: labels.length - 1,
        userInterfaceStyle: getDialogColorScheme(),
      },
      (idx) => {
        if (idx < options.length) onSelect(idx);
      },
    );
  } else {
    // Android
    nativeSheet = { title, options, onSelect, cancelText };
    sheetListeners.forEach(listener => listener());
  }
}
