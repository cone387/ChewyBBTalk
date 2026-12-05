import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { getSession, isCurrentSession, onSessionChange, type Session } from '../services/session';
import { dismissWelcomeOpening, getWelcomeOpening, welcomeOpeningDismissed } from '../services/welcomeOpening';
import { welcomeApi, type WelcomeQuote } from '../services/api/welcomeApi';
import { createPrivacyOperation } from '../services/privacyOperation';
import { historyIsLocked, historyPrivacyIsReady, subscribeHistoryPrivacy, recordHistoryActivity, onHistoryActivity } from '../services/historyPrivacy';
import { useTheme } from '../theme/ThemeContext';
import WelcomeCard from './WelcomeCard';

type Props = React.PropsWithChildren<{ onSettings: () => void }>;
export default function WelcomeGate(props: Props) {
  const session = useSyncExternalStore(onSessionChange, getSession, getSession);
  return <Opening key={session.generation} {...props} session={session} />;
}

function Opening({ session, children, onSettings }: Props & { session: Session }) {
  const [done, setDone] = useState(() => welcomeOpeningDismissed(session));
  const locked = useSyncExternalStore(subscribeHistoryPrivacy, historyIsLocked, historyIsLocked);
  const ready = useSyncExternalStore(subscribeHistoryPrivacy, historyPrivacyIsReady, historyPrivacyIsReady);
  const [quote, setQuote] = useState<WelcomeQuote | null>(null);
  const showing = ready && !locked && !done && !!quote;
  const enter = useCallback(() => { dismissWelcomeOpening(session); setDone(true); }, [session]);
  useEffect(() => {
    if (!ready || locked || done || quote) return;
    return onHistoryActivity(enter);
  }, [ready, locked, done, quote, enter]);
  useEffect(() => {
    if (!ready || locked || done) return;
    let active = true;
    getWelcomeOpening(session).quote.then(value => {
      if (active && isCurrentSession(session) && !welcomeOpeningDismissed(session)) {
        if (value) setQuote(value);
        else { dismissWelcomeOpening(session); setDone(true); }
      }
    });
    return () => { active = false; };
  }, [ready, locked, done, session]);
  // Keep Home mounted: its lock screen owns unlock and locked quick-compose.
  return <View style={{ flex: 1 }} onTouchStart={recordHistoryActivity}>
    <View style={{ flex: 1, display: showing ? 'none' : 'flex' }} onTouchStart={enter} accessibilityElementsHidden={showing} importantForAccessibility={showing ? 'no-hide-descendants' : 'auto'}>{children}</View>
    {quote && !done && <View style={{ flex: 1, display: showing ? 'flex' : 'none' }} accessibilityElementsHidden={!showing} importantForAccessibility={showing ? 'auto' : 'no-hide-descendants'}>
      <OpeningContent session={session} initialQuote={quote} onEnter={enter} onSettings={() => { enter(); onSettings(); }} />
    </View>}
  </View>;
}

function OpeningContent({ session, initialQuote, onEnter, onSettings }: { session: Session; initialQuote: WelcomeQuote; onEnter: () => void; onSettings: () => void }) {
  const [quote, setQuote] = useState<WelcomeQuote | null>(initialQuote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const sending = useRef(false);
  const { theme } = useTheme();
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, [session]);
  const next = async () => {
    const operation = createPrivacyOperation();
    if (sending.current || !operation.isCurrent()) return;
    sending.current = true; setBusy(true); setError('');
    try {
      const result = await welcomeApi.next();
      if (alive.current && operation.isCurrent()) {
        if (result.quote) setQuote(result.quote); else onEnter();
      }
    } catch {
      if (alive.current && operation.isCurrent()) setError('暂时无法换句，请重试或进入记录。');
    } finally { sending.current = false; if (alive.current) setBusy(false); }
  };
  if (!quote) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, backgroundColor: theme.colors.background }}>
    <ActivityIndicator color={theme.colors.primary} /><Text style={{ color: theme.colors.textSecondary }}>正在打开你的扉页…</Text>
    <TouchableOpacity accessibilityRole="button" onPress={onEnter} style={{ padding: 16, minHeight: 48 }}><Text style={{ color: theme.colors.primary }}>直接进入记录</Text></TouchableOpacity>
  </View>;
  return <WelcomeCard quote={quote} busy={busy} error={error} onEnter={onEnter} onNext={() => void next()} onSettings={onSettings} />;
}
