import { useHeaderHeight } from '@react-navigation/elements';
import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View, Text, TextInput, TouchableOpacity, ActivityIndicator, Linking, KeyboardAvoidingView, Platform } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeContext';
import { getApiBaseUrl } from '../config';
import { publicAuthRequest } from '../services/passwordRecovery';
import { useCountdown } from '../utils/authPolicy';
import { UI } from '../theme/materials';

export default function PasswordRecoveryScreen() {
  const headerHeight = useHeaderHeight();
  const { theme: { colors: c } } = useTheme();
  const navigation = useNavigation<any>();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useCountdown();
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const busyRef = useRef(false);
  const sendingRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadPolicy = () => {
    setFailed(false);
    publicAuthRequest('policy')
      .then(p => { if (aliveRef.current) setEnabled(!!p.password_recovery_enabled); })
      .catch(() => { if (aliveRef.current) setFailed(true); });
  };
  useEffect(loadPolicy, []);

  const sendCode = async () => {
    if (sendingRef.current || busyRef.current || cooldown > 0) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) { setMessage('请输入账号邮箱'); return; }
    sendingRef.current = true;
    setSendingCode(true);
    setMessage('');
    try {
      const result = await publicAuthRequest('email-code/send', { email: normalizedEmail, purpose: 'reset_password' });
      if (!aliveRef.current) return;
      const nextCooldown = typeof result?.cooldown_seconds === 'number' && result.cooldown_seconds > 0
        ? result.cooldown_seconds
        : 60;
      setCooldown(nextCooldown);
      setMessage(result?.message || '验证码已发送，请查收邮件');
    } catch (error: any) {
      if (!aliveRef.current) return;
      if (typeof error?.retryAfter === 'number' && error.retryAfter > 0) setCooldown(error.retryAfter);
      setMessage(error?.message || '发送失败，请重试');
    } finally {
      if (aliveRef.current) {
        sendingRef.current = false;
        setSendingCode(false);
      }
    }
  };

  const submit = async () => {
    if (busyRef.current || sendingRef.current) return;
    const normalizedEmail = email.trim().toLowerCase();
    const trimmedCode = code.trim();
    if (!normalizedEmail || !trimmedCode || password.length < 8) {
      setMessage('请填写完整信息，新密码至少 8 位。');
      return;
    }
    if (password !== confirmPassword) {
      setMessage('两次输入的新密码不一致。');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await publicAuthRequest('password/reset', {
        email: normalizedEmail,
        code: trimmedCode,
        new_password: password,
      });
      if (!aliveRef.current) return;
      setMessage(result?.message || '密码已重置，请使用新密码登录');
      setDone(true);
      setPassword('');
      setConfirmPassword('');
      setCode('');
      setCooldown(0);
    } catch (error: any) {
      if (!aliveRef.current) return;
      setMessage(error?.message || '请求失败，请重试');
    } finally {
      if (aliveRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const inputStyle = {
    minHeight: UI.touch,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: UI.radius.field,
    paddingHorizontal: 14,
    color: c.text,
    backgroundColor: c.surface,
    marginTop: 8,
    marginBottom: 18,
    fontSize: 16,
  };

  return (
    <KeyboardAvoidingView keyboardVerticalOffset={headerHeight} style={{ flex: 1, backgroundColor: c.background }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 24, maxWidth: 520, width: '100%', alignSelf: 'center' }}>
        <Text style={{ color: c.text, fontSize: 24, fontWeight: '700', marginBottom: 12 }}>找回你的记录</Text>
        <Text style={{ color: c.textSecondary, lineHeight: 22, marginBottom: 24 }}>使用账号邮箱获取 6 位验证码并重置密码，验证码 10 分钟内有效。</Text>
        {failed ? (
          <TouchableOpacity onPress={loadPolicy} style={{ minHeight: 44 }}>
            <Text style={{ color: c.primary }}>无法连接服务，点击重试</Text>
          </TouchableOpacity>
        ) : enabled === null ? (
          <ActivityIndicator color={c.primary} />
        ) : enabled === false ? (
          <Text style={{ color: c.text, lineHeight: 24 }}>当前服务暂未启用邮件找回。如果无法使用原邮箱，请联系服务提供方核实账号。</Text>
        ) : done ? (
          <TouchableOpacity onPress={() => navigation.goBack()} style={{ minHeight: 48, justifyContent: 'center' }}>
            <Text style={{ color: c.primary }}>返回登录</Text>
          </TouchableOpacity>
        ) : (
          <>
            <Text style={{ color: c.text }}>账号邮箱</Text>
            <TextInput
              accessibilityLabel="账号邮箱"
              placeholder="请输入账号邮箱"
              placeholderTextColor={c.textTertiary}
              value={email}
              onChangeText={setEmail}
              style={inputStyle}
              editable={!busy}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
            />
            <Text style={{ color: c.text }}>验证码</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, marginBottom: 18 }}>
              <TextInput
                accessibilityLabel="验证码"
                placeholder="请输入 6 位验证码"
                placeholderTextColor={c.textTertiary}
                value={code}
                onChangeText={setCode}
                style={{ ...inputStyle, flex: 1, marginTop: 0, marginBottom: 0 }}
                editable={!busy}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="number-pad"
                maxLength={6}
                textContentType="oneTimeCode"
              />
              <TouchableOpacity
                accessibilityRole="button"
                disabled={busy || sendingCode || cooldown > 0}
                onPress={sendCode}
                style={{
                  minHeight: UI.touch,
                  paddingHorizontal: 14,
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: UI.radius.field,
                  backgroundColor: c.surface,
                  justifyContent: 'center',
                  alignItems: 'center',
                  opacity: (busy || sendingCode || cooldown > 0) ? 0.5 : 1,
                }}
              >
                <Text style={{ color: c.primary, fontWeight: '600', fontSize: 13 }}>
                  {sendingCode ? '发送中...' : cooldown > 0 ? `${cooldown}s 后重试` : '获取验证码'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={{ color: c.text }}>新密码（至少 8 位）</Text>
            <TextInput
              accessibilityLabel="新密码"
              placeholder="请输入新密码"
              placeholderTextColor={c.textTertiary}
              value={password}
              onChangeText={setPassword}
              style={inputStyle}
              editable={!busy}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="newPassword"
            />
            <Text style={{ color: c.text }}>确认新密码</Text>
            <TextInput
              accessibilityLabel="确认新密码"
              placeholder="请再次输入新密码"
              placeholderTextColor={c.textTertiary}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              style={inputStyle}
              editable={!busy}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="newPassword"
            />
            <TouchableOpacity
              accessibilityRole="button"
              disabled={busy || sendingCode}
              onPress={submit}
              style={{ minHeight: 48, backgroundColor: c.primary, borderRadius: UI.radius.pill, justifyContent: 'center', alignItems: 'center' }}
            >
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: '600' }}>重置密码</Text>}
            </TouchableOpacity>
          </>
        )}
        {!!message && <Text accessibilityLiveRegion="polite" style={{ color: c.text, lineHeight: 22, marginVertical: 16 }}>{message}</Text>}
        <TouchableOpacity onPress={() => Linking.openURL(`${getApiBaseUrl()}/support/`).catch(() => setMessage('无法打开帮助页面，请稍后重试'))} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ color: c.primary }}>联系服务提供方</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
