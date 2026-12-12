import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { visibilityPresentation } from '../utils/visibilityPresentation';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import type { PendingMedia } from '../services/pendingMedia';

/**
 * 编辑器顶部状态条：只展示可见性切换、草稿保存状态与简洁的附件提示。
 * 所有已上传与待上传附件统一展示在编辑器底部的附件栏中。
 */
export default function DraftStatus({
  visibility,
  onVisibility,
  status,
  onSave,
  pending,
  uploading,
  error,
}: {
  visibility: string;
  onVisibility?: () => void;
  status: string;
  onSave: () => void;
  pending: PendingMedia[];
  uploading: boolean;
  error: string;
}) {
  const { theme: { colors: c } } = useTheme();
  const hasNotice = uploading || Boolean(error) || pending.length > 0;
  return (
    <View style={{ backgroundColor: c.surface, paddingHorizontal: 16 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
        {onVisibility ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="修改可见性"
            accessibilityValue={{ text: visibilityPresentation(visibility).label }}
            accessibilityHint={visibility === 'public' ? '点按切换为仅自己可见' : '点按切换为公开可见'}
            onPress={onVisibility}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            <Ionicons name={visibilityPresentation(visibility).icon} size={16} color={c.textSecondary} />
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>{visibilityPresentation(visibility).label}</Text>
          </TouchableOpacity>
        ) : (
          <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name={visibilityPresentation(visibility).icon} size={16} color={c.textSecondary} />
            <Text style={{ color: c.textSecondary, fontSize: 13 }}>{visibilityPresentation(visibility).label}</Text>
          </View>
        )}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="重试保存草稿"
          onPress={onSave}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <Text accessibilityLiveRegion="polite" style={{ color: status.includes('失败') ? c.danger : c.textSecondary, fontSize: 12 }}>
            {status}
          </Text>
        </TouchableOpacity>
      </View>
      {hasNotice && (
        <View style={{ paddingBottom: 6 }}>
          <Text accessibilityLiveRegion="polite" style={{ color: error ? c.danger : c.textSecondary, fontSize: 12 }}>
            {uploading ? '正在保存附件到本机…' : error || '附件已保留在本机，保存记录后后台上传'}
          </Text>
        </View>
      )}
    </View>
  );
}
