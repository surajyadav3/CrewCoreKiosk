import React from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKiosk } from '@/context/KioskContext';
import { Button, useLayout } from '@/components/ui';
import { colors } from '@/constants/theme';

/** Outlet tools. The kiosk's outlet login is all that's needed — no separate manager sign-in. */
export default function ManagerHome() {
  const { kiosk, signOut: signOutKiosk } = useKiosk();
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();

  const confirmKioskSignOut = () => {
    Alert.alert(
      'Sign this kiosk out?',
      `Employees won't be able to punch on this device until it is signed in to an outlet again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out kiosk',
          style: 'destructive',
          onPress: async () => {
            await signOutKiosk();
            router.replace('/login');
          },
        },
      ]
    );
  };

  return (
    <ScrollView contentContainerStyle={[styles.page, compact && styles.pageCompact, { paddingTop: (compact ? 16 : 24) + insets.top, paddingBottom: (compact ? 16 : 24) + insets.bottom }]}>
      <View style={styles.topRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.title, compact && { fontSize: 22 }]} numberOfLines={2}>{kiosk?.outlet_name || 'Outlet'}</Text>
          <Text style={styles.sub}>{kiosk?.tenant_name} · kiosk {kiosk?.login_id}</Text>
        </View>
        <Button title={compact ? 'Back' : 'Back to kiosk'} variant="secondary" onPress={() => router.replace('/kiosk')} />
      </View>

      <View style={[styles.grid, compact && { gap: 12 }]}>
        <Tile compact={compact} icon="person-add-outline" title="Register a face" body="Enroll an employee's face so they can punch on the kiosk." onPress={() => router.push('/manager/enroll')} />
        <Tile compact={compact} icon="people-outline" title="Outlet roster" body="See who at this outlet is registered and who still needs to be." onPress={() => router.push('/manager/roster')} />
        <Tile compact={compact} icon="warning-outline" title="Failed attempts" body="Review flagged attempts with the photos captured." onPress={() => router.push('/manager/attempts')} />
        <Tile compact={compact} icon="log-out-outline" title="Sign out kiosk" body="Unlink this device from the outlet." onPress={confirmKioskSignOut} danger />
      </View>
    </ScrollView>
  );
}

function Tile({ icon, title, body, onPress, danger, compact }: {
  icon: any; title: string; body: string; onPress: () => void; danger?: boolean; compact?: boolean;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.tile, compact && styles.tileCompact, pressed && { opacity: 0.85 }]}>
      <View style={[styles.tileIcon, { backgroundColor: danger ? colors.dangerSoft : colors.primarySoft }]}>
        <Ionicons name={icon} size={28} color={danger ? colors.danger : colors.primary} />
      </View>
      <Text style={[styles.tileTitle, danger && { color: colors.danger }]}>{title}</Text>
      <Text style={styles.tileBody}>{body}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { padding: 24, gap: 18 },
  pageCompact: { paddingHorizontal: 16, gap: 14 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  sub: { fontSize: 15, color: colors.muted, marginTop: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  tile: {
    flexGrow: 1, flexBasis: 260, backgroundColor: colors.card, borderRadius: 16, padding: 20,
    borderWidth: 1, borderColor: colors.border,
  },
  tileCompact: { flexBasis: 220, padding: 16 },
  tileIcon: { width: 52, height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  tileTitle: { fontSize: 19, fontWeight: '800', color: colors.text },
  tileBody: { fontSize: 14, color: colors.muted, marginTop: 4, lineHeight: 20 },
});
