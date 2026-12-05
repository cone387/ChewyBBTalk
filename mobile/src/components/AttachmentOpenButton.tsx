import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, type TouchableOpacityProps } from 'react-native';
import type { Attachment } from '../types';
import { openAttachment } from '../services/openAttachment';
import { createPrivacyOperation } from '../services/privacyOperation';
import { xAlert } from '../utils/crossAlert';
import { useTheme } from '../theme/ThemeContext';

export default function AttachmentOpenButton({ attachment, children, ...props }: TouchableOpacityProps & { attachment: Attachment }) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(true);
  const { theme: { colors: c } } = useTheme();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const open = async () => {
    const operation = createPrivacyOperation();
    if (running.current || !operation.isCurrent()) return;
    running.current = true; setBusy(true);
    try { await openAttachment(attachment); }
    catch (error: any) { if (mounted.current && operation.isCurrent()) xAlert('无法打开附件', error.message || '请检查网络后重试'); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  };
  return <TouchableOpacity {...props} accessibilityRole="button" disabled={busy}
    accessibilityState={{ busy, disabled: busy }} accessibilityLabel={`打开附件 ${attachment.originalFilename || attachment.filename || '附件'}`} onPress={() => { void open(); }}>
    {busy ? <><ActivityIndicator color={c.primary} /><Text accessibilityLiveRegion="polite" style={{ color: c.textSecondary }}>正在准备附件…</Text></> : children}
  </TouchableOpacity>;
}
