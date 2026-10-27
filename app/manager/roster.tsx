import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { fetchRoster, type RosterEntry } from '@/lib/api';
import { goBack } from '@/lib/nav';
import { colors } from '@/constants/theme';

export default function Roster() {
  const { token, kiosk } = useKiosk();
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<RosterEntry[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending'>('pending');

  const load = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      const res = await fetchRoster(token);
      setRows(res.employees);
    } catch (e: any) {
      setError(e?.message || 'Could not load the roster.');
    }
  }, [token]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const list = (rows || []).filter((r) => filter === 'all' || !r.enrolled);
  const done = (rows || []).filter((r) => r.enrolled).length;

  return (
    <View style={[styles.root, compact && styles.rootCompact, { paddingTop: (compact ? 16 : 20) + insets.top }]}>
      <View style={styles.topRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.title, compact && { fontSize: 20 }]} numberOfLines={2}>{kiosk?.outlet_name} roster</Text>
          {rows ? <Text style={styles.sub}>{done} of {rows.length} employees registered</Text> : null}
        </View>
        <Button title="Back" variant="secondary" onPress={() => goBack('/manager')} />
      </View>

      <View style={styles.tabs}>
        {(['pending', 'all'] as const).map((f) => (
          <Pressable key={f} onPress={() => setFilter(f)} style={[styles.tab, filter === f && styles.tabActive]}>
            <Text style={[styles.tabText, filter === f && styles.tabTextActive]}>{f === 'pending' ? 'Not registered' : 'Everyone'}</Text>
          </Pressable>
        ))}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!rows && !error ? <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} /> : null}

      <FlatList
        data={list}
        keyExtractor={(r) => r.code || r.name}
        contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        ListEmptyComponent={rows ? <Text style={styles.empty}>{filter === 'pending' ? 'Everyone here is registered 🎉' : 'No employees at this outlet.'}</Text> : null}
        renderItem={({ item }) => (
          <Pressable
            style={styles.row}
            onPress={() => router.push({ pathname: '/manager/enroll', params: { code: item.code } })}
          >
            <Ionicons
              name={item.enrolled ? 'checkmark-circle' : 'ellipse-outline'}
              size={26}
              color={item.enrolled ? colors.success : colors.muted}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.code}{item.designation ? ` · ${item.designation}` : ''}</Text>
            </View>
            <Text style={[styles.action, item.enrolled && { color: colors.muted }]}>{item.enrolled ? 'Re-register' : 'Register'}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 20, paddingBottom: 0, backgroundColor: colors.bg },
  rootCompact: { paddingHorizontal: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text },
  sub: { color: colors.muted, fontSize: 15, marginTop: 2 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  tabActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { fontWeight: '700', color: colors.text },
  tabTextActive: { color: '#fff' },
  error: { color: colors.danger, fontWeight: '600', marginBottom: 10 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 40, fontSize: 16 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, padding: 14,
    borderRadius: 12, marginBottom: 8, borderWidth: 1, borderColor: colors.border,
  },
  name: { fontSize: 17, fontWeight: '700', color: colors.text },
  meta: { fontSize: 14, color: colors.muted },
  action: { color: colors.primary, fontWeight: '700' },
});
