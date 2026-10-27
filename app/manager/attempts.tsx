import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { fetchAttempts, reviewAttempt, type Attempt } from '@/lib/api';
import { goBack } from '@/lib/nav';
import { colors } from '@/constants/theme';

const RESULT_LABEL: Record<string, string> = {
  success: 'Punched',
  face_mismatch: 'Face mismatch',
  code_not_found: 'Unknown code',
  not_enrolled: 'Not registered',
  spoof: 'Not a live face',
  locked: 'Locked out',
  already_punched: 'Duplicate punch',
};

export default function Attempts() {
  const { token, kiosk } = useKiosk();
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<Attempt[] | null>(null);
  const [error, setError] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      const res = await fetchAttempts(token, { flagged_only: flaggedOnly, limit: 100 });
      setRows(res.attempts);
    } catch (e: any) {
      setError(e?.message || 'Could not load attempts.');
    }
  }, [token, flaggedOnly]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const markReviewed = async (a: Attempt) => {
    if (!token) return;
    try {
      await reviewAttempt(token, a.id);
      setRows((r) => (r || []).map((x) => (x.id === a.id ? { ...x, reviewed_at: new Date().toISOString() } : x)));
    } catch (e: any) {
      setError(e?.message || 'Could not update.');
    }
  };

  return (
    <View style={[styles.root, compact && styles.rootCompact, { paddingTop: (compact ? 16 : 20) + insets.top }]}>
      <View style={styles.topRow}>
        <Text style={[styles.title, compact && { fontSize: 20 }, { flex: 1, minWidth: 0 }]} numberOfLines={2}>{kiosk?.outlet_name} attempts</Text>
        <Button title="Back" variant="secondary" onPress={() => goBack('/manager')} />
      </View>

      <View style={styles.tabs}>
        <Chip label="Flagged only" active={flaggedOnly} onPress={() => setFlaggedOnly(true)} />
        <Chip label="All attempts" active={!flaggedOnly} onPress={() => setFlaggedOnly(false)} />
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!rows && !error ? <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} /> : null}

      <FlatList
        data={rows || []}
        keyExtractor={(a) => a.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={rows ? <Text style={styles.empty}>Nothing here.</Text> : null}
        contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        renderItem={({ item: a }) => (
          <View style={[styles.card, compact && { gap: 10, padding: 10 }, a.flagged && !a.reviewed_at && { borderColor: colors.danger }]}>
            {a.photo_url ? <Image source={{ uri: a.photo_url }} style={[styles.photo, compact && styles.photoCompact]} /> : <View style={[styles.photo, compact && styles.photoCompact, styles.noPhoto]}><Text style={styles.meta}>No photo</Text></View>}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={[styles.result, compact && { fontSize: 16 }, { color: a.result === 'success' ? colors.success : colors.danger }]}>
                {RESULT_LABEL[a.result] || a.result}{a.attempt_no ? ` · attempt ${a.attempt_no}` : ''}
              </Text>
              {a.typed_code ? <Text style={styles.line}>Code typed: <Text style={styles.bold}>{a.typed_code}</Text>{a.typed_name ? ` (${a.typed_name})` : ''}</Text> : null}
              {a.matched_name ? <Text style={styles.line}>Face looked most like: <Text style={styles.bold}>{a.matched_name}</Text></Text> : null}
              <Text style={styles.meta}>
                {new Date(a.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                {a.outlet ? ` · ${a.outlet}` : ''}
                {a.similarity != null ? ` · match ${(Number(a.similarity) * 100).toFixed(0)}%` : ''}
                {a.liveness_score != null ? ` · live ${(Number(a.liveness_score) * 100).toFixed(0)}%` : ''}
              </Text>
              {a.flagged ? (
                a.reviewed_at ? (
                  <Text style={[styles.meta, { color: colors.success }]}>Reviewed {new Date(a.reviewed_at).toLocaleDateString('en-IN')}</Text>
                ) : (
                  <Button title="Mark reviewed" variant="secondary" onPress={() => markReviewed(a)} style={{ alignSelf: 'flex-start', marginTop: 6, paddingVertical: 8 }} />
                )
              ) : null}
            </View>
          </View>
        )}
      />
    </View>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipActive]}>
      <Text style={[styles.chipText, active && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 20, paddingBottom: 0, backgroundColor: colors.bg },
  rootCompact: { paddingHorizontal: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontWeight: '700', color: colors.text },
  error: { color: colors.danger, fontWeight: '600', marginBottom: 10 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 40, fontSize: 16 },
  card: {
    flexDirection: 'row', gap: 14, backgroundColor: colors.card, padding: 12, borderRadius: 14,
    marginBottom: 10, borderWidth: 1, borderColor: colors.border,
  },
  photo: { width: 96, height: 128, borderRadius: 10, backgroundColor: colors.primarySoft },
  photoCompact: { width: 72, height: 96 },
  noPhoto: { alignItems: 'center', justifyContent: 'center' },
  result: { fontSize: 17, fontWeight: '800' },
  line: { fontSize: 15, color: colors.text },
  bold: { fontWeight: '700' },
  meta: { fontSize: 13, color: colors.muted },
});
