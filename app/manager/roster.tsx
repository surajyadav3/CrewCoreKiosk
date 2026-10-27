import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, initials, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { fetchRoster, type RosterEntry } from '@/lib/api';
import { goBack } from '@/lib/nav';
import { colors, shadow } from '@/constants/theme';

export default function Roster() {
  const { token, kiosk } = useKiosk();
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<RosterEntry[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending'>('pending');
  const [query, setQuery] = useState('');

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

  const q = query.trim().toLowerCase();
  const list = (rows || [])
    .filter((r) => filter === 'all' || !r.enrolled)
    .filter((r) => !q || r.name.toLowerCase().includes(q) || (r.code || '').toLowerCase().includes(q));
  const done = (rows || []).filter((r) => r.enrolled).length;

  return (
    <View style={[styles.root, compact && styles.rootCompact, { paddingTop: (compact ? 16 : 20) + insets.top }]}>
      <View style={styles.topRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.title, compact && { fontSize: 20 }]} numberOfLines={2}>{kiosk?.outlet_name} roster</Text>
          {rows ? <Text style={styles.sub}>{done} of {rows.length} employees registered</Text> : null}
          {rows && rows.length ? (
            <View style={styles.progress}><View style={[styles.progressFill, { width: `${Math.round((done / rows.length) * 100)}%` }]} /></View>
          ) : null}
        </View>
        <Button title="Back" variant="secondary" onPress={() => goBack('/manager')} />
      </View>

      <View style={styles.search}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search name or code"
          placeholderTextColor={colors.faint}
          autoCorrect={false}
          style={styles.searchInput}
          accessibilityLabel="Search employees"
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.faint} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.tabs}>
        {(['pending', 'all'] as const).map((f) => (
          <Pressable key={f} onPress={() => setFilter(f)} style={[styles.tab, filter === f && styles.tabActive]}>
            <Text style={[styles.tabText, filter === f && styles.tabTextActive]}>
              {f === 'pending' ? `Not registered${rows ? ` (${rows.length - done})` : ''}` : `Everyone${rows ? ` (${rows.length})` : ''}`}
            </Text>
          </Pressable>
        ))}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!rows && !error ? <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} /> : null}

      <FlatList
        data={list}
        keyExtractor={(r) => r.code || r.name}
        contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        ListEmptyComponent={rows ? (
          <Text style={styles.empty}>
            {q ? `No one matches "${query.trim()}".` : filter === 'pending' ? 'Everyone here is registered 🎉' : 'No employees at this outlet.'}
          </Text>
        ) : null}
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [styles.row, pressed && { opacity: 0.85 }]}
            onPress={() => router.push({ pathname: '/manager/enroll', params: { code: item.code } })}
          >
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initials(item.name)}</Text>
              {item.enrolled ? (
                <View style={styles.avatarBadge}><Ionicons name="checkmark" size={11} color="#fff" /></View>
              ) : null}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
              <Text style={styles.meta} numberOfLines={1}>{item.code}{item.designation ? ` · ${item.designation}` : ''}</Text>
            </View>
            <View style={[styles.pill, { backgroundColor: item.enrolled ? colors.successSoft : colors.primarySoft }]}>
              <Text style={[styles.pillText, { color: item.enrolled ? colors.success : colors.primary }]}>{item.enrolled ? 'Registered' : 'Register'}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.faint} />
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
  progress: { height: 6, borderRadius: 3, backgroundColor: colors.border, marginTop: 8, overflow: 'hidden', maxWidth: 320 },
  progressFill: { height: 6, borderRadius: 3, backgroundColor: colors.success },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
    borderRadius: 12, paddingHorizontal: 12, marginBottom: 10,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 16, color: colors.text, paddingVertical: 11 },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  tabActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { fontWeight: '700', color: colors.text },
  tabTextActive: { color: '#fff' },
  error: { color: colors.danger, fontWeight: '600', marginBottom: 10 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 40, fontSize: 16 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, padding: 14,
    borderRadius: 14, marginBottom: 8, borderWidth: 1, borderColor: colors.border, ...shadow, shadowOpacity: 0.04,
  },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 15, fontWeight: '800', color: colors.primary },
  avatarBadge: {
    position: 'absolute', right: -2, bottom: -2, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.success,
    borderWidth: 2, borderColor: colors.card, alignItems: 'center', justifyContent: 'center',
  },
  pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  pillText: { fontSize: 12, fontWeight: '800' },
  name: { fontSize: 17, fontWeight: '700', color: colors.text },
  meta: { fontSize: 14, color: colors.muted },
});
