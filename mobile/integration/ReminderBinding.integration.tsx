import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { apiClient } from '../src/services/api/apiClient';
import { setSession, clearSession } from '../src/services/session';
import { applySettings, handleReminder, retireSubscription, refreshSubscription } from '../src/services/reminders';

jest.mock('expo-notifications', () => ({
  DEFAULT_ACTION_IDENTIFIER: 'open',
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestPermissionsAsync: jest.fn(), setNotificationCategoryAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({data: 'ExpoPushToken[test]'})),
}));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock('expo-crypto', () => ({randomUUID: () => 'unique-test-installation-1234567890'}));
jest.mock('../src/config', () => ({ getApiBaseUrl: () => 'https://instance.test' }));
jest.mock('../src/services/api/apiClient', () => ({apiClient: {get: jest.fn(), put: jest.fn(), post: jest.fn()}}));

const settings = {start:540, end:1260, minimum:2, maximum:4, timezone:'UTC', revision:0,
  enabled:true, receiver:null, thisDevice:false};
const store = new Map<string,string>();
beforeEach(() => {
  jest.clearAllMocks(); store.clear(); clearSession(); setSession('https://instance.test', 1);
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(async key => store.get(key));
  (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (key, value) => store.set(key, value));
  (apiClient.put as jest.Mock).mockResolvedValue({binding:'this-binding'});
  (apiClient.get as jest.Mock).mockResolvedValue(settings);
});
const card = (binding: string) => ({ actionIdentifier: 'open',
  notification: {date: 0, request:{identifier:'point', trigger:null, content:{title:null, subtitle:null, body:null,
    sound:null, categoryIdentifier:'record-reminder', data:{v:1,kind:'record-reminder',id:'point',binding}}}}
}) as Notifications.NotificationResponse;

test('body opens the composer only for its bound account and server', async () => {
  await applySettings(settings,true);
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith('record-reminder', [
    expect.objectContaining({identifier:'snooze-30',buttonTitle:'稍后 30 分钟'}),
  ]);
  const open = jest.fn();
  await handleReminder(card('this-binding'),open);
  await handleReminder(card('wrong-binding'),open);
  setSession('https://another.test', 1);
  await handleReminder(card('this-binding'),open);
  expect(open).toHaveBeenCalledTimes(1);
});

test('offline logout retries only the scoped revocation when signed out', async () => {
  await applySettings(settings,true);
  const original = global.fetch;
  try {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ok:true});
    clearSession();
    await retireSubscription(JSON.stringify(['https://instance.test','1']));
    expect(JSON.parse([...store.values()][0])[0].retired).toBe(true);
    await refreshSubscription();
    expect(JSON.parse([...store.values()][0])).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledTimes(1);
  } finally { global.fetch = original; }
});
