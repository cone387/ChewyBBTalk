import React, { useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView } from 'react-native';
import { Image } from 'expo-image';
import { visibilityPresentation } from '../utils/visibilityPresentation';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { resolvePendingMediaUri, type PendingMedia } from '../services/pendingMedia';

function formatMeta(item: PendingMedia): string {
  const parts: string[] = [];
  if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0) {
    if (item.size < 1024) parts.push(`${item.size} B`);
    else if (item.size < 1024 * 1024) parts.push(`${(item.size / 1024).toFixed(1)} KB`);
    else parts.push(`${(item.size / (1024 * 1024)).toFixed(1)} MB`);
  }
  if (item.width && item.height) parts.push(`${item.width}×${item.height}`);
  return parts.join(' · ');
}

export default function DraftStatus({
  visibility,
  onVisibility,
  status,
  onSave,
  pending,
  uploading,
  uploadingId,
  error,
  onRetry,
  onRetryItem,
  onReplaceItem,
  onPreviewImage,
  onRemove,
}: {
  visibility: string;
  onVisibility: () => void;
  status: string;
  onSave: () => void;
  pending: PendingMedia[];
  uploading: boolean;
  error: string;
  onRetry?: () => void;
  onRemove: (id: string) => void;
  uploadingId?: string;
  onRetryItem?: (item: PendingMedia) => void;
  onReplaceItem?: (item: PendingMedia) => void;
  onPreviewImage?: (uri: string) => void;
}) {
  const { theme: { colors: c } } = useTheme();
  const [brokenIds, setBrokenIds] = useState<Record<string, boolean>>({});
  const resolveUri = (uri: string) => (typeof resolvePendingMediaUri === 'function' ? resolvePendingMediaUri(uri) : uri);

  return <View style={{ backgroundColor: c.surface, paddingHorizontal: 16 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="修改可见性"
        accessibilityValue={{ text: visibilityPresentation(visibility).label }}
        accessibilityHint={visibility === 'public' ? '点按切换为仅自己可见' : '点按切换为公开可见'}
        onPress={onVisibility} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ionicons name={visibilityPresentation(visibility).icon} size={16} color={c.textSecondary} />
        <Text style={{ color: c.textSecondary, fontSize: 13 }}>{visibilityPresentation(visibility).label}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="重试保存草稿" onPress={onSave} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text accessibilityLiveRegion="polite" style={{ color: status.includes('失败') ? c.danger : c.textSecondary, fontSize: 12 }}>{status}</Text>
      </TouchableOpacity>
    </View>
    {(pending.length > 0 || error) && <View style={{ paddingBottom: 8 }}>
      <Text accessibilityLiveRegion="polite" style={{ color: c.textSecondary, fontSize: 13 }}>{uploading ? '正在保存附件到本机…' : error || '附件已保留在本机，保存记录后后台上传'}</Text>
      <ScrollView style={{ maxHeight: 140 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      {pending.map(item => {
        const isImage = item.mime?.startsWith('image/');
        const uri = resolveUri(item.uri);
        const isBroken = Boolean(brokenIds[item.id]);
        const meta = formatMeta(item);
        return <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
          {isImage && (
            isBroken ? (
              <View style={{ width: 44, height: 44, borderRadius: 8, backgroundColor: c.surfaceSecondary, borderWidth: 1, borderColor: c.danger, justifyContent: 'center', alignItems: 'center' }}>
                <Ionicons name="image-outline" size={20} color={c.danger} />
              </View>
            ) : (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`预览待上传图片 ${item.name}`}
                onPress={() => onPreviewImage?.(uri)}
                disabled={!onPreviewImage}
              >
                <Image
                  source={{ uri }}
                  style={{ width: 44, height: 44, borderRadius: 8, backgroundColor: c.borderLight }}
                  contentFit="cover"
                  onError={() => setBrokenIds(prev => (prev[item.id] ? prev : { ...prev, [item.id]: true }))}
                />
              </TouchableOpacity>
            )
          )}
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: c.text, fontSize: 14 }}>{item.name.startsWith('voice_') ? '语音记录' : item.name}</Text>
            <Text style={{ color: isBroken || item.error ? c.danger : c.textSecondary, fontSize: 12 }}>
              {uploadingId === item.id
                ? '正在上传…'
                : isBroken
                  ? `原图文件已丢失${meta ? ` (${meta})` : ''} · 可重新选择替换`
                  : item.error
                    ? `上传失败 · 文件已保留${meta ? ` (${meta})` : ''}`
                    : `待上传 · 文件已保留${meta ? ` (${meta})` : ''}`}
            </Text>
          </View>
          {onReplaceItem && <TouchableOpacity disabled={uploading} accessibilityRole="button" accessibilityLabel={`替换待上传附件 ${item.name}`}
            style={{ minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} onPress={() => onReplaceItem(item)}><Text style={{ color: c.primary }}>替换</Text></TouchableOpacity>}
          {onRetryItem && <TouchableOpacity disabled={uploading} accessibilityRole="button" accessibilityLabel={`重试上传 ${item.name}`}
            style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }} onPress={() => onRetryItem(item)}><Text style={{ color: c.primary }}>重试</Text></TouchableOpacity>}
          <TouchableOpacity disabled={uploading} accessibilityRole="button" accessibilityLabel={`移除待上传附件 ${item.name}`} style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => onRemove(item.id)}><Text style={{ color: c.danger }}>移除</Text></TouchableOpacity>
        </View>;
      })}
      </ScrollView>
      {onRetry && pending.length > 0 && !uploading && <TouchableOpacity accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={onRetry}><Text style={{ color: c.primary }}>重试上传</Text></TouchableOpacity>}
    </View>}
  </View>;
}
