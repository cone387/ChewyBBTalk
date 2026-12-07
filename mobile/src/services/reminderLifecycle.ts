import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getSession, isCurrentSession } from './session';
import { handleReminder, refreshSubscription } from './reminders';
import { historyIsLocked, historyPrivacyIsReady, historyPrivacyIsSuspended,
  historyPrivacyResumePending, subscribeHistoryPrivacy } from './historyPrivacy';

const unlocked = () => historyPrivacyIsReady() && !historyIsLocked()
  && !historyPrivacyIsSuspended() && !historyPrivacyResumePending();
import { xAlert } from '../utils/crossAlert';

export function listenForReminders(openComposer: () => void) {
  const session = getSession();
  let active = true;
  let deferred: Notifications.NotificationResponse | null = null;
  const handled = new Set<string>();
  const receive = async (response: Notifications.NotificationResponse | null) => {
    if (!active || !response || !isCurrentSession(session)) return;
    if (!unlocked()) { deferred = response; return; }
    deferred = null;
    const key = response.notification.request.identifier + ':' + response.actionIdentifier;
    if (handled.has(key)) return;
    handled.add(key);
    try {
      const result = await handleReminder(response, () => {
        if (active && isCurrentSession(session) && unlocked()) openComposer();
      });
      if (result && active) xAlert('记录提醒', result);
    } catch (error) {
      if (active) xAlert('提醒操作失败', error instanceof Error ? error.message : '请检查网络');
    } finally {
      if (active && Notifications.getLastNotificationResponse()?.notification.request.identifier === response.notification.request.identifier) {
        Notifications.clearLastNotificationResponse();
      }
    }
  };
  const unsubscribePrivacy = subscribeHistoryPrivacy(() => { if (deferred && unlocked()) void receive(deferred); });
  const refresh = () => { void refreshSubscription().catch(() => {}); };
  const foreground = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
  const token = Notifications.addPushTokenListener(value => { void refreshSubscription(value).catch(() => {}); });
  const listener = Notifications.addNotificationResponseReceivedListener(receive);
  Notifications.setNotificationHandler({ handleNotification: async notification => {
    const show = notification.request.content.data?.kind === 'record-reminder';
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: false, shouldSetBadge: false };
  } });
  void receive(Notifications.getLastNotificationResponse());
  refresh();
  return () => {
    active = false; unsubscribePrivacy(); listener.remove(); token.remove(); foreground.remove();
    Notifications.setNotificationHandler(null);
  };
}
