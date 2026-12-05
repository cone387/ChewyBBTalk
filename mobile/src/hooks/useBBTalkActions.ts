import { confirmPublicVisibility } from '../utils/confirmPublicVisibility';
import { getSession, isCurrentSession, onSessionChange } from '../services/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { BBTalk, Attachment } from '../types';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { updateBBTalkAsync, togglePinAsync, createBBTalkAsync, optimisticDelete, undoDelete } from '../store/slices/bbtalkSlice';
import { bbtalkApi } from '../services/api/bbtalkApi';
import { attachmentApi } from '../services/api/mediaApi';
import { logError } from '../utils/errorHandler';
import { shareBBTalk as shareService } from '../services/shareService';
import { xActionSheet, xConfirm } from '../utils/crossAlert';
import { createPrivacyOperation } from '../services/privacyOperation';

interface UseBBTalkActionsOptions {
  showError: (title: string, msg: string) => void;
  onNavigateCompose: (item?: BBTalk) => void;
}

export function useBBTalkActions({ showError, onNavigateCompose }: UseBBTalkActionsOptions) {
  const dispatch = useAppDispatch();
  const session = useRef(getSession()).current;
  const { bbtalks } = useAppSelector(s => s.bbtalk);
  const [pendingDelete, setPendingDelete] = useState<{ bbtalk: BBTalk; index: number } | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const deletions = useRef(new Map<string, { bbtalk: BBTalk; index: number; timer: ReturnType<typeof setTimeout> }>());
  const undoTarget = useRef<string | null>(null);
  useEffect(() => {
    const cancel = () => {
      for (const entry of deletions.current.values()) {
        clearTimeout(entry.timer);
        if (isCurrentSession(session)) dispatch(undoDelete({ bbtalk: entry.bbtalk, index: entry.index }));
      }
      deletions.current.clear(); undoTarget.current = null;
    };
    const stop = onSessionChange(cancel);
    return () => { stop(); cancel(); };
  }, [dispatch, session]);

  const shareBBTalk = useCallback(async (item: BBTalk) => {
    if (isSharing || !createPrivacyOperation().isCurrent()) return;
    setIsSharing(true);
    try {
      await shareService(item);
    } catch (e) {
      logError(e, 'shareBBTalk');
    } finally {
      setIsSharing(false);
    }
  }, [isSharing]);

  const handleDelete = useCallback((item: BBTalk) => {
    const privacy = createPrivacyOperation();
    if (!isCurrentSession(session) || !privacy.isCurrent()) return;
    const index = bbtalks.findIndex(b => b.id === item.id);
    if (index === -1 || deletions.current.has(item.id)) return;
    undoTarget.current = item.id;
    setPendingDelete({ bbtalk: item, index });
    dispatch(optimisticDelete(item.id));
    const timer = setTimeout(async () => {
      deletions.current.delete(item.id);
      if (undoTarget.current === item.id) { undoTarget.current = null; setPendingDelete(null); }
      if (!isCurrentSession(session)) return;
      try { await bbtalkApi.deleteBBTalk(item.id); }
      catch { if (!isCurrentSession(session)) return; dispatch(undoDelete({ bbtalk: item, index })); if (privacy.isCurrent()) showError('删除失败', '记录未删除，请稍后重试'); }
    }, 3000);
    deletions.current.set(item.id, { bbtalk: item, index, timer });
  }, [bbtalks, dispatch, showError]);

  const handleUndo = useCallback(() => {
    if (!isCurrentSession(session)) return;
    const entry = undoTarget.current ? deletions.current.get(undoTarget.current) : undefined;
    if (!entry) return;
    clearTimeout(entry.timer);
    deletions.current.delete(entry.bbtalk.id);
    undoTarget.current = null;
    dispatch(undoDelete({ bbtalk: entry.bbtalk, index: entry.index }));
    setPendingDelete(null);
  }, [dispatch]);

  const handleDismiss = useCallback(() => {
    if (undoTarget.current === pendingDelete?.bbtalk.id) setPendingDelete(null);
  }, [pendingDelete]);

  const toggleVisibility = useCallback((item: BBTalk) => {
    const operation = createPrivacyOperation();
    if (!operation.isCurrent()) return;
    const newVis = item.visibility === 'public' ? 'private' : 'public';
    const apply = () => {
      if (!isCurrentSession(session) || !operation.isCurrent()) return;
      dispatch(updateBBTalkAsync({ id: item.id, data: { visibility: newVis } as any })).unwrap().catch(() => { if (operation.isCurrent()) showError('修改失败', '可见性未更新，请重试'); });
    };
    if (newVis === 'public') confirmPublicVisibility(apply);
    else xConfirm('设为仅自己可见？', '更改后，公开页面将无法继续查看这条记录。', apply);
  }, [dispatch]);

  const showMenu = useCallback((item: BBTalk) => {
    const operation = createPrivacyOperation();
    if (!operation.isCurrent()) return;
    xActionSheet('操作', [
      { text: '编辑' },
      { text: item.isPinned ? '取消置顶' : '置顶' },
      { text: '分享' },
      { text: '复制' },
      { text: '删除', destructive: true },
      { text: item.visibility === 'public' ? '设为仅自己可见' : '设为公开可见' },
    ], idx => {
      if (!isCurrentSession(session) || !operation.isCurrent()) return;
      if (idx === 0) onNavigateCompose(item);
      if (idx === 1) dispatch(togglePinAsync(item.id));
      if (idx === 2) shareBBTalk(item);
      if (idx === 3) Clipboard.setStringAsync(item.content);
      if (idx === 4) handleDelete(item);
      if (idx === 5) toggleVisibility(item);
    });
  }, [dispatch, handleDelete, onNavigateCompose, shareBBTalk, toggleVisibility]);

  const handleVoiceFinish = useCallback(async (result: { text: string; audioUri: string | null; audioDuration: number }) => {
    if (!isCurrentSession(session)) return;
    const { text, audioUri } = result;
    if (!text && !audioUri) return;
    try {
      let audioAttachment: Attachment | undefined;
      if (audioUri) {
        if (Platform.OS === 'web') {
          const blob = await (await fetch(audioUri)).blob();
          const fileName = `voice_${Date.now()}.webm`;
          const file = new File([blob], fileName, { type: blob.type || 'audio/webm' });
          audioAttachment = await attachmentApi.uploadFile(file);
        } else {
          const ext = Platform.OS === 'ios' ? 'm4a' : '3gp';
          const mime = Platform.OS === 'ios' ? 'audio/mp4' : 'audio/3gpp';
          audioAttachment = await attachmentApi.upload(audioUri, `voice_${Date.now()}.${ext}`, mime);
        }
      }
      if (!isCurrentSession(session)) return;
      await dispatch(createBBTalkAsync({
        content: text || '🎙️ 语音记录', attachments: audioAttachment ? [audioAttachment] : [],
        visibility: 'private',
        context: { source: { client: 'BBTalk Mobile', version: '1.0', platform: 'mobile', input: 'voice' } },
      })).unwrap();
    } catch { if (isCurrentSession(session)) showError('保存失败', '录音未能保存，请稍后重试'); }
  }, [dispatch, showError]);

  return {
    pendingDelete,
    isSharing,
    handleDelete,
    handleUndo,
    handleDismiss,
    showMenu,
    toggleVisibility,
    handleVoiceFinish,
  };
}
