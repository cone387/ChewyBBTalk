import { act, cleanup, fireEvent, render as renderComponent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountSettingsPage from '../src/pages/AccountSettingsPage';
import { ApiError } from '../src/services/api/apiClient';

const auth = vi.hoisted(() => ({
  user: null as { id: number; username: string; email: string; display_name?: string; bio?: string } | null,
  logout: vi.fn(),
  updateCachedUser: vi.fn(),
  getAuthPolicy: vi.fn(),
}));
const api = vi.hoisted(() => ({
  patch: vi.fn(),
  post: vi.fn(),
}));

vi.mock('../src/services/auth', () => ({
  getCurrentUser: () => auth.user,
  logout: auth.logout,
  updateCachedUser: auth.updateCachedUser,
  getAuthPolicy: auth.getAuthPolicy,
}));
vi.mock('../src/services/api/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/api/apiClient')>();
  return {
    ...actual,
    apiClient: { patch: api.patch, post: api.post },
  };
});

const render = (ui: React.ReactNode) => renderComponent(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>
);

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
  auth.user = {
    id: 1,
    username: 'u_alice123',
    email: 'alice@example.com',
    display_name: 'Alice',
    bio: 'Initial bio',
  };
  auth.getAuthPolicy.mockResolvedValue(verifiedPolicy);
  auth.logout.mockResolvedValue(undefined);
  api.patch.mockResolvedValue({ ...auth.user, display_name: 'Alice Updated' });
  api.post.mockResolvedValue({ message: 'ok' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function renderSettings(policy = verifiedPolicy) {
  auth.getAuthPolicy.mockResolvedValue(policy);
  const view = render(<AccountSettingsPage />);
  await waitFor(() => expect(auth.getAuthPolicy).toHaveBeenCalled());
  return view;
}

describe('profile and password', () => {
  it('displays 登录邮箱 and edits only display_name and bio without an email input', async () => {
    await renderSettings();
    expect(screen.getByText('登录邮箱：alice@example.com')).toBeTruthy();
    expect(screen.queryByText(/登录用户名/)).toBeNull();
    expect(screen.queryByLabelText('邮箱')).toBeNull();

    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Alice Updated' } });
    fireEvent.change(screen.getByLabelText('简介'), { target: { value: 'New bio' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/v1/bbtalk/user/me', {
      display_name: 'Alice Updated',
      bio: 'New bio',
    }));
    expect(auth.updateCachedUser).toHaveBeenCalledWith({ ...auth.user, display_name: 'Alice Updated' });
    expect(await screen.findByText('账户资料已保存')).toBeTruthy();
  });

  it('validates password confirmation and submits password change before logging out', async () => {
    await renderSettings();
    fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'old-pass-1' } });
    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'new-pass-1' } });
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'mismatch-1' } });
    fireEvent.submit(screen.getByLabelText('当前密码').closest('form')!);
    expect(await screen.findByText('两次输入的新密码不一致')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'new-pass-1' } });
    fireEvent.submit(screen.getByLabelText('当前密码').closest('form')!);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/bbtalk/user/change-password', {
      old_password: 'old-pass-1',
      new_password: 'new-pass-1',
    }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });
});

describe('change email', () => {
  it('changes email in verified SMTP mode with send-code countdown and confirms with code', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderSettings(verifiedPolicy);

    fireEvent.change(screen.getByLabelText('验证当前密码'), { target: { value: 'current-pass' } });
    fireEvent.change(screen.getByLabelText('新邮箱'), { target: { value: 'alice.new@example.com' } });

    api.post.mockResolvedValueOnce({ message: '验证码已发送至新邮箱', cooldown_seconds: 60 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    });
    expect(api.post).toHaveBeenCalledWith('/api/v1/bbtalk/user/email/send-code', {
      new_email: 'alice.new@example.com',
      password: 'current-pass',
    });
    expect((screen.getByRole('button', { name: '60s 后重试' }) as HTMLButtonElement).disabled).toBe(true);

    const updatedUser = { ...auth.user!, email: 'alice.new@example.com' };
    api.post.mockResolvedValueOnce(updatedUser);
    fireEvent.change(screen.getByLabelText('邮箱验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '确认更换' }));

    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('/api/v1/bbtalk/user/email/confirm', {
      new_email: 'alice.new@example.com',
      code: '123456',
    }));
    expect(auth.updateCachedUser).toHaveBeenCalledWith(updatedUser);
    expect(await screen.findByText('登录邮箱：alice.new@example.com')).toBeTruthy();
    expect(screen.getByText('登录邮箱已更新')).toBeTruthy();
  });

  it('honors retry_after cooldown on 429 when sending email change code', async () => {
    await renderSettings(verifiedPolicy);
    fireEvent.change(screen.getByLabelText('验证当前密码'), { target: { value: 'current-pass' } });
    fireEvent.change(screen.getByLabelText('新邮箱'), { target: { value: 'alice.new@example.com' } });
    api.post.mockRejectedValueOnce(new ApiError('发送过于频繁，请 25 秒后重试', 429, 'rate_limited', undefined, 25));

    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    expect(await screen.findByText('发送过于频繁，请 25 秒后重试')).toBeTruthy();
    expect((screen.getByRole('button', { name: '25s 后重试' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('changes email directly with current password in no-SMTP mode', async () => {
    await renderSettings(noSmtpPolicy);
    expect(screen.queryByRole('button', { name: '获取验证码' })).toBeNull();
    expect(screen.queryByLabelText('邮箱验证码')).toBeNull();

    const updatedUser = { ...auth.user!, email: 'selfhost.new@example.com' };
    api.post.mockResolvedValueOnce(updatedUser);

    fireEvent.change(screen.getByLabelText('验证当前密码'), { target: { value: 'current-pass' } });
    fireEvent.change(screen.getByLabelText('新邮箱'), { target: { value: 'selfhost.new@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: '确认更换' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/bbtalk/user/email/confirm', {
      new_email: 'selfhost.new@example.com',
      password: 'current-pass',
    }));
    expect(auth.updateCachedUser).toHaveBeenCalledWith(updatedUser);
    expect(await screen.findByText('登录邮箱：selfhost.new@example.com')).toBeTruthy();
  });

  it('blocks email change with SMTP notice in strict-unconfigured mode', async () => {
    await renderSettings({
      registration_enabled: true,
      email_code_enabled: false,
      email_verification_required: true,
      password_recovery_enabled: false,
    });
    expect(screen.getByText(/未配置邮件发送|SMTP/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '确认更换' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole('button', { name: '确认更换' }).closest('form')!);
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('delete account', () => {
  it('links to data backup, requires password confirmation, calls delete-account and logs out', async () => {
    await renderSettings();
    const backupLink = screen.getByRole('link', { name: /备份/ });
    expect(backupLink.getAttribute('href')).toBe('/settings/data');

    fireEvent.submit(screen.getByRole('button', { name: '确认删除账号' }).closest('form')!);
    expect(await screen.findByText('请输入当前密码以确认删除')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('确认删除密码'), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: '确认删除账号' }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/v1/bbtalk/user/delete-account', {
      password: 'secret-pass',
    }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });

  it('reports delete-account errors without logging out', async () => {
    api.post.mockRejectedValueOnce(new Error('密码错误，请重新输入'));
    await renderSettings();
    fireEvent.change(screen.getByLabelText('确认删除密码'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: '确认删除账号' }));
    expect(await screen.findByText('密码错误，请重新输入')).toBeTruthy();
    expect(auth.logout).not.toHaveBeenCalled();

    api.post.mockRejectedValueOnce('timeout');
    fireEvent.click(screen.getByRole('button', { name: '确认删除账号' }));
    expect(await screen.findByText('删除账号失败，请重试')).toBeTruthy();
  });
});

describe('validation and error recovery', () => {
  it('allows retrying when loading email verification policy fails', async () => {
    auth.getAuthPolicy.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(verifiedPolicy);
    render(<AccountSettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: '重试读取设置' }));
    await waitFor(() => expect(auth.getAuthPolicy).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: '获取验证码' })).toBeTruthy();
  });

  it('surfaces profile and password update errors', async () => {
    await renderSettings();
    api.patch.mockRejectedValueOnce(new Error('资料校验失败')).mockRejectedValueOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    expect(await screen.findByText('资料校验失败')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    expect(await screen.findByText('保存失败，请重试')).toBeTruthy();

    api.post.mockRejectedValueOnce(new Error('当前密码不正确')).mockRejectedValueOnce('unknown');
    fireEvent.change(screen.getByLabelText('当前密码'), { target: { value: 'bad' } });
    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'new-pass-1' } });
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'new-pass-1' } });
    fireEvent.submit(screen.getByLabelText('当前密码').closest('form')!);
    expect(await screen.findByText('当前密码不正确')).toBeTruthy();
    fireEvent.submit(screen.getByLabelText('当前密码').closest('form')!);
    expect(await screen.findByText('修改失败，请重试')).toBeTruthy();
  });

  it('validates change email inputs, handles countdown completion and errors', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderSettings(verifiedPolicy);

    // Missing password / new email for sending code
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    expect(await screen.findByText('请输入当前密码和新邮箱')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('验证当前密码'));

    fireEvent.change(screen.getByLabelText('验证当前密码'), { target: { value: 'current-pass' } });
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    expect(document.activeElement).toBe(screen.getByLabelText('新邮箱'));

    // Empty confirm validation in verified mode
    fireEvent.submit(screen.getByRole('button', { name: '确认更换' }).closest('form')!);
    expect(await screen.findByText('请输入新邮箱')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('新邮箱'), { target: { value: 'next@example.com' } });
    fireEvent.submit(screen.getByRole('button', { name: '确认更换' }).closest('form')!);
    expect(await screen.findByText('请输入邮箱验证码')).toBeTruthy();

    // Send code short cooldown ticks back to 0 and generic failure works
    api.post.mockResolvedValueOnce({ cooldown_seconds: 2 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    });
    expect(screen.getByText('验证码已发送至新邮箱，请查收')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('button', { name: '获取验证码' })).toBeTruthy();

    api.post.mockRejectedValueOnce('network');
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
    expect(await screen.findByText('验证码发送失败，请重试')).toBeTruthy();

    // Confirm failure
    api.post.mockRejectedValueOnce(new Error('验证码无效或已过期'));
    fireEvent.change(screen.getByLabelText('邮箱验证码'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: '确认更换' }));
    expect(await screen.findByText('验证码无效或已过期')).toBeTruthy();
  });

  it('validates password in no-SMTP email change mode', async () => {
    await renderSettings(noSmtpPolicy);
    fireEvent.change(screen.getByLabelText('新邮箱'), { target: { value: 'next@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: '确认更换' }));
    expect(await screen.findByText('请输入当前密码')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('验证当前密码'));
  });
});

