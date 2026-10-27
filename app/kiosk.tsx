import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { FaceCamera, type FaceCameraHandle } from '@/components/FaceCamera';
import { Button, LiveClock, fmt12, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { ApiError, punch, type PunchResult } from '@/lib/api';
import { analyzeFacePhoto, FaceError, type FaceAnalysis } from '@/lib/face/pipeline';
import { getFaceModels } from '@/lib/face/models';
import { colors } from '@/constants/theme';

type Phase =
  | { kind: 'idle'; notice?: string }
  | { kind: 'capturing' }
  | { kind: 'verifying'; face: FaceAnalysis }
  | { kind: 'result'; res: PunchResult };

const PANEL_PAD_X = 24;
const PANEL_PAD_X_COMPACT = 16;
const PANEL_PAD_BOTTOM = 16;

export default function KioskScreen() {
  useKeepAwake();
  const { kiosk, token, handleUnauthorized, status } = useKiosk();
  const { landscape, compact } = useLayout();
  // Keeps the buttons clear of the home indicator / navigation bar.
  const insets = useSafeAreaInsets();
  const padX = compact ? PANEL_PAD_X_COMPACT : PANEL_PAD_X;
  const camera = useRef<FaceCameraHandle>(null);

  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [engine, setEngine] = useState<'loading' | 'ready' | 'error'>('loading');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load the face models once, up front, so the first punch isn't slow.
  useEffect(() => {
    getFaceModels().then(() => setEngine('ready')).catch((e) => {
      console.error('[Kiosk] model load failed', e);
      setEngine('error');
    });
  }, []);

  useEffect(() => {
    if (status === 'signedOut') router.replace('/login');
  }, [status]);

  // The hardware back button must not leave the kiosk.
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []));

  const clearTimer = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const resetIn = (ms: number, notice?: string) => {
    clearTimer();
    timer.current = setTimeout(() => setPhase({ kind: 'idle', notice }), ms);
  };
  useEffect(() => clearTimer, []);

  // ---- Tap: capture the face, then the server works out who it is ---------
  const capture = async () => {
    if (engine !== 'ready' || !token) return;
    clearTimer();
    setPhase({ kind: 'capturing' });
    let face: FaceAnalysis;
    try {
      const uri = await camera.current!.takePhoto();
      face = await analyzeFacePhoto(uri);
    } catch (e: any) {
      const msg = e instanceof FaceError ? e.message : (e?.message || 'Could not read the photo. Please try again.');
      if (!(e instanceof FaceError)) console.error('[Kiosk] capture failed', e);
      setPhase({ kind: 'idle', notice: msg });
      resetIn(5000);
      return;
    }

    setPhase({ kind: 'verifying', face });
    try {
      const res = await punch(token, {
        embedding: face.embedding,
        liveness: face.liveness,
        photo: face.photoBase64,
      });
      setPhase({ kind: 'result', res });
      resetIn(res.ok ? 5000 : 7000);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 401) {
        await handleUnauthorized();
        return;
      }
      setPhase({ kind: 'result', res: { ok: false, result: 'face_mismatch', message: e?.message || 'Something went wrong. Please try again.' } });
      resetIn(6000);
    }
  };

  const done = () => { clearTimer(); setPhase({ kind: 'idle' }); };

  // ---- Render -------------------------------------------------------------
  const guideColor =
    phase.kind === 'result' ? (phase.res.ok ? colors.success : colors.danger)
      : phase.kind === 'verifying' ? colors.success
        : '#FFFFFF';
  const hint =
    engine === 'loading' ? 'Preparing face engine…'
      : phase.kind === 'capturing' ? 'Hold still…'
        : phase.kind === 'verifying' ? 'Verifying…'
          : phase.kind === 'idle' ? 'Position your face inside the oval'
            : undefined;

  return (
    <View style={[styles.root, { flexDirection: landscape ? 'row' : 'column' }]}>
      <View style={{ flex: landscape ? 1.15 : 1 }}>
        <FaceCamera ref={camera} guideColor={guideColor} hint={hint} busy={phase.kind === 'capturing' || phase.kind === 'verifying' || engine === 'loading'} />
      </View>

      <View
        style={[
          styles.panel,
          landscape ? { flex: 1 } : { flex: compact ? 1 : 1.1 },
          {
            paddingTop: (compact ? 12 : 18) + (landscape ? insets.top : 0),
            paddingBottom: PANEL_PAD_BOTTOM + insets.bottom,
            paddingLeft: padX,
            paddingRight: padX + (landscape ? insets.right : 0),
          },
        ]}
      >
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.outlet, compact && { fontSize: 19 }]} numberOfLines={1}>{kiosk?.outlet_name || 'Outlet'}</Text>
            <Text style={styles.company} numberOfLines={1}>{kiosk?.tenant_name}</Text>
          </View>
          {compact ? (
            <Pressable onPress={() => router.push('/manager/enroll')} hitSlop={8} style={styles.iconBtn} accessibilityLabel="Register face">
              <Ionicons name="person-add-outline" size={22} color={colors.primary} />
            </Pressable>
          ) : (
            <Button title="Register face" variant="secondary" onPress={() => router.push('/manager/enroll')} />
          )}
          <Pressable onPress={() => router.push('/manager')} hitSlop={12} style={styles.gear} accessibilityLabel="Outlet tools">
            <Ionicons name="settings-outline" size={22} color={colors.muted} />
          </Pressable>
        </View>

        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false} bounces={false}>
          {phase.kind === 'result' ? (
            <ResultView res={phase.res} onDone={done} compact={compact} />
          ) : (
            <IdleView
              notice={phase.kind === 'idle' ? phase.notice : undefined}
              busy={phase.kind !== 'idle'}
              busyLabel={phase.kind === 'verifying' ? 'Verifying…' : 'Capturing…'}
              disabled={engine !== 'ready'}
              engineError={engine === 'error'}
              onCapture={capture}
              compact={compact}
            />
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function IdleView({ notice, busy, busyLabel, disabled, engineError, onCapture, compact }: {
  notice?: string; busy: boolean; busyLabel: string; disabled: boolean; engineError: boolean; onCapture: () => void; compact: boolean;
}) {
  return (
    <View style={styles.idle}>
      <LiveClock size={compact ? 36 : 48} />
      <View style={{ height: compact ? 16 : 28 }} />
      {notice ? (
        <View style={styles.notice}>
          <Ionicons name="information-circle" size={22} color={colors.warning} />
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
      {engineError ? (
        <Text style={[styles.noticeText, { color: colors.danger, marginBottom: 12 }]}>
          Face engine failed to load. Please restart the app.
        </Text>
      ) : null}
      <Button title={busy ? busyLabel : 'Tap to Punch In / Out'} onPress={onCapture} large loading={busy} disabled={disabled} style={{ alignSelf: 'stretch' }} />
      <Text style={[styles.idleHelp, compact && { marginTop: 10, fontSize: 14 }]}>Look at the camera and tap the button.</Text>
    </View>
  );
}

function ResultView({ res, onDone, compact }: { res: PunchResult; onDone: () => void; compact: boolean }) {
  const iconStyle = [styles.resultIcon, compact && styles.resultIconCompact];
  const iconSize = compact ? 40 : 56;
  const doneStyle = { alignSelf: 'stretch' as const, marginTop: compact ? 16 : 24 };
  if (res.ok && res.punch && res.employee) {
    const isIn = res.punch.type === 'in';
    return (
      <View style={styles.result}>
        <View style={[iconStyle, { backgroundColor: colors.successSoft }]}>
          <Ionicons name={isIn ? 'log-in-outline' : 'log-out-outline'} size={iconSize} color={colors.success} />
        </View>
        <Text style={[styles.resultName, compact && { fontSize: 24 }]}>{res.employee.name}</Text>
        <Text style={[styles.resultCode, compact && { fontSize: 15, marginBottom: 8 }]}>{res.employee.code}{res.employee.designation ? ` · ${res.employee.designation}` : ''}</Text>
        <Text style={[styles.resultBig, compact && { fontSize: 20 }, { color: colors.success }]}>
          {isIn ? 'Punched IN' : 'Punched OUT'} at {fmt12(res.punch.time)}
        </Text>
        {isIn ? (
          <Text style={styles.resultMeta}>{res.punch.status === 'Late' ? 'Marked late today.' : 'Have a great shift!'}</Text>
        ) : (
          <Text style={styles.resultMeta}>
            Worked {res.punch.total_hours.toFixed(2)} h today{res.punch.first_in ? ` (in at ${fmt12(res.punch.first_in)})` : ''}.
          </Text>
        )}
        <Button title="Done" variant="secondary" onPress={onDone} style={doneStyle} />
      </View>
    );
  }

  const tone = res.result === 'already_punched' || res.result === 'not_enrolled' ? 'warn' : 'error';
  return (
    <View style={styles.result}>
      <View style={[iconStyle, { backgroundColor: tone === 'warn' ? colors.warningSoft : colors.dangerSoft }]}>
        <Ionicons
          name={res.result === 'locked' ? 'lock-closed-outline' : tone === 'warn' ? 'alert-circle-outline' : 'close-circle-outline'}
          size={iconSize}
          color={tone === 'warn' ? colors.warning : colors.danger}
        />
      </View>
      <Text style={[styles.resultBig, compact && { fontSize: 20 }, { color: tone === 'warn' ? colors.warning : colors.danger }]}>
        {res.result === 'already_punched' ? 'Already punched'
          : res.result === 'not_enrolled' ? 'Face not registered'
            : res.result === 'locked' ? 'Locked'
              : 'Not verified'}
      </Text>
      <Text style={[styles.resultMsg, compact && { fontSize: 16, lineHeight: 22 }]}>{res.message}</Text>
      {typeof res.attempts_left === 'number' && res.attempts_left > 0 && !res.ok ? (
        <Text style={styles.resultMeta}>{res.attempts_left} attempt{res.attempts_left === 1 ? '' : 's'} left</Text>
      ) : null}
      <Button title="Try again" variant="secondary" onPress={onDone} style={doneStyle} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  panel: { backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  outlet: { fontSize: 22, fontWeight: '800', color: colors.primary },
  company: { fontSize: 14, color: colors.muted, fontWeight: '600' },
  gear: { padding: 8, borderRadius: 999 },
  iconBtn: { padding: 10, borderRadius: 999, backgroundColor: colors.primarySoft },
  body: { flex: 1 },
  bodyContent: { flexGrow: 1, justifyContent: 'center', paddingVertical: 8 },

  idle: { alignItems: 'center', width: '100%', maxWidth: 520, alignSelf: 'center' },
  idleHelp: { color: colors.muted, fontSize: 15, textAlign: 'center', marginTop: 16, lineHeight: 21 },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.warningSoft,
    paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, marginBottom: 16, alignSelf: 'stretch',
  },
  noticeText: { color: colors.text, fontSize: 16, fontWeight: '600', flexShrink: 1 },

  result: { alignItems: 'center', width: '100%', maxWidth: 520, alignSelf: 'center' },
  resultIcon: { width: 104, height: 104, borderRadius: 52, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  resultIconCompact: { width: 72, height: 72, borderRadius: 36, marginBottom: 10 },
  resultName: { fontSize: 30, fontWeight: '800', color: colors.text, textAlign: 'center' },
  resultCode: { fontSize: 17, color: colors.muted, fontWeight: '600', marginTop: 2, marginBottom: 14 },
  resultBig: { fontSize: 26, fontWeight: '800', textAlign: 'center' },
  resultMsg: { fontSize: 18, color: colors.text, textAlign: 'center', marginTop: 10, lineHeight: 25 },
  resultMeta: { fontSize: 16, color: colors.muted, marginTop: 8, textAlign: 'center' },
});
