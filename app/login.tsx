import React, { useEffect, useRef, useState } from 'react';
import { Image, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKiosk } from '@/context/KioskContext';
import { Button, Card, Field, useLayout } from '@/components/ui';
import { colors } from '@/constants/theme';

export default function KioskLogin() {
  const { signIn, status } = useKiosk();
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<TextInput>(null);

  useEffect(() => {
    if (status === 'ready') router.replace('/kiosk');
  }, [status]);

  const submit = async () => {
    if (busy) return;
    if (!loginId.trim() || !password) {
      setError('Enter the outlet Kiosk ID and password.');
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await signIn(loginId, password);
      router.replace('/kiosk');
    } catch (e: any) {
      setError(e?.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[styles.wrap, compact && styles.wrapCompact, { paddingTop: (compact ? 16 : 24) + insets.top, paddingBottom: (compact ? 16 : 24) + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.brand, compact && { marginBottom: 18 }]}>
          <Image source={require('../assets/icon.png')} style={[styles.logo, compact && styles.logoCompact]} />
          <Text style={[styles.title, compact && { fontSize: 24 }]}>CrewCore Attendance</Text>
          <Text style={[styles.sub, compact && { fontSize: 15 }]}>Sign this device in to an outlet. Employees will punch in and out here.</Text>
        </View>
        <Card style={styles.card}>
          <Field
            label="Outlet Kiosk ID"
            value={loginId}
            onChangeText={setLoginId}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="e.g. IW-SUTRAVS"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordRef.current?.focus()}
          />
          <Field
            ref={passwordRef}
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Outlet kiosk password"
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button title="Sign in" onPress={submit} loading={busy} large />
        </Card>
        <Text style={styles.foot}>Kiosk IDs and passwords are issued by your HR / CrewCore admin.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: colors.bg },
  wrapCompact: { paddingHorizontal: 16 },
  brand: { alignItems: 'center', marginBottom: 24, maxWidth: 460 },
  logo: { width: 84, height: 84, borderRadius: 20, marginBottom: 14 },
  logoCompact: { width: 64, height: 64, borderRadius: 16, marginBottom: 10 },
  title: { fontSize: 28, fontWeight: '800', color: colors.text, textAlign: 'center' },
  sub: { fontSize: 16, color: colors.muted, textAlign: 'center', marginTop: 6 },
  card: { width: '100%', maxWidth: 460 },
  error: { color: colors.danger, fontSize: 15, marginBottom: 12, fontWeight: '600' },
  foot: { color: colors.muted, marginTop: 18, fontSize: 13, textAlign: 'center' },
});
