import { apiErrorMessage } from '../shared/apiErrorMessage';
import { addAppLog } from './logger';
﻿import { EventEmitter } from 'node:events';
import { store } from './store';
import { readRefreshToken, saveRefreshToken, persistentCredentialsAvailable } from './credentials';
import type { AuthState } from '../shared/ipc-types';

let sessionGeneration = 0;
let accessToken: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshPromise: Promise<boolean> | null = null;
let status: AuthState['status'] = 'restoring';
export const authEvents = new EventEmitter();

function payload(token: string) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); } catch { return {}; }
}
export function normalizeServer(value: string): string {
  const url = new URL(value.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请输入有效的服务器地址，例如 https://bbtalk.example.com');
  }
  return url.origin;
}
export function getApiUrl(): string { return store.get('auth.apiUrl') || 'https://bbtalk.space'; }
export function getAuthState(): AuthState {
  return {
    status,
    email: store.get('auth.email') || '',
    displayName: store.get('auth.displayName') || '',
    apiUrl: getApiUrl(),
    persistent: persistentCredentialsAvailable(),
  };
}
let lastNotification = '';
function notify(next: AuthState['status']) {
  status = next;
  const state = getAuthState();
  const key = JSON.stringify([state, sessionGeneration]);
  if (key !== lastNotification) { lastNotification = key; authEvents.emit('change', state); }
}
function schedule(delay: number) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { void refreshAccessToken(); }, Math.max(30_000, delay));
  refreshTimer.unref?.();
}
export function getSessionGeneration() { return sessionGeneration; }
export interface AcceptTokensInput {
  access: string;
  refresh: string;
  email?: string;
  display_name?: string;
  displayName?: string;
  user?: { email?: string; display_name?: string };
}

export function acceptTokens(data: AcceptTokensInput, apiUrl: string, generation: number): void {
  if (generation !== sessionGeneration) throw new Error('会话已改变，请重新登录');
  const info = payload(data.access);
  if (!info.exp || info.exp * 1000 <= Date.now() || !data.refresh || typeof info.sub !== 'string' || !info.sub || info.purpose !== 'access') throw new Error('服务器返回了无效会话');
  const previousUserId = store.get('auth.userId');
  const sameUser = previousUserId === undefined || String(previousUserId) === String(info.sub);
  const incomingEmail = (data.user?.email || data.email || '').trim();
  const incomingDisplayName = (data.user?.display_name || data.display_name || data.displayName || '').trim();
  const hasIdentityPayload = Boolean(
    data.user || data.email !== undefined || data.display_name !== undefined || data.displayName !== undefined,
  );
  const resolvedEmail = incomingEmail || (sameUser ? (store.get('auth.email') || '') : '');
  const resolvedDisplayName = incomingDisplayName
    || (hasIdentityPayload ? '' : (sameUser ? (store.get('auth.displayName') || '') : ''))
    || resolvedEmail;
  store.set('auth.apiUrl', normalizeServer(apiUrl));
  store.set('auth.email', resolvedEmail);
  store.set('auth.displayName', resolvedDisplayName);
  store.set('auth.userId', info.sub);
  saveRefreshToken(data.refresh);
  accessToken = data.access;
  schedule(info.exp * 1000 - Date.now() - 5 * 60_000);
  notify('authenticated');
}
export function beginLogin(): number {
  sessionGeneration++;
  refreshPromise = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  return sessionGeneration;
}
export async function login(email: string, password: string, apiUrl?: string): Promise<{ ok: boolean; error?: string }> {
  const generation = beginLogin();
  try {
    const url = normalizeServer(apiUrl || getApiUrl());
    const normalizedEmail = email.trim().toLowerCase();
    const res = await fetch(`${url}/api/v1/bbtalk/auth/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normalizedEmail, password }), signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorMessage(data, `登录失败 (${res.status})`));
    acceptTokens({ ...data, email: data.user?.email || normalizedEmail }, url, generation);
    return { ok: true };
  } catch (error) {
    if (generation === sessionGeneration && readRefreshToken()) schedule(30_000);
    const msg = error instanceof Error ? error.message : '登录失败';
    addAppLog('error', `登录失败：${msg}`);
    return { ok: false, error: msg };
  }
}
export async function refreshAccessToken(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  const pending = doRefresh().finally(() => { if (refreshPromise === pending) refreshPromise = null; });
  refreshPromise = pending;
  return pending;
}
async function hydrateIdentity(apiUrl: string, token: string, current: () => boolean): Promise<void> {
  try {
    const res = await fetch(`${apiUrl}/api/v1/bbtalk/user/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok || !current()) return;
    const profile = await res.json().catch(() => null);
    if (!profile || !current() || store.get('auth.email')) return;
    const email = typeof profile.email === 'string' ? profile.email.trim() : '';
    const displayName = typeof profile.display_name === 'string' ? profile.display_name.trim() : '';
    if (!email && !displayName) return;
    if (email) store.set('auth.email', email);
    const resolvedDisplayName = displayName || store.get('auth.displayName') || email;
    if (resolvedDisplayName) store.set('auth.displayName', resolvedDisplayName);
    notify('authenticated');
  } catch {
    // Best-effort hydration: never fail token refresh or clear auth state.
  }
}

async function doRefresh(): Promise<boolean> {
  const token = readRefreshToken();
  if (!token) { notify('signed-out'); return false; }
  const generation = sessionGeneration;
  const apiUrl = getApiUrl();
  const current = () => generation === sessionGeneration && apiUrl === getApiUrl();
  if (!accessToken) notify('restoring');
  try {
    const res = await fetch(`${apiUrl}/api/v1/bbtalk/auth/token/refresh`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: token }), signal: AbortSignal.timeout(20_000),
    });
    if (!current()) return false;
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) { clearLocalSession('expired'); }
      else { schedule(30_000); notify('offline'); }
      return false;
    }
    const data = await res.json();
    if (!current()) return false;
    acceptTokens({ ...data, refresh: data.refresh || token }, apiUrl, generation);
    if (!store.get('auth.email')) {
      await hydrateIdentity(apiUrl, data.access, current);
      if (!current()) return false;
    }
    return true;
  } catch {
    if (current()) { schedule(30_000); notify('offline'); }
    return false;
  }
}
export async function getValidAccessToken(): Promise<string | null> {
  const generation = sessionGeneration;
  if (!accessToken || payload(accessToken).exp * 1000 - Date.now() < 60_000) await refreshAccessToken();
  if (generation !== sessionGeneration || !accessToken || payload(accessToken).exp * 1000 <= Date.now()) return null;
  return accessToken;
}
export function getAccessToken() { return accessToken; }
export function isLoggedIn() { return !!accessToken && payload(accessToken).exp * 1000 > Date.now(); }
function clearLocalSession(nextStatus: AuthState['status'] = 'signed-out'): void {
  beginLogin();
  accessToken = null;
  saveRefreshToken();
  store.set('auth.email', '');
  store.set('auth.displayName', '');
  notify(nextStatus);
}

export function logout(): void {
  const refresh = readRefreshToken();
  const token = accessToken;
  const apiUrl = getApiUrl();
  if (refresh && token) {
    void Promise.resolve(
      fetch(`${apiUrl}/api/v1/bbtalk/auth/token/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ refresh }),
        signal: AbortSignal.timeout(5_000),
      }),
    ).catch(() => {});
  }
  clearLocalSession('signed-out');
}
export async function tryRestoreSession(): Promise<boolean> { return refreshAccessToken(); }
export function getSubmissionSession(): { scope: string; generation: number; apiUrl: string } | null {
  const userId = accessToken ? payload(accessToken).sub : store.get('auth.userId');
  if (userId === undefined || userId === null || (!accessToken && !readRefreshToken())) return null;
  const apiUrl = getApiUrl().replace(/\/+$/, '');
  return { scope: JSON.stringify([apiUrl, String(userId)]), generation: sessionGeneration, apiUrl };
}
/** Only API-relative paths receive credentials. Replays stay within one session. */
export async function authenticatedFetch(path: string, init: RequestInit = {}, expectedGeneration = sessionGeneration): Promise<Response> {
  if (!path.startsWith('/api/') || path.startsWith('//')) throw new Error('无效的 API 路径');
  const server = getApiUrl();
  const check = () => { if (expectedGeneration !== sessionGeneration || server !== getApiUrl()) throw new Error('账号或服务器已切换'); };
  let token = await getValidAccessToken(); check();
  if (!token) throw new Error(status === 'offline' ? '当前离线，请联网后重试' : '登录已失效，请重新登录');
  const send = async () => {
    try {
      const response = await fetch(`${server}${path}`, {
        ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${token}` },
        signal: init.signal || AbortSignal.timeout(60_000),
      });
      check();
      if (response.ok) notify('authenticated');
      return response;
    } catch (error) {
      check(); schedule(30_000); notify('offline'); throw error;
    }
  };
  let response = await send(); check();
  if (response.status === 401) {
    if (accessToken !== token || await refreshAccessToken()) {
      check(); token = await getValidAccessToken(); check();
      if (token) response = await send();
    }
  }
  check();
  if (response.status === 401) { clearLocalSession('expired'); }
  return response;
}
