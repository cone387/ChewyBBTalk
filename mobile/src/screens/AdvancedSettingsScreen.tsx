import { UI } from '../theme/materials';
import React, { useState } from 'react';
import { ScrollView, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeContext';
import { getApiBaseUrl } from '../config';

const ITEMS = [
  { title: '附件存储', hint: '服务器存储与自定义 S3', route: 'StorageSettings', icon: 'server-outline' as const },
  { title: '缓存管理', hint: '清理已下载的媒体与图片缓存', route: 'CacheManagement', icon: 'folder-outline' as const },
];

export default function AdvancedSettingsScreen() {
  const { theme: { colors: c } } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const [copied, setCopied] = useState(false);
  const apiBase = getApiBaseUrl();

  const copyServerUrl = async () => {
    try {
      await Clipboard.setStringAsync(apiBase);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore clipboard failures */
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: c.surfaceSecondary }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
    >
      <Text style={[styles.intro, { color: c.textSecondary }]}>
        这些选项适用于自建服务或自定义存储，日常记录无需调整。
      </Text>

      <View style={[styles.card, { backgroundColor: c.cardBg }]}>
        {ITEMS.map((item, idx) => (
          <React.Fragment key={item.route}>
            {idx > 0 && <View style={[styles.divider, { backgroundColor: c.borderLight }]} />}
            <TouchableOpacity
              accessibilityRole="button"
              activeOpacity={0.7}
              onPress={() => navigation.navigate(item.route)}
              style={styles.row}
            >
              <View style={[styles.iconWrap, { backgroundColor: c.primaryLight }]}>
                <Ionicons name={item.icon} size={20} color={c.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { color: c.text }]}>{item.title}</Text>
                <Text style={[styles.rowHint, { color: c.textSecondary }]}>{item.hint}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={c.textTertiary} />
            </TouchableOpacity>
          </React.Fragment>
        ))}
      </View>

      <Text style={[styles.sectionTitle, { color: c.textSecondary }]}>当前服务</Text>
      <View style={[styles.serverCard, { backgroundColor: c.cardBg }]}>
        <View style={styles.serverRow}>
          <View style={[styles.iconWrap, { backgroundColor: c.primaryLight }]}>
            <Ionicons name="globe-outline" size={20} color={c.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.serverLabel, { color: c.textSecondary }]}>API 服务地址</Text>
            <Text selectable style={[styles.serverUrl, { color: c.text }]}>{apiBase}</Text>
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="复制服务地址"
            onPress={() => { void copyServerUrl(); }}
            style={[styles.copyBtn, { backgroundColor: c.primaryLight }]}
          >
            <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color={c.primary} />
            <Text style={[styles.copyText, { color: c.primary }]}>{copied ? '已复制' : '复制'}</Text>
          </TouchableOpacity>
        </View>
        <Text style={[styles.serverHint, { color: c.textTertiary }]}>
          如需切换服务，请退出登录后选择“使用自建服务”。不同服务的账号与记录相互独立。
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, width: '100%', maxWidth: 760, alignSelf: 'center' },
  intro: { fontSize: 13, lineHeight: 20, marginBottom: 14, marginHorizontal: 4 },
  card: { borderRadius: UI.radius.card, overflow: 'hidden' },
  divider: { height: 0.5, marginHorizontal: 16 },
  row: { flexDirection: 'row', alignItems: 'center', padding: 15, gap: 12 },
  iconWrap: { width: 38, height: 38, borderRadius: 11, justifyContent: 'center', alignItems: 'center' },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowHint: { fontSize: 12, marginTop: 2 },
  sectionTitle: { fontSize: 13, fontWeight: '600', marginTop: 20, marginBottom: 8, marginLeft: 4 },
  serverCard: { borderRadius: UI.radius.card, padding: 16, gap: 12 },
  serverRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  serverLabel: { fontSize: 12 },
  serverUrl: { fontSize: 14, fontWeight: '500', marginTop: 2 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  copyText: { fontSize: 12, fontWeight: '600' },
  serverHint: { fontSize: 12, lineHeight: 18 },
});
