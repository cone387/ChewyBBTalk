import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { drainOutbox, nextOutboxRetryDelay, onOutboxChange } from '../services/outbox';
import { getSession, onSessionChange } from '../services/session';
import { isSyncOnline, updateSyncConnectivity } from '../services/syncConnectivity';

/** The OS may suspend the app; the durable queue resumes at next foreground/start. */
export default function OutboxSync() {
  useEffect(() => {
    let active = true;
    let wakeIgnoreBackoff = false;
    let backoffTimer: ReturnType<typeof setTimeout> | null = null;
    const canRun = () => active && AppState.currentState === 'active' && isSyncOnline();

    const clearBackoffTimer = () => {
      if (backoffTimer) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
    };

    const scheduleNextRetry = () => {
      clearBackoffTimer();
      if (!canRun()) return;
      void nextOutboxRetryDelay(getSession())
        .then(delay => {
          if (!active || delay === null || !canRun()) return;
          if (delay <= 0) return;
          backoffTimer = setTimeout(() => {
            backoffTimer = null;
            kick(false);
          }, Math.min(delay + 100, 300_000));
        })
        .catch(() => {});
    };

    const kick = (ignoreBackoff = false) => {
      if (!canRun()) return;
      if (ignoreBackoff) wakeIgnoreBackoff = true;
      const respectBackoff = !ignoreBackoff;
      void drainOutbox(getSession(), canRun, { respectBackoff })
        .catch(() => {})
        .finally(() => {
          if (!active) return;
          if (wakeIgnoreBackoff && !ignoreBackoff) {
            wakeIgnoreBackoff = false;
            kick(true);
            return;
          }
          if (ignoreBackoff) wakeIgnoreBackoff = false;
          scheduleNextRetry();
        });
    };

    const connectivityChanged = (connected: boolean) => {
      const previouslyOnline = isSyncOnline();
      // A self-hosted server may be reachable on a LAN even if the public internet probe fails.
      updateSyncConnectivity(connected);
      kick(!previouslyOnline && isSyncOnline());
    };
    const webConnectivity = () => connectivityChanged(navigator.onLine);
    const web = Platform.OS === 'web' && typeof window !== 'undefined';
    // Some browsers expose navigator.connection but emit only window online/offline events.
    if (web) {
      window.addEventListener('online', webConnectivity);
      window.addEventListener('offline', webConnectivity);
    }
    const syncConnectivity = () => {
      if (web) {
        connectivityChanged(navigator.onLine);
        return;
      }
      void NetInfo.fetch?.().then(state => connectivityChanged(state.isConnected !== false)).catch(() => {});
    };
    const network = NetInfo.addEventListener(state => {
      connectivityChanged(web ? navigator.onLine : state.isConnected !== false);
    });
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') {
        syncConnectivity();
        kick(true);
      }
    });
    const queue = onOutboxChange(() => kick(false));
    const session = onSessionChange(() => kick(true));
    const timer = setInterval(() => kick(false), 30000);
    syncConnectivity();
    kick(true);
    return () => {
      active = false;
      clearBackoffTimer();
      network();
      app.remove();
      queue();
      session();
      clearInterval(timer);
      if (web) {
        window.removeEventListener('online', webConnectivity);
        window.removeEventListener('offline', webConnectivity);
      }
    };
  }, []);
  return null;
}
