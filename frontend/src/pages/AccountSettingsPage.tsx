import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SettingsLayout from '../components/layout/SettingsLayout';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Textarea from '../components/ui/Textarea';
import { ApiError, apiClient } from '../services/api/apiClient';
import {
  getAuthPolicy,
  getCurrentUser,
  logout,
  updateCachedUser,
  type AuthPolicy,
  type UserInfo,
} from '../services/auth';

type FeedbackArea = 'profile' | 'password' | 'email' | 'delete';

export default function AccountSettingsPage() {
  const user = getCurrentUser();
  const [currentEmail, setCurrentEmail] = useState(user?.email || '');
  const [profile, setProfile] = useState({ display_name: user?.display_name || '', bio: user?.bio || '' });
  const [password, setPassword] = useState({ old: '', next: '', confirm: '' });
  const [emailForm, setEmailForm] = useState({ password: '', newEmail: '', code: '' });
  const [deletePassword, setDeletePassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [feedbackArea, setFeedbackArea] = useState<FeedbackArea>('profile');
  const [policy, setPolicy] = useState<AuthPolicy | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [policyAttempt, setPolicyAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getAuthPolicy(controller.signal).then(loaded => {
      if (!controller.signal.aborted) setPolicy(loaded);
    }).catch(() => {
      if (!controller.signal.aborted) setPolicyError(true);
    });
    return () => controller.abort();
  }, [policyAttempt]);

  useEffect(() => {
    if (emailCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setEmailCooldown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [emailCooldown]);

  const emailVerificationRequired = policy?.email_verification_required !== false;
  const emailCodeEnabled = policy?.email_code_enabled === true;
  const strictUnconfigured = Boolean(policy && !emailCodeEnabled && emailVerificationRequired);

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedbackArea('profile');
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const updated = await apiClient.patch<UserInfo>('/api/v1/bbtalk/user/me', {
        display_name: profile.display_name,
        bio: profile.bio,
      });
      updateCachedUser(updated);
      setMessage('账户资料已保存');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedbackArea('password');
    setError('');
    setMessage('');
    if (password.next !== password.confirm) {
      setConfirmError('两次输入的新密码不一致');
      document.getElementById('account-password-confirm')?.focus();
      return;
    }
    setConfirmError('');
    setBusy(true);
    try {
      await apiClient.post('/api/v1/bbtalk/user/change-password', {
        old_password: password.old,
        new_password: password.next,
      });
      setPassword({ old: '', next: '', confirm: '' });
      await logout();
    } catch (e) {
      setError(e instanceof Error ? e.message : '修改失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const handleSendEmailCode = async () => {
    if (sendingCode || emailCooldown > 0 || busy || !emailCodeEnabled) return;
    setFeedbackArea('email');
    setError('');
    setMessage('');
    const newEmail = emailForm.newEmail.trim();
    if (!emailForm.password || !newEmail) {
      setError('请输入当前密码和新邮箱');
      document.getElementById(!emailForm.password ? 'change-email-password' : 'change-email-new')?.focus();
      return;
    }
    setSendingCode(true);
    try {
      const result = await apiClient.post<{ message?: string; cooldown_seconds?: number }>(
        '/api/v1/bbtalk/user/email/send-code',
        { new_email: newEmail, password: emailForm.password }
      );
      setEmailCooldown(typeof result.cooldown_seconds === 'number' && result.cooldown_seconds > 0 ? result.cooldown_seconds : 60);
      setMessage(result.message || '验证码已发送至新邮箱，请查收');
    } catch (e) {
      if (e instanceof ApiError && e.retryAfter) setEmailCooldown(e.retryAfter);
      setError(e instanceof Error ? e.message : '验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleConfirmChangeEmail = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedbackArea('email');
    setError('');
    setMessage('');
    if (!policy) {
      setError('正在读取邮箱验证设置，请稍候重试');
      return;
    }
    if (strictUnconfigured) {
      setError('当前服务要求邮箱验证，但尚未配置邮件发送，暂无法更换邮箱');
      return;
    }
    const newEmail = emailForm.newEmail.trim();
    const trimmedCode = emailForm.code.trim();
    if (!newEmail) {
      setError('请输入新邮箱');
      document.getElementById('change-email-new')?.focus();
      return;
    }
    if (emailVerificationRequired && !trimmedCode) {
      setError('请输入邮箱验证码');
      document.getElementById('change-email-code')?.focus();
      return;
    }
    if (!emailVerificationRequired && !emailForm.password) {
      setError('请输入当前密码');
      document.getElementById('change-email-password')?.focus();
      return;
    }
    setBusy(true);
    try {
      const payload = emailVerificationRequired
        ? { new_email: newEmail, code: trimmedCode }
        : { new_email: newEmail, password: emailForm.password };
      const updated = await apiClient.post<UserInfo>('/api/v1/bbtalk/user/email/confirm', payload);
      updateCachedUser(updated);
      setCurrentEmail(updated.email);
      setEmailForm({ password: '', newEmail: '', code: '' });
      setEmailCooldown(0);
      setMessage('登录邮箱已更新');
    } catch (e) {
      setError(e instanceof Error ? e.message : '更换邮箱失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    setFeedbackArea('delete');
    setError('');
    setMessage('');
    if (!deletePassword) {
      setError('请输入当前密码以确认删除');
      document.getElementById('delete-account-password')?.focus();
      return;
    }
    setBusy(true);
    try {
      await apiClient.post('/api/v1/bbtalk/user/delete-account', { password: deletePassword });
      setDeletePassword('');
      await logout();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除账号失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsLayout title="账户设置" description="更新个人资料、登录邮箱与密码。" active="/settings" backLabel="返回设置">
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <form onSubmit={saveProfile} className="settings-panel space-y-5 p-5 sm:p-6">
          <h2 className="text-lg font-semibold">个人资料</h2>
          <p className="text-sm text-gray-500">登录邮箱：{currentEmail}</p>
          <Input
            label="显示名称"
            value={profile.display_name}
            maxLength={150}
            onChange={e => setProfile({ ...profile, display_name: e.target.value })}
            autoComplete="nickname"
          />
          <Textarea
            label="简介"
            rows={3}
            value={profile.bio}
            onChange={e => setProfile({ ...profile, bio: e.target.value })}
          />
          {feedbackArea === 'profile' && error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-700">{error}</p>}
          {feedbackArea === 'profile' && message && <p role="status" className="rounded-lg bg-green-50 p-4 text-green-800">{message}</p>}
          <Button type="submit" disabled={busy}>保存资料</Button>
        </form>

        <form onSubmit={savePassword} className="settings-panel space-y-5 p-5 sm:p-6">
          <h2 className="text-lg font-semibold">修改密码</h2>
          <p className="text-sm text-gray-500">新密码为 8–128 个字符。修改成功后会退出登录，请使用新密码重新登录。</p>
          <Input
            label="当前密码"
            type="password"
            required
            autoComplete="current-password"
            value={password.old}
            onChange={e => setPassword({ ...password, old: e.target.value })}
          />
          <Input
            label="新密码"
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={password.next}
            onChange={e => { setPassword({ ...password, next: e.target.value }); setConfirmError(''); }}
          />
          <Input
            id="account-password-confirm"
            label="确认新密码"
            error={confirmError}
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={password.confirm}
            onChange={e => { setPassword({ ...password, confirm: e.target.value }); setConfirmError(''); }}
          />
          {feedbackArea === 'password' && error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-700">{error}</p>}
          <Button type="submit" disabled={busy}>修改密码并退出登录</Button>
        </form>

        <form onSubmit={handleConfirmChangeEmail} className="settings-panel space-y-5 p-5 sm:p-6">
          <h2 className="text-lg font-semibold">更换邮箱</h2>
          <p className="text-sm text-gray-500">验证当前密码后可将登录邮箱变更为新的邮箱地址。</p>
          {strictUnconfigured && (
            <p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-800">
              当前服务要求邮箱验证，但尚未配置邮件发送（SMTP），暂无法更换邮箱，请联系管理员。
            </p>
          )}
          {policyError && (
            <div role="status" className="text-sm text-gray-600">
              <p>无法读取邮箱验证设置。</p>
              <Button
                type="button"
                variant="ghost"
                className="mt-1 px-0 text-blue-700"
                onClick={() => { setPolicyError(false); setPolicyAttempt(v => v + 1); }}
              >
                重试读取设置
              </Button>
            </div>
          )}
          <Input
            id="change-email-password"
            label="验证当前密码"
            type="password"
            autoComplete="current-password"
            placeholder="请输入当前密码"
            value={emailForm.password}
            onChange={e => setEmailForm({ ...emailForm, password: e.target.value })}
            disabled={busy}
          />
          <Input
            id="change-email-new"
            label="新邮箱"
            type="email"
            maxLength={254}
            autoComplete="email"
            placeholder="请输入新邮箱"
            value={emailForm.newEmail}
            onChange={e => setEmailForm({ ...emailForm, newEmail: e.target.value })}
            disabled={busy}
          />
          {emailCodeEnabled && emailVerificationRequired && (
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  id="change-email-code"
                  label="邮箱验证码"
                  inputMode="numeric"
                  maxLength={6}
                  autoComplete="one-time-code"
                  placeholder="请输入 6 位验证码"
                  value={emailForm.code}
                  onChange={e => setEmailForm({ ...emailForm, code: e.target.value })}
                  disabled={busy}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                disabled={busy || sendingCode || emailCooldown > 0}
                onClick={handleSendEmailCode}
                className="min-h-12 shrink-0 whitespace-nowrap"
              >
                {sendingCode ? '发送中...' : emailCooldown > 0 ? `${emailCooldown}s 后重试` : '获取验证码'}
              </Button>
            </div>
          )}
          {feedbackArea === 'email' && error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-700">{error}</p>}
          {feedbackArea === 'email' && message && <p role="status" className="rounded-lg bg-green-50 p-4 text-green-800">{message}</p>}
          <Button type="submit" disabled={busy || !policy || strictUnconfigured}>确认更换</Button>
        </form>

        <form onSubmit={handleDeleteAccount} className="settings-panel space-y-5 border-red-200 p-5 sm:p-6">
          <h2 className="text-lg font-semibold text-red-700">删除账号</h2>
          <p className="text-sm leading-6 text-gray-600">
            删除账号将永久删除你的所有记录、标签、评论和附件，操作不可撤销。
          </p>
          <div>
            <Link to="/settings/data" className="inline-flex min-h-11 items-center text-sm font-medium text-blue-700 hover:underline">
              先前往数据管理备份数据
            </Link>
          </div>
          <Input
            id="delete-account-password"
            label="确认删除密码"
            type="password"
            autoComplete="current-password"
            placeholder="请输入当前密码以确认"
            value={deletePassword}
            onChange={e => setDeletePassword(e.target.value)}
            disabled={busy}
          />
          {feedbackArea === 'delete' && error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-700">{error}</p>}
          <Button type="submit" variant="danger" disabled={busy}>确认删除账号</Button>
        </form>
      </div>
    </SettingsLayout>
  );
}
