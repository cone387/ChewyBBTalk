import type * as SecureStorage from 'expo-secure-store';
const secureStore = (): typeof SecureStorage => require('expo-secure-store');
import type * as Notifications from 'expo-notifications';
import { apiClient } from './api/apiClient';
import { getApiBaseUrl } from '../config';
import { getSession, isCurrentSession } from './session';

const api = '/api/v1/bbtalk/reminders';
const storeKey = 'bbtalk.reminder.subscriptions';
const native = (): typeof Notifications => require('expo-notifications');
export const snoozeAction = 'snooze-30';

export interface ReminderSettings {
  delivery_enabled?: boolean;
  enabled: boolean; start: number; end: number; minimum: number; maximum: number;
  timezone: string; revision: number; receiver: string | null; thisDevice: boolean;
}
interface Subscription {
  scope: string; server: string; id: string; key: string; binding?: string; token?: string; retired?: boolean;
}
async function subscriptions(): Promise<Subscription[]> {
  return JSON.parse(await secureStore().getItemAsync(storeKey) || '[]');
}
async function persist(rows: Subscription[]) {
  await secureStore().setItemAsync(storeKey, JSON.stringify(rows));
}
let pending: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = pending.then(fn);
  pending = next.catch(() => undefined);
  return next;
}

async function prune(rows: Subscription[], scope: string | null) {
  for (const row of rows) if (row.scope !== scope) row.retired = true;
  await persist(rows);
  for (const row of [...rows]) {
    if (!row.retired) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch(row.server + api + '/devices/' + row.id + '/revoke', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revoke_key: row.key }), signal: controller.signal,
      });
      if (response.ok) rows.splice(rows.indexOf(row), 1);
    } catch { /* A later foreground transition retries this scoped revocation. */ }
    finally { clearTimeout(timer); }
  }
  await persist(rows);
}

export function retireSubscription(scope: string) {
  return serial(async () => {
    const rows = await subscriptions();
    rows.filter(row => row.scope === scope).forEach(row => { row.retired = true; });
    await prune(rows, getSession().scope);
  });
}

async function register(explicit: boolean, devicePushToken?: Notifications.DevicePushToken) {
  const session = getSession();
  const scope = session.scope;
  if (!scope) throw new Error('请先登录');
  const server = getApiBaseUrl();
  const rows = await subscriptions();
  await prune(rows, scope);
  let row = rows.find(item => item.scope === scope && !item.retired);
  if (!row && !explicit) return null;
  const notifications = native();
  let permission = await notifications.getPermissionsAsync();
  if (!permission.granted && explicit && permission.canAskAgain) {
    permission = await notifications.requestPermissionsAsync();
  }
  if (!permission.granted) {
    if (row) { row.retired = true; await prune(rows, scope); }
    if (explicit) throw new Error('请在系统设置中允许 BBTalk 发送通知');
    return null;
  }
  await notifications.setNotificationCategoryAsync('record-reminder', [{
    identifier: snoozeAction, buttonTitle: '稍后 30 分钟',
    options: { opensAppToForeground: true },
  }]);
  const Constants = (require('expo-constants') as typeof import('expo-constants')).default;
  const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
  const token = (await notifications.getExpoPushTokenAsync({ projectId, devicePushToken })).data;
  if (!isCurrentSession(session)) throw new Error('会话已改变');
  if (!row) {
    const { randomUUID } = require('expo-crypto') as typeof import('expo-crypto');
    row = { scope, server, id: randomUUID(), key: randomUUID() + randomUUID() };
    rows.push(row);
    await persist(rows);
  }
  if (!isCurrentSession(session)) throw new Error('会话已改变');
  if (explicit || !row.binding || row.token !== token) {
    const reply = await apiClient.put<{ binding: string }>(api + '/devices/' + row.id, {
      token, revoke_key: row.key,
    });
    row.binding = reply.binding;
    row.token = token;
    await persist(rows);
  }
  return row;
}

export async function loadSettings(): Promise<ReminderSettings> {
  const session = getSession();
  const settings = await apiClient.get<ReminderSettings>(api + '/settings');
  const rows = await subscriptions();
  if (!isCurrentSession(session)) throw new Error('会话已改变');
  return { ...settings, thisDevice: rows.some(row => !row.retired && row.scope === session.scope && row.id === settings.receiver) };
}

export function applySettings(settings: ReminderSettings, receiveHere: boolean) {
  const session = getSession();
  return serial(async () => {
    if (!isCurrentSession(session)) throw new Error('会话已改变');
    const device = receiveHere && settings.enabled ? await register(true) : null;
    if (!isCurrentSession(session)) throw new Error('会话已改变');
    const { start, end, enabled, minimum, maximum, revision } = settings;
    const timezone = device ? Intl.DateTimeFormat().resolvedOptions().timeZone : settings.timezone;
    await apiClient.put(api + '/settings', { enabled, start, end, minimum, maximum, revision,
      timezone, receiver: device?.id ?? null });
    return loadSettings();
  });
}

export function refreshSubscription(devicePushToken?: Notifications.DevicePushToken) {
  const session = getSession();
  return serial(async () => {
    if (!isCurrentSession(session)) return;
    if (!session.scope) { await prune(await subscriptions(), null); return; }
    const device = await register(false, devicePushToken);
    if (!device || !isCurrentSession(session)) return;
    const settings = await loadSettings();
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!settings.thisDevice || !settings.enabled || timezone === settings.timezone) return;
    const { enabled, start, end, minimum, maximum, revision } = settings;
    await apiClient.put(api + '/settings', { enabled, start, end, minimum, maximum, revision, timezone });
  });
}

export async function handleReminder(response: Notifications.NotificationResponse, open: () => void) {
  const data = response.notification.request.content.data;
  const session = getSession();
  if (!session.scope || data?.v !== 1 || data.kind !== 'record-reminder' || typeof data.id !== 'string') return;
  const row = (await subscriptions()).find(item => !item.retired && item.scope === session.scope && item.binding === data.binding);
  if (!row || !isCurrentSession(session)) return;
  if (response.actionIdentifier === snoozeAction) {
    const reply = await apiClient.post<{ result: string }>(api + '/occurrences/' + encodeURIComponent(data.id) + '/snooze', { binding: row.binding });
    if (!isCurrentSession(session)) return;
    if (reply.result === 'until-midnight') return '今天的提醒已暂停';
    if (reply.result === 'expired') return '这条提醒已结束';
    return reply.result === 'merged' ? '已合并到下一条提醒' : '已推迟 30 分钟';
  }
  if (response.actionIdentifier === native().DEFAULT_ACTION_IDENTIFIER) open();
}
