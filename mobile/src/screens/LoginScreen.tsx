import { useGlassPreferences } from '../theme/GlassPreferences';
import GlassSurface from '../components/GlassSurface';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UI } from '../theme/materials';
import { useNavigation } from '@react-navigation/native';
import { publicAuthRequest } from '../services/passwordRecovery';
import { normalizeAuthPolicy, useCountdown } from '../utils/authPolicy';
import type { AuthPolicy } from '../types';
import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TextInput, TouchableOpacity,
  StyleSheet, KeyboardAvoidingView, Platform, ActivityIndicator,
  ScrollView, Modal, Linking,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { login, loginWithCode, sendEmailCode, register } from '../services/auth';
import { getApiBaseUrl, setApiBaseUrl, DEFAULT_URL } from '../config';
import { useTheme } from '../theme/ThemeContext';
import { xAlert } from '../utils/crossAlert';

const SERVERS_KEY = 'bbtalk_servers';

interface ServerItem { label: string; url: string; }

interface Props { onLoginSuccess: () => void; }

type LoginMethod = 'password' | 'code';

export default function LoginScreen({ onLoginSuccess }: Props) {
  const { theme } = useTheme();
  const c = theme.colors;
  const insets = useSafeAreaInsets();
  const { reduceMotion } = useGlassPreferences();
  const navigation = useNavigation<any>();
  const [advanced, setAdvanced] = useState(false);
  const [policy, setPolicy] = useState<AuthPolicy | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [policyAttempt, setPolicyAttempt] = useState(0);

  const [isLogin, setIsLogin] = useState(true);
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldown, setCooldown] = useCountdown();
  const [codeNotice, setCodeNotice] = useState('');
  const loadingRef = useRef(false);
  const sendingCodeRef = useRef(false);
  const sendCodeTokenRef = useRef(0);
  const submitTokenRef = useRef(0);
  const aliveRef = useRef(true);

  // 服务器选择
  const [servers, setServers] = useState<ServerItem[]>([{ label: '默认服务', url: DEFAULT_URL }]);
  const [selectedServer, setSelectedServer] = useState<string>(DEFAULT_URL);
  const selectedServerRef = useRef<string>(DEFAULT_URL);
  const [showServerPicker, setShowServerPicker] = useState(false);
  const [showAddServer, setShowAddServer] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await AsyncStorage.getItem(SERVERS_KEY);
      if (!aliveRef.current) return;
      if (saved) {
        const list: ServerItem[] = JSON.parse(saved);
        if (!list.find(s => s.url === DEFAULT_URL)) list.unshift({ label: '默认服务', url: DEFAULT_URL });
        setServers(list);
      }
      const current = getApiBaseUrl();
      selectedServerRef.current = current;
      setSelectedServer(current);
    })();
  }, []);

  useEffect(() => {
    let active = true;
    setPolicy(null);
    setPolicyError(false);
    publicAuthRequest('policy').then(raw => {
      if (!active || !aliveRef.current) return;
      const loaded = normalizeAuthPolicy(raw);
      setPolicy(loaded);
      if (!loaded.email_code_enabled) setLoginMethod('password');
    }).catch(() => {
      if (!active || !aliveRef.current) return;
      setPolicyError(true);
    });
    return () => { active = false; };
  }, [selectedServer, policyAttempt]);

  const registrationEnabled = policy ? policy.registration_enabled : null;
  const emailCodeEnabled = policy?.email_code_enabled === true;
  const activeLoginMethod: LoginMethod = emailCodeEnabled ? loginMethod : 'password';
  const emailVerificationRequired = policy ? policy.email_verification_required : true;
  const passwordRecoveryEnabled = policy?.password_recovery_enabled === true;
  const strictUnconfigured = Boolean(policy && !policy.email_code_enabled && policy.email_verification_required);

  const showCodeRow = (isLogin && emailCodeEnabled && activeLoginMethod === 'code')
    || (!isLogin && emailCodeEnabled && emailVerificationRequired);
  const showPasswordRow = !isLogin || activeLoginMethod === 'password';

  const saveServers = async (list: ServerItem[]) => {
    setServers(list);
    await AsyncStorage.setItem(SERVERS_KEY, JSON.stringify(list));
  };

  const selectServer = async (url: string) => {
    selectedServerRef.current = url;
    sendCodeTokenRef.current += 1;
    submitTokenRef.current += 1;
    sendingCodeRef.current = false;
    loadingRef.current = false;
    setSendingCode(false);
    setLoading(false);
    setSelectedServer(url);
    setLoginMethod('password');
    setCooldown(0);
    setCodeNotice('');
    await setApiBaseUrl(url);
    setShowServerPicker(false);
  };

  const addServer = async () => {
    if (!newUrl.trim()) { xAlert('提示', '请输入服务地址'); return; }
    const url = newUrl.trim().replace(/\/+$/, '');
    const label = newLabel.trim() || url;
    if (servers.find(s => s.url === url)) { xAlert('提示', '该地址已存在'); return; }
    const list = [...servers, { label, url }];
    await saveServers(list);
    await selectServer(url);
    setNewLabel(''); setNewUrl(''); setShowAddServer(false);
  };

  const removeServer = async (url: string) => {
    if (url === DEFAULT_URL) return;
    const list = servers.filter(s => s.url !== url);
    await saveServers(list);
    if (selectedServer === url) await selectServer(DEFAULT_URL);
  };

  const switchMode = () => {
    if (loadingRef.current || sendingCodeRef.current) return;
    setIsLogin(prev => !prev);
    setLoginMethod('password');
    setShowPassword(false);
    setCode('');
    setConfirmPassword('');
    setCooldown(0);
    setCodeNotice('');
  };

  const switchLoginMethod = (next: LoginMethod) => {
    if (loadingRef.current || sendingCodeRef.current) return;
    setLoginMethod(next);
    setShowPassword(false);
    setCode('');
    setCooldown(0);
    setCodeNotice('');
  };

  const handleSendCode = async () => {
    if (sendingCodeRef.current || loadingRef.current || cooldown > 0) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) { xAlert('提示', '请输入邮箱'); return; }
    const requestServer = selectedServerRef.current;
    const requestToken = ++sendCodeTokenRef.current;
    const purpose = isLogin ? 'login' : 'register';
    sendingCodeRef.current = true;
    setSendingCode(true);
    setCodeNotice('');
    try {
      const result = await sendEmailCode(normalizedEmail, purpose);
      if (!aliveRef.current || selectedServerRef.current !== requestServer || sendCodeTokenRef.current !== requestToken) return;
      if (result.success) {
        setCooldown(result.cooldownSeconds || 60);
        setCodeNotice(result.message || '验证码已发送，请查收邮件');
      } else {
        if (result.retryAfter) setCooldown(result.retryAfter);
        xAlert('发送失败', result.error || '验证码发送失败');
      }
    } catch {
      if (aliveRef.current && selectedServerRef.current === requestServer && sendCodeTokenRef.current === requestToken) {
        xAlert('错误', '网络错误，请稍后重试');
      }
    } finally {
      if (aliveRef.current && sendCodeTokenRef.current === requestToken) {
        sendingCodeRef.current = false;
        setSendingCode(false);
      }
    }
  };

  const handleSubmit = async () => {
    if (loadingRef.current || sendingCodeRef.current) return;
    const normalizedEmail = email.trim().toLowerCase();
    const trimmedCode = code.trim();

    if (isLogin) {
      if (activeLoginMethod === 'password') {
        if (!normalizedEmail || !password) { xAlert('提示', '请输入邮箱和密码'); return; }
      } else {
        if (!normalizedEmail || !trimmedCode) { xAlert('提示', '请输入邮箱和验证码'); return; }
      }
    } else {
      if (registrationEnabled === false) { xAlert('暂未开放注册', '当前服务暂未开放新用户注册，请联系服务提供方。'); return; }
      if (!policy) { xAlert('提示', policyError ? '无法读取服务设置，请重试后再注册' : '正在读取服务设置，请稍候'); return; }
      if (strictUnconfigured) { xAlert('暂无法注册', '当前服务要求邮箱验证，但尚未配置邮件发送（SMTP），暂无法注册，请联系管理员。'); return; }
      if (!normalizedEmail || !password) { xAlert('提示', '请输入邮箱和密码'); return; }
      if (emailVerificationRequired && !trimmedCode) { xAlert('提示', '请输入邮箱验证码'); return; }
      if (password !== confirmPassword) { xAlert('提示', '两次输入的密码不一致'); return; }
    }

    const requestServer = selectedServerRef.current;
    const requestToken = ++submitTokenRef.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const result = isLogin
        ? (activeLoginMethod === 'password'
          ? await login(normalizedEmail, password)
          : await loginWithCode(normalizedEmail, trimmedCode))
        : await register({
          email: normalizedEmail,
          password,
          ...(emailVerificationRequired ? { code: trimmedCode } : {}),
          display_name: displayName.trim() || undefined,
        });
      if (!aliveRef.current || selectedServerRef.current !== requestServer || submitTokenRef.current !== requestToken) return;
      if (result.success) onLoginSuccess();
      else xAlert(isLogin ? '登录失败' : '注册失败', result.error || '请重试');
    } catch {
      if (aliveRef.current && selectedServerRef.current === requestServer && submitTokenRef.current === requestToken) {
        xAlert('错误', '网络错误，请稍后重试');
      }
    } finally {
      if (aliveRef.current && submitTokenRef.current === requestToken) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  };

  const currentLabel = servers.find(s => s.url === selectedServer)?.label || '默认服务';

  return (
    <KeyboardAvoidingView style={[styles.container, { backgroundColor: c.surfaceSecondary }]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={[styles.card, { backgroundColor: c.cardBg, borderColor: c.borderLight }]}>
          {/* Logo */}
          <View style={styles.logoWrap}>
            <View style={[styles.logo, { backgroundColor: c.accent }]}><Ionicons name="chatbubbles" size={32} color="#fff" /></View>
            <Text style={[styles.title, { color: c.text }]}>{isLogin ? '欢迎回来' : '创建账户'}</Text>
            <Text style={[styles.subtitle, { color: c.textSecondary }]}>{isLogin ? '随手记下生活，默认仅自己可见' : '创建账号，让记录在设备间同步'}</Text>
          </View>

          {advanced && <>
          {/* 服务器选择下拉 */}
          <Text style={[styles.label, { color: c.text }]}>服务地址</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="选择服务" style={[styles.serverSelector, { borderColor: c.border, backgroundColor: c.borderLight }, (loading || sendingCode) && { opacity: 0.6 }]} onPress={() => setShowServerPicker(true)} disabled={loading || sendingCode} activeOpacity={0.7}>
            <Ionicons name="server-outline" size={16} color={c.textTertiary} />
            <Text style={[styles.serverText, { color: c.text }]} numberOfLines={1}>{currentLabel}</Text>
            <Ionicons name="chevron-down" size={16} color={c.textTertiary} />
          </TouchableOpacity>
          </>}

          {isLogin && emailCodeEnabled && (
            <View style={[styles.segmented, { backgroundColor: c.surfaceSecondary }]}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: activeLoginMethod === 'password' }}
                disabled={loading || sendingCode}
                onPress={() => switchLoginMethod('password')}
                style={[styles.segmentBtn, activeLoginMethod === 'password' && [styles.segmentBtnActive, { backgroundColor: c.cardBg }], (loading || sendingCode) && { opacity: 0.6 }]}
              >
                <Text style={[styles.segmentText, { color: activeLoginMethod === 'password' ? c.text : c.textSecondary }]}>密码登录</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{ selected: activeLoginMethod === 'code' }}
                disabled={loading || sendingCode}
                onPress={() => switchLoginMethod('code')}
                style={[styles.segmentBtn, activeLoginMethod === 'code' && [styles.segmentBtnActive, { backgroundColor: c.cardBg }], (loading || sendingCode) && { opacity: 0.6 }]}
              >
                <Text style={[styles.segmentText, { color: activeLoginMethod === 'code' ? c.text : c.textSecondary }]}>验证码登录</Text>
              </TouchableOpacity>
            </View>
          )}

          {!isLogin && !policy && (
            <View style={[styles.noticeBox, { backgroundColor: c.borderLight, borderColor: c.border }]}>
              <Text style={[styles.noticeText, { color: c.textSecondary }]}>
                {policyError ? '无法读取服务设置，请检查服务地址或重试。' : '正在读取服务注册设置…'}
              </Text>
              {policyError && (
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => { setPolicyError(false); setPolicyAttempt(v => v + 1); }}
                  style={{ marginTop: 6, minHeight: 36, justifyContent: 'center' }}
                >
                  <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>重试读取设置</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {!isLogin && strictUnconfigured && (
            <View style={[styles.noticeBox, { backgroundColor: c.borderLight, borderColor: c.border }]}>
              <Text style={[styles.noticeText, { color: c.textSecondary }]}>
                当前服务要求邮箱验证，但尚未配置邮件发送（SMTP），暂无法注册，请联系管理员。
              </Text>
            </View>
          )}

          {/* 邮箱 */}
          <Text style={[styles.label, { color: c.text }]}>邮箱</Text>
          <View style={[styles.inputWrap, { borderColor: c.border, backgroundColor: c.surface }]}>
            <Ionicons name="mail-outline" size={18} color={c.textTertiary} />
            <TextInput
              testID="login-email"
              style={[styles.input, { color: c.text }]}
              accessibilityLabel="邮箱"
              textContentType="emailAddress"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="请输入邮箱"
              placeholderTextColor={c.textTertiary}
              value={email}
              onChangeText={setEmail}
              editable={!loading}
            />
          </View>

          {showCodeRow && (
            <>
              <Text style={[styles.label, { color: c.text }]}>验证码</Text>
              <View style={styles.codeRow}>
                <View style={[styles.inputWrap, styles.codeInputWrap, { borderColor: c.border, backgroundColor: c.surface }]}>
                  <Ionicons name="key-outline" size={18} color={c.textTertiary} />
                  <TextInput
                    testID="login-code"
                    style={[styles.input, { color: c.text }]}
                    accessibilityLabel="验证码"
                    placeholder="请输入 6 位验证码"
                    placeholderTextColor={c.textTertiary}
                    keyboardType="number-pad"
                    maxLength={6}
                    textContentType="oneTimeCode"
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={code}
                    onChangeText={setCode}
                    editable={!loading}
                  />
                </View>
                <TouchableOpacity
                  accessibilityRole="button"
                  style={[styles.sendCodeBtn, { borderColor: c.border, backgroundColor: c.surfaceSecondary }, (loading || sendingCode || cooldown > 0) && { opacity: 0.5 }]}
                  onPress={handleSendCode}
                  disabled={loading || sendingCode || cooldown > 0}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.sendCodeText, { color: c.primary }]}>
                    {sendingCode ? '发送中...' : cooldown > 0 ? `${cooldown}s 后重试` : '获取验证码'}
                  </Text>
                </TouchableOpacity>
              </View>
              {!!codeNotice && <Text style={[styles.codeNotice, { color: c.primary }]}>{codeNotice}</Text>}
            </>
          )}

          {showPasswordRow && (
            <>
              <Text style={[styles.label, { color: c.text }]}>密码</Text>
              <View style={[styles.inputWrap, { borderColor: c.border, backgroundColor: c.surface }]}>
                <Ionicons name="lock-closed-outline" size={18} color={c.textTertiary} />
                <TextInput
                  testID="login-password"
                  accessibilityLabel="密码"
                  style={[styles.input, { color: c.text }]}
                  placeholder="请输入密码"
                  placeholderTextColor={c.textTertiary}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry={!showPassword}
                  editable={!loading}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="ascii-capable"
                  textContentType={isLogin ? 'password' : 'newPassword'}
                />
                <TouchableOpacity
                  onPress={() => setShowPassword(!showPassword)}
                  style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? '隐藏密码' : '显示密码'}
                >
                  <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={18} color={c.textTertiary} />
                </TouchableOpacity>
              </View>
            </>
          )}

          {!isLogin && (
            <>
              <Text style={[styles.label, { color: c.text }]}>确认密码</Text>
              <View style={[styles.inputWrap, { borderColor: c.border, backgroundColor: c.surface }]}>
                <Ionicons name="lock-closed-outline" size={18} color={c.textTertiary} />
                <TextInput
                  testID="register-confirm-password"
                  accessibilityLabel="确认密码"
                  style={[styles.input, { color: c.text }]}
                  placeholder="请再次输入密码"
                  placeholderTextColor={c.textTertiary}
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  secureTextEntry={!showPassword}
                  editable={!loading}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="ascii-capable"
                  textContentType="newPassword"
                />
              </View>
              <Text style={[styles.label, { color: c.text }]}>显示名称 <Text style={[styles.optional, { color: c.textTertiary }]}>(可选)</Text></Text>
              <View style={[styles.inputWrap, { borderColor: c.border, backgroundColor: c.surface }]}>
                <Ionicons name="happy-outline" size={18} color={c.textTertiary} />
                <TextInput
                  accessibilityLabel="显示名称"
                  style={[styles.input, { color: c.text }]}
                  placeholder="请输入显示名称"
                  placeholderTextColor={c.textTertiary}
                  value={displayName}
                  onChangeText={setDisplayName}
                  editable={!loading}
                />
              </View>
            </>
          )}

          <TouchableOpacity
            testID="login-submit"
            accessibilityRole="button"
            style={[styles.submitBtn, { backgroundColor: c.primary }, (loading || sendingCode || (!isLogin && (!policy || strictUnconfigured))) && { opacity: 0.6 }]}
            onPress={handleSubmit}
            disabled={loading || sendingCode || (!isLogin && (!policy || strictUnconfigured))}
            activeOpacity={0.8}
          >
            {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.submitText}>{isLogin ? '登录  →' : '注册  →'}</Text>}
          </TouchableOpacity>

          {isLogin && emailCodeEnabled && passwordRecoveryEnabled && (
            <TouchableOpacity
              accessibilityRole="button"
              disabled={loading || sendingCode}
              onPress={() => { if (!loadingRef.current && !sendingCodeRef.current) navigation.navigate('PasswordRecovery'); }}
              style={[{ minHeight: 44, justifyContent: 'center', alignItems: 'flex-end' }, (loading || sendingCode) && { opacity: 0.5 }]}
            >
              <Text style={{ color: c.primary }}>忘记密码？</Text>
            </TouchableOpacity>
          )}
          {!isLogin && (
            <Text style={[styles.privacyText, { color: c.textTertiary }]}>
              注册即表示同意{' '}
              <Text style={[styles.privacyLink, { color: c.primary }]} onPress={() => Linking.openURL(`${getApiBaseUrl()}/privacy-policy/`)}>
                隐私政策
              </Text>
            </Text>
          )}

          <View style={styles.divider}><View style={[styles.dividerLine, { backgroundColor: c.border }]} /><Text style={[styles.dividerText, { color: c.textTertiary }]}>{isLogin ? '新用户？' : '已有账户？'}</Text><View style={[styles.dividerLine, { backgroundColor: c.border }]} /></View>

          <TouchableOpacity accessibilityRole="button" style={[styles.switchBtn, { borderColor: c.border }, (loading || sendingCode || (isLogin && registrationEnabled !== true)) && { opacity: 0.6 }]} onPress={switchMode} disabled={loading || sendingCode || (isLogin && registrationEnabled !== true)} activeOpacity={0.7}>
            <Text style={[styles.switchText, { color: c.text }]}>{isLogin ? registrationEnabled === false ? '当前服务暂未开放注册' : '创建新账户' : '登录已有账户'}</Text>
          </TouchableOpacity>
          {isLogin && policyError && (
            <View style={{ marginTop: 12, alignItems: 'center' }}>
              <Text style={{ color: c.textSecondary, fontSize: 12 }}>无法读取服务设置，已有账户可继续登录</Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => { setPolicyError(false); setPolicyAttempt(v => v + 1); }}
                style={{ minHeight: 36, justifyContent: 'center' }}
              >
                <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>重试读取设置</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(!advanced)} style={{ minHeight: 48, justifyContent: 'center', alignItems: 'center' }}><Text style={{ color: c.textSecondary }}>{advanced ? '收起服务设置' : selectedServer !== DEFAULT_URL ? `当前使用：${currentLabel} · 切换服务` : '使用自建服务'}</Text></TouchableOpacity>
        <Text style={[styles.footer, { color: c.textTertiary }]}>BBTalk - 记录生活的点滴</Text>
      </ScrollView>

      {/* 服务器选择弹窗 */}
      <Modal visible={showServerPicker} transparent animationType={reduceMotion ? "none" : "fade"} onRequestClose={() => setShowServerPicker(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <TouchableOpacity accessible={false} style={[styles.modalOverlay, { backgroundColor: c.overlay, paddingTop: insets.top + 12, paddingHorizontal: 12, paddingBottom: 12 }]} activeOpacity={1} onPress={() => { setShowServerPicker(false); setShowAddServer(false); }}>
          <GlassSurface theme={theme} radius={28} elevated style={[styles.modalSheet, { paddingBottom: Math.max(insets.bottom, 16), maxHeight: '100%' }]} accessibilityViewIsModal onStartShouldSetResponder={() => true}>
            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={{ flexGrow: 0 }}>
            <View style={styles.sheetHandle} />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <Text style={[styles.modalTitle, { color: c.text, marginBottom: 0 }]}>选择服务</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="关闭服务选择"
                style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: c.borderLight }}
                onPress={() => { setShowServerPicker(false); setShowAddServer(false); }}>
                <Ionicons name="close" size={22} color={c.text} />
              </TouchableOpacity>
            </View>

            {servers.map(s => (
              <View key={s.url} style={[styles.serverItem, selectedServer === s.url && [styles.serverItemActive, { backgroundColor: c.primaryLight }]]}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={s.label} accessibilityState={{ selected: selectedServer === s.url }} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 44 }} onPress={() => selectServer(s.url)}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.serverItemLabel, { color: c.text }, selectedServer === s.url && { color: c.primary, fontWeight: '600' }]}>{s.label}</Text>
                  <Text style={[styles.serverItemUrl, { color: c.textTertiary }]} numberOfLines={1}>{s.url}</Text>
                </View>
                {selectedServer === s.url && <Ionicons name="checkmark-circle" size={20} color={c.primary} />}
                </TouchableOpacity>
                {s.url !== DEFAULT_URL && (
                  <TouchableOpacity onPress={() => removeServer(s.url)} accessibilityRole="button" accessibilityLabel={`删除服务 ${s.label}`} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close-circle" size={20} color={c.textTertiary} />
                  </TouchableOpacity>
                )}
              </View>
            ))}

            {showAddServer ? (
              <View style={styles.addServerForm}>
                <TextInput accessibilityLabel="服务名称" style={[styles.addInput, { borderColor: c.border, color: c.text }]} placeholder="名称（可选）" placeholderTextColor={c.textTertiary}
                  value={newLabel} onChangeText={setNewLabel} />
                <TextInput accessibilityLabel="服务地址" style={[styles.addInput, { borderColor: c.border, color: c.text }]} placeholder="https://your-server.com" placeholderTextColor={c.textTertiary}
                  value={newUrl} onChangeText={setNewUrl} autoCapitalize="none" keyboardType="url" />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <TouchableOpacity style={[styles.addBtn, { flex: 1, backgroundColor: c.borderLight }]} onPress={() => setShowAddServer(false)}>
                    <Text style={{ color: c.textSecondary, fontWeight: '500' }}>取消</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.addBtn, { flex: 1, backgroundColor: c.accent }]} onPress={addServer}>
                    <Text style={{ color: '#fff', fontWeight: '600' }}>添加</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="添加服务地址" style={styles.addServerBtn} onPress={() => setShowAddServer(true)}>
                <Ionicons name="add-circle-outline" size={18} color={c.accent} />
                <Text style={[styles.addServerText, { color: c.accent }]}>添加服务地址</Text>
              </TouchableOpacity>
            )}

            <Text style={[styles.modalHint, { color: c.textTertiary }]}>点击叉号可删除自定义服务</Text>
            </ScrollView>
          </GlassSurface>
        </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}


const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { flexGrow: 1, justifyContent: 'center', padding: 20 },
  card: {
    borderRadius: UI.radius.card, padding: 28,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.06, shadowRadius: 16,
    elevation: 5, borderWidth: 1,
  },
  logoWrap: { alignItems: 'center', marginBottom: 24 },
  logo: {
    width: 64, height: 64, borderRadius: 16,
    justifyContent: 'center', alignItems: 'center', marginBottom: 16,
  },
  title: { fontSize: 24, fontWeight: '700' },
  subtitle: { fontSize: 14, marginTop: 6 },
  segmented: { flexDirection: 'row', borderRadius: 12, padding: 4, marginBottom: 6, gap: 4 },
  segmentBtn: { flex: 1, minHeight: 40, borderRadius: 9, justifyContent: 'center', alignItems: 'center' },
  segmentBtnActive: { shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 2, elevation: 1 },
  segmentText: { fontSize: 14, fontWeight: '600' },
  noticeBox: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 8, marginBottom: 4 },
  noticeText: { fontSize: 13, lineHeight: 20 },
  label: { fontSize: 14, fontWeight: '500', marginBottom: 6, marginTop: 14 },
  optional: { fontWeight: '400' },
  // 服务器选择
  serverSelector: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderWidth: 1, borderRadius: 12,
    paddingHorizontal: 14, height: 48,
  },
  serverText: { flex: 1, fontSize: 15 },
  // 输入框 - 固定高度 + gap 对齐
  inputWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderRadius: UI.radius.field,
    paddingHorizontal: 14, minHeight: UI.touch,
  },
  input: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 0, includeFontPadding: false, lineHeight: 20 },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  codeInputWrap: { flex: 1 },
  sendCodeBtn: {
    borderWidth: 1, borderRadius: UI.radius.field,
    minHeight: UI.touch, paddingHorizontal: 12,
    justifyContent: 'center', alignItems: 'center',
  },
  sendCodeText: { fontSize: 13, fontWeight: '600' },
  codeNotice: { fontSize: 12, marginTop: 6 },
  submitBtn: {
    marginTop: 20, borderRadius: UI.radius.pill, height: 50, justifyContent: 'center', alignItems: 'center',
  },
  submitText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  divider: { flexDirection: 'row', alignItems: 'center', marginVertical: 18 },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { marginHorizontal: 12, fontSize: 13 },
  switchBtn: { borderWidth: 1, borderRadius: 12, height: 48, justifyContent: 'center', alignItems: 'center' },
  switchText: { fontSize: 15, fontWeight: '500' },
  footer: { textAlign: 'center', fontSize: 12, marginTop: 20 },
  privacyText: { textAlign: 'center', fontSize: 12, marginTop: 12 },
  privacyLink: { textDecorationLine: 'underline' },
  // 服务器选择弹窗
  modalOverlay: { flex: 1, justifyContent: 'flex-end' },
  modalSheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, maxWidth: 560, width: '100%', alignSelf: 'center' },
  sheetHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(0,0,0,0.15)', alignSelf: 'center', marginBottom: 14 },
  modalTitle: { fontSize: 17, fontWeight: '600', marginBottom: 14 },
  serverItem: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 12,
    borderRadius: 10, marginBottom: 4,
  },
  serverItemActive: {},
  serverItemLabel: { fontSize: 15 },
  serverItemUrl: { fontSize: 12, marginTop: 2 },
  addServerBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center',
    paddingVertical: 14, marginTop: 4,
  },
  addServerText: { fontSize: 14, fontWeight: '500' },
  addServerForm: { marginTop: 8, gap: 8 },
  addInput: {
    borderWidth: 1, borderRadius: UI.radius.field,
    paddingHorizontal: 12, minHeight: UI.touch, fontSize: 16,
  },
  addBtn: { borderRadius: UI.radius.pill, minHeight: UI.touch, justifyContent: 'center', alignItems: 'center' },
  modalHint: { textAlign: 'center', fontSize: 11, marginTop: 12 },
});
