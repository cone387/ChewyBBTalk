import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView, type VideoThumbnail } from 'expo-video';
import type { Attachment } from '../types';
import { buildImageSource } from '../utils/imageSource';
import { getSession, isCurrentSession, onSessionChange } from '../services/session';
import { capturePrivacyPlaybackGuard, usePauseOnPrivacySuspension } from '../hooks/usePauseOnPrivacySuspension';
import { getCachedVideoThumbnail, loadVideoThumbnail } from '../services/videoThumbnail';

interface Props {
  attachment: Attachment;
  autoPlay?: boolean;
}

/**
 * VideoPlayerButton — 内联视频播放器。
 * 闲置时展示提取的视频首帧封面与居中播放按钮（不长期占用解码器），
 * 点击后原地内联播放，保持卡片尺寸稳定。
 */
export default function VideoPlayerButton({ attachment, autoPlay = false }: Props) {
  const session = React.useSyncExternalStore(onSessionChange, getSession, getSession);
  return (
    <VideoCard
      key={`${session.generation}:${attachment.uid}:${attachment.url}`}
      attachment={attachment}
      autoPlay={autoPlay}
    />
  );
}

function VideoCard({ attachment, autoPlay }: Props) {
  const [requested, setRequested] = useState(() => {
    if (!autoPlay) return false;
    const canPlay = capturePrivacyPlaybackGuard();
    return canPlay();
  });
  const [error, setError] = useState(false);
  const [thumbnail, setThumbnail] = useState<VideoThumbnail | null>(() => {
    const cached = getCachedVideoThumbnail(attachment.url);
    return cached ?? null;
  });
  const session = React.useRef(getSession()).current;
  const failed = useCallback(() => {
    setError(true);
    setRequested(false);
  }, []);

  useEffect(() => {
    if (requested || thumbnail || !attachment.url) return;
    let alive = true;
    void loadVideoThumbnail(attachment.url).then(frame => {
      if (alive && frame && isCurrentSession(session)) {
        setThumbnail(frame);
      }
    });
    return () => {
      alive = false;
    };
  }, [attachment.url, requested, session, thumbnail]);

  const label = `播放视频 ${attachment.originalFilename || attachment.filename || ''}`;

  if (!requested) {
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={label}
        activeOpacity={0.88}
        style={[styles.videoView, styles.placeholder]}
        onPress={() => {
          const canPlay = capturePrivacyPlaybackGuard();
          if (!isCurrentSession(session) || !canPlay()) return;
          setError(false);
          setRequested(true);
        }}
      >
        {thumbnail && (
          <Image
            source={thumbnail}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
          />
        )}
        <View style={[StyleSheet.absoluteFill, thumbnail ? styles.scrim : styles.fallbackBg]} />
        <View style={styles.playBadge}>
          <Ionicons name="play" size={26} color="#fff" style={{ marginLeft: 3 }} />
        </View>
        {error ? (
          <View style={styles.errorPill}>
            <Text style={styles.errorText}>视频加载失败，点击重试</Text>
          </View>
        ) : (
          <View style={styles.videoTag}>
            <Ionicons name="videocam" size={12} color="#fff" />
            <Text style={styles.videoTagText}>视频</Text>
          </View>
        )}
      </TouchableOpacity>
    );
  }

  return (
    <ActiveVideo attachment={attachment} onError={failed} onClose={() => setRequested(false)} />
  );
}

function ActiveVideo({ attachment, onError, onClose }: { attachment: Attachment; onError: () => void; onClose: () => void }) {
  const player = useVideoPlayer(buildImageSource(attachment.url));
  const videoViewRef = React.useRef<any>(null);
  usePauseOnPrivacySuspension(player);
  useEffect(() => {
    const subscription = player.addListener('statusChange', ({ status }) => {
      if (status === 'error') onError();
    });
    const canPlay = capturePrivacyPlaybackGuard();
    try {
      if (canPlay()) player.play();
    } catch {
      onError();
    }
    return () => {
      subscription.remove();
      try {
        player.pause();
      } catch {
        /* useVideoPlayer also releases on unmount. */
      }
    };
  }, [player, onError]);

  const enterFullscreen = () => {
    try {
      void videoViewRef.current?.enterFullscreen?.();
    } catch {
      /* native controls still allow fullscreen */
    }
  };

  return (
    <View style={styles.videoWrap}>
      <VideoView
        ref={videoViewRef}
        player={player}
        style={styles.videoView}
        allowsFullscreen
        allowsPictureInPicture={false}
        contentFit="contain"
        nativeControls
        accessibilityLabel={`播放视频 ${attachment.originalFilename || attachment.filename || ''}`}
      />
      <View style={styles.overlayActions}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="全屏播放"
          style={styles.overlayBtn}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={enterFullscreen}
        >
          <Ionicons name="expand-outline" size={16} color="#fff" />
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="关闭视频"
          style={styles.overlayBtn}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={onClose}
        >
          <Ionicons name="close" size={16} color="#fff" />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  videoWrap: { borderRadius: 12, overflow: 'hidden', position: 'relative' },
  videoView: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#141519', borderRadius: 12, overflow: 'hidden' },
  placeholder: { alignItems: 'center', justifyContent: 'center' },
  fallbackBg: { backgroundColor: '#1C1E26' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.22)' },
  playBadge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(0,0,0,0.52)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoTag: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.52)',
  },
  videoTagText: { color: '#fff', fontSize: 11, fontWeight: '500' },
  errorPill: {
    position: 'absolute',
    bottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(220,38,38,0.85)',
  },
  errorText: { color: '#fff', fontSize: 12, fontWeight: '500' },
  overlayActions: {
    position: 'absolute',
    top: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  overlayBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(0,0,0,0.58)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
