import React, { useEffect, useRef, useState } from 'react';
import {
  Alert, Image, InputAccessoryView, Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FaceCamera, type FaceCameraHandle } from '@/components/FaceCamera';
import { Button, Card, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { enrollFace, lookupEmployee, type EmployeeLookup } from '@/lib/api';
import { analyzeFacePhoto, FaceError, type FaceAnalysis } from '@/lib/face/pipeline';
import { goBack } from '@/lib/nav';
import { colors } from '@/constants/theme';

const SHOTS = 3;
const SHOT_TIPS = ['Look straight at the camera', 'Turn your head slightly left', 'Turn your head slightly right'];
// The iOS number pad has no return key, so a toolbar above it carries the Find button.
const CODE_ACCESSORY_ID = 'enroll-code-accessory';

export default function Enroll() {
  const params = useLocalSearchParams<{ code?: string }>();
  const { token, kiosk } = useKiosk();
  const { height, landscape, compact } = useLayout();
  const insets = useSafeAreaInsets();
  const camera = useRef<FaceCameraHandle>(null);

  const [code, setCode] = useState(params.code ? String(params.code).replace(kiosk?.code_prefix || '', '') : '');
  const [emp, setEmp] = useState<EmployeeLookup | null>(null);
  const [shots, setShots] = useState<FaceAnalysis[]>([]);
  const [busy, setBusy] = useState<'lookup' | 'shot' | 'save' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok' | 'info'; text: string } | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);

  useEffect(() => { if (params.code) lookup(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!token) return null;

  async function lookup() {
    if (!code.trim() || !token || busy) return;
    Keyboard.dismiss();
    setBusy('lookup');
    setMsg(null);
    setEmp(null);
    setShots([]);
    setDuplicate(null);
    try {
      setEmp(await lookupEmployee(token, code.trim()));
    } catch (e: any) {
      setMsg({ tone: 'error', text: e?.message || 'Lookup failed.' });
    } finally {
      setBusy(null);
    }
  }

  async function takeShot() {
    setBusy('shot');
    setMsg(null);
    try {
      const uri = await camera.current!.takePhoto();
      const face = await analyzeFacePhoto(uri);
      if (!face.liveness.live) {
        throw new FaceError('Live face not detected. The employee must stand in front of the camera themselves (no photos/screens).');
      }
      setShots((s) => [...s, face]);
    } catch (e: any) {
      setMsg({ tone: 'error', text: e instanceof FaceError ? e.message : e?.message || 'Could not read the photo.' });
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
      Alert.alert('Face registered', `${res.employee?.name} (${res.employee?.code}) can now punch on the kiosk.`);
      setEmp(null);
      setShots([]);
      setCode('');
      setDuplicate(null);
    } catch (e: any) {
      setMsg({ tone: 'error', text: e?.message || 'Could not save.' });
    } finally {
      setBusy(null);
    }
  }

  const capturing = !!emp && shots.length < SHOTS;

  return (
    <View style={[styles.root, { flexDirection: landscape ? 'row' : 'column' }]}>
      <View style={landscape ? { flex: 1 } : { height: Math.round(height * (compact ? 0.4 : 0.45)) }}>
        <FaceCamera
          ref={camera}
          hint={capturing ? `Photo ${shots.length + 1} of ${SHOTS}: ${SHOT_TIPS[shots.length]}` : emp ? 'All photos captured' : 'Enter the employee code'}
          busy={busy === 'shot'}
          guideColor={shots.length >= SHOTS ? colors.success : '#FFFFFF'}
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
          <Text style={[styles.title, compact && { fontSize: 21 }]}>Register a face</Text>
          <Button title="Back" variant="secondary" onPress={() => goBack('/kiosk')} />
        </View>

        <Card>
          <Text style={styles.label}>Employee code</Text>
          <View style={styles.codeRow}>
            <Text style={[styles.prefix, compact && { fontSize: 19 }]}>{kiosk?.code_prefix}</Text>
            <TextInput
              value={code}
              onChangeText={(t) => setCode(t.replace(/\s/g, '').toUpperCase())}
              keyboardType="number-pad"
              returnKeyType="search"
              inputAccessoryViewID={CODE_ACCESSORY_ID}
              style={[styles.codeInput, compact && { fontSize: 20 }]}
              placeholder="1001"
              placeholderTextColor="#9CA3AF"
              onSubmitEditing={lookup}
            />
            <Button title="Find" onPress={lookup} loading={busy === 'lookup'} disabled={!code.trim()} />
          </View>
        </Card>
        {Platform.OS === 'ios' ? (
          <InputAccessoryView nativeID={CODE_ACCESSORY_ID}>
            <View style={styles.accessory}>
              <Text style={styles.accessoryCode}>{kiosk?.code_prefix}{code}</Text>
              <Button title="Find" onPress={lookup} loading={busy === 'lookup'} disabled={!code.trim()} />
            </View>
          </InputAccessoryView>
        ) : null}

        {emp ? (
          <Card>
            <Text style={styles.empName}>{emp.employee.name}</Text>
            <Text style={styles.empMeta}>
              {emp.employee.code}{emp.employee.designation ? ` · ${emp.employee.designation}` : ''}{emp.employee.outlet ? ` · ${emp.employee.outlet}` : ''}
            </Text>
            {emp.enrolled ? (
              <Text style={styles.warn}>Already registered on {new Date(emp.enrolled_at!).toLocaleDateString('en-IN')}. Saving will replace the old face.</Text>
            ) : null}

            <View style={styles.shots}>
              {Array.from({ length: SHOTS }).map((_, i) => (
                <View key={i} style={[styles.shotSlot, compact && styles.shotSlotCompact]}>
                  {shots[i] ? <Image source={{ uri: shots[i].faceUri }} style={compact ? styles.shotImgCompact : styles.shotImg} /> : <Text style={styles.shotNum}>{i + 1}</Text>}
                </View>
              ))}
            </View>

            {capturing ? (
              <Button title={`Capture photo ${shots.length + 1}`} onPress={takeShot} loading={busy === 'shot'} large />
            ) : (
              <View style={{ gap: 10 }}>
                <Button title="Save face" onPress={save} loading={busy === 'save'} large />
                <Button title="Retake photos" variant="secondary" onPress={() => { setShots([]); setDuplicate(null); }} disabled={busy === 'save'} />
              </View>
            )}
          </Card>
        ) : null}

        {duplicate ? (
          <Card style={{ borderColor: colors.danger }}>
            <Text style={[styles.warn, { color: colors.danger }]}>{duplicate}</Text>
          </Card>
        ) : null}

        {msg ? <Text style={[styles.msg, { color: msg.tone === 'error' ? colors.danger : colors.success }]}>{msg.text}</Text> : null}

        <Text style={styles.help}>
          Tips: good, even lighting on the face; no cap, mask or sunglasses; only the employee in the frame.
          The employee must be physically present — photos and screens are rejected.
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  panel: { padding: 20, gap: 14 },
  panelCompact: { padding: 16, gap: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text },
  label: { fontSize: 14, fontWeight: '600', color: colors.muted, marginBottom: 6 },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  prefix: { fontSize: 22, fontWeight: '700', color: colors.muted },
  codeInput: {
    flex: 1, minWidth: 0, fontSize: 24, fontWeight: '700', color: colors.text, borderWidth: 1, borderColor: colors.border,
    borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.card,
  },
  accessory: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border,
  },
  accessoryCode: { fontSize: 20, fontWeight: '700', color: colors.text, letterSpacing: 2 },
  empName: { fontSize: 22, fontWeight: '800', color: colors.text },
  empMeta: { fontSize: 15, color: colors.muted, marginTop: 2 },
  warn: { color: colors.warning, fontWeight: '600', marginTop: 10, fontSize: 15 },
  shots: { flexDirection: 'row', gap: 12, marginVertical: 16 },
  shotSlot: {
    width: 76, height: 76, borderRadius: 38, backgroundColor: colors.primarySoft, alignItems: 'center',
    justifyContent: 'center', overflow: 'hidden',
  },
  shotImg: { width: 76, height: 76 },
  shotSlotCompact: { width: 64, height: 64, borderRadius: 32 },
  shotImgCompact: { width: 64, height: 64 },
  shotNum: { fontSize: 22, fontWeight: '800', color: colors.primary },
  msg: { fontSize: 15, fontWeight: '600' },
  help: { color: colors.muted, fontSize: 13, lineHeight: 19 },
});
