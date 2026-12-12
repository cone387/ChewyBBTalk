jest.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 88 }));
jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', ScrollView: 'ScrollView',
  TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', KeyboardAvoidingView: 'KeyboardAvoidingView',
  StyleSheet: { create: (value: unknown) => value }, Platform: { OS: 'ios' },
  Linking: { openURL: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ goBack: mockGoBack }) }));
jest.mock('../../src/theme/ThemeContext', () => ({ useTheme: () => ({ theme: require('../../src/theme/themes').THEMES[0] }) }));
jest.mock('../../src/config', () => ({ getApiBaseUrl: () => 'https://server.example' }));
jest.mock('../../src/services/passwordRecovery', () => ({ publicAuthRequest: jest.fn() }));
import React from 'react';
import PasswordRecoveryScreen from '../../src/screens/PasswordRecoveryScreen';
import { publicAuthRequest } from '../../src/services/passwordRecovery';
import { Linking } from 'react-native';
const { create, act } = require('react-test-renderer');
const mockGoBack = jest.fn();
const request = publicAuthRequest as jest.Mock;
let tree: any;
const childText = (children: any): string =>
  typeof children === 'string' ? children
    : typeof children === 'number' ? String(children)
      : Array.isArray(children) ? children.map(childText).join('')
        : '';
const input = (label: string) => tree.root.findAllByType('TextInput').find((node: any) => node.props.accessibilityLabel === label);
function type(label: string, value: string) { act(() => input(label).props.onChangeText(value)); }
const button = (label: string) => tree.root.findAllByType('TouchableOpacity').find((node: any) =>
  node.props.accessibilityLabel === label || node.findAllByType('Text').some((text: any) => childText(text.props.children) === label));
async function press(label: string) { await act(async () => button(label).props.onPress()); }
async function mount() { await act(async () => { tree = create(<PasswordRecoveryScreen />); }); }
const rendered = () => JSON.stringify(tree.toJSON());
function pending() {
  let resolve!: (value: any) => void; let reject!: (error: unknown) => void;
  request.mockReturnValueOnce(new Promise<any>((yes, no) => { resolve = yes; reject = no; }));
  return { resolve, reject };
}

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset().mockImplementation((path: string) =>
    path === 'policy'
      ? Promise.resolve({ password_recovery_enabled: true })
      : path === 'email-code/send'
        ? Promise.resolve({ message: '验证码已发送，如该邮箱已注册请查收邮件', cooldown_seconds: 60 })
        : Promise.resolve({ message: '密码已重置，请使用新密码登录' }));
  (Linking.openURL as jest.Mock).mockReturnValue(Promise.resolve());
});
afterEach(() => { jest.useRealTimers(); act(() => tree?.unmount()); tree = undefined; });

it('waits for the policy check before showing the email-only recovery form', async () => {
  const policy = pending();
  await act(async () => { tree = create(<PasswordRecoveryScreen />); });
  expect(input('账号邮箱')).toBeUndefined();
  expect(tree.root.findAllByType('ActivityIndicator').length).toBeGreaterThan(0);
  await act(async () => policy.resolve({ password_recovery_enabled: true }));
  expect(input('用户名')).toBeUndefined();
  expect(input('账号邮箱')).toBeDefined();
  expect(input('验证码')).toBeDefined();
  expect(input('新密码')).toBeDefined();
  expect(input('确认新密码')).toBeDefined();
  expect(button('获取验证码')).toBeDefined();
  expect(request).toHaveBeenCalledWith('policy');
});

it('explains recovery is unavailable when the policy disables it', async () => {
  request.mockImplementationOnce(() => Promise.resolve({ password_recovery_enabled: false }));
  await mount();
  expect(rendered()).toContain('当前服务暂未启用邮件找回');
  expect(input('账号邮箱')).toBeUndefined();
});

it('offers a retry after the policy check fails', async () => {
  request.mockImplementationOnce(() => Promise.reject(new Error('offline')));
  await mount();
  expect(rendered()).toContain('无法连接服务，点击重试');
  await press('无法连接服务，点击重试');
  expect(request).toHaveBeenCalledTimes(2);
  expect(input('账号邮箱')).toBeDefined();
});

it('requires an email before sending reset_password code and starts 60s countdown or retryAfter', async () => {
  jest.useFakeTimers();
  await mount();
  await press('获取验证码');
  expect(rendered()).toContain('请输入账号邮箱');
  expect(request).toHaveBeenCalledTimes(1);

  // 429 honors retryAfter
  type('账号邮箱', ' Alice@Example.COM ');
  request.mockRejectedValueOnce(Object.assign(new Error('发送过于频繁，请 18 秒后重试'), { retryAfter: 18 }));
  await press('获取验证码');
  expect(rendered()).toContain('发送过于频繁，请 18 秒后重试');
  expect(button('18s 后重试').props.disabled).toBe(true);
  await act(async () => { jest.advanceTimersByTime(18_000); });
  expect(button('获取验证码').props.disabled).toBe(false);

  // Success sends reset_password code and starts 60s countdown
  await press('获取验证码');
  expect(request).toHaveBeenLastCalledWith('email-code/send', { email: 'alice@example.com', purpose: 'reset_password' });
  expect(rendered()).toContain('验证码已发送');
  expect(button('60s 后重试').props.disabled).toBe(true);
});

it.each([
  ['', '', '', ''],
  ['alice@example.com', '', '12345678', '12345678'],
  ['alice@example.com', '123456', '1234567', '1234567'],
])('rejects incomplete recovery inputs %p %p %p without calling the API', async (email, code, password, confirm) => {
  await mount();
  type('账号邮箱', email); type('验证码', code); type('新密码', password); type('确认新密码', confirm);
  await press('重置密码');
  expect(request).toHaveBeenCalledTimes(1);
  expect(rendered()).toContain('请填写完整信息');
});

it('rejects mismatched confirm password before calling password/reset', async () => {
  await mount();
  type('账号邮箱', 'alice@example.com');
  type('验证码', '123456');
  type('新密码', 'newpassword1');
  type('确认新密码', 'different1');
  await press('重置密码');
  expect(request).toHaveBeenCalledTimes(1);
  expect(rendered()).toContain('两次输入的新密码不一致');
});

it('resets the password via POST /auth/password/reset and returns to login when done', async () => {
  await mount();
  type('账号邮箱', ' Alice@Example.COM ');
  type('验证码', ' 123456 ');
  type('新密码', 'newpassword');
  type('确认新密码', 'newpassword');
  await press('重置密码');
  expect(request).toHaveBeenLastCalledWith('password/reset', {
    email: 'alice@example.com',
    code: '123456',
    new_password: 'newpassword',
  });
  expect(rendered()).toContain('密码已重置，请使用新密码登录');
  expect(input('账号邮箱')).toBeUndefined();
  expect(input('验证码')).toBeUndefined();
  expect(input('新密码')).toBeUndefined();
  await press('返回登录');
  expect(mockGoBack).toHaveBeenCalledTimes(1);
});

it('submits the reset request only once per press burst', async () => {
  await mount();
  const pendingRequest = pending();
  type('账号邮箱', 'alice@example.com');
  type('验证码', '123456');
  type('新密码', 'newpassword');
  type('确认新密码', 'newpassword');
  const handler = button('重置密码').props.onPress;
  act(() => { void handler(); void handler(); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('password/reset', {
    email: 'alice@example.com',
    code: '123456',
    new_password: 'newpassword',
  });
  expect(input('账号邮箱').props.editable).toBe(false);
  expect(button('获取验证码').props.disabled).toBe(true);
  await act(async () => pendingRequest.resolve({ message: '密码已重置' }));
});

it.each([new Error('验证码无效或已过期'), {}])('keeps form values editable after reset error %p', async error => {
  await mount();
  request.mockRejectedValueOnce(error);
  type('账号邮箱', 'alice@example.com');
  type('验证码', '123456');
  type('新密码', 'newpassword');
  type('确认新密码', 'newpassword');
  await press('重置密码');
  expect(rendered()).toContain(error instanceof Error ? error.message : '请求失败，请重试');
  expect(input('账号邮箱').props.value).toBe('alice@example.com');
  expect(input('验证码').props.value).toBe('123456');
  expect(input('新密码').props.value).toBe('newpassword');
  expect(button('重置密码').props.disabled).toBe(false);
});

it('opens the support page and reports when it cannot be opened', async () => {
  await mount();
  await act(async () => button('联系服务提供方').props.onPress());
  expect(Linking.openURL).toHaveBeenCalledWith('https://server.example/support/');
  (Linking.openURL as jest.Mock).mockReturnValueOnce(Promise.reject(new Error('no browser')));
  await act(async () => button('联系服务提供方').props.onPress());
  expect(rendered()).toContain('无法打开帮助页面，请稍后重试');
});

it.each([true, false])('ignores pending send-code or reset results after leaving the page (success=%p)', async success => {
  await mount();
  const pendingRequest = pending();
  type('账号邮箱', 'alice@example.com');
  act(() => { void button('获取验证码').props.onPress(); });
  act(() => tree.unmount()); tree = undefined;
  await act(async () => { success ? pendingRequest.resolve({ message: 'done' }) : pendingRequest.reject(new Error('late failure')); });
  expect(mockGoBack).not.toHaveBeenCalled();
});
