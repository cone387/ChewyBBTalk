import React, { useEffect, useState } from 'react';
import { Button, Linking, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { useTheme } from '../theme/ThemeContext';
import { applySettings, loadSettings, ReminderSettings } from '../services/reminders';

function timeLabel(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(value => String(value).padStart(2, '0')).join(':');
}
function minutes(value: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)) return NaN;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

export default function ReminderSettingsScreen() {
  const { theme } = useTheme();
  const c = theme.colors;
  const [settings, setSettings] = useState<ReminderSettings | null>(null);
  const [values, setValues] = useState(['', '', '', '']);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedEnabled, setSavedEnabled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [receive, setReceive] = useState(false);
  useEffect(() => {
    let active = true;
    setMessage('');
    loadSettings().then(s => {
      if (!active) return;
      setSettings(s); setSavedEnabled(s.enabled); setReceive(false);
      setValues([timeLabel(s.start), timeLabel(s.end), String(s.minimum), String(s.maximum)]);
    }).catch(e => { if (active) setMessage(e.message); });
    return () => { active = false; };
  }, [attempt]);

  async function save() {
    if (!settings || busy) return;
    const [start, end] = values.slice(0, 2).map(minutes);
    const [minimum, maximum] = values.slice(2).map(Number);
    if (!Number.isFinite(start + end) || !Number.isInteger(minimum) || !Number.isInteger(maximum)
        || minimum < 1 || maximum > 8 || minimum > maximum || end - start < maximum * 30) {
      setMessage('请填写 HH:mm 时段和 1–8 次范围，每次至少留出 30 分钟。'); return;
    }
    setBusy(true);
    try {
      const saved = await applySettings({ ...settings, start, end, minimum, maximum }, receive);
      setSettings(saved); setSavedEnabled(saved.enabled);
      setReceive(false); setMessage('已保存');
    } catch (error) {
      setSettings({ ...settings, enabled: savedEnabled }); setReceive(false);
      setMessage(error instanceof Error ? error.message : '保存失败，请重试');
    }
    finally { setBusy(false); }
  }
  return <ScrollView style={{ backgroundColor: c.background }} contentContainerStyle={{ padding: 20, gap: 16 }}>
    {settings && <>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={{ color: c.text, fontSize: 18 }}>记录提醒</Text>
        <Switch accessibilityLabel="记录提醒开关" value={settings.enabled} disabled={busy || (settings.delivery_enabled === false && !settings.enabled)} onValueChange={enabled => {
          setSettings({ ...settings, enabled }); setReceive(enabled && !settings.receiver);
        }} />
      </View>
      {settings.delivery_enabled === false && <Text style={{ color: c.textSecondary }}>服务端尚未开启推送，请联系服务管理员。</Text>}
      <Text style={{ color: c.textSecondary }}>时段内随机提醒。结束后还没记，每 10 分钟提醒一次，直到记下今天的第一条或当天结束。</Text>
      {['开始时间', '结束时间', '最少次数', '最多次数'].map((label, index) =>
        <View key={label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ color: c.text }}>{label}</Text>
          <TextInput accessibilityLabel={label} value={values[index]} editable={!busy}
            keyboardType={index < 2 ? 'numbers-and-punctuation' : 'number-pad'}
            style={{ color: c.text, backgroundColor: c.surfaceSecondary, padding: 10, minWidth: 85, borderRadius: 8 }}
            onChangeText={text => setValues(items => items.map((item, i) => i === index ? text : item))} />
        </View>)}
      <Text style={{ color: c.textSecondary }}>时区 · {settings.receiver && !receive ? settings.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone}</Text>
      {settings.enabled && settings.receiver && !settings.thisDevice && <>
        <Text style={{ color: c.textSecondary }}>提醒正在其他设备上接收</Text>
        <Button disabled={busy} title={receive ? '保存后在本机接收' : '改为在本机接收'} onPress={() => setReceive(true)} />
      </>}
      <Button title={busy ? '正在保存…' : '保存'} disabled={busy} onPress={save} />
    </>}
    {!!message && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{message}</Text>}
    {message.includes('系统设置') && <Button title="打开系统设置" onPress={() => Linking.openSettings()} />}
    {message && message !== '已保存' ? <Button title="重新载入" onPress={() => setAttempt(a => a + 1)} /> : null}
  </ScrollView>;
}
