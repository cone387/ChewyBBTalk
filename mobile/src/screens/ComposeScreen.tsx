import { UI } from '../theme/materials';
import GlassSurface from '../components/GlassSurface';
import DraftStatus from '../components/DraftStatus';
import ImageViewer from '../components/ImageViewer';
import VideoPlayerButton from '../components/VideoPlayerButton';
import AttachmentOpenButton from '../components/AttachmentOpenButton';
import GlassIconButton from '../components/GlassIconButton';
import { capturePrivacyPlaybackGuard, usePauseOnPrivacySuspension } from '../hooks/usePauseOnPrivacySuspension';
import { readSubmission, confirmSubmission, type SubmissionIntent } from '../services/submissions';
import { enqueueSubmission, reviseFailedSubmission } from '../services/outbox';
import { historyIsLocked, historyPrivacyIsReady, subscribeHistoryPrivacy, recordHistoryActivity } from '../services/historyPrivacy';
import { bbtalkApi } from '../services/api/bbtalkApi';
import { getSession, isCurrentSession } from '../services/session';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  ScrollView, ActivityIndicator, Modal,
  Platform, Keyboard, Dimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import Markdown from 'react-native-markdown-display';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Location from 'expo-location';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation, useRoute, usePreventRemove } from '@react-navigation/native';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { createBBTalkAsync } from '../store/slices/bbtalkSlice';
import { loadTags } from '../store/slices/tagSlice';
import { getMarkdownStyles } from '../utils/markdownStyles';
import { useTheme } from '../theme/ThemeContext';
import type { Attachment, BBTalk } from '../types';
import { buildImageSource } from '../utils/imageSource';
import VoiceRecordingOverlay from '../components/VoiceRecordingOverlay';
import { useHoldToRecord } from '../hooks/useHoldToRecord';
import { xAlert, xConfirm, xActionSheet } from '../utils/crossAlert';
import { useDraftAutosave } from '../hooks/useDraftAutosave';
import { isScopedDraftKey, isUnchangedEditDraft, readDraft, writeDraft } from '../services/drafts';
import { retainMedia, pruneRetainedMedia, resolvePendingMediaUri, type PendingMedia } from '../services/pendingMedia';
import { COMPOSE_TOOLBAR_LABELS } from '../utils/composeToolbarLabels';

import { useAudioPlayer, setAudioModeAsync } from 'expo-audio';

const SCREEN_H = Dimensions.get('window').height;

/** 60×60 音频卡片，点击播放/暂停 */
function CompactAudioCard({ attachment, colors: c }: { attachment: Attachment; colors: any }) {
  return <CompactAudioEntry key={`${attachment.uid}:${attachment.url}`} attachment={attachment} colors={c} />;
}

function CompactAudioEntry({ attachment, colors }: { attachment: Attachment; colors: any }) {
  const [requested, setRequested] = useState(false);
  if (!requested) return <CompactAudioButton colors={colors} playing={false} onPress={() => setRequested(true)} />;
  return Platform.OS === 'web'
    ? <ActiveCompactAudioCard attachment={attachment} colors={colors} nativePlayer={null} />
    : <NativeCompactAudioCard attachment={attachment} colors={colors} />;
}

function NativeCompactAudioCard({ attachment, colors }: { attachment: Attachment; colors: any }) {
  const player = useAudioPlayer(buildImageSource(attachment.url));
  return <ActiveCompactAudioCard attachment={attachment} colors={colors} nativePlayer={player} />;
}

function ActiveCompactAudioCard({ attachment, colors: c, nativePlayer }: {
  attachment: Attachment; colors: any; nativePlayer: ReturnType<typeof useAudioPlayer> | null;
}) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<any>(null); // Web fallback
  const objectUrl = useRef<string | null>(null);
  const loadingAudio = useRef(false);
  const alive = useRef(true);
  const session = useRef(getSession()).current;
  const privacyPlayback = React.useMemo(() => ({ pause() {
    audioRef.current?.pause?.();
    try { nativePlayer?.pause(); } catch { /* The native player may already be released. */ }
    setPlaying(false);
  } }), [nativePlayer]);
  usePauseOnPrivacySuspension(privacyPlayback);

  useEffect(() => {
    alive.current = true;
    void toggle();
    return () => {
      alive.current = false;
      audioRef.current?.pause?.();
      if (objectUrl.current) { URL.revokeObjectURL(objectUrl.current); objectUrl.current = null; }
      try { nativePlayer?.pause(); } catch { /* The native hook releases on unmount. */ }
    };
  }, [nativePlayer]);

  const toggle = async () => {
    const canPlay = capturePrivacyPlaybackGuard();
    if (!alive.current || !isCurrentSession(session) || !canPlay()) return;
    if (Platform.OS === 'web') {
      if (loadingAudio.current) return;
      loadingAudio.current = true;
      try {
        if (!audioRef.current) {
          const source = buildImageSource(attachment.url);
          let url = attachment.url;
          // HTMLAudioElement cannot attach Authorization headers itself.
          if (typeof source !== 'string' && source.headers) {
            const response = await fetch(source.uri, { headers: source.headers });
            if (!response.ok) throw new Error('音频加载失败');
            const blob = await response.blob();
            if (!alive.current || !isCurrentSession(session) || !canPlay()) return;
            url = URL.createObjectURL(blob); objectUrl.current = url;
          }
          const audio = new window.Audio(url);
          audio.onended = () => setPlaying(false);
          audio.onerror = () => setPlaying(false);
          audioRef.current = audio;
        }
        if (playing) { audioRef.current.pause(); setPlaying(false); }
        else {
          if (!canPlay()) return;
          await audioRef.current.play();
          if (alive.current && canPlay()) setPlaying(true);
          else audioRef.current?.pause?.();
        }
      } catch {
        if (alive.current) { setPlaying(false); xAlert('无法播放音频', '请检查网络后重试'); }
      } finally { loadingAudio.current = false; }
    } else if (nativePlayer) {
      try {
        await setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
        if (!alive.current || !isCurrentSession(session) || !canPlay()) return;
        if (playing) { nativePlayer.pause(); setPlaying(false); }
        else { nativePlayer.play(); setPlaying(true); }
      } catch (e) {
        console.warn('Audio playback error:', e);
        setPlaying(false);
      }
    }
  };

  return <CompactAudioButton colors={c} playing={playing} onPress={toggle} />;
}

function CompactAudioButton({ colors: c, playing, onPress }: { colors: any; playing: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      style={[compactStyles.card, { backgroundColor: c.borderLight, borderColor: c.border }]}
      activeOpacity={0.7} onPress={onPress} accessibilityRole="button" accessibilityLabel={playing ? '暂停录音' : '播放录音'}
    >
      <Ionicons name={playing ? 'pause' : 'play'} size={22} color={c.primary} />
      <Text style={[compactStyles.label, { color: c.textTertiary }]} numberOfLines={1}>录音</Text>
    </TouchableOpacity>
  );
}

/** 60×60 视频卡片，点击打开播放 */
function CompactVideoCard({ attachment, colors: c }: { attachment: Attachment; colors: any }) {
  const [playing, setPlaying] = useState(false);
  const locked = React.useSyncExternalStore(subscribeHistoryPrivacy, historyIsLocked, historyIsLocked);
  useEffect(() => { if (locked) setPlaying(false); }, [locked]);
  return (
    <>
      <Modal visible={playing && !locked} animationType="none" onRequestClose={() => setPlaying(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: c.background }}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="返回编辑器" style={{ minHeight: 48, padding: 16 }} onPress={() => setPlaying(false)}><Text style={{ color: c.primary }}>返回编辑器</Text></TouchableOpacity>
          {playing && <VideoPlayerButton attachment={attachment} autoPlay />}
        </SafeAreaView>
      </Modal>
    <TouchableOpacity
      style={[compactStyles.card, { backgroundColor: c.borderLight, borderColor: c.border }]}
      activeOpacity={0.7}
      accessibilityRole="button" accessibilityLabel={`播放视频 ${attachment.originalFilename || attachment.filename || ''}`}
      onPress={() => setPlaying(true)}
    >
      <Ionicons name="videocam" size={22} color={c.primary} />
      <Text style={[compactStyles.label, { color: c.textTertiary }]} numberOfLines={1}>视频</Text>
    </TouchableOpacity>
    </>
  );
}

const compactStyles = StyleSheet.create({
  card: {
    width: 60, height: 60, borderRadius: UI.radius.card, borderWidth: 1,
    justifyContent: 'center', alignItems: 'center', gap: 2,
  },
  label: { fontSize: 12 },
});

export default function ComposeScreen({ lockedCapture = false, onRequestUnlock }: { lockedCapture?: boolean; onRequestUnlock?: () => void } = {}) {
  const historyLocked = React.useSyncExternalStore(subscribeHistoryPrivacy, historyIsLocked, historyIsLocked);
  const historyReady = React.useSyncExternalStore(subscribeHistoryPrivacy, historyPrivacyIsReady, historyPrivacyIsReady);
  useEffect(() => { if ((!historyReady || historyLocked) && !lockedCapture) { Keyboard.dismiss(); setVoiceRecording(false); } }, [historyReady, historyLocked, lockedCapture]);
  const session = useRef(getSession()).current;
  const regularDraftKey = `compose_draft:${session.scope ?? 'signed-out'}`;
  const captureId = useRef(`${Date.now()}_${Math.random().toString(36).slice(2)}`).current;
  const [queueSequence, setQueueSequence] = useState(0);
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const dispatch = useAppDispatch();
  const { tags: existingTags } = useAppSelector(s => s.tag);
  const inputRef = useRef<TextInput>(null);
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const c = theme.colors;
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  useEffect(() => { if (historyLocked) setPreviewImage(null); }, [historyLocked]);

  const editItem: BBTalk | undefined = lockedCapture ? undefined : route.params?.editItem;
  const isEditing = !!editItem;
  useEffect(() => { void pruneRetainedMedia(session); }, [session]);
  const [draftKey, setDraftKey] = useState(lockedCapture ? `${regularDraftKey}:locked:${captureId}` :
    typeof route.params?.draftKey === 'string' && isScopedDraftKey(route.params.draftKey, session) ? route.params.draftKey :
    editItem ? `${regularDraftKey}:edit:${editItem.id}` : regularDraftKey);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [pendingMedia, setPendingMedia] = useState<PendingMedia[]>([]);
  const [brokenPendingIds, setBrokenPendingIds] = useState<Record<string, boolean>>({});
  const [uploadError, setUploadError] = useState('');
  const uploadBusy = useRef(false);
  const leavingRef = useRef(false);

  const [content, setContent] = useState(editItem?.content || '');
  const [tagNames, setTagNames] = useState<string[]>(editItem?.tags.map(tag => tag.name) || []);
  const [cursorPos, setCursorPos] = useState(0);
  const selectionRef = useRef({ start: 0, end: 0 });
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  useEffect(() => {
    const selection = pendingSelection.current;
    if (!selection) return;
    pendingSelection.current = null;
    if (Platform.OS === 'web') {
      (inputRef.current as unknown as HTMLTextAreaElement)?.setSelectionRange?.(selection.start, selection.end);
    } else inputRef.current?.setSelection(selection.start, selection.end);
    selectionRef.current = selection;
    setCursorPos(selection.start);
  }, [content]);
  const [visibility, setVisibility] = useState<BBTalk['visibility']>(editItem?.visibility || 'private');
  const [attachments, setAttachments] = useState<Attachment[]>(editItem?.attachments || []);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [location, setLocation] = useState<{ latitude: number; longitude: number } | null>((editItem?.context?.location as { latitude: number; longitude: number }) || null);
  const [keyboardH, setKeyboardH] = useState(0);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const holdRecording = useHoldToRecord(() => { Keyboard.dismiss(); setVoiceRecording(true); }, voiceRecording || uploading || submitting, () => { Keyboard.dismiss(); setVoiceRecording(true); });
  const [editMode, setEditMode] = useState<'edit' | 'preview'>('edit');
  const publishedRef = useRef(false);
  const submittingRef = useRef(false);
  const [submission, setSubmission] = useState<SubmissionIntent>();
  const [showSubmissionContent, setShowSubmissionContent] = useState(false);
  const [submissionReady, setSubmissionReady] = useState(isEditing || lockedCapture);
  const [draftReady, setDraftReady] = useState(lockedCapture);
  const [submissionMessage, setSubmissionMessage] = useState('');
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(editItem?.updatedAt);
  useEffect(() => {
    if (isEditing || lockedCapture) return;
    let cancelled = false;
    readSubmission(session).then(saved => {
      if (!cancelled && isCurrentSession(session)) { setSubmission(saved); setSubmissionReady(true); }
    }).catch(() => {
      if (!cancelled) setSubmissionMessage('无法读取原提交，请保留输入并重新打开编辑器。');
    });
    return () => { cancelled = true; };
  }, [isEditing, session]);

  const recoverSubmission = async (retry: boolean) => {
    if (!submission || !draftReady || submittingRef.current || !isCurrentSession(session)) return;
    submittingRef.current = true; setSubmitting(true);
    try {
      // Persist the current editor separately before resolving the original submission.
      await writeDraft(draftKey, { version: 1, content, tagNames, visibility, attachments, location, pendingMedia, baseUpdatedAt }, session);
      if (!isCurrentSession(session)) return;
      if (retry) await dispatch(createBBTalkAsync({ ...submission.payload, submissionKey: submission.key })).unwrap();
      else await bbtalkApi.submissionStatus(submission.key);
      await confirmSubmission(submission.key, session);
      setSubmission({ ...submission, state: 'confirmed' });
      setSubmissionMessage('已确认原提交发布成功，当前输入仍保留。修改后可发布新记录。');
      dispatch(loadTags());
    } catch (error: any) {
      if (!isCurrentSession(session)) return;
      if (error.status === 410) {
        try {
          await confirmSubmission(submission.key, session);
          setSubmission({ ...submission, state: 'confirmed' });
        } catch { /* Retain the original identity on storage failure. */ }
        setSubmissionMessage('原提交的记录已删除，不会重新创建。');
      } else setSubmissionMessage(error.status === 404
        ? '暂未查到结果，可重试原提交；当前输入仍保留。'
        : '保存当前草稿或核对失败，原提交仍保留。请保留编辑器中的输入后重试。');
    } finally { submittingRef.current = false; setSubmitting(false); }
  };

  // 判断是否有未保存修改
  const hasUnsavedChanges = useCallback(() => {
    if (isEditing && editItem) {
      return !isUnchangedEditDraft({ version: 1, content, tagNames, visibility, attachments, pendingMedia, location, editItem });
    }
    return content.trim().length > 0 || tagNames.length > 0 || attachments.length > 0 || pendingMedia.length > 0;
  }, [content, tagNames, visibility, attachments, editItem, isEditing, pendingMedia, location]);

  // Opening an existing record is not an edit. Reverting all changes also clears
  // its local draft, using the same dirty check as the leave-editor prompt.
  const draftValue = React.useMemo(() => hasUnsavedChanges() ? { version: 1, draftId: `${captureId}_${queueSequence}`, content, tagNames, visibility, attachments, location, pendingMedia, baseUpdatedAt, editItem, outboxId: route.params?.outboxId } : null, [hasUnsavedChanges, content, tagNames, visibility, attachments, location, pendingMedia, baseUpdatedAt, editItem, route.params?.outboxId, captureId, queueSequence]);
  const latestDraft = useRef(draftValue); latestDraft.current = draftValue;
  const autosave = useDraftAutosave(draftKey, draftValue, draftReady, session);

  useEffect(() => {
    if (!lockedCapture && existingTags.length === 0) dispatch(loadTags());
    const s1 = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKeyboardH(e.endCoordinates.height));
    const s2 = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardH(0));

    // 新建模式：加载草稿，兼容旧版纯正文。
    let cancelled = false;
    if (!lockedCapture) {
      (async () => {
        const regular = await readDraft(draftKey);
        if (regular || isEditing) return regular;
        // Recover locked captures only inside the regular, unlocked editor.
        const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(`${regularDraftKey}:locked:`) && !key.startsWith(`${regularDraftKey}:locked:outbox_`)).sort();
        if (!keys.length || cancelled || !isCurrentSession(session)) return null;
        setDraftKey(keys[0]);
        return readDraft(keys[0]);
      })().then(draft => {
        if (cancelled || !isCurrentSession(session)) return;
        if (draft) {
          setRestoredDraft(true);
          let saved: any;
          try { saved = JSON.parse(draft); } catch { /* Legacy plain text. */ }
          if (saved?.version === 1 && typeof saved.content === 'string' && Array.isArray(saved.attachments)) {
            setContent(saved.content);
            // Older drafts embedded selected tags in the body. Their common
            // edit prefix can be migrated without changing the remaining text.
            const legacyPrefix = editItem?.tags.map(tag => `#${tag.name} `).join('');
            if (Array.isArray(saved.tagNames)) setTagNames(saved.tagNames.filter((name: unknown): name is string => typeof name === 'string'));
            else if (legacyPrefix && saved.content.startsWith(legacyPrefix)) {
              setContent(saved.content.slice(legacyPrefix.length));
              setTagNames(editItem!.tags.map(tag => tag.name));
            } else setTagNames([]);
            setVisibility(saved.visibility === 'public' ? 'public' : 'private');
            setAttachments(saved.attachments);
            setLocation(saved.location || null);
            setPendingMedia(Array.isArray(saved.pendingMedia) ? saved.pendingMedia.filter((item: any) => typeof item?.id === 'string' && typeof item?.uri === 'string' && typeof item?.name === 'string' && typeof item?.mime === 'string') : []);
            if (saved.baseUpdatedAt) setBaseUpdatedAt(saved.baseUpdatedAt);
          } else setContent(draft);
        }
        setDraftReady(true);
      }).catch(() => {
        if (!cancelled) setSubmissionMessage('无法读取草稿，请重新打开编辑器后重试。');
      });
    }

    return () => { cancelled = true; s1.remove(); s2.remove(); };
  }, []);

  usePreventRemove(!lockedCapture && (submitting || uploading || hasUnsavedChanges()), ({ data }) => {
    if (publishedRef.current || leavingRef.current || !isCurrentSession(session)) { navigation.dispatch(data.action); return; }
    if (submittingRef.current || uploadBusy.current) return;
    xActionSheet('离开编辑器', [{ text: '保存草稿并退出' }, { text: '丢弃修改', destructive: true }], async index => {
      if (index === 2 || !isCurrentSession(session)) return;
      try {
        if (index === 0) await autosave.save();
        else await autosave.clear();
        leavingRef.current = true;
        navigation.dispatch(data.action);
      } catch { xAlert('草稿保存失败', '当前内容仍保留，请重试后再退出。'); }
    }, '继续编辑');
  });

  const requestUnlock = async () => {
    if (submittingRef.current || uploading || !isCurrentSession(session)) return;
    try {
      if (hasUnsavedChanges()) {
        await writeDraft(draftKey, { version: 1, content, tagNames, visibility, attachments, location, pendingMedia, baseUpdatedAt }, session);
      } else await writeDraft(draftKey, null, session);
      if (isCurrentSession(session)) onRequestUnlock?.();
    } catch {
      setSubmissionMessage('草稿保存失败，请重试；当前输入仍保留。');
    }
  };

  const parseTags = (t: string): string[] => [...new Set(Array.from(t.matchAll(/(?:^|\s)#([^\s#]+)(?=\s|$)/g)).map(m => m[1]))];
  const cleanContent = (t: string): string => t.replace(/(?:^|\s)#([^\s#]+)(?=\s|$)/g, ' ').trim();
  const currentTags = [...new Set([...tagNames, ...parseTags(content)])];
  const tagChoices = [...new Set([...(lockedCapture ? [] : [...existingTags.map(tag => tag.name), ...(editItem?.tags.map(tag => tag.name) || [])]), ...currentTags])];

  const addMedia = async (assets: { uri: string; name: string; mime: string; width?: number; height?: number }[]) => {
    if (uploadBusy.current) return;
    uploadBusy.current = true; setUploading(true);
    const retained: PendingMedia[] = [];
    try {
      for (const asset of assets) {
        const hasDims = typeof asset.width === 'number' || typeof asset.height === 'number';
        const item = hasDims
          ? await retainMedia(asset.uri, asset.name, asset.mime, session, { width: asset.width, height: asset.height })
          : await retainMedia(asset.uri, asset.name, asset.mime, session);
        retained.push(item);
        const next = { ...latestDraft.current, version: 1, draftId: `${captureId}_${queueSequence}`, content: latestDraft.current?.content ?? content, tagNames: latestDraft.current?.tagNames ?? tagNames, visibility, attachments: latestDraft.current?.attachments || attachments, location, pendingMedia: [...pendingMedia, ...retained], baseUpdatedAt, editItem, outboxId: route.params?.outboxId };
        latestDraft.current = next;
        setPendingMedia(next.pendingMedia);
        await writeDraft(draftKey, next, session);
      }
    } catch (error: any) { setUploadError(error.message || '无法保存附件，请重试'); return; }
    finally { uploadBusy.current = false; setUploading(false); }

  };
  const replacePendingMedia = async (target: PendingMedia) => {
    if (uploadBusy.current) return;
    try {
      let picked: { uri: string; name: string; mime: string; width?: number; height?: number } | null = null;
      if (target.mime?.startsWith('image/') || target.mime?.startsWith('video/')) {
        const isVideo = target.mime.startsWith('video/');
        const r = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: isVideo ? ['videos'] : ['images'],
          allowsMultipleSelection: false,
          quality: 0.8,
        });
        if (!r.canceled && r.assets.length) {
          const a = r.assets[0];
          picked = {
            uri: a.uri,
            name: a.fileName || `media_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`,
            mime: a.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'),
            ...(typeof a.width === 'number' ? { width: a.width } : {}),
            ...(typeof a.height === 'number' ? { height: a.height } : {}),
          };
        }
      } else {
        const r = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
        if (!r.canceled && r.assets.length) {
          const a = r.assets[0];
          picked = { uri: a.uri, name: a.name, mime: a.mimeType || 'application/octet-stream' };
        }
      }
      if (!picked) return;
      uploadBusy.current = true; setUploading(true); setUploadError('');
      try {
        const hasDims = typeof picked.width === 'number' || typeof picked.height === 'number';
        const replacement = hasDims
          ? await retainMedia(picked.uri, picked.name, picked.mime, session, { width: picked.width, height: picked.height })
          : await retainMedia(picked.uri, picked.name, picked.mime, session);
        const updatedPending = pendingMedia.map(item => (item.id === target.id ? replacement : item));
        const next = {
          ...latestDraft.current,
          version: 1,
          draftId: `${captureId}_${queueSequence}`,
          content: latestDraft.current?.content ?? content,
          tagNames: latestDraft.current?.tagNames ?? tagNames,
          visibility,
          attachments: latestDraft.current?.attachments || attachments,
          location,
          pendingMedia: updatedPending,
          baseUpdatedAt,
          editItem,
          outboxId: route.params?.outboxId,
        };
        latestDraft.current = next;
        setPendingMedia(updatedPending);
        await writeDraft(draftKey, next, session);
      } catch (error: any) {
        setUploadError(error.message || '无法保存附件，请重试');
      } finally {
        uploadBusy.current = false; setUploading(false);
      }
    } catch {
      xAlert('无法打开选择器', '请检查相关权限后重试');
    }
  };
  const pickMedia = async (type: 'images' | 'videos') => {
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: type === 'images' ? ['images'] : ['videos'], allowsMultipleSelection: true, quality: 0.8 });
      if (!r.canceled && r.assets.length) await addMedia(r.assets.map(a => ({
        uri: a.uri,
        name: a.fileName || `media_${Date.now()}.${type === 'images' ? 'jpg' : 'mp4'}`,
        mime: a.mimeType || (type === 'images' ? 'image/jpeg' : 'video/mp4'),
        ...(typeof a.width === 'number' ? { width: a.width } : {}),
        ...(typeof a.height === 'number' ? { height: a.height } : {}),
      })));
    } catch { xAlert('无法打开相册', '请检查照片权限后重试'); }
  };
  const takePhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) { xAlert('需要相机权限', '可在系统设置中允许相机访问，也可以从相册添加照片。'); return; }
      const r = await ImagePicker.launchCameraAsync({ quality: 0.8 });
      if (!r.canceled) await addMedia(r.assets.map(a => ({
        uri: a.uri,
        name: a.fileName || `photo_${Date.now()}.jpg`,
        mime: a.mimeType || 'image/jpeg',
        ...(typeof a.width === 'number' ? { width: a.width } : {}),
        ...(typeof a.height === 'number' ? { height: a.height } : {}),
      })));
    } catch { xAlert('无法拍照', '请稍后重试'); }
  };
  const pickFile = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (!r.canceled) await addMedia(r.assets.map(a => ({ uri: a.uri, name: a.name, mime: a.mimeType || 'application/octet-stream' })));
    } catch { xAlert('无法打开文件', '请重新选择文件'); }
  };
  const getLocation = async () => {
    if (location) { setLocation(null); return; }
    try { const { status } = await Location.requestForegroundPermissionsAsync(); if (status !== 'granted') { xAlert('提示', '需要定位权限'); return; }
      const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }); setLocation({ latitude: l.coords.latitude, longitude: l.coords.longitude });
    } catch { xAlert('定位失败', '请稍后重试'); }
  };

  const insertText = (s: string) => {
    const pos = cursorPos;
    const before = content.slice(0, pos);
    const after = content.slice(pos);
    setContent(before + s + after);
    setCursorPos(pos + s.length);
    setTimeout(() => inputRef.current?.focus(), 30);
  };
  const toggleTag = (name: string) => {
    const selected = currentTags.includes(name);
    setTagNames(previous => selected ? previous.filter(tag => tag !== name) : [...previous, name]);
    if (!selected || !parseTags(content).includes(name)) return;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(^|\\s)#${escaped}(?=\\s|$)`, 'g');
    const ranges = [...content.matchAll(pattern)].map(match => {
      const start = match.index! + match[1].length;
      return { start, end: start + name.length + 1 };
    });
    const mapOffset = (offset: number) => offset - ranges.reduce((removed, range) => removed + Math.max(0, Math.min(offset, range.end) - range.start), 0);
    pendingSelection.current = { start: mapOffset(selectionRef.current.start), end: mapOffset(selectionRef.current.end) };
    setContent(content.replace(pattern, '$1'));
  };
  const mdInsert = (k: string) => { const m: Record<string, string> = { bold: '**粗体**', italic: '*斜体*', heading: '\n## ', list: '\n- ', code: '`代码`', codeblock: '\n```\n\n```\n', link: '[文字](url)', quote: '\n> ' }; insertText(m[k] || ''); };

  const handleVoiceFinish = async (result: { text: string; audioUri: string | null; audioDuration: number }) => {
    setVoiceRecording(false);
    const { text, audioUri } = result;

    // Append transcribed text to content
    if (text) {
      const sep = content.trim() ? '\n' : '';
      setContent(prev => prev + sep + text);
    }

    if (audioUri) {
      const ext = Platform.OS === 'ios' ? 'm4a' : Platform.OS === 'web' ? 'webm' : '3gp';
      await addMedia([{ uri: audioUri, name: `voice_${Date.now()}.${ext}`, mime: Platform.OS === 'ios' ? 'audio/mp4' : Platform.OS === 'web' ? 'audio/webm' : 'audio/3gpp' }]);
    }
  };

  const incomingVoice = useRef(false);
  useEffect(() => {
    if (!draftReady || lockedCapture || incomingVoice.current || !route.params?.voiceResult) return;
    incomingVoice.current = true;
    void handleVoiceFinish(route.params.voiceResult).then(() => navigation.setParams?.({ voiceResult: undefined }));
  }, [draftReady]);

  const handleSubmit = async () => {
    if ((!lockedCapture && historyIsLocked()) || submittingRef.current || uploadBusy.current || !submissionReady || !draftReady || !isCurrentSession(session) || (isEditing && !hasUnsavedChanges())) return;
    const cleaned = cleanContent(content) || (attachments.length || pendingMedia.length ? '附件记录' : ''); if (!cleaned) { xAlert('提示', '请输入内容'); return; }
    submittingRef.current = true; Keyboard.dismiss(); setSubmitting(true);
    let queued = false;
    const ctx: Record<string, any> = { ...editItem?.context, source: { client: 'BBTalk Mobile', version: '1.0', platform: 'mobile' } }; if (location) ctx.location = location; else delete ctx.location;
    const payload = { content: cleaned, tags: currentTags, visibility, attachments, context: ctx };
    try {
      await autosave.save();
      if (submission?.state === 'pending') { setSubmissionMessage('请先核对或重试原提交，当前输入仍保留。'); return; }
      const input = { id: `mobile_queue_${captureId}_${queueSequence}`, payload, pendingMedia, sourceDraftKey: draftKey, draft: latestDraft.current,
        recordId: editItem?.id, expectedUpdatedAt: baseUpdatedAt };
      if (route.params?.outboxId) await reviseFailedSubmission(route.params.outboxId, input, session);
      else await enqueueSubmission(input, session);
      queued = true;
      // The durable queue owns this snapshot now, including cleanup after a crash.
      // Never let a transient removal failure resurrect it through autosave on unmount.
      await autosave.clear(true).catch(() => {});
      if (!isCurrentSession(session)) return;
      setQueueSequence(value => value + 1);
      if (lockedCapture) {
        setContent(''); setTagNames([]); setAttachments([]); setPendingMedia([]); autosave.resume(); setLocation(null); setVisibility('private');
        setSubmission(undefined); setSubmissionMessage('已保存到本机，联网后自动同步');
        setCursorPos(0); setEditMode('edit'); inputRef.current?.focus();
      } else { publishedRef.current = true; navigation.goBack(); }
    } catch (error: any) {
      if (!isCurrentSession(session)) return;
      setSubmissionMessage(queued ? '已加入同步记录，但草稿清理失败。请在同步记录中核对，避免重复保存。' : `本机保存失败，内容仍保留。${error?.message || (typeof error === 'string' ? error : '请重试')}`);
    } finally { submittingRef.current = false; setSubmitting(false); }
  };

  const canSubmit = (cleanContent(content).length > 0 || attachments.length > 0 || pendingMedia.length > 0) && (!isEditing || hasUnsavedChanges()) && submissionReady && draftReady && !submitting && !uploading;

  const bottomPad = keyboardH > 0 ? 0 : (insets.bottom || 12);
  const previewButton = <TouchableOpacity style={styles.modeToggleBtn}
    onPress={() => { if (editMode === 'edit') Keyboard.dismiss(); setEditMode(m => m === 'edit' ? 'preview' : 'edit'); }}
    accessibilityRole="button" accessibilityLabel={editMode === 'edit' ? '切换到预览模式' : '切换到编辑模式'}>
    <Ionicons name={editMode === 'edit' ? 'eye-outline' : 'create-outline'} size={21} color={c.textSecondary} />
  </TouchableOpacity>;

  if (!lockedCapture && (!historyReady || historyLocked)) return <View style={[styles.container, { padding: 24, paddingTop: insets.top + 24, backgroundColor: c.background }]}>
    <Text style={{ color: c.text }}>编辑内容已锁定</Text>
    <TouchableOpacity accessibilityRole="button" onPress={() => navigation.popToTop()} style={{ minHeight: 48, justifyContent: 'center' }}><Text style={{ color: c.primary }}>返回首页解锁</Text></TouchableOpacity>
  </View>;

  return (
    <View onTouchStart={recordHistoryActivity} pointerEvents={submitting ? 'none' : 'auto'} style={[styles.container, { paddingTop: insets.top, backgroundColor: c.surface }]}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={lockedCapture ? '解锁查看历史' : '取消'}
          disabled={lockedCapture && uploading} style={styles.headerAction}
          onPress={lockedCapture ? requestUnlock : () => navigation.goBack()}>
          <Text style={[styles.cancelText, { color: c.primary }]}>{lockedCapture ? '解锁' : '取消'}</Text>
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={[styles.headerTitle, { color: c.text }]}>{lockedCapture ? '快速记录' : isEditing ? '编辑记录' : '写一条'}</Text>
        </View>
        <TouchableOpacity accessibilityRole="button" hitSlop={{ top: 2, bottom: 2 }} style={[styles.publishBtn, { backgroundColor: (canSubmit || submitting) ? c.primary : c.surfaceSecondary }]} onPress={handleSubmit} disabled={!canSubmit}>
          {submitting ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[styles.publishText, { color: canSubmit ? '#fff' : c.textTertiary }]}>{lockedCapture ? '保存' : isEditing ? '更新' : visibility === 'private' ? '保存' : '发布'}</Text>}
        </TouchableOpacity>
      </View>

      {(submission || submissionMessage) && <View style={{ padding: 12, backgroundColor: c.surface, borderBottomWidth: 1, borderBottomColor: c.border }}>
        <Text accessibilityLiveRegion="polite" style={{ color: c.text, fontSize: 14 }}>{submissionMessage || (submission?.state === 'pending' ? '有一份发布结果待核对' : '原提交已确认，当前输入仍保留')}</Text>
        {submission && <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showSubmissionContent }} style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => setShowSubmissionContent(value => !value)}>
          <Text style={{ color: c.primary }}>{showSubmissionContent ? '收起原提交内容' : '查看原提交内容'}</Text>
        </TouchableOpacity>}
        {submission && showSubmissionContent && <Text style={{ color: c.text, lineHeight: 24 }}>{submission.payload.content}</Text>}
        {submission?.state === 'pending' && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <TouchableOpacity accessibilityRole="button" disabled={submitting} style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => { void recoverSubmission(false); }}>
            <Text style={{ color: c.primary }}>核对发布结果</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" disabled={submitting} style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => { void recoverSubmission(true); }}>
            <Text style={{ color: c.primary }}>重试原提交</Text>
          </TouchableOpacity>
        </View>}
      </View>}
      <DraftStatus
        visibility={visibility}
        onVisibility={() => setVisibility(value => value === 'public' ? 'private' : 'public')}
        status={autosave.status}
        onSave={() => { void autosave.save().catch(() => {}); }}
        pending={pendingMedia}
        uploading={uploading}
        error={uploadError}
      />
      {restoredDraft && <Text accessibilityLiveRegion="polite" style={{ color: c.textSecondary, fontSize: 13, paddingHorizontal: 16, paddingVertical: 6 }}>已恢复上次未完成内容</Text>}
      {/* 编辑区 / 预览区 */}
      {editMode === 'edit' ? (
        <View style={[styles.editorArea, { backgroundColor: c.surface }]}>
          <TextInput ref={inputRef} style={[styles.textInput, { color: c.text }]}
            accessibilityLabel="记录内容"
            placeholder="此刻，有什么想记下来的？" placeholderTextColor={c.textTertiary}
            editable={!submitting && draftReady} value={content} onChangeText={value => { recordHistoryActivity(); setContent(value); }} multiline textAlignVertical="top" autoFocus={!isEditing}
            onSelectionChange={(e) => { selectionRef.current = { start: e.nativeEvent.selection.start, end: e.nativeEvent.selection.end ?? e.nativeEvent.selection.start }; setCursorPos(e.nativeEvent.selection.start); }}
            scrollEnabled={true} />
        </View>
      ) : (
        <ScrollView style={[styles.previewArea, { backgroundColor: c.surface }]} contentContainerStyle={styles.previewContent}>
          {content.trim().length > 0 ? (
            <Markdown style={getMarkdownStyles(theme.colors)}>
              {content}
            </Markdown>
          ) : (
            <Text style={[styles.previewPlaceholder, { color: theme.colors.textTertiary }]}>
              暂无内容可预览
            </Text>
          )}
        </ScrollView>
      )}

      {/* 附件 + 标签 + 字数 + 工具栏 - 仅编辑模式显示 */}
      {editMode === 'edit' && (
        <>
        <View style={[styles.bottomInfo, { backgroundColor: c.surface }]}>
        {/* 统一附件区：已上传附件 + 待上传/上传中/失败/丢失附件同区展示 */}
        {(attachments.length > 0 || pendingMedia.length > 0) && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
            testID="compose-attachment-tray"
            contentContainerStyle={{ paddingHorizontal: 12, gap: 10, paddingVertical: 8 }}>
            {attachments.map(att => (
              <View key={att.uid} style={styles.attachmentItem}>
                {att.type === 'image' ? (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="查看照片" onPress={() => { Keyboard.dismiss(); setPreviewImage(att.url); }}>
                    <Image source={buildImageSource(att.url)} style={[styles.attachmentImage, { backgroundColor: c.borderLight }]} contentFit="cover" />
                  </TouchableOpacity>
                ) : att.type === 'audio' ? (
                  <CompactAudioCard attachment={att} colors={c} />
                ) : att.type === 'video' ? (
                  <CompactVideoCard attachment={att} colors={c} />
                ) : (
                  <AttachmentOpenButton attachment={att} style={[styles.filePlaceholder, { backgroundColor: c.borderLight, borderColor: c.border }]}>
                    <Ionicons name="document" size={20} color={c.textTertiary} />
                    <Text style={[styles.fileName, { color: c.textTertiary }]} numberOfLines={1}>{att.originalFilename || '附件'}</Text>
                  </AttachmentOpenButton>
                )}
                <TouchableOpacity style={styles.removeBtn} onPress={() => setAttachments(p => p.filter(a => a.uid !== att.uid))} hitSlop={{ top: 11, bottom: 11, left: 11, right: 11 }} accessibilityRole="button" accessibilityLabel="删除附件"><Ionicons name="close" size={12} color="#fff" /></TouchableOpacity>
              </View>
            ))}
            {pendingMedia.map(item => {
              const isImage = item.mime?.startsWith('image/');
              const isVideo = item.mime?.startsWith('video/');
              const isAudio = item.mime?.startsWith('audio/') || item.name.startsWith('voice_');
              const resolvedUri = typeof resolvePendingMediaUri === 'function' ? resolvePendingMediaUri(item.uri) : item.uri;
              const isBroken = Boolean(brokenPendingIds[item.id]);
              const isFailed = Boolean(item.error) || isBroken;
              const displayName = item.name.startsWith('voice_') ? '语音记录' : item.name;
              const badgeText = uploading ? '处理中' : isBroken ? '丢失·替换' : item.error ? '失败·替换' : '待上传';
              const onCardPress = () => {
                if (isFailed) {
                  void replacePendingMedia(item);
                } else if (isImage) {
                  Keyboard.dismiss();
                  setPreviewImage(resolvedUri);
                } else {
                  void replacePendingMedia(item);
                }
              };
              return (
                <View key={item.id} style={styles.attachmentItem}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={isFailed ? `替换待上传附件 ${item.name}` : isImage ? `预览待上传图片 ${item.name}` : `待上传附件 ${item.name}`}
                    disabled={uploading}
                    onPress={onCardPress}
                    style={[
                      styles.pendingCard,
                      {
                        backgroundColor: c.borderLight,
                        borderColor: isFailed ? c.danger : c.border,
                      },
                    ]}
                  >
                    {isImage && !isBroken ? (
                      <Image
                        source={{ uri: resolvedUri }}
                        style={styles.pendingThumb}
                        contentFit="cover"
                        onError={() => setBrokenPendingIds(prev => (prev[item.id] ? prev : { ...prev, [item.id]: true }))}
                      />
                    ) : (
                      <View style={styles.pendingIconBody}>
                        <Ionicons
                          name={isBroken ? 'alert-circle-outline' : isVideo ? 'videocam' : isAudio ? 'mic' : 'document'}
                          size={20}
                          color={isFailed ? c.danger : c.primary}
                        />
                        <Text style={[styles.fileName, { color: c.textSecondary }]} numberOfLines={1}>
                          {displayName}
                        </Text>
                      </View>
                    )}
                    <View style={[styles.pendingBadge, { backgroundColor: isFailed ? 'rgba(220,38,38,0.88)' : 'rgba(15,23,42,0.72)' }]}>
                      <Text style={styles.pendingBadgeText} numberOfLines={1}>{badgeText}</Text>
                    </View>
                  </TouchableOpacity>
                  {isImage && !isBroken && (
                    <Text style={[styles.pendingCaption, { color: c.textTertiary }]} numberOfLines={1}>
                      {displayName}
                    </Text>
                  )}
                  <TouchableOpacity
                    style={styles.removeBtn}
                    disabled={uploading}
                    onPress={() => { setPendingMedia(prev => prev.filter(p => p.id !== item.id)); setUploadError(''); }}
                    hitSlop={{ top: 11, bottom: 11, left: 11, right: 11 }}
                    accessibilityRole="button"
                    accessibilityLabel={`移除待上传附件 ${item.name}`}
                  >
                    <Ionicons name="close" size={12} color="#fff" />
                  </TouchableOpacity>
                </View>
              );
            })}
          </ScrollView>
        )}

        {/* 标签 + 字数 */}
        <View style={styles.tagsRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
          testID="compose-tag-list" style={{ flex: 1 }} contentContainerStyle={styles.tagList}>
          {tagChoices.map(tag => {
            const selected = currentTags.includes(tag);
            return <TouchableOpacity key={tag} style={styles.tagChoice}
              onPress={() => toggleTag(tag)} accessibilityRole="checkbox"
              accessibilityLabel={`标签 ${tag}`} accessibilityState={{ checked: selected }} aria-checked={selected}>
              <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={16} color={selected ? c.primary : c.textTertiary} />
              <Text style={[styles.tagText, { color: selected ? c.primary : c.textSecondary, fontWeight: selected ? '600' : '400' }]} numberOfLines={1}>#{tag}</Text>
            </TouchableOpacity>;
          })}
          {tagChoices.length === 0 && <Text style={[styles.tagHint, { color: c.textTertiary }]}>输入 # 添加标签</Text>}
        </ScrollView>
        <View style={styles.charCountWrap}>
          {uploading && <ActivityIndicator size="small" color={c.textSecondary} />}
          <Text style={[styles.charCount, { color: c.textTertiary }]}>{cleanContent(content).length}</Text>
        </View>
        </View>
      </View>

      {/* 工具栏 */}
      <GlassSurface theme={theme} radius={0} testID="compose-toolbar" style={[styles.toolbarWrap, { paddingBottom: bottomPad, marginBottom: Platform.OS === 'ios' ? keyboardH : 0 }]}>
        {location && (
          <View style={styles.locationBar}><Ionicons name="location" size={14} color="#10B981" /><Text style={styles.locationText}>{location.latitude.toFixed(4)}, {location.longitude.toFixed(4)}</Text>
            <TouchableOpacity onPress={() => setLocation(null)} accessibilityRole="button" accessibilityLabel="移除位置"><Ionicons name="close-circle" size={16} color="#C4C4C4" /></TouchableOpacity></View>
        )}
        <View style={styles.toolbarInner}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
            testID="compose-tool-list" contentContainerStyle={styles.toolbarRow}>
            <TouchableOpacity style={styles.toolBtn} onPress={() => pickMedia('images')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.addImage}><Ionicons name="image-outline" size={21} color={c.textSecondary} /></TouchableOpacity>
            <View style={[styles.toolBtn, { opacity: holdRecording.pressed ? 0.2 : 1 }]} {...holdRecording.handlers} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.recordAudio}><Ionicons name="mic-outline" size={21} color={c.textSecondary} /></View>
            <TouchableOpacity style={styles.toolBtn} onPress={takePhoto} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.takePhoto}><Ionicons name="camera-outline" size={21} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.toolBtn} onPress={() => pickMedia('videos')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.addVideo}><Ionicons name="videocam-outline" size={21} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.toolBtn} onPress={pickFile} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.addFile}><Ionicons name="attach-outline" size={21} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.toolBtn} onPress={getLocation} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.addLocation}><Ionicons name="location-outline" size={19} color={location ? '#10B981' : c.textSecondary} /></TouchableOpacity>
            <View style={[styles.toolDivider, { backgroundColor: c.border }]} />
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('bold')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.bold}><Text style={[styles.mdBold, { color: c.text }]}>B</Text></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('italic')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.italic}><Text style={[styles.mdItalic, { color: c.text }]}>I</Text></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('heading')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.heading}><Text style={[styles.mdBtnText, { color: c.textSecondary }]}>H</Text></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('list')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.list}><Ionicons name="list" size={15} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('quote')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.quote}><Ionicons name="chatbox-outline" size={15} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('code')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.code}><Ionicons name="code-slash" size={15} color={c.textSecondary} /></TouchableOpacity>
            <TouchableOpacity style={styles.mdBtn} onPress={() => mdInsert('link')} accessibilityRole="button" accessibilityLabel={COMPOSE_TOOLBAR_LABELS.link}><Ionicons name="link-outline" size={15} color={c.textSecondary} /></TouchableOpacity>
          </ScrollView>
          {previewButton}
        </View>
      </GlassSurface>
        </>
      )}
      {editMode === 'preview' && <View style={[styles.previewActions, { paddingBottom: insets.bottom }]}>{previewButton}</View>}

      {previewImage !== null && <Modal transparent presentationStyle="overFullScreen" onRequestClose={() => setPreviewImage(null)}>
        <SafeAreaProvider>
        {/* The sheet's presenting controller retains status-bar appearance. Keep
            the full-screen canvas in the same theme so its text stays legible. */}
        <View style={{ flex: 1, backgroundColor: c.background }}>
          <ImageViewer imageUrl={previewImage} onClose={() => setPreviewImage(null)} />
          <SafeAreaView edges={['top']} pointerEvents="none"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: c.background }} />
          <SafeAreaView edges={['top']} pointerEvents="box-none" style={{ position: 'absolute', top: 0, right: 16, paddingTop: 12 }}>
            <GlassIconButton theme={theme} icon="close" accessibilityLabel="关闭照片"
              onPress={() => setPreviewImage(null)} />
          </SafeAreaView>
        </View>
        </SafeAreaProvider>
      </Modal>}
      <VoiceRecordingOverlay
        visible={voiceRecording}
        holdMode={holdRecording.holdMode} cancelHint={holdRecording.cancelHint} stopAction={holdRecording.stopAction}
        onFinish={handleVoiceFinish}
        onCancel={() => setVoiceRecording(false)}
      />
    </View>
  );
}


const styles = StyleSheet.create({
  container: { flex: 1, width: '100%', maxWidth: 1000, alignSelf: 'center' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, minHeight: 60,
  },
  cancelText: { fontSize: 17 },
  headerTitle: { fontSize: 17, fontWeight: '600' },
  headerCenter: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  headerAction: { minWidth: 64, minHeight: 44, justifyContent: 'center' },
  modeToggleBtn: { borderRadius: 22, padding: 4, minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  publishBtn: { minWidth: 64, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8 },
  publishText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  scroll: { flex: 1 },
  editorArea: { flex: 1 },
  textInput: { flex: 1, fontSize: 17, lineHeight: 28, paddingHorizontal: 20, paddingTop: 8 },
  previewArea: { flex: 1 },
  previewContent: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 20 },
  previewPlaceholder: { fontSize: 16, fontStyle: 'italic', textAlign: 'center', marginTop: 60 },
  bottomInfo: { },
  tagsRow: { flexDirection: 'row', alignItems: 'center' },
  attachmentItem: { position: 'relative', width: 64 },
  attachmentImage: { width: 64, height: 64, borderRadius: 10 },
  filePlaceholder: { width: 64, height: 64, borderRadius: 10, borderWidth: 1, justifyContent: 'center', alignItems: 'center', padding: 4 },
  pendingCard: { width: 64, height: 64, borderRadius: 10, borderWidth: 1, overflow: 'hidden', position: 'relative', justifyContent: 'center', alignItems: 'center' },
  pendingThumb: { width: '100%', height: '100%' },
  pendingIconBody: { flex: 1, width: '100%', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 14 },
  pendingBadge: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: 2, paddingHorizontal: 3, alignItems: 'center' },
  pendingBadgeText: { color: '#fff', fontSize: 10, fontWeight: '600' },
  pendingCaption: { fontSize: 10, marginTop: 2, textAlign: 'center' },
  fileName: { fontSize: 11, marginTop: 2, textAlign: 'center' },
  removeBtn: { position: 'absolute', top: -4, right: -4, width: 22, height: 22, borderRadius: 11, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center' },
  tagList: { paddingHorizontal: 12, gap: 16, alignItems: 'center', minHeight: 44 },
  tagChoice: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5 },
  tagText: { fontSize: 13 },
  tagHint: { fontSize: 12 },
  charCountWrap: { paddingHorizontal: 12 },
  charCount: { fontSize: 12 },
  toolbarWrap: { marginTop: 0 },
  toolbarInner: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  previewActions: { alignItems: 'flex-end', paddingHorizontal: 16 },
  locationBar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 4 },
  locationText: { flex: 1, fontSize: 12, color: '#059669' },
  toolbarRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 2 },
  toolDivider: { width: 1, height: 18, marginHorizontal: 6 },
  toolBtn: { borderRadius: 22, width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  mdBtn: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  mdBold: { fontSize: 13, fontWeight: '800' },
  mdItalic: { fontSize: 13, fontWeight: '600', fontStyle: 'italic' },
  mdBtnText: { fontSize: 12, fontWeight: '700' },
});
