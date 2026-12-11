import { UI } from '../theme/materials';
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeContext';
import { xConfirm } from '../utils/crossAlert';
import { createPrivacyOperation } from '../services/privacyOperation';

interface CacheInfo {
  total: number;
  audio: number;
  video: number;
  image: number;
  other: number;
  fileCount: number;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

async function scanCacheDir(isCurrent: () => boolean): Promise<CacheInfo> {
  const info: CacheInfo = { total: 0, audio: 0, video: 0, image: 0, other: 0, fileCount: 0 };
  const cacheDir = FileSystem.cacheDirectory;
  if (!cacheDir) return info;

  const files = await FileSystem.readDirectoryAsync(cacheDir);
  for (const file of files) {
    if (!isCurrent()) return info;
    // Only count our own cached files
    if (!file.startsWith('audio_') && !file.startsWith('video_')) continue;
    const fInfo = await FileSystem.getInfoAsync(cacheDir + file);
    if (fInfo.exists && !fInfo.isDirectory && fInfo.size) {
      info.fileCount++;
      info.total += fInfo.size;
      const ext = file.split('.').pop()?.toLowerCase() || '';
      if (['m4a', 'mp3', 'aac', 'wav', 'ogg', 'webm', '3gp', 'flac'].includes(ext)) {
        info.audio += fInfo.size;
      } else if (['mp4', 'mov', 'avi', 'mkv'].includes(ext)) {
        info.video += fInfo.size;
      } else {
        info.other += fInfo.size;
      }
    }
  }
  return info;
}

export default function CacheManagementScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const c = theme.colors;
  const [cacheInfo, setCacheInfo] = useState<CacheInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const clearingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const loadCache = useCallback(async () => {
    const operation = createPrivacyOperation();
    const isCurrent = () => mounted.current && operation.isCurrent();
    if (!isCurrent()) return;
    setLoading(true);
    setError('');
    try { const info = await scanCacheDir(isCurrent); if (isCurrent()) setCacheInfo(info); }
    catch (e: any) { if (isCurrent()) setError(e.message || '无法读取缓存大小，请重试'); }
    finally { if (mounted.current) setLoading(false); }
  }, []);

  useFocusEffect(useCallback(() => { loadCache(); }, []));

  // Only delete our own cached media files, not Expo system caches
  const isOurCacheFile = (name: string) => {
    return name.startsWith('audio_') || name.startsWith('video_');
  };

  const clearCache = () => {
    const operation = createPrivacyOperation();
    const isCurrent = () => mounted.current && operation.isCurrent();
    if (!isCurrent()) return;
    xConfirm('清理缓存', '将删除所有已下载的音频、视频缓存，不会影响服务器上的数据。', async () => {
        if (clearingRef.current || !isCurrent()) return;
        clearingRef.current = true;
        setClearing(true); setNotice('');
        try {
          const cacheDir = FileSystem.cacheDirectory;
          if (cacheDir) {
            const files = await FileSystem.readDirectoryAsync(cacheDir);
            for (const file of files) {
              if (!isCurrent()) return;
              if (isOurCacheFile(file)) {
                await FileSystem.deleteAsync(cacheDir + file, { idempotent: true });
              }
            }
          }
          if (!isCurrent()) return;
          try {
            const expoImage = require('expo-image');
            await expoImage?.Image?.clearDiskCache?.();
          } catch {
            /* ignore optional image cache clear errors */
          }
          if (!isCurrent()) return;
          await loadCache();
          if (isCurrent()) setNotice('缓存已清理');
        } catch (e: any) {
          if (!isCurrent()) return;
          setNotice(`清理失败：${e.message || '请重试'}`);
          await loadCache();
        } finally {
          clearingRef.current = false;
          if (mounted.current) setClearing(false);
        }
    }, undefined, { confirmText: '清理', destructive: true });
  };

  const categories = cacheInfo ? [
    { label: '音频', size: cacheInfo.audio, icon: 'musical-notes' as const, color: '#3B82F6' },
    { label: '视频', size: cacheInfo.video, icon: 'videocam' as const, color: '#8B5CF6' },
    { label: '其他', size: cacheInfo.other, icon: 'document' as const, color: '#6B7280' },
  ].filter(c => c.size > 0) : [];

  return (
    <ScrollView style={[styles.container, { backgroundColor: c.surfaceSecondary }]}
      contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 20 }}>
      {!!notice && (
        <View style={[styles.noticeCard, { backgroundColor: c.cardBg, borderColor: c.borderLight }]}>
          <Ionicons name="checkmark-circle-outline" size={18} color={c.primary} />
          <Text accessibilityRole="alert" style={{ color: c.text, fontSize: 13, flex: 1 }}>{notice}</Text>
        </View>
      )}

      {/* Total */}
      <View style={[styles.totalCard, { backgroundColor: c.cardBg }]}>
        {loading ? (
          <ActivityIndicator size="large" color={c.primary} />
        ) : error ? (
          <><Text accessibilityRole="alert" style={{ color: c.danger }}>{error}</Text>
            <TouchableOpacity accessibilityRole="button" onPress={loadCache} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: c.primary }}>重新读取</Text></TouchableOpacity></>
        ) : (
          <>
            <Text style={[styles.totalSize, { color: c.text }]}>{formatSize(cacheInfo?.total || 0)}</Text>
            <Text style={[styles.totalLabel, { color: c.textSecondary }]}>
              缓存总大小 · {cacheInfo?.fileCount || 0} 个文件
            </Text>
          </>
        )}
      </View>

      {/* Categories */}
      {!loading && categories.map(cat => (
        <View key={cat.label} style={[styles.catRow, { backgroundColor: c.cardBg }]}>
          <View style={[styles.catIcon, { backgroundColor: cat.color + '18' }]}>
            <Ionicons name={cat.icon} size={18} color={cat.color} />
          </View>
          <Text style={[styles.catLabel, { color: c.text }]}>{cat.label}</Text>
          <Text style={[styles.catSize, { color: c.textTertiary }]}>{formatSize(cat.size)}</Text>
        </View>
      ))}

      {/* Clear button */}
      {!loading && !error && (cacheInfo?.total || 0) > 0 && (
        <TouchableOpacity
          accessibilityRole="button" style={[styles.clearBtn, { backgroundColor: c.dangerBg }]}
          onPress={clearCache}
          disabled={clearing}
          activeOpacity={0.7}
        >
          {clearing ? (
            <ActivityIndicator size="small" color={c.danger} />
          ) : (
            <>
              <Ionicons name="trash-outline" size={18} color={c.danger} />
              <Text style={[styles.clearText, { color: c.danger }]}>清理全部缓存</Text>
            </>
          )}
        </TouchableOpacity>
      )}

      <Text style={[styles.hint, { color: c.textTertiary }]}>
        清理已下载的音频、视频与图片缓存，草稿和待发布内容会保留。再次查看时会重新下载。
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  noticeCard: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderRadius: UI.radius.card, borderWidth: 1, padding: 12, marginBottom: 12,
  },
  totalCard: {
    borderRadius: UI.radius.card, padding: 28, alignItems: 'center', marginBottom: 12,
    shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 3,
  },
  totalSize: { fontSize: 36, fontWeight: '700' },
  totalLabel: { fontSize: 13, marginTop: 6 },
  catRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    borderRadius: UI.radius.card, padding: 14, marginBottom: 8,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1,
  },
  catIcon: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  catLabel: { flex: 1, fontSize: 15, fontWeight: '500' },
  catSize: { fontSize: 14 },
  clearBtn: {
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8,
    borderRadius: UI.radius.pill, minHeight: UI.touch, paddingVertical: 14, marginTop: 16,
  },
  clearText: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 12, textAlign: 'center', marginTop: 16, lineHeight: 18 },
});
