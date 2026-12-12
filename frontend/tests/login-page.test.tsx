import { act, cleanup, fireEvent, render as renderComponent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
const render = (ui: React.ReactNode) => renderComponent(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>);
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LoginPage from '../src/pages/LoginPage';

const auth = vi.hoisted(() => ({
  login: vi.fn(),
  loginWithCode: vi.fn(),
  sendEmailCode: vi.fn(),
  register: vi.fn(),
  resetPassword: vi.fn(),
  getAuthPolicy: vi.fn(),
}));
vi.mock('../src/services/auth', () => auth);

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

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  auth.getAuthPolicy.mockResolvedValue(verifiedPolicy);
  auth.login.mockResolvedValue({ success: false, error: '邮箱或密码错误' });
  auth.loginWithCode.mockResolvedValue({ success: false, error: '验证码无效或已过期' });
  auth.sendEmailCode.mockResolvedValue({ success: true, message: '验证码已发送，请查收邮件（10 分钟内有效）', cooldownSeconds: 60 });
  auth.register.mockResolvedValue({ success: false, error: '该邮箱已注册，请直接登录' });
  auth.resetPassword.mockResolvedValue({ success: true, message: '密码已重置，请使用新密码登录' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function page(policy = verifiedPolicy) {
  auth.getAuthPolicy.mockResolvedValue(policy);
  const view = render(<LoginPage />);
  if (policy.registration_enabled) {
    await screen.findByRole('button', { name: '创建新账户' });
  } else {
    await screen.findByText('当前服务未开放注册，请联系管理员');
  }
  return view;
}
function credentials(email = 'alice@example.com', password = 'secret-password-1') {
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
}
function submit() { fireEvent.submit(screen.getByLabelText('邮箱').closest('form')!); }

it('restores only the remembered email, never a password', async () => {
  localStorage.setItem('bbtalk_saved_email', 'alice@example.com');
  await page();
  expect((screen.getByLabelText('邮箱') as HTMLInputElement).value).toBe('alice@example.com');
  expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
});

it('honors the opt-out even when an older saved email exists', async () => {
  localStorage.setItem('bbtalk_remember_email', 'false');
  localStorage.setItem('bbtalk_saved_email', 'alice@example.com');
  await page();
  expect((screen.getByLabelText('邮箱') as HTMLInputElement).value).toBe('');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
});

it('does not send an incomplete form to the server', async () => {
  await page();
  submit();
  expect(await screen.findByText('请输入邮箱和密码')).toBeTruthy();
  expect(auth.login).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByLabelText('邮箱'));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });
  submit();
  expect(document.activeElement).toBe(screen.getByLabelText('密码'));
});

it('reveals the password without submitting and resets visibility when changing modes', async () => {
  await page();
  credentials();
  const password = screen.getByLabelText('密码') as HTMLInputElement;
  expect(password.autocomplete).toBe('current-password');
  fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
  expect(password.type).toBe('text');
  expect(password.value).toBe('secret-password-1');
  expect(screen.getByRole('button', { name: '隐藏密码' }).getAttribute('aria-pressed')).toBe('true');
  expect(auth.login).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '隐藏密码' }));
  expect(password.type).toBe('password');
  fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  expect(password.type).toBe('password');
  expect(password.autocomplete).toBe('new-password');
  expect(screen.getByLabelText('邮箱').getAttribute('autocomplete')).toBe('email');
  expect(screen.getByLabelText(/昵称/).getAttribute('autocomplete')).toBe('nickname');
});

it('keeps authentication errors beside the form until the user retries', async () => {
  await page();
  credentials();
  submit();
  const alert = await screen.findByRole('alert');
  const form = screen.getByLabelText('密码').closest('form')!;
  expect(form.contains(alert)).toBe(true);
  expect(form.getAttribute('aria-describedby')).toBe(alert.id);
  auth.login.mockReturnValue(new Promise(() => {}));
  submit();
  expect(screen.queryByRole('alert')).toBeNull();
  expect((screen.getByRole('button', { name: '显示密码' }) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps login usable when registration policy is unavailable and allows retry', async () => {
  auth.getAuthPolicy.mockRejectedValueOnce(new Error('offline'));
  render(<LoginPage />);
  fireEvent.click(await screen.findByRole('button', { name: '重试读取注册设置' }));
  await screen.findByRole('button', { name: '创建新账户' });
  expect(auth.getAuthPolicy).toHaveBeenCalledTimes(2);
  credentials();
  submit();
  expect(await screen.findByText('邮箱或密码错误')).toBeTruthy();
});

it('hides registration when the server disables it', async () => {
  await page({ ...verifiedPolicy, registration_enabled: false });
  expect(screen.queryByRole('button', { name: '创建新账户' })).toBeNull();
  credentials();
  submit();
  await waitFor(() => expect(auth.login).toHaveBeenCalledWith('alice@example.com', 'secret-password-1'));
});

it('aborts policy loading on unmount and ignores its late result', async () => {
  let finish!: (value: typeof verifiedPolicy) => void;
  auth.getAuthPolicy.mockImplementation(signal => {
    expect(signal.aborted).toBe(false);
    return new Promise(resolve => { finish = resolve; });
  });
  const view = render(<LoginPage />);
  const signal = auth.getAuthPolicy.mock.calls[0][0] as AbortSignal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { finish(verifiedPolicy); });
});

it('disables all credentials and rejects a second submission while login is pending', async () => {
  auth.login.mockReturnValue(new Promise(() => {}));
  await page();
  credentials();
  submit();
  submit();
  expect((screen.getByLabelText('邮箱') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText('密码') as HTMLInputElement).disabled).toBe(true);
  expect(auth.login).toHaveBeenCalledTimes(1);
});

it.each([false, true])('saves email according to remember=%s and clears the previous privacy lock', async remember => {
  auth.login.mockResolvedValue({ success: true });
  await page();
  credentials('Alice@Example.com', 'secret-password-1');
  if (!remember) fireEvent.click(screen.getByRole('checkbox'));
  localStorage.setItem('bbtalk_privacy_mode', 'true');
  localStorage.setItem('bbtalk_privacy_timestamp', '123');
  await act(async () => submit());
  expect(screen.getByText('登录成功！')).toBeTruthy();
  expect(localStorage.getItem('bbtalk_saved_email')).toBe(remember ? 'alice@example.com' : null);
  expect(localStorage.getItem('bbtalk_privacy_mode')).toBeNull();
  expect(localStorage.getItem('bbtalk_privacy_timestamp')).toBeNull();
  expect((screen.getByLabelText('密码') as HTMLInputElement).disabled).toBe(true);
  submit();
  expect(auth.login).toHaveBeenCalledTimes(1);
});

it('switches to verification code login, sends code with 60s countdown, honors retry_after on 429, and logs in', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await page();
  fireEvent.click(screen.getByRole('button', { name: '验证码登录' }));
  expect(screen.queryByLabelText('密码')).toBeNull();

  // Missing email prevents sending code
  fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  expect(await screen.findByText('请输入邮箱')).toBeTruthy();
  expect(auth.sendEmailCode).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });

  // 429 honors retry_after countdown
  auth.sendEmailCode.mockResolvedValueOnce({ success: false, error: '发送过于频繁，请 12 秒后重试', retryAfter: 12 });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  });
  expect(screen.getByText('发送过于频繁，请 12 秒后重试')).toBeTruthy();
  expect((screen.getByRole('button', { name: '12s 后重试' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { vi.advanceTimersByTime(12000); });
  expect(screen.getByRole('button', { name: '获取验证码' })).toBeTruthy();

  // Successful send starts 60s countdown
  auth.sendEmailCode.mockResolvedValueOnce({ success: true, message: '验证码已发送', cooldownSeconds: 60 });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  });
  expect(auth.sendEmailCode).toHaveBeenLastCalledWith('alice@example.com', 'login');
  expect((screen.getByRole('button', { name: '60s 后重试' }) as HTMLButtonElement).disabled).toBe(true);

  // Empty code blocked before submit
  submit();
  expect(screen.getByText('请输入邮箱和验证码')).toBeTruthy();
  expect(auth.loginWithCode).not.toHaveBeenCalled();

  // Valid 6-digit code logs in
  auth.loginWithCode.mockResolvedValueOnce({ success: true });
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '654321' } });
  await act(async () => submit());
  expect(auth.loginWithCode).toHaveBeenCalledWith('alice@example.com', '654321');
  expect(screen.getByText('登录成功！')).toBeTruthy();
  expect(localStorage.getItem('bbtalk_saved_email')).toBe('alice@example.com');
});

it('clears stale validation errors when switching to registration', async () => {
  await page();
  submit();
  expect(screen.getByText('请输入邮箱和密码')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  expect(screen.queryByText('请输入邮箱和密码')).toBeNull();
  expect(screen.getByLabelText('邮箱')).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('requires verification code and checks password confirmation in verified SMTP register mode', async () => {
  await page(verifiedPolicy);
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  expect(screen.getByLabelText('验证码')).toBeTruthy();
  expect(screen.getByRole('button', { name: '获取验证码' })).toBeTruthy();

  // Missing code
  credentials('newuser@example.com', 'strongpass1');
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  submit();
  expect(await screen.findByText('请输入邮箱验证码')).toBeTruthy();
  expect(auth.register).not.toHaveBeenCalled();

  // Send register code
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  });
  expect(auth.sendEmailCode).toHaveBeenCalledWith('newuser@example.com', 'register');

  // Password mismatch guard
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'different1' } });
  submit();
  expect(await screen.findByText('两次输入的密码不一致')).toBeTruthy();
  expect(auth.register).not.toHaveBeenCalled();

  // Matching passwords submits registration with code
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  fireEvent.change(screen.getByLabelText(/昵称/), { target: { value: 'Newbie' } });
  auth.register.mockResolvedValueOnce({ success: true });
  await act(async () => submit());
  expect(auth.register).toHaveBeenCalledWith({
    email: 'newuser@example.com',
    password: 'strongpass1',
    code: '123456',
    display_name: 'Newbie',
  });
  expect(screen.getByText('注册成功！')).toBeTruthy();
});

it('hides verification code row and code login tab in no-SMTP self-hosted mode and registers directly', async () => {
  await page(noSmtpPolicy);
  expect(screen.queryByRole('button', { name: '验证码登录' })).toBeNull();
  expect(screen.queryByRole('button', { name: '忘记密码？' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  expect(screen.queryByLabelText('验证码')).toBeNull();
  expect(screen.queryByRole('button', { name: '获取验证码' })).toBeNull();

  credentials('selfhost@example.com', 'strongpass1');
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  auth.register.mockResolvedValueOnce({ success: true });
  await act(async () => submit());
  expect(auth.register).toHaveBeenCalledWith({
    email: 'selfhost@example.com',
    password: 'strongpass1',
    display_name: undefined,
  });
  expect(screen.getByText('注册成功！')).toBeTruthy();
});

it('displays SMTP notice and blocks registration submission in strict-unconfigured mode', async () => {
  await page({
    registration_enabled: true,
    email_code_enabled: false,
    email_verification_required: true,
    password_recovery_enabled: false,
  });
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  expect(screen.getByText(/未配置邮件发送|SMTP/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '注册' }) as HTMLButtonElement).disabled).toBe(true);
  credentials('strict@example.com', 'strongpass1');
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  submit();
  expect(auth.register).not.toHaveBeenCalled();
});

it('completes forgot password flow and returns to login with success banner', async () => {
  await page(verifiedPolicy);
  fireEvent.click(screen.getByRole('button', { name: '忘记密码？' }));
  expect(screen.getByRole('heading', { name: '找回密码' })).toBeTruthy();

  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  });
  expect(auth.sendEmailCode).toHaveBeenCalledWith('alice@example.com', 'reset_password');

  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'new-pass-2026' } });
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'mismatch-2026' } });
  submit();
  expect(await screen.findByText('两次输入的密码不一致')).toBeTruthy();
  expect(auth.resetPassword).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'new-pass-2026' } });
  await act(async () => submit());
  expect(auth.resetPassword).toHaveBeenCalledWith({
    email: 'alice@example.com',
    code: '123456',
    new_password: 'new-pass-2026',
  });
  expect(await screen.findByRole('heading', { name: /登录/ })).toBeTruthy();
  expect(screen.getByText('密码已重置，请使用新密码登录')).toBeTruthy();
});

it('new registration also clears the previous account privacy lock', async () => {
  auth.register.mockResolvedValue({ success: true });
  await page(noSmtpPolicy);
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  credentials('alice@example.com', 'secret-password-1');
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'secret-password-1' } });
  localStorage.setItem('bbtalk_privacy_mode', 'true');
  localStorage.setItem('bbtalk_privacy_timestamp', '123');
  await act(async () => submit());
  expect(screen.getByText('注册成功！')).toBeTruthy();
  expect(localStorage.getItem('bbtalk_privacy_mode')).toBeNull();
  expect(localStorage.getItem('bbtalk_privacy_timestamp')).toBeNull();
});

it('cancels the pending redirect when the page unmounts', async () => {
  auth.login.mockResolvedValue({ success: true });
  const view = await page();
  credentials();
  const schedule = vi.spyOn(window, 'setTimeout');
  const clear = vi.spyOn(window, 'clearTimeout');
  await act(async () => submit());
  const redirectIndex = schedule.mock.calls.findIndex(call => call[1] === 800);
  expect(redirectIndex).toBeGreaterThanOrEqual(0);
  const redirect = schedule.mock.results[redirectIndex].value;
  view.unmount();
  expect(clear).toHaveBeenCalledWith(redirect);
});

it.each([
  ['', '/'],
  ['?next=https%3A%2F%2Fother.test', '/'],
  ['?next=%2Fdesktop%2Fauthorize%3Fstate%3Drequest', '/desktop/authorize?state=request'],
])('redirects successful login only to the feed or pending desktop authorization: %s', async (search, expected) => {
  auth.login.mockResolvedValue({ success: true });
  await page();
  credentials();
  vi.useFakeTimers();
  // Replace the browser navigation boundary; keep the real DOM and timer APIs.
  const location = { search, href: '/login' };
  const browser = new Proxy(window, { get: (target, key) => key === 'location' ? location : Reflect.get(target, key) });
  vi.stubGlobal('window', browser);
  await act(async () => submit());
  expect(location.href).toBe('/login');
  await act(async () => vi.advanceTimersByTime(800));
  expect(location.href).toBe(expected);
});

it('ignores authentication UI side effects if its request completes after unmount', async () => {
  let finish!: (value: { success: boolean }) => void;
  auth.login.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const view = await page();
  credentials();
  submit();
  view.unmount();
  localStorage.setItem('bbtalk_privacy_mode', 'true');
  const schedule = vi.spyOn(window, 'setTimeout');
  await act(async () => finish({ success: true }));
  expect(localStorage.getItem('bbtalk_privacy_mode')).toBe('true');
  expect(localStorage.getItem('bbtalk_saved_email')).toBeNull();
  expect(schedule.mock.calls.some(call => call[1] === 800)).toBe(false);
});

it('shows a useful fallback and re-enables the form after an unexpected failure', async () => {
  auth.login.mockRejectedValue(new Error('network failed'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await page();
  credentials();
  submit();
  await screen.findByText('操作失败，请稍后重试');
  expect((screen.getByRole('button', { name: '登录' }) as HTMLButtonElement).disabled).toBe(false);
});

it('handles verification code login validation, tab switching, send-in-flight guard, and failure', async () => {
  let finishSend!: (v: { success: boolean; message?: string; error?: string }) => void;
  auth.sendEmailCode.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve; }));
  await page();
  fireEvent.click(screen.getByRole('button', { name: '验证码登录' }));
  submit();
  expect(await screen.findByText('请输入邮箱和验证码')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('邮箱'));

  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });
  const sendButton = screen.getByRole('button', { name: '获取验证码' });
  fireEvent.click(sendButton);
  expect((screen.getByRole('button', { name: '发送中...' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '发送中...' }));
  expect(auth.sendEmailCode).toHaveBeenCalledTimes(1);
  await act(async () => finishSend({ success: false }));
  expect(screen.getByText('验证码发送失败')).toBeTruthy();

  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '000000' } });
  await act(async () => submit());
  expect(screen.getByText('验证码无效或已过期')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '密码登录' }));
  expect(screen.getByLabelText('密码')).toBeTruthy();
});

it('validates incomplete registration and forgot-password forms and propagates server errors', async () => {
  await page(verifiedPolicy);
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  submit();
  expect(await screen.findByText('请输入邮箱和密码')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('邮箱'));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });
  submit();
  expect(document.activeElement).toBe(screen.getByLabelText('密码'));

  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'strongpass1' } });
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  await act(async () => submit());
  expect(screen.getByText('该邮箱已注册，请直接登录')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '登录已有账户' }));
  fireEvent.click(screen.getByRole('button', { name: '忘记密码？' }));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: '' } });
  submit();
  expect(await screen.findByText('请填写邮箱、验证码和新密码')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText('邮箱'));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'alice@example.com' } });
  submit();
  expect(document.activeElement).toBe(screen.getByLabelText('验证码'));
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  submit();
  expect(document.activeElement).toBe(screen.getByLabelText('新密码'));

  auth.resetPassword.mockResolvedValueOnce({ success: false, error: '验证码无效或已过期' });
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'new-pass-2026' } });
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'new-pass-2026' } });
  await act(async () => submit());
  expect(screen.getByText('验证码无效或已过期')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '返回登录' }));
  expect(screen.getByRole('heading', { name: /登录/ })).toBeTruthy();
});

it('ignores late sendEmailCode, register, and resetPassword results after unmount', async () => {
  let finishSend!: (v: { success: boolean }) => void;
  let finishRegister!: (v: { success: boolean }) => void;
  let finishReset!: (v: { success: boolean }) => void;
  auth.sendEmailCode.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve; }));
  const view1 = await page(verifiedPolicy);
  fireEvent.click(screen.getByRole('button', { name: '验证码登录' }));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'a@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  view1.unmount();
  await act(async () => finishSend({ success: true }));

  auth.register.mockImplementationOnce(() => new Promise(resolve => { finishRegister = resolve; }));
  const view2 = await page(noSmtpPolicy);
  fireEvent.click(screen.getByRole('button', { name: '创建新账户' }));
  credentials('b@example.com', 'strongpass1');
  fireEvent.change(screen.getByLabelText('确认密码'), { target: { value: 'strongpass1' } });
  submit();
  view2.unmount();
  await act(async () => finishRegister({ success: true }));

  auth.resetPassword.mockImplementationOnce(() => new Promise(resolve => { finishReset = resolve; }));
  const view3 = await page(verifiedPolicy);
  fireEvent.click(screen.getByRole('button', { name: '忘记密码？' }));
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'c@example.com' } });
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'strongpass1' } });
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'strongpass1' } });
  submit();
  view3.unmount();
  await act(async () => finishReset({ success: true }));
});
