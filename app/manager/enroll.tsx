import React, { useEffect, useRef, useState } from 'react';
import {
  Image, InputAccessoryView, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { FaceCamera, type FaceCameraHandle } from '@/components/FaceCamera';
import { Button, Card, initials, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { enrollFace, lookupEmployee, type EmployeeLookup } from '@/lib/api';
import { analyzeFacePhoto, FaceError, type FaceAnalysis } from '@/lib/face/pipeline';
import { goBack } from '@/lib/nav';
import { colors } from '@/constants/theme';

const SHOTS = 3;
const SHOT_TIPS = ['Look straight at the camera', 'Turn your head slightly left', 'Turn your head slightly right'];
const SHOT_LABELS = ['Straight', 'Left', 'Right'];
// The iOS number pad has no return key, so a toolbar above it carries the Find button.
const CODE_ACCESSORY_ID = 'enroll-code-accessory';
// Same limits as the kiosk screen: a stuck camera or photo must not hang registration.
const PHOTO_TIMEOUT_MS = 12_000;
const ANALYZE_TIMEOUT_MS = 20_000;

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimeoutError(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export default function Enroll() {
  const params = useLocalSearchParams<{ code?: string }>();
  const { token } = useKiosk();
  const { height, landscape, compact } = useLayout();
  const insets = useSafeAreaInsets();
  const camera = useRef<FaceCameraHandle>(null);

  const [code, setCode] = useState(params.code ? String(params.code) : '');
  const [emp, setEmp] = useState<EmployeeLookup | null>(null);
  const [shots, setShots] = useState<FaceAnalysis[]>([]);
  const [busy, setBusy] = useState<'lookup' | 'shot' | 'save' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ name: string; code: string } | null>(null);
  // Changing the key remounts the camera — the way out when it stops responding.
  const [cameraKey, setCameraKey] = useState(0);

  // Opened from the roster: look the employee up once the kiosk token has loaded (it loads async after a web refresh).
  useEffect(() => { if (params.code && token) lookup(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!token) return null;

  async function lookup() {
    if (!code.trim() || !token || busy) return;
    Keyboard.dismiss();
    setBusy('lookup');
    setMsg(null);
    setEmp(null);
    setShots([]);
    setDuplicate(null);
    setSaved(null);
    try {
      setEmp(await lookupEmployee(token, code.trim()));
    } catch (e: any) {
      setMsg(e?.message || 'Lookup failed.');
    } finally {
      setBusy(null);
    }
  }

  async function takeShot() {
    setBusy('shot');
    setMsg(null);
    try {
      if (!camera.current) throw new Error('Camera is still starting. Try again in a moment.');
      const uri = await withTimeout(camera.current.takePhoto(), PHOTO_TIMEOUT_MS, 'The camera stopped responding. It is restarting — try again in a moment.');
      // 'enroll': strict lighting and cover checks, so a bad photo is never registered.
      const face = await withTimeout(analyzeFacePhoto(uri, 'enroll'), ANALYZE_TIMEOUT_MS, 'Reading the photo took too long. Please try again.');
      if (!face.liveness.live) {
        throw new FaceError('Live face not detected. The employee must stand in front of the camera themselves (no photos/screens).');
      }
      setShots((s) => [...s, face]);
    } catch (e: any) {
      if (e instanceof TimeoutError) setCameraKey((k) => k + 1);
      setMsg(e instanceof FaceError ? e.message : e?.message || 'Could not read the photo.');
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!emp || !token) return;
    setBusy('save');
    setMsg(null);
    try {
      const res = await enrollFace(token, {
        code: emp.employee.code,
        embeddings: shots.map((s) => s.embedding),
        photo: shots[0].photoBase64,
      });
      if (res.duplicate) {
        setDuplicate(res.message || 'This face is already registered to someone else.');
        return;
      }
      if (!res.ok) throw new Error(res.message || 'Could not save.');
      setSaved({ name: res.employee?.name || emp.employee.name, code: res.employee?.code || emp.employee.code });
      setEmp(null);
      setShots([]);
      setCode('');
      setDuplicate(null);
    } catch (e: any) {
      setMsg(e?.message || 'Could not save.');
    } finally {
      setBusy(null);
    }
  }

  const startOver = () => { setSaved(null); setEmp(null); setShots([]); setCode(''); setMsg(null); setDuplicate(null); };
  const retake = () => { setShots([]); setDuplicate(null); setMsg(null); };

  const capturing = !!emp && shots.length < SHOTS;
  const step = saved ? 3 : !emp ? 0 : capturing ? 1 : 2;
  const hint = saved ? 'Face registered'
    : capturing ? `Photo ${shots.length + 1} of ${SHOTS}: ${SHOT_TIPS[shots.length]}`
      : emp ? 'All photos taken — tap Save face'
        : 'Find the employee first';

  return (
    <View style={[styles.root, { flexDirection: landscape ? 'row' : 'column' }]}>
      <View style={landscape ? { flex: 1 } : { height: Math.round(height * (compact ? 0.38 : 0.42)) }}>
        <FaceCamera
          key={cameraKey}
          ref={camera}
          hint={hint}
          busy={busy === 'shot'}
          guideColor={saved || shots.length >= SHOTS ? colors.success : '#FFFFFF'}
        />
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.panel,
          compact && styles.panelCompact,
          { paddingBottom: (compact ? 16 : 20) + insets.bottom },
          landscape && { paddingTop: (compact ? 16 : 20) + insets.top, paddingRight: (compact ? 16 : 20) + insets.right },
        ]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View style={styles.topRow}>
          <Pressable onPress={() => goBack('/kiosk')} hitSlop={8} style={styles.back} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="chevron-back" size={22} color={colors.primary} />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.title, compact && { fontSize: 21 }]}>Register a face</Text>
            <Text style={styles.sub}>Takes about 30 seconds</Text>
          </View>
        </View>

        <Stepper step={step} />

        {saved ? (
          <Card style={styles.successCard}>
            <View style={styles.successIcon}><Ionicons name="checkmark" size={34} color="#fff" /></View>
            <Text style={styles.successTitle}>Face registered</Text>
            <Text style={styles.successBody}>{saved.name} ({saved.code}) can now punch in and out on any outlet's kiosk.</Text>
            <View style={{ gap: 10, alignSelf: 'stretch', marginTop: 6 }}>
              <Button title="Register another employee" icon="person-add-outline" onPress={startOver} />
              <Button title="Back to kiosk" variant="secondary" onPress={() => router.replace('/kiosk')} />
            </View>
          </Card>
        ) : (
          <Card>
            <Text style={styles.cardTitle}>1. Find the employee</Text>
            <View style={styles.codeRow}>
              <TextInput
                value={code}
                onChangeText={(t) => setCode(t.replace(/\s/g, '').toUpperCase())}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="search"
                inputAccessoryViewID={CODE_ACCESSORY_ID}
                style={[styles.codeInput, compact && { fontSize: 20 }]}
                placeholder="e.g. SUMN1005"
                placeholderTextColor={colors.faint}
                onSubmitEditing={lookup}
                accessibilityLabel="Employee code"
              />
              <Button title="Find" icon="search" onPress={lookup} loading={busy === 'lookup'} disabled={!code.trim()} />
            </View>
            <Text style={styles.fieldHelp}>Type the full code. Employees of any outlet can be registered here.</Text>
          </Card>
        )}
        {Platform.OS === 'ios' ? (
          <InputAccessoryView nativeID={CODE_ACCESSORY_ID}>
            <View style={styles.accessory}>
              <Text style={styles.accessoryCode}>{code}</Text>
              <Button title="Find" onPress={lookup} loading={busy === 'lookup'} disabled={!code.trim()} />
            </View>
          </InputAccessoryView>
        ) : null}

        {emp ? (
          <Card>
            <View style={styles.empRow}>
              <View style={styles.avatar}><Text style={styles.avatarText}>{initials(emp.employee.name)}</Text></View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.empName} numberOfLines={1}>{emp.employee.name}</Text>
                <Text style={styles.empMeta} numberOfLines={2}>
                  {[emp.employee.code, emp.employee.designation, emp.employee.outlet].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </View>
            {emp.enrolled ? (
              <View style={styles.warnBox}>
                <Ionicons name="information-circle" size={18} color={colors.warning} />
                <Text style={styles.warnText}>
                  Already registered on {new Date(emp.enrolled_at!).toLocaleDateString('en-IN')}. Saving will replace the old face.
                </Text>
              </View>
            ) : null}

            <Text style={[styles.cardTitle, { marginTop: 16 }]}>2. Take {SHOTS} photos</Text>
            <View style={styles.shots}>
              {Array.from({ length: SHOTS }).map((_, i) => {
                const done = !!shots[i];
                const current = i === shots.length && capturing;
                return (
                  <View key={i} style={styles.shotCol}>
                    <View style={[styles.shotSlot, compact && styles.shotSlotCompact, current && styles.shotSlotCurrent, done && styles.shotSlotDone]}>
                      {done ? (
                        <Image source={{ uri: shots[i].faceUri }} style={compact ? styles.shotImgCompact : styles.shotImg} />
                      ) : (
                        <Text style={[styles.shotNum, current && { color: colors.primary }]}>{i + 1}</Text>
                      )}
                    </View>
                    <Text style={[styles.shotLabel, current && { color: colors.primary }]}>
                      {done ? '✓ ' : ''}{SHOT_LABELS[i]}
                    </Text>
                  </View>
                );
              })}
            </View>

            {capturing ? (
              <View style={{ gap: 8 }}>
                <Button title={`Take photo ${shots.length + 1} of ${SHOTS}`} icon="camera-outline" onPress={takeShot} loading={busy === 'shot'} large />
                <Text style={styles.shotTip}>{SHOT_TIPS[shots.length]}</Text>
                {shots.length ? <Button title="Start photos again" variant="ghost" onPress={retake} disabled={busy === 'shot'} /> : null}
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                <Text style={styles.cardTitle}>3. Save</Text>
                <Button title="Save face" icon="checkmark-circle-outline" onPress={save} loading={busy === 'save'} large />
                <Button title="Retake photos" variant="secondary" onPress={retake} disabled={busy === 'save'} />
              </View>
            )}
          </Card>
        ) : null}

        {duplicate ? (
          <View style={[styles.alertBox, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle" size={20} color={colors.danger} />
            <Text style={styles.alertText}>{duplicate}</Text>
          </View>
        ) : null}

        {msg ? (
          <View style={[styles.alertBox, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle" size={20} color={colors.danger} />
            <Text style={styles.alertText}>{msg}</Text>
          </View>
        ) : null}

        {!saved ? (
          <View style={styles.tips}>
            <Text style={styles.tipsTitle}>For a good registration</Text>
            {[
              'Good, even light on the face — avoid a bright window behind',
              'A plain, clean background',
              'Nothing covering the face: no mask, cap, sunglasses or hand',
              'Only the employee in the frame',
              'The employee must be present — photos and screens are rejected',
            ].map((t) => (
              <View key={t} style={styles.tipRow}>
                <Ionicons name="checkmark-circle-outline" size={17} color={colors.primary} />
                <Text style={styles.tipText}>{t}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

function Stepper({ step }: { step: number }) {
  const labels = ['Find', 'Photos', 'Save'];
  return (
    <View style={styles.stepper}>
      {labels.map((l, i) => {
        const done = step > i;
        const active = step === i;
        return (
          <React.Fragment key={l}>
            {i > 0 ? <View style={[styles.stepLine, step >= i && { backgroundColor: colors.primary }]} /> : null}
            <View style={styles.stepItem}>
              <View style={[styles.stepDot, (done || active) && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
                {done ? <Ionicons name="checkmark" size={14} color="#fff" /> : <Text style={[styles.stepDotText, active && { color: '#fff' }]}>{i + 1}</Text>}
              </View>
              <Text style={[styles.stepLabel, (done || active) && { color: colors.text }]}>{l}</Text>
            </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  panel: { padding: 20, gap: 14 },
  panelCompact: { padding: 16, gap: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  back: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 24, fontWeight: '800', color: colors.text },
  sub: { fontSize: 14, color: colors.muted, marginTop: 1 },

  stepper: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  stepItem: { alignItems: 'center', gap: 4 },
  stepDot: {
    width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.card,
    alignItems: 'center', justifyContent: 'center',
  },
  stepDotText: { fontSize: 12, fontWeight: '800', color: colors.muted },
  stepLabel: { fontSize: 12, fontWeight: '700', color: colors.muted },
  stepLine: { flex: 1, height: 2, backgroundColor: colors.border, marginHorizontal: 6, marginBottom: 18 },

  cardTitle: { fontSize: 15, fontWeight: '800', color: colors.text, marginBottom: 10 },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  codeInput: {
    flex: 1, minWidth: 0, fontSize: 22, fontWeight: '700', color: colors.text, borderWidth: 1, borderColor: colors.border,
    borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.bg,
  },
  fieldHelp: { fontSize: 13, color: colors.muted, marginTop: 8 },
  accessory: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border,
  },
  accessoryCode: { fontSize: 20, fontWeight: '700', color: colors.text, letterSpacing: 2 },

  empRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 17, fontWeight: '800', color: '#fff' },
  empName: { fontSize: 19, fontWeight: '800', color: colors.text },
  empMeta: { fontSize: 14, color: colors.muted, marginTop: 1 },
  warnBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: colors.warningSoft, padding: 10, borderRadius: 10, marginTop: 12 },
  warnText: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '600', lineHeight: 19 },

  shots: { flexDirection: 'row', justifyContent: 'space-around', marginBottom: 16 },
  shotCol: { alignItems: 'center', gap: 6 },
  shotSlot: {
    width: 76, height: 76, borderRadius: 38, backgroundColor: colors.bg, alignItems: 'center',
    justifyContent: 'center', overflow: 'hidden', borderWidth: 2, borderColor: colors.border,
  },
  shotSlotCompact: { width: 64, height: 64, borderRadius: 32 },
  shotSlotCurrent: { borderColor: colors.primary, borderStyle: 'dashed', backgroundColor: colors.primarySoft },
  shotSlotDone: { borderColor: colors.success },
  shotImg: { width: 76, height: 76 },
  shotImgCompact: { width: 64, height: 64 },
  shotNum: { fontSize: 22, fontWeight: '800', color: colors.faint },
  shotLabel: { fontSize: 13, fontWeight: '700', color: colors.muted },
  shotTip: { textAlign: 'center', fontSize: 14, color: colors.textSoft, fontWeight: '600' },

  successCard: { alignItems: 'center', gap: 6, borderColor: colors.successSoft },
  successIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  successTitle: { fontSize: 22, fontWeight: '800', color: colors.text },
  successBody: { fontSize: 15, color: colors.textSoft, textAlign: 'center', lineHeight: 21 },

  alertBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, borderRadius: 12 },
  alertText: { flex: 1, color: colors.text, fontSize: 15, fontWeight: '600', lineHeight: 20 },

  tips: { gap: 6, paddingHorizontal: 4 },
  tipsTitle: { fontSize: 12, fontWeight: '800', color: colors.muted, letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 2 },
  tipRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  tipText: { flex: 1, fontSize: 14, color: colors.textSoft, lineHeight: 19 },
});
