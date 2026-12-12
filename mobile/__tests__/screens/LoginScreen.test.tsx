jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', ScrollView: 'ScrollView', Image: 'Image',
  TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', KeyboardAvoidingView: 'KeyboardAvoidingView',
  StyleSheet: { create: (value: unknown) => value }, Platform: { OS: 'ios' },
  Modal: 'Modal', FlatList: 'FlatList', Linking: { openURL: jest.fn() },
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: mockNavigate }) }));
jest.mock('../../src/theme/ThemeContext', () => ({ useTheme: () => ({ theme: require('../../src/theme/themes').THEMES[0] }) }));
jest.mock('../../src/services/passwordRecovery', () => ({ publicAuthRequest: jest.fn() }));
jest.mock('../../src/services/auth', () => ({
  login: jest.fn(),
  loginWithCode: jest.fn(),
  sendEmailCode: jest.fn(),
  register: jest.fn(),
}));
jest.mock('../../src/utils/crossAlert', () => ({ xAlert: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(), setItem: jest.fn() }));
const DEFAULT = 'https://default.example';
const mockConfig = { base: DEFAULT, setBase: jest.fn(async (url: string) => { mockConfig.base = url; }) };
jest.mock('../../src/config', () => ({
  getApiBaseUrl: () => mockConfig.base,
  setApiBaseUrl: (url: string) => mockConfig.setBase(url),
  DEFAULT_URL: DEFAULT,
}));
import React from 'react';
import LoginScreen from '../../src/screens/LoginScreen';
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
import { publicAuthRequest } from '../../src/services/passwordRecovery';
import { login, loginWithCode, sendEmailCode, register } from '../../src/services/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import { xAlert } from '../../src/utils/crossAlert';
const { create, act } = require('react-test-renderer');
const mockNavigate = jest.fn();
const policy = publicAuthRequest as jest.Mock;
const loginMock = login as jest.Mock;
const loginWithCodeMock = loginWithCode as jest.Mock;
const sendEmailCodeMock = sendEmailCode as jest.Mock;
const registerMock = register as jest.Mock;

const verifiedPolicy = {
  registration_enabled: true,
  email_code_enabled: true,
  email_verification_required: true,
  password_recovery_enabled: true,
};

const noSmtpPolicy = {
  registration_enabled: true,
  email_code_enabled: false,
  email_verification_required: false,
  password_recovery_enabled: false,
};

const strictUnconfiguredPolicy = {
  registration_enabled: true,
  email_code_enabled: false,
  email_verification_required: true,
  password_recovery_enabled: false,
};

let tree: any;
let onLoginSuccess: jest.Mock;
const childText = (children: any): string =>
  typeof children === 'string' ? children
    : typeof children === 'number' ? String(children)
      : Array.isArray(children) ? children.map(childText).join('')
        : '';
const input = (label: string) => tree.root.findAllByType('TextInput').find((node: any) => node.props.accessibilityLabel === label || node.props.placeholder === label);
function type(label: string, value: string) { act(() => input(label).props.onChangeText(value)); }
// Prefer the innermost match: the modal overlay wraps every sheet control and
// would otherwise swallow presses meant for a specific row or button.
function tappable(label: string) {
  const matches = tree.root.findAllByType('TouchableOpacity').filter((node: any) =>
    node.props.accessibilityLabel === label || node.findAllByType('Text').some((text: any) => childText(text.props.children) === label));
  return matches.find((node: any) => !matches.some((other: any) => other !== node && node.findAllByType('TouchableOpacity').includes(other)));
}
const button = tappable;
async function press(label: string) { await act(async () => tappable(label).props.onPress()); }
async function mount() { await act(async () => { tree = create(<LoginScreen onLoginSuccess={onLoginSuccess} />); }); }
const picker = () => tree.root.findAllByType('Modal')[0];
const rendered = () => JSON.stringify(tree.toJSON());
const serverRowsWithUrl = (url: string) => {
  const matches = tree.root.findAllByType('TouchableOpacity')
    .filter((node: any) => node.findAllByType('Text').some((text: any) => text.props.children === url));
  return matches.filter((node: any) => !matches.some((other: any) => other !== node && node.findAllByType('TouchableOpacity').includes(other)));
};
function savedServers(list: unknown[]) { (AsyncStorage.getItem as jest.Mock).mockResolvedValue(JSON.stringify(list)); }

beforeEach(() => {
  jest.clearAllMocks();
  onLoginSuccess = jest.fn();
  policy.mockReset().mockResolvedValue(verifiedPolicy);
  loginMock.mockReset().mockResolvedValue({ success: true });
  loginWithCodeMock.mockReset().mockResolvedValue({ success: true });
  sendEmailCodeMock.mockReset().mockResolvedValue({ success: true, message: '验证码已发送，请查收邮件', cooldownSeconds: 60 });
  registerMock.mockReset().mockResolvedValue({ success: true });
  (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
  (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
  mockConfig.base = DEFAULT;
  mockConfig.setBase.mockReset().mockImplementation(async (url: string) => { mockConfig.base = url; });
});
afterEach(() => { jest.useRealTimers(); act(() => tree?.unmount()); tree = undefined; });

it('renders email-only login form and verified register form without username field', async () => {
  await mount();
  expect(input('用户名')).toBeUndefined();
  expect(input('邮箱')).toBeDefined();
  expect(input('密码')).toBeDefined();
  expect(input('验证码')).toBeUndefined();
  expect(button('密码登录')).toBeDefined();
  expect(button('验证码登录')).toBeDefined();
  expect(button('创建新账户').props.disabled).toBe(false);

  await press('创建新账户');
  expect(input('用户名')).toBeUndefined();
  expect(input('邮箱')).toBeDefined();
  expect(input('验证码')).toBeDefined();
  expect(button('获取验证码')).toBeDefined();
  expect(input('密码')).toBeDefined();
  expect(input('确认密码')).toBeDefined();
  expect(input('显示名称')).toBeDefined();
  expect(button('登录已有账户')).toBeDefined();
});

it('locks registration switching when the server policy disables it', async () => {
  policy.mockResolvedValue({ ...verifiedPolicy, registration_enabled: false });
  await mount();
  expect(button('当前服务暂未开放注册').props.disabled).toBe(true);
  expect(input('确认密码')).toBeUndefined();
});

it('rejects a blank email/password submission without contacting the server', async () => {
  await mount();
  await press('登录  →');
  expect(xAlert).toHaveBeenCalledWith('提示', '请输入邮箱和密码');
  expect(loginMock).not.toHaveBeenCalled();
});

it('signs in with normalized email and password and reports success', async () => {
  await mount();
  type('邮箱', ' Alice@Example.COM ');
  type('密码', 'secret');
  await press('登录  →');
  expect(loginMock).toHaveBeenCalledWith('alice@example.com', 'secret');
  expect(onLoginSuccess).toHaveBeenCalledTimes(1);
  expect(xAlert).not.toHaveBeenCalled();
});

it('shows the server error when credentials are rejected', async () => {
  loginMock.mockResolvedValue({ success: false, error: '邮箱或密码错误' });
  await mount();
  type('邮箱', 'alice@example.com');
  type('密码', 'wrong');
  await press('登录  →');
  expect(xAlert).toHaveBeenCalledWith('登录失败', '邮箱或密码错误');
  expect(onLoginSuccess).not.toHaveBeenCalled();
});

it('reports a network failure and allows retrying', async () => {
  loginMock.mockRejectedValueOnce(new Error('offline'));
  await mount();
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  await press('登录  →');
  expect(xAlert).toHaveBeenCalledWith('错误', '网络错误，请稍后重试');
  expect(button('登录  →').props.disabled).toBe(false);
  await press('登录  →');
  expect(loginMock).toHaveBeenCalledTimes(2);
});

it('submits the login request only once per press burst', async () => {
  let resolve!: (value: any) => void;
  loginMock.mockReturnValueOnce(new Promise<any>(yes => { resolve = yes; }));
  await mount();
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  const submit = button('登录  →');
  const handler = submit.props.onPress;
  act(() => { void handler(); void handler(); });
  expect(loginMock).toHaveBeenCalledTimes(1);
  expect(submit.props.disabled).toBe(true);
  await act(async () => resolve({ success: true }));
  expect(onLoginSuccess).toHaveBeenCalledTimes(1);
});

it('toggles to email+code login, sends code with 60s countdown, honors retry_after, and logs in', async () => {
  jest.useFakeTimers();
  await mount();
  await press('验证码登录');
  expect(input('密码')).toBeUndefined();
  expect(input('验证码')).toBeDefined();

  // Missing email prevents sendCode
  await press('获取验证码');
  expect(xAlert).toHaveBeenCalledWith('提示', '请输入邮箱');
  expect(sendEmailCodeMock).not.toHaveBeenCalled();

  // 429 honors retryAfter
  type('邮箱', ' Alice@Example.COM ');
  sendEmailCodeMock.mockResolvedValueOnce({ success: false, error: '发送过于频繁，请 12 秒后重试', retryAfter: 12 });
  await press('获取验证码');
  expect(xAlert).toHaveBeenCalledWith('发送失败', '发送过于频繁，请 12 秒后重试');
  expect(button('12s 后重试').props.disabled).toBe(true);
  await act(async () => { jest.advanceTimersByTime(12_000); });
  expect(button('获取验证码').props.disabled).toBe(false);

  // Successful send starts 60s countdown
  await press('获取验证码');
  expect(sendEmailCodeMock).toHaveBeenLastCalledWith('alice@example.com', 'login');
  expect(button('60s 后重试').props.disabled).toBe(true);
  expect(rendered()).toContain('验证码已发送，请查收邮件');

  // Blank code rejected before submit
  await press('登录  →');
  expect(xAlert).toHaveBeenCalledWith('提示', '请输入邮箱和验证码');
  expect(loginWithCodeMock).not.toHaveBeenCalled();

  // Valid code logs in
  type('验证码', ' 654321 ');
  await press('登录  →');
  expect(loginWithCodeMock).toHaveBeenCalledWith('alice@example.com', '654321');
  expect(onLoginSuccess).toHaveBeenCalledTimes(1);
});

it('registers in verified SMTP mode with code and confirm password validation', async () => {
  await mount();
  await press('创建新账户');

  type('邮箱', 'newuser@example.com');
  type('密码', 'strongpass1');
  type('确认密码', 'strongpass1');
  await press('注册  →');
  expect(xAlert).toHaveBeenCalledWith('提示', '请输入邮箱验证码');
  expect(registerMock).not.toHaveBeenCalled();

  await press('获取验证码');
  expect(sendEmailCodeMock).toHaveBeenCalledWith('newuser@example.com', 'register');

  type('验证码', '123456');
  type('确认密码', 'mismatch1');
  await press('注册  →');
  expect(xAlert).toHaveBeenCalledWith('提示', '两次输入的密码不一致');
  expect(registerMock).not.toHaveBeenCalled();

  type('确认密码', 'strongpass1');
  type('显示名称', '  Alice  ');
  await press('注册  →');
  expect(registerMock).toHaveBeenCalledWith({
    email: 'newuser@example.com',
    password: 'strongpass1',
    code: '123456',
    display_name: 'Alice',
  });
  expect(onLoginSuccess).toHaveBeenCalledTimes(1);
});

it('hides code login tab, forgot password, and register code input in no-SMTP self-hosted mode', async () => {
  policy.mockResolvedValue(noSmtpPolicy);
  await mount();
  expect(button('验证码登录')).toBeUndefined();
  expect(button('忘记密码？')).toBeUndefined();

  await press('创建新账户');
  expect(input('验证码')).toBeUndefined();
  expect(button('获取验证码')).toBeUndefined();

  type('邮箱', 'selfhost@example.com');
  type('密码', 'strongpass1');
  type('确认密码', 'strongpass1');
  await press('注册  →');
  expect(registerMock).toHaveBeenCalledWith({
    email: 'selfhost@example.com',
    password: 'strongpass1',
    display_name: undefined,
  });
  expect(onLoginSuccess).toHaveBeenCalledTimes(1);
});

it('shows SMTP notice and blocks registration in strict-unconfigured mode', async () => {
  policy.mockResolvedValue(strictUnconfiguredPolicy);
  await mount();
  expect(button('验证码登录')).toBeUndefined();
  await press('创建新账户');
  expect(rendered()).toContain('尚未配置邮件发送（SMTP）');
  expect(button('注册  →').props.disabled).toBe(true);
  type('邮箱', 'strict@example.com');
  type('密码', 'strongpass1');
  type('确认密码', 'strongpass1');
  await press('注册  →');
  expect(registerMock).not.toHaveBeenCalled();
});

it('falls back to password login instead of hiding both inputs when policy is loading or fails after selecting code login', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('验证码登录');
  expect(input('验证码')).toBeDefined();
  expect(input('密码')).toBeUndefined();

  await press('使用自建服务');
  await press('默认服务');
  let resolvePolicy!: (value: any) => void;
  policy.mockReturnValueOnce(new Promise(resolve => { resolvePolicy = resolve; }));
  await press('自建服务');

  // While policy is pending on the new server, password input is shown (never both hidden)
  expect(input('密码')).toBeDefined();
  expect(input('验证码')).toBeUndefined();
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  await press('登录  →');
  expect(loginMock).toHaveBeenCalledWith('alice@example.com', 'secret');
  expect(xAlert).not.toHaveBeenCalledWith('提示', '请输入邮箱和验证码');

  // Also stays in password login when policy rejects
  policy.mockRejectedValueOnce(new Error('offline'));
  await act(async () => resolvePolicy(noSmtpPolicy));
  expect(input('密码')).toBeDefined();
});

it('disables registration and allows retrying when policy loading fails while keeping password login usable', async () => {
  policy.mockRejectedValueOnce(new Error('offline'));
  await mount();
  expect(rendered()).toContain('无法读取服务设置');
  expect(button('创建新账户').props.disabled).toBe(true);
  expect(button('重试读取设置')).toBeDefined();

  // Password login still works when policy failed
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  await press('登录  →');
  expect(loginMock).toHaveBeenCalledWith('alice@example.com', 'secret');

  // Retrying policy enables registration once loaded
  policy.mockResolvedValueOnce(verifiedPolicy);
  await press('重试读取设置');
  expect(policy).toHaveBeenCalledTimes(2);
  expect(button('创建新账户').props.disabled).toBe(false);
});

it('blocks registration submission while policy is pending or failed after switching servers in register mode', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('创建新账户');
  await press('使用自建服务');
  await press('默认服务');
  let rejectPolicy!: (err: Error) => void;
  policy.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectPolicy = reject; }));
  await press('自建服务');

  // Policy still loading: code row defaults safely (or blocked), register button disabled, submit blocked
  expect(button('注册  →').props.disabled).toBe(true);
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  type('确认密码', 'secret');
  await press('注册  →');
  expect(registerMock).not.toHaveBeenCalled();

  await act(async () => rejectPolicy(new Error('offline')));
  expect(button('注册  →').props.disabled).toBe(true);
  expect(rendered()).toContain('无法读取服务设置');
  await press('注册  →');
  expect(registerMock).not.toHaveBeenCalled();
});

it('blocks registration after switching to a server that disallows it', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('创建新账户');
  await press('使用自建服务');
  await press('默认服务');
  policy.mockResolvedValueOnce({ ...verifiedPolicy, registration_enabled: false });
  await press('自建服务');
  await act(async () => { await Promise.resolve(); });
  type('邮箱', 'alice@example.com');
  type('密码', 'secret');
  type('确认密码', 'secret');
  type('验证码', '123456');
  await press('注册  →');
  expect(registerMock).not.toHaveBeenCalled();
  expect(xAlert).toHaveBeenCalledWith('暂未开放注册', expect.any(String));
});

it('navigates to password recovery from the login form when enabled', async () => {
  await mount();
  await press('忘记密码？');
  expect(mockNavigate).toHaveBeenCalledWith('PasswordRecovery');
});

it('reveals and hides the password', async () => {
  await mount();
  type('密码', 'secret');
  expect(input('密码').props.secureTextEntry).toBe(true);
  await press('显示密码');
  expect(input('密码').props.secureTextEntry).toBe(false);
  expect(button('隐藏密码')).toBeDefined();
  await press('隐藏密码');
  expect(input('密码').props.secureTextEntry).toBe(true);
});

it('opens the privacy policy when registering', async () => {
  await mount();
  await press('创建新账户');
  await act(async () => tree.root.findAllByType('Text').find((t: any) => t.props.children === '隐私政策').props.onPress());
  expect(Linking.openURL).toHaveBeenCalledWith(`${DEFAULT}/privacy-policy/`);
});

it('toggles the advanced panel and reflects the active server after switching', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  expect(button('使用自建服务')).toBeDefined();
  await press('使用自建服务');
  expect(button('收起服务设置')).toBeDefined();
  await press('默认服务');
  expect(picker().props.visible).toBe(true);
  await press('自建服务');
  expect(picker().props.visible).toBe(false);
  await press('收起服务设置');
  expect(button('使用自建服务')).toBeUndefined();
  expect(button('当前使用：自建服务 · 切换服务')).toBeDefined();
});

it('loads saved servers without duplicating an explicit default entry', async () => {
  savedServers([{ label: '自建服务', url: DEFAULT }, { label: '备用', url: 'https://backup.example' }]);
  await mount();
  await press('使用自建服务');
  await press('自建服务');
  expect(serverRowsWithUrl(DEFAULT)).toHaveLength(1);
  expect(serverRowsWithUrl('https://backup.example')).toHaveLength(1);
});

it('adds a server with a trimmed url, a custom label and selects it', async () => {
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('添加服务地址');
  type('https://your-server.com', 'https://custom.example///');
  type('名称（可选）', '我的服务');
  await press('添加');
  expect(AsyncStorage.setItem).toHaveBeenCalledWith('bbtalk_servers', JSON.stringify([
    { label: '默认服务', url: DEFAULT }, { label: '我的服务', url: 'https://custom.example' }]));
  expect(mockConfig.setBase).toHaveBeenCalledWith('https://custom.example');
  expect(picker().props.visible).toBe(false);
  expect(button('我的服务')).toBeDefined();
});

it('defaults the label to the url and rejects empty or duplicate server entries', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('添加服务地址');
  await press('添加');
  expect(xAlert).toHaveBeenCalledWith('提示', '请输入服务地址');
  type('https://your-server.com', 'https://custom.example');
  await press('添加');
  expect(xAlert).toHaveBeenCalledWith('提示', '该地址已存在');
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  type('https://your-server.com', 'https://other.example/');
  await press('添加');
  expect(JSON.parse((AsyncStorage.setItem as jest.Mock).mock.calls[0][1])).toEqual([
    { label: '默认服务', url: DEFAULT }, { label: '自建服务', url: 'https://custom.example' }, { label: 'https://other.example', url: 'https://other.example' }]);
});

it('selecting another server closes the picker and re-checks the policy', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('自建服务');
  expect(mockConfig.setBase).toHaveBeenCalledWith('https://custom.example');
  expect(picker().props.visible).toBe(false);
  expect(policy).toHaveBeenCalledTimes(2);
});

it('removes a custom server and falls back to the default when it was selected', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('自建服务');
  await press('删除服务 自建服务');
  expect(AsyncStorage.setItem).toHaveBeenCalledWith('bbtalk_servers', JSON.stringify([{ label: '默认服务', url: DEFAULT }]));
  expect(mockConfig.setBase).toHaveBeenCalledWith(DEFAULT);
});

it('never offers removal for the default server entry', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('自建服务');
  expect(button('删除服务 默认服务')).toBeUndefined();
});

it('cancelling the add-server form restores the list and the backdrop closes the picker', async () => {
  await mount();
  await press('使用自建服务');
  await press('默认服务');
  await press('添加服务地址');
  await press('取消');
  expect(input('https://your-server.com')).toBeUndefined();
  expect(button('添加服务地址')).toBeDefined();
  await act(async () => picker().findAllByType('TouchableOpacity')[0].props.onPress());
  expect(picker().props.visible).toBe(false);
});

it('disables mode, method, server, recovery, and submit controls while sendEmailCode is pending and blocks concurrent submit', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  let resolveSend!: (value: any) => void;
  sendEmailCodeMock.mockReturnValueOnce(new Promise<any>(resolve => { resolveSend = resolve; }));

  await mount();
  await press('使用自建服务');
  await press('验证码登录');
  type('邮箱', 'alice@example.com');

  await act(async () => { void button('获取验证码').props.onPress(); });

  expect(button('发送中...').props.disabled).toBe(true);
  expect(button('选择服务').props.disabled).toBe(true);
  expect(button('密码登录').props.disabled).toBe(true);
  expect(button('验证码登录').props.disabled).toBe(true);
  expect(button('登录  →').props.disabled).toBe(true);
  expect(button('忘记密码？').props.disabled).toBe(true);
  expect(button('创建新账户').props.disabled).toBe(true);

  await act(async () => {
    void button('登录  →').props.onPress();
    button('创建新账户').props.onPress();
    button('密码登录').props.onPress();
    button('忘记密码？').props.onPress();
  });
  expect(loginWithCodeMock).not.toHaveBeenCalled();
  expect(loginMock).not.toHaveBeenCalled();
  expect(registerMock).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(input('验证码')).toBeDefined();

  await act(async () => resolveSend({ success: true, cooldownSeconds: 60, message: '验证码已发送，请查收邮件' }));

  expect(button('选择服务').props.disabled).toBe(false);
  expect(button('密码登录').props.disabled).toBe(false);
  expect(button('验证码登录').props.disabled).toBe(false);
  expect(button('登录  →').props.disabled).toBe(false);
  expect(button('忘记密码？').props.disabled).toBe(false);
  expect(button('创建新账户').props.disabled).toBe(false);
  expect(button('60s 后重试').props.disabled).toBe(true);
});

it('scopes in-flight sendEmailCode completion on server switch without cross-bleeding cooldown or stale locks', async () => {
  savedServers([{ label: '自建服务', url: 'https://custom.example' }]);
  let resolveOld!: (value: any) => void;
  let resolveNew!: (value: any) => void;
  sendEmailCodeMock
    .mockReturnValueOnce(new Promise<any>(resolve => { resolveOld = resolve; }))
    .mockReturnValueOnce(new Promise<any>(resolve => { resolveNew = resolve; }));

  await mount();
  await press('使用自建服务');
  await press('验证码登录');
  type('邮箱', 'alice@example.com');

  await act(async () => { void button('获取验证码').props.onPress(); });
  expect(button('发送中...')).toBeDefined();

  // Simulate switching to the custom server before the first sendEmailCode resolves.
  await act(async () => serverRowsWithUrl('https://custom.example')[0].props.onPress());
  expect(mockConfig.base).toBe('https://custom.example');
  expect(button('选择服务').props.disabled).toBe(false);

  // Switch to code login on the new server and send a new verification code.
  await press('验证码登录');
  expect(button('获取验证码').props.disabled).toBe(false);
  await act(async () => { void button('获取验证码').props.onPress(); });
  expect(button('发送中...')).toBeDefined();

  // Stale completion from the previous server must neither bleed cooldown/notice nor unlock the active request.
  await act(async () => resolveOld({ success: true, cooldownSeconds: 60, message: 'old server notice' }));
  expect(rendered()).not.toContain('old server notice');
  expect(button('发送中...').props.disabled).toBe(true);

  await act(async () => resolveNew({ success: true, cooldownSeconds: 45, message: 'new server notice' }));
  expect(rendered()).toContain('new server notice');
  expect(button('45s 后重试').props.disabled).toBe(true);
});
