import { useHeaderHeight } from '@react-navigation/elements';
import { UI } from '../theme/materials';
import { getSession, isCurrentSession, onSessionChange } from '../services/session';
import { removeAccountDrafts } from '../services/pendingMedia';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, ActivityIndicator, KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getCurrentUser, logout, updateCachedUser } from '../services/auth';
import { publicAuthRequest } from '../services/passwordRecovery';
import { userApi } from '../services/api/userApi';
import { normalizeAuthPolicy, useCountdown } from '../utils/authPolicy';
import type { AuthPolicy } from '../types';
import { useTheme } from '../theme/ThemeContext';
import { xAlert, xConfirm } from '../utils/crossAlert';

interface Props { onLogout: () => void; }

export default function AccountSecurityScreen({ onLogout }: Props) {
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const c = theme.colors;
  const navigation = useNavigation<any>();
  const [user, setUser] = useState(() => getCurrentUser());
  const renderedSession = getSession();

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [changing, setChanging] = useState(false);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const [passwordMessage, setPasswordMessage] = useState('');

  // 更换邮箱
  const [policy, setPolicy] = useState<AuthPolicy | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const [emailPassword, setEmailPassword] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [sendingEmailCode, setSendingEmailCode] = useState(false);
  const [emailCooldown, setEmailCooldown] = useCountdown();
  const [emailError, setEmailError] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const emailBusyRef = useRef(false);
  const sendingEmailCodeRef = useRef(false);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);

  useFocusEffect(useCallback(() => {
    setUser(getSession().scope ? getCurrentUser() : null);
  }, []));

  useEffect(() => {
    let active = true;
    setPolicyError(false);
    publicAuthRequest('policy')
      .then(raw => {
        if (active && aliveRef.current) setPolicy(normalizeAuthPolicy(raw));
      })
      .catch(() => {
        if (active && aliveRef.current) setPolicyError(true);
      });
    return () => { active = false; };
  }, [policyAttempt]);

  useEffect(() => {
    aliveRef.current = true;
    const unsubscribe = onSessionChange(() => {
      busyRef.current = false;
      emailBusyRef.current = false;
      sendingEmailCodeRef.current = false;
      setUser(getSession().scope ? getCurrentUser() : null);
      setOldPassword(''); setNewPassword(''); setRepeatPassword(''); setPasswordMessage('');
      setEmailPassword(''); setNewEmail(''); setEmailCode('');
      setEmailError(''); setEmailMessage(''); setEmailCooldown(0);
      setEmailBusy(false); setSendingEmailCode(false);
      setShowDeleteConfirm(false); setDeletePassword(''); setChanging(false); setDeleting(false);
    });
    return () => { aliveRef.current = false; unsubscribe(); };
  }, []);

  const emailCodeEnabled = policy?.email_code_enabled === true;
  const emailVerificationRequired = policy ? policy.email_verification_required !== false : true;
  const strictUnconfigured = Boolean(policy && !emailCodeEnabled && emailVerificationRequired);

  const changePassword = async () => {
    const session = getSession();
    if (busyRef.current || emailBusyRef.current || !aliveRef.current || !session.scope || !isCurrentSession(renderedSession)) return;
    if (!oldPassword || newPassword.length < 8 || newPassword !== repeatPassword) {
      setPasswordMessage('请填写当前密码，新密码至少 8 位，且两次输入一致。');
      return;
    }
    busyRef.current = true; setChanging(true); setPasswordMessage('');
    try {
      await userApi.changePassword(oldPassword, newPassword);
      if (!isCurrentSession(session)) return;
      if (aliveRef.current) {
        setOldPassword(''); setNewPassword(''); setRepeatPassword('');
        xAlert('密码已更新', '请使用新密码重新登录。其他设备也需要重新登录。');
      }
      await logout();
      if (aliveRef.current && getSession().scope === null && getSession().generation === session.generation + 1) onLogout();
    } catch (error: any) {
      if (aliveRef.current && isCurrentSession(session)) setPasswordMessage(error?.message || '密码修改失败，请重试');
    } finally {
      if (aliveRef.current && isCurrentSession(session)) { busyRef.current = false; setChanging(false); }
    }
  };

  const handleSendEmailCode = async () => {
    const session = getSession();
    if (sendingEmailCodeRef.current || emailBusyRef.current || busyRef.current || emailCooldown > 0
      || !aliveRef.current || !session.scope || !isCurrentSession(renderedSession) || !emailCodeEnabled) return;
    setEmailError('');
    setEmailMessage('');
    const normalizedEmail = newEmail.trim().toLowerCase();
    if (!emailPassword || !normalizedEmail) {
      setEmailError('请输入当前密码和新邮箱');
      return;
    }
    sendingEmailCodeRef.current = true;
    setSendingEmailCode(true);
    try {
      const result = await userApi.sendChangeEmailCode(normalizedEmail, emailPassword);
      if (!aliveRef.current || !isCurrentSession(session)) return;
      const nextCooldown = typeof result?.cooldown_seconds === 'number' && result.cooldown_seconds > 0
        ? result.cooldown_seconds
        : 60;
      setEmailCooldown(nextCooldown);
      setEmailMessage(result?.message || '验证码已发送至新邮箱，请查收');
    } catch (e: any) {
      if (!aliveRef.current || !isCurrentSession(session)) return;
      if (typeof e?.retryAfter === 'number' && e.retryAfter > 0) setEmailCooldown(e.retryAfter);
      setEmailError(e?.message || '验证码发送失败，请重试');
    } finally {
      if (aliveRef.current && isCurrentSession(session)) {
        sendingEmailCodeRef.current = false;
        setSendingEmailCode(false);
      }
    }
  };

  const handleConfirmChangeEmail = async () => {
    const session = getSession();
    if (emailBusyRef.current || busyRef.current || sendingEmailCodeRef.current
      || !aliveRef.current || !session.scope || !isCurrentSession(renderedSession)) return;
    setEmailError('');
    setEmailMessage('');
    if (!policy) {
      setEmailError('正在读取邮箱验证设置，请稍候重试');
      return;
    }
    if (strictUnconfigured) {
      setEmailError('当前服务要求邮箱验证，但尚未配置邮件发送（SMTP），暂无法更换邮箱');
      return;
    }
    const normalizedEmail = newEmail.trim().toLowerCase();
    const trimmedCode = emailCode.trim();
    if (!normalizedEmail) {
      setEmailError('请输入新邮箱');
      return;
    }
    if (emailVerificationRequired && !trimmedCode) {
      setEmailError('请输入邮箱验证码');
      return;
    }
    if (!emailVerificationRequired && !emailPassword) {
      setEmailError('请输入当前密码');
      return;
    }
    emailBusyRef.current = true;
    setEmailBusy(true);
    try {
      const payload = emailVerificationRequired
        ? { new_email: normalizedEmail, code: trimmedCode }
        : { new_email: normalizedEmail, password: emailPassword };
      const updated = await userApi.confirmChangeEmail(payload);
      if (!isCurrentSession(session)) return;
      await updateCachedUser(updated);
      if (!aliveRef.current || !isCurrentSession(session)) return;
      setUser(updated);
      setEmailPassword('');
      setNewEmail('');
      setEmailCode('');
      setEmailCooldown(0);
      setEmailMessage('登录邮箱已更新');
    } catch (e: any) {
      if (aliveRef.current && isCurrentSession(session)) {
        setEmailError(e?.message || '更换邮箱失败，请重试');
      }
    } finally {
      if (aliveRef.current && isCurrentSession(session)) {
        emailBusyRef.current = false;
        setEmailBusy(false);
      }
    }
  };

  const handleDeleteAccount = () => {
    const session = getSession();
    if (busyRef.current || emailBusyRef.current || !aliveRef.current || !session.scope || !isCurrentSession(renderedSession)) return;
    xConfirm(
      '删除账号',
      '确定要永久删除您的账号吗？此操作不可撤销，您的所有数据（碎碎念、标签、附件等）将被永久删除。',
      () => { if (aliveRef.current && !busyRef.current && !emailBusyRef.current && isCurrentSession(session)) setShowDeleteConfirm(true); },
      undefined,
      { confirmText: '继续删除', destructive: true },
    );
  };

  const confirmDeleteAccount = async () => {
    const session = getSession();
    if (busyRef.current || emailBusyRef.current || !aliveRef.current || !session.scope || !isCurrentSession(renderedSession)) return;
    if (!deletePassword.trim()) {
      xAlert('提示', '请输入密码以确认删除');
      return;
    }
    busyRef.current = true; setDeleting(true);
    try {
      await userApi.deleteAccount(deletePassword);
      try {
        if (isCurrentSession(session)) {
          if (aliveRef.current) {
            setDeletePassword(''); setShowDeleteConfirm(false);
            xAlert('账号已删除', '您的账号和所有数据已被永久删除。');
          }
          await logout();
          if (aliveRef.current && getSession().scope === null && getSession().generation === session.generation + 1) onLogout();
        }
      } finally {
        await removeAccountDrafts(session.scope).catch(() => {
          const current = getSession();
          if (aliveRef.current && (isCurrentSession(session) || (current.scope === null && current.generation === session.generation + 1))) {
            xAlert('账号已删除', '本机草稿清理未完成，可通过系统设置清除 App 数据。');
          }
        });
      }
    } catch (e: any) {
      if (aliveRef.current && isCurrentSession(session)) xAlert('删除失败', e?.message || '请检查密码是否正确');
    } finally {
      if (aliveRef.current && isCurrentSession(session)) { busyRef.current = false; setDeleting(false); }
    }
  };

  const globalLocked = changing || deleting || emailBusy;

  return (
    <KeyboardAvoidingView keyboardVerticalOffset={headerHeight} style={[styles.container, { backgroundColor: c.surfaceSecondary }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 32 }]}>
        <Text style={[styles.sectionTitle, { color: c.textSecondary }]}>账号信息</Text>
        <TouchableOpacity accessibilityRole="button" onPress={() => navigation.navigate('ProfileEdit')} style={[styles.profileRowCard, { backgroundColor: c.cardBg, borderColor: c.borderLight }]}>
          <View style={[styles.profileIcon, { backgroundColor: c.primaryLight }]}>
            <Ionicons name="person-outline" size={20} color={c.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.text, fontSize: 16, fontWeight: '600' }}>{user?.display_name || user?.email || '我的账号'}</Text>
            {!!user?.display_name && !!user?.email && (
              <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 3 }}>{user.email}</Text>
            )}
          </View>
          <Text style={{ color: c.primary, fontSize: 13, fontWeight: '500', marginRight: 4 }}>编辑账号信息</Text>
          <Ionicons name="chevron-forward" size={16} color={c.textTertiary} />
        </TouchableOpacity>

        <Text style={[styles.sectionTitle, { color: c.textSecondary }]}>更换邮箱</Text>
        <View style={[styles.dangerCard, { backgroundColor: c.cardBg, borderColor: c.borderLight, marginBottom: 20 }]}>
          <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 20, marginBottom: 14 }}>
            验证当前密码后可将登录邮箱变更为新的邮箱地址。
          </Text>
          {strictUnconfigured && (
            <View style={{ backgroundColor: c.surfaceSecondary, borderColor: c.border, borderWidth: 1, borderRadius: UI.radius.field, padding: 12, marginBottom: 14 }}>
              <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 20 }}>
                当前服务要求邮箱验证，但尚未配置邮件发送（SMTP），暂无法更换邮箱，请联系管理员。
              </Text>
            </View>
          )}
          {policyError && (
            <View style={{ marginBottom: 14 }}>
              <Text style={{ color: c.textSecondary, fontSize: 13 }}>无法读取邮箱验证设置。</Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => { setPolicyError(false); setPolicyAttempt(v => v + 1); }}
                style={{ minHeight: 36, justifyContent: 'center' }}
              >
                <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>重试读取设置</Text>
              </TouchableOpacity>
            </View>
          )}
          <Text style={{ color: c.text, fontSize: 14, fontWeight: '500', marginBottom: 6 }}>验证当前密码</Text>
          <TextInput
            accessibilityLabel="验证当前密码"
            placeholder="请输入当前密码"
            placeholderTextColor={c.textTertiary}
            value={emailPassword}
            onChangeText={setEmailPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            editable={!globalLocked}
            style={[styles.passwordInput, { minHeight: 46, color: c.text, borderColor: c.border, backgroundColor: c.surfaceSecondary }]}
          />
          <Text style={{ color: c.text, fontSize: 14, fontWeight: '500', marginBottom: 6 }}>新邮箱</Text>
          <TextInput
            accessibilityLabel="新邮箱"
            placeholder="请输入新邮箱"
            placeholderTextColor={c.textTertiary}
            value={newEmail}
            onChangeText={setNewEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="emailAddress"
            editable={!globalLocked}
            style={[styles.passwordInput, { minHeight: 46, color: c.text, borderColor: c.border, backgroundColor: c.surfaceSecondary }]}
          />
          {emailCodeEnabled && emailVerificationRequired && (
            <>
              <Text style={{ color: c.text, fontSize: 14, fontWeight: '500', marginBottom: 6 }}>邮箱验证码</Text>
              <View style={styles.emailCodeRow}>
                <TextInput
                  accessibilityLabel="邮箱验证码"
                  placeholder="请输入 6 位验证码"
                  placeholderTextColor={c.textTertiary}
                  value={emailCode}
                  onChangeText={setEmailCode}
                  keyboardType="number-pad"
                  maxLength={6}
                  textContentType="oneTimeCode"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!globalLocked}
                  style={[styles.passwordInput, { flex: 1, marginBottom: 0, minHeight: 46, color: c.text, borderColor: c.border, backgroundColor: c.surfaceSecondary }]}
                />
                <TouchableOpacity
                  accessibilityRole="button"
                  disabled={globalLocked || sendingEmailCode || emailCooldown > 0}
                  onPress={handleSendEmailCode}
                  style={[styles.sendCodeBtn, { borderColor: c.border, backgroundColor: c.surfaceSecondary }, (globalLocked || sendingEmailCode || emailCooldown > 0) && { opacity: 0.5 }]}
                >
                  <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>
                    {sendingEmailCode ? '发送中...' : emailCooldown > 0 ? `${emailCooldown}s 后重试` : '获取验证码'}
                  </Text>
                </TouchableOpacity>
              </View>
            </>
          )}
          {!!emailError && <Text accessibilityLiveRegion="polite" style={{ color: c.danger, marginBottom: 12 }}>{emailError}</Text>}
          {!!emailMessage && <Text accessibilityLiveRegion="polite" style={{ color: c.primary, marginBottom: 12 }}>{emailMessage}</Text>}
          <TouchableOpacity
            accessibilityRole="button"
            disabled={globalLocked || sendingEmailCode || !policy || strictUnconfigured}
            onPress={handleConfirmChangeEmail}
            style={[styles.deleteBtn, { backgroundColor: c.primary, minHeight: 46, opacity: (globalLocked || sendingEmailCode || !policy || strictUnconfigured) ? 0.5 : 1 }]}
          >
            {emailBusy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '600', fontSize: 15 }}>确认更换</Text>}
          </TouchableOpacity>
        </View>

        <Text style={[styles.sectionTitle, { color: c.textSecondary }]}>修改密码</Text>
        <View style={[styles.dangerCard, { backgroundColor: c.cardBg, borderColor: c.borderLight, marginBottom: 20 }]}>
          <View style={styles.cardTitleRow}>
            <Text style={{ color: c.textSecondary, fontSize: 13, lineHeight: 20, flex: 1 }}>修改后，需要在所有设备上重新登录。</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={showPasswords ? '隐藏密码' : '显示密码'}
              onPress={() => setShowPasswords(v => !v)}
              style={styles.eyeToggle}
            >
              <Ionicons name={showPasswords ? 'eye-off-outline' : 'eye-outline'} size={18} color={c.textSecondary} />
              <Text style={{ color: c.textSecondary, fontSize: 12 }}>{showPasswords ? '隐藏' : '显示'}</Text>
            </TouchableOpacity>
          </View>
          {[{ label: '当前密码', value: oldPassword, change: setOldPassword }, { label: '新密码（至少 8 位）', value: newPassword, change: setNewPassword }, { label: '再次输入新密码', value: repeatPassword, change: setRepeatPassword }].map((field, index) => <View key={field.label}>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: '500', marginBottom: 6 }}>{field.label}</Text>
            <TextInput testID={`account-password-${index}`} accessibilityLabel={field.label} value={field.value} onChangeText={field.change} secureTextEntry={!showPasswords} autoCapitalize="none" autoCorrect={false} textContentType={index === 0 ? 'password' : 'newPassword'} editable={!globalLocked} style={[styles.passwordInput, { minHeight: 46, color: c.text, borderColor: c.border, backgroundColor: c.surfaceSecondary }]} />
          </View>)}
          {!!passwordMessage && <Text accessibilityLiveRegion="polite" style={{ color: c.danger, marginBottom: 12 }}>{passwordMessage}</Text>}
          <TouchableOpacity accessibilityRole="button" disabled={globalLocked} onPress={changePassword} style={[styles.deleteBtn, { backgroundColor: c.primary, minHeight: 46 }]}>{changing ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '600', fontSize: 15 }}>更新密码</Text>}</TouchableOpacity>
        </View>

        {/* 删除账号区域 */}
        <Text style={[styles.sectionTitle, { color: c.danger }]}>危险操作</Text>
        <View style={[styles.dangerCard, { backgroundColor: c.cardBg, borderColor: c.danger + '30' }]}>
          <View style={styles.dangerHeader}>
            <Ionicons name="warning-outline" size={20} color={c.danger} />
            <Text style={[styles.dangerHeaderText, { color: c.danger }]}>删除账号</Text>
          </View>
          <Text style={[styles.dangerDesc, { color: c.textSecondary }]}>
            删除账号后，您的所有数据将被永久清除且无法恢复，包括碎碎念、标签、附件文件等。建议在删除前先通过「备份与导出」保存您的数据副本。
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => navigation.navigate('DataManagement')}
            style={[styles.backupLinkBtn, { borderColor: c.border }]}
          >
            <Ionicons name="download-outline" size={16} color={c.primary} />
            <Text style={{ color: c.primary, fontSize: 14, fontWeight: '500' }}>先前往备份与导出</Text>
          </TouchableOpacity>

          {!showDeleteConfirm ? (
            <TouchableOpacity
              accessibilityRole="button" accessibilityLabel="删除账号"
              style={[styles.deleteBtn, { backgroundColor: c.danger + '15' }]}
              disabled={globalLocked}
              onPress={handleDeleteAccount}
              activeOpacity={0.7}
            >
              <Ionicons name="trash-outline" size={18} color={c.danger} />
              <Text style={[styles.deleteBtnText, { color: c.danger }]}>删除账号</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.confirmArea}>
              <Text style={[styles.confirmHint, { color: c.textSecondary }]}>
                请输入您的登录密码以确认删除：
              </Text>
              <TextInput
                style={[styles.passwordInput, { backgroundColor: c.surfaceSecondary, color: c.text, borderColor: c.danger + '50' }]}
                placeholder="输入密码"
                placeholderTextColor={c.textTertiary}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="ascii-capable"
                textContentType="password"
                value={deletePassword}
                onChangeText={setDeletePassword}
                editable={!globalLocked}
                autoFocus
              />
              <View style={styles.confirmActions}>
                <TouchableOpacity
                  style={[styles.confirmBtn, { backgroundColor: c.surfaceSecondary }]}
                  onPress={() => { setShowDeleteConfirm(false); setDeletePassword(''); }}
                  disabled={globalLocked}
                >
                  <Text style={[styles.confirmBtnText, { color: c.text }]}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.confirmBtn, { backgroundColor: c.danger }]}
                  onPress={confirmDeleteAccount}
                  disabled={globalLocked}
                >
                  {deleting ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={[styles.confirmBtnText, { color: '#fff' }]}>确认删除</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { padding: 16, paddingTop: 12, width: '100%', maxWidth: 760, alignSelf: 'center' },
  sectionTitle: { fontSize: 13, fontWeight: '600', marginTop: 8, marginBottom: 8, marginLeft: 4 },
  profileRowCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: UI.radius.card, borderWidth: 1, padding: 16, marginBottom: 16,
  },
  profileIcon: { width: 40, height: 40, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  eyeToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingHorizontal: 8 },
  emailCodeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  sendCodeBtn: {
    borderWidth: 1, borderRadius: UI.radius.field,
    minHeight: 46, paddingHorizontal: 12,
    justifyContent: 'center', alignItems: 'center',
  },
  backupLinkBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: UI.radius.pill, borderWidth: 1, paddingVertical: 10, marginBottom: 10,
  },
  dangerCard: {
    borderRadius: UI.radius.card, borderWidth: 1, padding: 18,
  },
  dangerHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  dangerHeaderText: { fontSize: 16, fontWeight: '600' },
  dangerDesc: { fontSize: 13, lineHeight: 20, marginBottom: 16 },
  deleteBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderRadius: UI.radius.pill, paddingVertical: 12,
  },
  deleteBtnText: { fontSize: 15, fontWeight: '600' },
  confirmArea: { marginTop: 4 },
  confirmHint: { fontSize: 13, marginBottom: 10, lineHeight: 18 },
  passwordInput: {
    borderRadius: UI.radius.field, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10,
    fontSize: 16, marginBottom: 12,
  },
  confirmActions: { flexDirection: 'row', gap: 10 },
  confirmBtn: {
    flex: 1, borderRadius: UI.radius.pill, paddingVertical: 11, alignItems: 'center', justifyContent: 'center',
  },
  confirmBtnText: { fontSize: 14, fontWeight: '600' },
});
