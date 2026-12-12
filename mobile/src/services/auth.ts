import { apiErrorMessage } from './apiErrorMessage';
/**
 * JWT Token 认证服务 (React Native 版)
 * 原生端用 expo-secure-store，Web 端 fallback 到 localStorage
 */
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiBaseUrl } from '../config';
import { setSession, clearSession, getSession, isCurrentSession } from './session';
import type { User } from '../types';

// Web 端 SecureStore 不可用，fallback 到 localStorage
const storage = {
  async getItemAsync(key: string): Promise<string | null> {
    if (Platform.OS === 'web') return localStorage.getItem(key);
    return SecureStore.getItemAsync(key);
  },
  async setItemAsync(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') { localStorage.setItem(key, value); return; }
    return SecureStore.setItemAsync(key, value);
  },
  async deleteItemAsync(key: string): Promise<void> {
    if (Platform.OS === 'web') { localStorage.removeItem(key); return; }
    return SecureStore.deleteItemAsync(key);
  },
};

interface LoginResponse {
  access: string;
  refresh: string;
  user: User;
}

const ACCESS_TOKEN_KEY = 'bbtalk_access_token';
const REFRESH_TOKEN_KEY = 'bbtalk_refresh_token';
const USER_INFO_KEY = 'bbtalk_user_info';
const AUTH_SERVER_KEY = 'bbtalk_auth_server';

let currentUser: User | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshPromise: Promise<boolean> | null = null;
// 内存中缓存 token，供同步读取（用于图片请求 headers）
let _cachedAccessToken: string | null = null;
// Serialize persistence so a slow refresh cannot finish writing after logout.
let credentialWrites: Promise<void> = Promise.resolve();
function writeCredentials(operation: () => Promise<void>): Promise<void> {
  const pending = credentialWrites.then(operation);
  credentialWrites = pending.catch(() => {});
  return pending;
}

// --- Token 存储 ---

export async function getAccessToken(): Promise<string | null> {
  const server = await storage.getItemAsync(AUTH_SERVER_KEY);
  if (server && server !== getApiBaseUrl()) return null;
  return storage.getItemAsync(ACCESS_TOKEN_KEY);
}

/** 同步读取内存中缓存的 token（用于图片 headers 等不能 await 的场景） */
export function getAccessTokenSync(): string | null {
  return getSession().scope ? _cachedAccessToken : null;
}

async function getRefreshToken(): Promise<string | null> {
  const server = await storage.getItemAsync(AUTH_SERVER_KEY);
  if (server && server !== getApiBaseUrl()) return null;
  return storage.getItemAsync(REFRESH_TOKEN_KEY);
}

async function storeAuth(response: LoginResponse): Promise<void> {
  const session = getSession();
  const server = getApiBaseUrl();
  await writeCredentials(async () => {
    if (!isCurrentSession(session)) throw new Error('会话已改变');
    await storage.setItemAsync(AUTH_SERVER_KEY, server);
    await storage.setItemAsync(ACCESS_TOKEN_KEY, response.access);
    await storage.setItemAsync(REFRESH_TOKEN_KEY, response.refresh);
    await storage.setItemAsync(USER_INFO_KEY, JSON.stringify(response.user));
    if (!isCurrentSession(session)) throw new Error('会话已改变');
    currentUser = response.user;
    setSession(server, response.user.id);
    _cachedAccessToken = response.access;
    startTokenRefresh(response.access);
  });
}

function resetAuthSession(): void {
  clearSession();
  refreshPromise = null;
  currentUser = null;
  _cachedAccessToken = null;
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
}

async function clearAuth(): Promise<void> {
  resetAuthSession();
  await writeCredentials(async () => {
    await storage.deleteItemAsync(ACCESS_TOKEN_KEY);
    await storage.deleteItemAsync(REFRESH_TOKEN_KEY);
    await storage.deleteItemAsync(USER_INFO_KEY);
    await storage.deleteItemAsync(AUTH_SERVER_KEY);
  });
}

// --- JWT 解析 ---

function parseJwt(token: string): { exp: number } | null {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = atob(base64);
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

// --- Token 刷新 (带并发控制) ---

export async function refreshAccessToken(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;

  const pending = doRefresh().finally(() => {
    if (refreshPromise === pending) refreshPromise = null;
  });
  refreshPromise = pending;
  return pending;
}

async function doRefresh(): Promise<boolean> {
  const session = getSession();
  const server = getApiBaseUrl();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const refreshToken = await getRefreshToken();
    if (!refreshToken || !isCurrentSession(session)) return false;
    const response = await fetch(`${server}/api/v1/bbtalk/auth/token/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: refreshToken }),
      signal: controller.signal,
    });

    if (!isCurrentSession(session)) return false;
    if (response.ok) {
      const data = await response.json();
      if (!isCurrentSession(session)) return false;
      await writeCredentials(async () => {
        if (!isCurrentSession(session)) return;
        await storage.setItemAsync(ACCESS_TOKEN_KEY, data.access);
        if (data.refresh) await storage.setItemAsync(REFRESH_TOKEN_KEY, data.refresh);
        if (!isCurrentSession(session)) return;
        _cachedAccessToken = data.access;
        startTokenRefresh(data.access);
      });
      return isCurrentSession(session);
    }

    // refresh token 被服务端明确拒绝（过期/黑名单），清除登录态
    if (response.status === 401 || response.status === 403) {
      await clearAuth();
      return false;
    }

    // 其他服务端错误（500 等），不清除登录态，并安排重试
    scheduleRefreshRetry();
    return false;
  } catch {
    // 网络错误仅允许原会话重试。
    if (isCurrentSession(session)) scheduleRefreshRetry();
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function startTokenRefresh(accessToken: string): void {
  if (refreshTimer) clearTimeout(refreshTimer);

  const payload = parseJwt(accessToken);
  if (!payload?.exp) return;

  // 提前 5 分钟刷新，最少 30 秒后
  const delay = Math.max(30_000, payload.exp * 1000 - Date.now() - 5 * 60 * 1000);

  if (delay > 0) {
    refreshTimer = setTimeout(() => {
      refreshAccessToken().then(async (success) => {
        if (!success && await getRefreshToken()) {
          // 刷新失败（可能网络问题），持续重试直到成功或 refresh token 失效
          scheduleRefreshRetry();
        }
      });
    }, delay);
  } else {
    refreshAccessToken();
  }
}

function scheduleRefreshRetry(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const success = await refreshAccessToken();
    if (!success && await getRefreshToken()) scheduleRefreshRetry();
  }, 30_000);
}

// --- 登录 / 注册 / 登出 ---

async function authenticateWith(
  endpoint: string,
  payload: unknown,
  fallbackError: string,
  options?: { unlockPrivacy?: boolean },
): Promise<{ success: boolean; error?: string }> {
  const session = getSession();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${getApiBaseUrl()}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (response.ok) {
      const data: LoginResponse = await response.json();
      if (!isCurrentSession(session)) return { success: false, error: '服务已切换，请重新登录' };
      await storeAuth(data);
      if (options?.unlockPrivacy !== false) await AsyncStorage.setItem('privacy_locked', 'false');
      return { success: true };
    }

    const err = await response.json().catch(() => ({}));
    return { success: false, error: apiErrorMessage(err, fallbackError) };
  } catch (e: any) {
    if (e.name === 'AbortError') {
      return { success: false, error: '连接超时，请检查服务地址是否正确' };
    }
    return { success: false, error: '网络错误，请检查网络连接或服务地址' };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function login(
  email: string,
  password: string,
  options?: { unlockPrivacy?: boolean },
): Promise<{ success: boolean; error?: string }> {
  return authenticateWith('/api/v1/bbtalk/auth/token', { email, password }, '登录失败', options);
}

export async function loginWithCode(
  email: string,
  code: string,
  options?: { unlockPrivacy?: boolean },
): Promise<{ success: boolean; error?: string }> {
  return authenticateWith('/api/v1/bbtalk/auth/token/code', { email, code }, '登录失败', options);
}

export async function sendEmailCode(
  email: string,
  purpose: 'register' | 'login' | 'reset_password',
): Promise<{ success: boolean; message?: string; cooldownSeconds?: number; retryAfter?: number; error?: string }> {
  const server = getApiBaseUrl();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${server}/api/v1/bbtalk/auth/email-code/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, purpose }),
      signal: controller.signal,
    });
    if (server !== getApiBaseUrl()) {
      return { success: false, error: '服务已切换，请重新操作' };
    }

    if (response.ok) {
      const data = await response.json().catch(() => ({}));
      const cooldownSeconds = typeof data.cooldown_seconds === 'number' && data.cooldown_seconds > 0
        ? data.cooldown_seconds
        : 60;
      return {
        success: true,
        message: typeof data.message === 'string' ? data.message : '验证码已发送，请查收邮件',
        cooldownSeconds,
      };
    }

    const err = await response.json().catch(() => ({}));
    const retryAfter = typeof err.retry_after === 'number' && err.retry_after > 0
      ? err.retry_after
      : undefined;
    return {
      success: false,
      error: apiErrorMessage(err, response.status === 429 ? '请求过于频繁，请稍后重试' : '验证码发送失败'),
      retryAfter,
    };
  } catch (e: any) {
    if (e.name === 'AbortError') {
      return { success: false, error: '连接超时，请检查服务地址是否正确' };
    }
    return { success: false, error: '网络错误，请检查网络连接或服务地址' };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function register(data: {
  email: string;
  password: string;
  code?: string;
  display_name?: string;
}): Promise<{ success: boolean; error?: string }> {
  return authenticateWith('/api/v1/bbtalk/auth/register', data, '注册失败', { unlockPrivacy: false });
}

export async function logout(): Promise<void> {
  const session = getSession();
  const server = getApiBaseUrl();
  const [refreshToken, accessToken] = await Promise.all([getRefreshToken(), getAccessToken()]);
  if (!isCurrentSession(session) || server !== getApiBaseUrl()) return;
  await clearAuth();
  if (refreshToken) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    // Local logout completes immediately, even if the server cannot be reached.
    void fetch(`${server}/api/v1/bbtalk/auth/token/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: refreshToken }), signal: controller.signal,
    }).catch(() => {}).finally(() => clearTimeout(timeout));
  }
}

// --- 用户信息 ---

function readUser(value: any): User | null {
  return value && Number.isSafeInteger(value.id) && value.id > 0 && typeof value.email === 'string' && value.email.length > 0
    ? value
    : null;
}

export async function initAuth(): Promise<boolean> {
  const initialSession = getSession();
  const server = getApiBaseUrl();
  const isCurrent = () => isCurrentSession(initialSession) && server === getApiBaseUrl();
  try {
    const accessToken = await getAccessToken();
    if (!accessToken || !isCurrent()) return false;
    // Bind legacy credentials to the saved server before any later server switch.
    await writeCredentials(async () => {
      if (isCurrent()) await storage.setItemAsync(AUTH_SERVER_KEY, server);
    });
    if (!isCurrent()) return false;
    _cachedAccessToken = accessToken; // 启动时填充内存缓存

    // 恢复缓存的用户信息
    const saved = await storage.getItemAsync(USER_INFO_KEY);
    if (!isCurrent()) return false;
    currentUser = null;
    if (saved) {
      try {
        currentUser = readUser(JSON.parse(saved));
      } catch { /* 缓存损坏时按未登录处理 */ }
    }

    const payload = parseJwt(accessToken);
    const expired = !!payload?.exp && payload.exp < Date.now() / 1000;
    if (!expired) startTokenRefresh(accessToken);

    // 冷启动时不要让 /user/me/ 阻塞首屏。已有缓存用户时先恢复登录态，后台刷新最新资料。
    if (currentUser) {
      setSession(getApiBaseUrl(), currentUser.id);
      if (expired) {
        void refreshAccessToken();
        return true;
      }
      const session = getSession();
      void fetchCurrentUser()
        .then(async (userInfo) => {
          if (userInfo && isCurrentSession(session) && userInfo.id === currentUser?.id) {
            await updateCachedUser(userInfo);
          }
        })
        .catch(() => {});
      return true;
    }

    // 获取最新用户信息（失败时不清除登录态，使用缓存）
    try {
      const userInfo = await fetchCurrentUser(expired);
      if (!isCurrent()) return false;
      if (userInfo) {
        await writeCredentials(async () => {
          if (!isCurrent()) return;
          await storage.setItemAsync(USER_INFO_KEY, JSON.stringify(userInfo));
          if (isCurrent()) currentUser = userInfo;
        });
      }
      // userInfo 为 null 但有缓存用户信息时，保持登录态（可能是网络问题）
    } catch {
      // 网络错误等，不影响登录态
    }

    // 只要有有效 token 且有用户信息（缓存或最新），就保持登录
    if (!isCurrent()) return false;
    const restoredUser = getCurrentUser();
    if (restoredUser) { setSession(server, restoredUser.id); return true; }

    // A timed-out refresh may still return. Invalidate it while preserving the
    // refresh credential for a future online launch; explicit rejection clears it in doRefresh.
    if (expired) resetAuthSession();
    else await clearAuth();
    return false;
  } catch {
    return false;
  }
}

async function fetchCurrentUser(refreshExpiredToken = false): Promise<User | null> {
  const session = getSession();
  const server = getApiBaseUrl();
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(), new Promise<null>(resolve => {
      timeout = setTimeout(() => { controller.abort(); resolve(null); }, 1500);
    })]);
  } finally { if (timeout) clearTimeout(timeout); }
  async function read(): Promise<User | null> {
    try {
      if (refreshExpiredToken && !await refreshAccessToken()) return null;
      if (controller.signal.aborted || !isCurrentSession(session)) return null;
      const token = await getAccessToken();
      if (!token || controller.signal.aborted || !isCurrentSession(session) || server !== getApiBaseUrl()) return null;

      const response = await fetch(`${server}/api/v1/bbtalk/user/me`, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) return null;
      const user = await response.json();
      return isCurrentSession(session) && !controller.signal.aborted ? readUser(user) : null;
    } catch {
      return null;
    }
  }
}

export function getCurrentUser(): User | null {
  return currentUser;
}

export async function updateCachedUser(user: User): Promise<void> {
  const session = getSession();
  await writeCredentials(async () => {
    if (!session.scope || !isCurrentSession(session)) return;
    await storage.setItemAsync(USER_INFO_KEY, JSON.stringify(user));
    if (isCurrentSession(session)) currentUser = user;
  });
}

export async function isAuthenticated(): Promise<boolean> {
  return (await getAccessToken()) !== null;
}
