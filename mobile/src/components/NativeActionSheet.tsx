import React, { useSyncExternalStore } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeContext';
import { useGlassPreferences } from '../theme/GlassPreferences';
import { dismissNativeActionSheet, getNativeActionSheet, selectNativeActionSheet, subscribeNativeActionSheet } from '../utils/crossAlert';

export default function NativeActionSheet() {
  const sheet = useSyncExternalStore(subscribeNativeActionSheet, getNativeActionSheet, getNativeActionSheet);
  const { theme: { colors: c } } = useTheme();
  const { reduceMotion } = useGlassPreferences();
  const insets = useSafeAreaInsets();
  if (!sheet) return null;
  return <Modal transparent visible animationType={reduceMotion ? 'none' : 'slide'} onRequestClose={dismissNativeActionSheet}>
    <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: c.overlay }}>
      <Pressable accessibilityRole="button" accessibilityLabel={sheet.cancelText} onPress={dismissNativeActionSheet} style={{ position: 'absolute', inset: 0 }} />
      <View accessibilityViewIsModal style={{ backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '85%', paddingBottom: Math.max(insets.bottom, 12) }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 17, fontWeight: '600', padding: 20 }}>{sheet.title}</Text>
        <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>
          {sheet.options.map((option, index) => <Pressable key={`${index}:${option.text}`} accessibilityRole="button" onPress={() => selectNativeActionSheet(sheet, index)}
            style={({ pressed }) => ({ minHeight: 52, justifyContent: 'center', paddingHorizontal: 24, paddingVertical: 12, backgroundColor: pressed ? c.surfaceSecondary : c.surface })}>
            <Text style={{ color: option.destructive ? c.danger : c.text, fontSize: 16 }}>{option.text}</Text>
          </Pressable>)}
        </ScrollView>
        <Pressable accessibilityRole="button" onPress={dismissNativeActionSheet} style={{ minHeight: 52, alignItems: 'center', justifyContent: 'center', borderTopWidth: 1, borderTopColor: c.border }}>
          <Text style={{ color: c.primary, fontSize: 16 }}>{sheet.cancelText}</Text>
        </Pressable>
      </View>
    </View>
  </Modal>;
}
