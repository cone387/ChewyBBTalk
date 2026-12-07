import * as Notifications from 'expo-notifications';
import { listenForReminders } from '../src/services/reminderLifecycle';
import { handleReminder } from '../src/services/reminders';
import { clearSession, setSession } from '../src/services/session';
import { setHistoryLocked, setHistoryPrivacyReady } from '../src/services/historyPrivacy';

jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: jest.fn(), clearLastNotificationResponse: jest.fn(),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  setNotificationHandler: jest.fn(),
}));
jest.mock('../src/services/reminders', () => ({
  handleReminder: jest.fn(), refreshSubscription: jest.fn(async () => {}),
}));
jest.mock('../src/utils/crossAlert', () => ({ xAlert: jest.fn() }));

test.each(['open', 'snooze-30'])('locked cold-start %s waits until unlock and runs once', async action => {
  clearSession(); setSession('https://local.test', 1);
  jest.clearAllMocks();
  (Notifications.getLastNotificationResponse as jest.Mock).mockReturnValue({
    actionIdentifier: action, notification: {request: {identifier: 'test', content: {data: {kind: 'record-reminder'}}}},
  });
  const stop = listenForReminders(jest.fn());
  try {
    setHistoryPrivacyReady(true);
    expect(handleReminder).not.toHaveBeenCalled();
    expect(Notifications.clearLastNotificationResponse).not.toHaveBeenCalled();
    setHistoryLocked(false);
    await Promise.resolve();
    expect(handleReminder).toHaveBeenCalledTimes(1);
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});
