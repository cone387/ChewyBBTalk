import { useEffect, useState } from 'react';
import type { AuthPolicy } from '../types';

export function normalizeAuthPolicy(raw: any): AuthPolicy {
  const emailCodeEnabled = typeof raw?.email_code_enabled === 'boolean' ? raw.email_code_enabled : false;
  const emailVerificationRequired = typeof raw?.email_verification_required === 'boolean'
    ? raw.email_verification_required
    : emailCodeEnabled;
  const passwordRecoveryEnabled = typeof raw?.password_recovery_enabled === 'boolean'
    ? raw.password_recovery_enabled
    : emailCodeEnabled;
  return {
    registration_enabled: !!raw?.registration_enabled,
    email_code_enabled: emailCodeEnabled,
    email_verification_required: emailVerificationRequired,
    password_recovery_enabled: passwordRecoveryEnabled,
  };
}

export function useCountdown(initial = 0) {
  const [seconds, setSeconds] = useState(initial);
  const counting = seconds > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => {
      setSeconds(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [counting]);

  return [seconds, setSeconds] as const;
}
