import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useKioskKeepAwake } from '@/lib/keepAwake';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { FaceCamera, type FaceCameraHandle } from '@/components/FaceCamera';
import { Button, Field, LiveClock, fmt12, fmtDate, fmtHours, initials, useLayout } from '@/components/ui';
import { useKiosk } from '@/context/KioskContext';
import { ApiError, punch, type PunchResult } from '@/lib/api';
import { analyzeFacePhoto, clearFacePhotoCache, FaceError, type FaceAnalysis } from '@/lib/face/pipeline';
import { getFaceModels } from '@/lib/face/models';
import { colors, shadow } from '@/constants/theme';

type Phase =
  | { kind: 'idle'; notice?: string }
  | { kind: 'capturing' }
  | { kind: 'verifying'; face: FaceAnalysis }
  | { kind: 'result'; res: PunchResult; closeMs: number };

type Recent = { name: string; type: 'in' | 'out'; time: string };

type IconName = React.ComponentProps<typeof Ionicons>['name'];

// How long a result stays on screen before the kiosk resets for the next person.
const CLOSE_SUCCESS_MS = 8000;
const CLOSE_FAILURE_MS = 9000;
// A kiosk runs for days: none of these steps may hang it.
const PHOTO_TIMEOUT_MS = 12_000;
const ANALYZE_TIMEOUT_MS = 20_000;
const ENGINE_RETRY_MS = 15_000;
// The employee-code form closes itself if nobody uses it.
const CODE_FORM_IDLE_MS = 60_000;

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimeoutError(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export default function KioskScreen() {
  useKioskKeepAwake();
  const { kiosk, token, handleUnauthorized, status } = useKiosk();
  const { landscape, compact } = useLayout();
  // Keeps the header and buttons clear of notches and the home indicator.
  const insets = useSafeAreaInsets();
  const camera = useRef<FaceCameraHandle>(null);

  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [engine, setEngine] = useState<'loading' | 'ready' | 'error'>('loading');
  const [recent, setRecent] = useState<Recent[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped to restart the camera: after the app comes back to the front, or a photo hangs.
  const [cameraKey, setCameraKey] = useState(0);
  // Set after a face-only miss: the employee types their code and the face is checked against them alone.
  const [codeMode, setCodeMode] = useState(false);
  const [code, setCode] = useState('');

  // Load the face models up front so the first punch isn't slow, and keep
  // retrying if that fails (no internet at boot on web, a busy device).
  const loadEngine = useCallback(() => {
    setEngine('loading');
    getFaceModels().then(() => setEngine('ready')).catch((e) => {
      console.error('[Kiosk] model load failed', e);
      setEngine('error');
    });
  }, []);
  useEffect(loadEngine, [loadEngine]);
  // Photos left in the cache by earlier sessions would otherwise fill the tablet.
  useEffect(() => { clearFacePhotoCache().catch(() => {}); }, []);
  useEffect(() => {
    if (engine !== 'error') return;
    const t = setTimeout(loadEngine, ENGINE_RETRY_MS);
    return () => clearTimeout(t);
  }, [engine, loadEngine]);

  // The camera is often dead after the screen sleeps or the app is in the
  // background, without telling us; start a fresh one whenever we're back.
  useEffect(() => {
    let last = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && last !== 'active') setCameraKey((k) => k + 1);
      last = next;
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!codeMode || phase.kind !== 'idle') return;
    const t = setTimeout(() => { setCodeMode(false); setCode(''); }, CODE_FORM_IDLE_MS);
    return () => clearTimeout(t);
  }, [codeMode, phase, code]);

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

  const showResult = (res: PunchResult) => {
    const closeMs = res.ok ? CLOSE_SUCCESS_MS : CLOSE_FAILURE_MS;
    setPhase({ kind: 'result', res, closeMs });
    resetIn(closeMs);
  };

  // ---- Tap: capture the face, then the server works out who it is ---------
  const capture = async () => {
    if (engine !== 'ready' || !token) return;
    const typedCode = codeMode ? code.trim().toUpperCase() : '';
    if (codeMode && !typedCode) {
      setPhase({ kind: 'idle', notice: 'Type your employee code first, e.g. SUMN1005.' });
      return;
    }
    clearTimer();
    setPhase({ kind: 'capturing' });
    let face: FaceAnalysis;
    try {
      if (!camera.current) throw new Error('Camera is still starting. Try again in a moment.');
      const uri = await withTimeout(camera.current.takePhoto(), PHOTO_TIMEOUT_MS, 'The camera stopped responding. It is restarting — try again in a moment.');
      face = await withTimeout(analyzeFacePhoto(uri), ANALYZE_TIMEOUT_MS, 'Reading the photo took too long. Please try again.');
    } catch (e: any) {
      const msg = e instanceof FaceError ? e.message : (e?.message || 'Could not read the photo. Please try again.');
      if (!(e instanceof FaceError)) console.error('[Kiosk] capture failed', e);
      if (e instanceof TimeoutError) setCameraKey((k) => k + 1);
      setPhase({ kind: 'idle', notice: msg });
      resetIn(6000);
      return;
    }

    setPhase({ kind: 'verifying', face });
    try {
      const res = await punch(token, {
        embedding: face.embedding,
        liveness: face.liveness,
        photo: face.photoBase64,
        ...(typedCode ? { code: typedCode } : {}),
      });
      if (res.ok || typedCode) {
        setCodeMode(false);
        setCode('');
      }
      if (res.ok && res.punch && res.employee) {
        const entry = { name: res.employee.name, type: res.punch.type, time: res.punch.time };
        setRecent((r) => [entry, ...r].slice(0, 5));
      }
      showResult(res);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 401) {
        await handleUnauthorized();
        return;
      }
      showResult({ ok: false, result: 'face_mismatch', message: e?.message || 'Something went wrong. Please try again.' });
    }
  };

  const done = () => { clearTimer(); setPhase({ kind: 'idle' }); };
  const startCodeMode = () => { clearTimer(); setCode(''); setCodeMode(true); setPhase({ kind: 'idle' }); };
  const cancelCodeMode = () => { setCodeMode(false); setCode(''); };

  // ---- Render -------------------------------------------------------------
  const busy = phase.kind === 'capturing' || phase.kind === 'verifying';
  const guideColor =
    phase.kind === 'result' ? (phase.res.ok ? colors.success : colors.danger)
      : phase.kind === 'verifying' ? colors.success
        : '#FFFFFF';
  const hint =
    engine === 'loading' ? 'Starting face engine…'
      : engine === 'error' ? 'Face engine failed to load'
        : phase.kind === 'capturing' ? 'Hold still…'
          : phase.kind === 'verifying' ? 'Verifying your face…'
            : 'Fit your face inside the oval';
  const gutter = compact ? 12 : 20;

  return (
    <View style={styles.root}>
      <Header
        outlet={kiosk?.outlet_name || 'Outlet'}
        company={kiosk?.tenant_name || ''}
        compact={compact}
        padTop={insets.top}
        padX={gutter}
      />

      <View style={[styles.main, { flexDirection: landscape ? 'row' : 'column', padding: gutter, gap: gutter, paddingBottom: gutter + insets.bottom }]}>
        <View style={[styles.cameraCard, landscape ? { flex: 1.2 } : { flex: 1, minHeight: 220 }]}>
          <FaceCamera key={cameraKey} ref={camera} guideColor={guideColor} hint={hint} busy={busy || engine === 'loading'} />
        </View>

        <View style={[styles.panel, landscape ? { flex: 1, maxWidth: 520 } : { flexShrink: 1 }, compact && styles.panelCompact]}>
          <ScrollView
            style={landscape ? { flex: 1 } : undefined}
            contentContainerStyle={[styles.panelContent, landscape && { flexGrow: 1, justifyContent: 'center' }]}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            <LiveClock size={compact ? 34 : 46} />

            {phase.kind === 'idle' && phase.notice ? (
              <Banner tone="warning" icon="information-circle" text={phase.notice} />
            ) : null}
            {engine === 'error' ? (
              <Banner tone="danger" icon="alert-circle" text="The face engine failed to load. Retrying automatically — check the internet if this stays." />
            ) : null}

            {codeMode ? (
              <View style={styles.codeForm}>
                <Field
                  label="Your employee code"
                  value={code}
                  onChangeText={setCode}
                  placeholder="e.g. SUMN1005"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  autoFocus
                  returnKeyType="go"
                  onSubmitEditing={capture}
                  style={{ fontSize: 20, fontWeight: '700', letterSpacing: 1 }}
                />
                <Text style={styles.codeHint}>Then look at the camera and tap the button. Your face is checked against your own registration.</Text>
              </View>
            ) : null}

            <Button
              title={phase.kind === 'verifying' ? 'Verifying…' : phase.kind === 'capturing' ? 'Capturing…' : codeMode ? 'Punch with my code' : 'Punch In / Out'}
              icon="scan-outline"
              onPress={capture}
              large
              loading={busy}
              disabled={engine !== 'ready'}
              style={{ alignSelf: 'stretch' }}
            />
            {codeMode && !busy ? (
              <Button title="Cancel" variant="ghost" onPress={cancelCodeMode} style={{ alignSelf: 'stretch' }} />
            ) : null}

            <Steps compact={compact} />
            <Text style={[styles.photoTip, compact && { fontSize: 12 }]}>
              Stand in good light with a plain background. Nothing covering your face: no mask, sunglasses or hand.
            </Text>

            {recent.length ? <RecentList items={landscape ? recent : recent.slice(0, 1)} /> : null}
          </ScrollView>
        </View>
      </View>

      {phase.kind === 'result' ? (
        <ResultSheet
          res={phase.res}
          closeMs={phase.closeMs}
          onDone={done}
          // A face-only miss offers the code check, which accepts a face that has changed a lot.
          onUseCode={!phase.res.ok && phase.res.result === 'face_mismatch' && !phase.res.employee ? startCodeMode : undefined}
          compact={compact}
          insets={insets}
        />
      ) : null}
    </View>
  );
}

// ---- Header ---------------------------------------------------------------

function Header({ outlet, company, compact, padTop, padX }: {
  outlet: string; company: string; compact: boolean; padTop: number; padX: number;
}) {
  return (
    <View style={[styles.header, { paddingTop: padTop + (compact ? 10 : 14), paddingHorizontal: padX }]}>
      <Image source={require('../assets/icon.png')} style={[styles.logo, compact && styles.logoCompact]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.outlet, compact && { fontSize: 17 }]} numberOfLines={1}>{outlet}</Text>
        <Text style={styles.company} numberOfLines={1}>{company ? (compact ? company : `${company} · Face attendance`) : 'Face attendance'}</Text>
      </View>
      <HeaderAction icon="person-add-outline" label="Register" onPress={() => router.push('/manager/enroll')} />
      <HeaderAction icon="settings-outline" label="Tools" onPress={() => router.push('/manager')} />
    </View>
  );
}

function HeaderAction({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.headerAction, pressed && { backgroundColor: colors.primarySoft }]}
    >
      <Ionicons name={icon} size={21} color={colors.primary} />
      <Text style={styles.headerActionText}>{label}</Text>
    </Pressable>
  );
}

// ---- Idle panel pieces ----------------------------------------------------

function Banner({ tone, icon, text }: { tone: 'warning' | 'danger' | 'info'; icon: IconName; text: string }) {
  const fg = { warning: colors.warning, danger: colors.danger, info: colors.info }[tone];
  const bg = { warning: colors.warningSoft, danger: colors.dangerSoft, info: colors.infoSoft }[tone];
  return (
    <View style={[styles.banner, { backgroundColor: bg }]}>
      <Ionicons name={icon} size={20} color={fg} style={{ marginTop: 1 }} />
      <Text style={styles.bannerText}>{text}</Text>
    </View>
  );
}

function Steps({ compact }: { compact: boolean }) {
  const steps = ['Face inside the oval', 'Tap Punch In / Out', 'Check your details'];
  return (
    <View style={styles.steps}>
      {steps.map((s, i) => (
        <View key={s} style={styles.step}>
          <View style={styles.stepNum}><Text style={styles.stepNumText}>{i + 1}</Text></View>
          <Text style={[styles.stepText, compact && { fontSize: 12 }]} numberOfLines={2}>{s}</Text>
        </View>
      ))}
    </View>
  );
}

function RecentList({ items }: { items: Recent[] }) {
  return (
    <View style={styles.recent}>
      <Text style={styles.sectionLabel}>Recent at this kiosk</Text>
      {items.map((r, i) => (
        <View key={`${r.name}-${r.time}-${i}`} style={[styles.recentRow, i > 0 && styles.rowDivider]}>
          <View style={styles.avatarSm}><Text style={styles.avatarSmText}>{initials(r.name)}</Text></View>
          <Text style={styles.recentName} numberOfLines={1}>{r.name}</Text>
          <TypeTag type={r.type} />
          <Text style={styles.recentTime}>{fmt12(r.time)}</Text>
        </View>
      ))}
    </View>
  );
}

function TypeTag({ type }: { type: 'in' | 'out' }) {
  const isIn = type === 'in';
  return (
    <View style={[styles.tag, { backgroundColor: isIn ? colors.successSoft : colors.primarySoft }]}>
      <Text style={[styles.tagText, { color: isIn ? colors.success : colors.primary }]}>{isIn ? 'IN' : 'OUT'}</Text>
    </View>
  );
}

// ---- Result sheet ---------------------------------------------------------

/** Seconds left until `ms` from when the component mounted. */
function useCountdown(ms: number) {
  const [end] = useState(() => Date.now() + ms);
  const [left, setLeft] = useState(Math.ceil(ms / 1000));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 250);
    return () => clearInterval(t);
  }, [end]);
  return left;
}

function ResultSheet({ res, closeMs, onDone, onUseCode, compact, insets }: {
  res: PunchResult; closeMs: number; onDone: () => void; onUseCode?: () => void;
  compact: boolean; insets: { top: number; bottom: number };
}) {
  const closesIn = useCountdown(closeMs);
  const pad = compact ? 12 : 24;
  return (
    <View style={[styles.backdrop, { paddingTop: pad + insets.top, paddingBottom: pad + insets.bottom, paddingHorizontal: pad }]}>
      <View style={styles.sheet}>
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator={false} bounces={false}>
          {res.ok && res.punch && res.employee ? <SuccessBody res={res} compact={compact} /> : <FailureBody res={res} compact={compact} />}
        </ScrollView>
        <View style={styles.sheetFooter}>
          <Button title={res.ok ? 'Done' : 'Try again'} onPress={onDone} style={{ alignSelf: 'stretch' }} />
          {onUseCode ? (
            <Button title="Punch with my employee code" icon="keypad-outline" variant="secondary" onPress={onUseCode} style={{ alignSelf: 'stretch' }} />
          ) : null}
          <Text style={styles.closesIn}>Closes automatically in {closesIn}s</Text>
        </View>
      </View>
    </View>
  );
}

function SuccessBody({ res, compact }: { res: PunchResult; compact: boolean }) {
  const p = res.punch!;
  const emp = res.employee!;
  const isIn = p.type === 'in';
  const accent = isIn ? colors.success : colors.primary;
  const soft = isIn ? colors.successSoft : colors.primarySoft;
  const firstName = emp.name.split(' ')[0] || emp.name;
  const sessions = toSessions(res.today || []);
  const lastOut = [...(res.today || [])].reverse().find((t) => t.type === 'out');

  return (
    <View>
      <View style={[styles.hero, { backgroundColor: soft }, compact && styles.heroCompact]}>
        <View style={[styles.heroIcon, { backgroundColor: accent }, compact && styles.heroIconCompact]}>
          <Ionicons name={isIn ? 'log-in-outline' : 'log-out-outline'} size={compact ? 30 : 38} color="#fff" />
        </View>
        <Text style={[styles.heroLabel, { color: accent }]}>{isIn ? 'CLOCKED IN' : 'CLOCKED OUT'}</Text>
        <Text style={[styles.heroTime, compact && { fontSize: 34 }]}>{fmt12(p.time)}</Text>
        <Text style={styles.heroDate}>{fmtDate(p.date)}</Text>
      </View>

      <View style={[styles.sheetBody, compact && styles.sheetBodyCompact]}>
        <Text style={styles.greeting}>
          {isIn ? `Welcome, ${firstName}! Have a great shift.` : `Thank you, ${firstName}! See you next time.`}
        </Text>

        <EmployeeRow emp={emp} />

        <View style={styles.stats}>
          {isIn ? (
            <>
              <Stat compact={compact}
                label="Arrival"
                value={p.status === 'Late' ? 'Late' : 'On time'}
                color={p.status === 'Late' ? colors.warning : colors.success}
              />
              <Stat compact={compact} label="First in" value={fmt12(p.first_in || p.time)} />
              <Stat compact={compact} label="Punches" value={String((res.today || []).length || 1)} />
            </>
          ) : (
            <>
              <Stat compact={compact} label="Worked" value={fmtHours(p.total_hours)} color={colors.primary} />
              <Stat compact={compact} label="First in" value={fmt12(p.first_in)} />
              <Stat compact={compact} label="Out at" value={fmt12(lastOut?.time || p.time)} />
            </>
          )}
        </View>

        {sessions.length ? (
          <View style={styles.sessions}>
            <Text style={styles.sectionLabel}>Today's sessions</Text>
            {sessions.map((s, i) => (
              <View key={i} style={[styles.sessionRow, i > 0 && styles.rowDivider]}>
                <Text style={styles.sessionNo}>{i + 1}</Text>
                <Text style={styles.sessionTimes}>
                  {fmt12(s.in)}  →  {s.out ? fmt12(s.out) : 'now'}
                </Text>
                {s.out ? (
                  <Text style={styles.sessionDur}>{fmtHours(s.mins / 60)}</Text>
                ) : (
                  <View style={[styles.tag, { backgroundColor: colors.successSoft }]}>
                    <Text style={[styles.tagText, { color: colors.success }]}>ON SHIFT</Text>
                  </View>
                )}
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.noteRow}>
          <Ionicons name="notifications-outline" size={16} color={colors.muted} />
          <Text style={styles.noteText}>A confirmation was sent to your CrewCore app.</Text>
        </View>
      </View>
    </View>
  );
}

const FAILURE: Record<string, { title: string; icon: IconName; tone: 'warning' | 'danger'; tips?: string[] }> = {
  face_mismatch: {
    title: 'Face not recognised', icon: 'scan-outline', tone: 'danger',
    tips: ['Look straight at the camera', 'Make sure your face is well lit', 'Remove mask, cap or sunglasses', 'Keep only one face in the oval'],
  },
  code_not_found: { title: 'Employee code not found', icon: 'help-circle-outline', tone: 'danger' },
  spoof: {
    title: 'Live face not detected', icon: 'eye-off-outline', tone: 'danger',
    tips: ['Stand in front of the camera yourself', 'Photos and screens are not accepted', 'Hold still for a moment when you tap'],
  },
  not_enrolled: { title: 'Face not registered', icon: 'person-add-outline', tone: 'warning' },
  locked: { title: 'Too many attempts', icon: 'lock-closed-outline', tone: 'danger' },
  already_punched: { title: 'Already punched', icon: 'time-outline', tone: 'warning' },
};

function FailureBody({ res, compact }: { res: PunchResult; compact: boolean }) {
  const f = FAILURE[res.result] || FAILURE.face_mismatch;
  const fg = f.tone === 'warning' ? colors.warning : colors.danger;
  const soft = f.tone === 'warning' ? colors.warningSoft : colors.dangerSoft;
  const last = res.last_punch;
  const title = res.result === 'already_punched' && last ? `Already punched ${last.type === 'in' ? 'IN' : 'OUT'}` : f.title;

  return (
    <View>
      <View style={[styles.hero, { backgroundColor: soft }, compact && styles.heroCompact]}>
        <View style={[styles.heroIcon, { backgroundColor: fg }, compact && styles.heroIconCompact]}>
          <Ionicons name={f.icon} size={compact ? 30 : 38} color="#fff" />
        </View>
        <Text style={[styles.heroTitle, { color: fg }, compact && { fontSize: 22 }]}>{title}</Text>
      </View>

      <View style={[styles.sheetBody, compact && styles.sheetBodyCompact]}>
        {res.employee ? <EmployeeRow emp={res.employee} /> : null}
        {res.message ? <Text style={styles.failMsg}>{res.message}</Text> : null}

        {res.result === 'already_punched' && last ? (
          <RetryCountdown seconds={res.retry_in_seconds ?? 0} next={last.type === 'in' ? 'OUT' : 'IN'} />
        ) : null}

        {typeof res.attempts_left === 'number' && res.attempts_left > 0 ? (
          <Banner tone="info" icon="refresh-outline" text={`${res.attempts_left} attempt${res.attempts_left === 1 ? '' : 's'} left before HR is notified.`} />
        ) : null}

        {f.tips ? (
          <View style={styles.tips}>
            <Text style={styles.sectionLabel}>Tips</Text>
            {f.tips.map((t) => (
              <View key={t} style={styles.tipRow}>
                <Ionicons name="checkmark-circle-outline" size={18} color={colors.primary} />
                <Text style={styles.tipText}>{t}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function RetryCountdown({ seconds, next }: { seconds: number; next: 'IN' | 'OUT' }) {
  const left = useCountdown(seconds * 1000);
  const ready = left <= 0;
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  return (
    <View style={[styles.retry, { backgroundColor: ready ? colors.successSoft : colors.infoSoft }]}>
      <Ionicons name={ready ? 'checkmark-circle' : 'hourglass-outline'} size={22} color={ready ? colors.success : colors.info} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.retryTitle, { color: ready ? colors.success : colors.info }]}>
          {ready ? `You can punch ${next} now` : `You can punch ${next} in ${mm}:${ss}`}
        </Text>
        {!ready ? <Text style={styles.retrySub}>Wait for the timer, then tap Punch In / Out again.</Text> : null}
      </View>
    </View>
  );
}

function EmployeeRow({ emp }: { emp: NonNullable<PunchResult['employee']> }) {
  const sub = [emp.code, emp.designation].filter(Boolean).join(' · ');
  return (
    <View style={styles.empRow}>
      <View style={styles.avatar}><Text style={styles.avatarText}>{initials(emp.name)}</Text></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.empName} numberOfLines={1}>{emp.name}</Text>
        {sub ? <Text style={styles.empSub} numberOfLines={1}>{sub}</Text> : null}
        {emp.department ? <Text style={styles.empDept} numberOfLines={1}>{emp.department}</Text> : null}
      </View>
    </View>
  );
}

function Stat({ label, value, color, compact }: { label: string; value: string; color?: string; compact?: boolean }) {
  return (
    <View style={[styles.stat, compact && { paddingHorizontal: 8 }]}>
      <Text style={styles.statLabel} numberOfLines={1}>{label}</Text>
      <Text style={[styles.statValue, compact && { fontSize: 15 }, color ? { color } : null]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

/** Pairs the day's punches into in → out sessions. */
function toSessions(punches: { type: 'in' | 'out'; time: string }[]) {
  const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const out: { in: string; out: string | null; mins: number }[] = [];
  for (const p of punches) {
    if (p.type === 'in') out.push({ in: p.time, out: null, mins: 0 });
    else {
      const open = out[out.length - 1];
      if (open && !open.out) {
        open.out = p.time;
        open.mins = (toMin(p.time) - toMin(open.in) + 1440) % 1440;
      }
    }
  }
  return out;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 10,
    backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  logo: { width: 40, height: 40, borderRadius: 10 },
  logoCompact: { width: 34, height: 34, borderRadius: 9 },
  outlet: { fontSize: 19, fontWeight: '800', color: colors.text },
  company: { fontSize: 13, color: colors.muted, fontWeight: '500', marginTop: 1 },
  headerAction: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, minWidth: 56 },
  headerActionText: { fontSize: 11, fontWeight: '700', color: colors.primary, marginTop: 2 },

  main: { flex: 1 },
  cameraCard: { borderRadius: 20, overflow: 'hidden', backgroundColor: '#000', ...shadow },
  panel: {
    backgroundColor: colors.card, borderRadius: 20, borderWidth: 1, borderColor: colors.border, ...shadow,
  },
  panelCompact: { borderRadius: 16 },
  panelContent: { padding: 18, gap: 14, alignItems: 'stretch' },

  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
  bannerText: { color: colors.text, fontSize: 15, fontWeight: '600', flex: 1, lineHeight: 20 },

  steps: { flexDirection: 'row', gap: 8 },
  step: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepNum: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  stepNumText: { fontSize: 12, fontWeight: '800', color: colors.primary },
  stepText: { fontSize: 13, color: colors.muted, fontWeight: '600', flex: 1, lineHeight: 16 },

  sectionLabel: { fontSize: 12, fontWeight: '800', color: colors.muted, letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 6 },
  recent: { borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: 12 },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.divider },
  recentName: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  recentTime: { fontSize: 14, color: colors.muted, fontWeight: '600', minWidth: 68, textAlign: 'right' },
  avatarSm: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  avatarSmText: { fontSize: 12, fontWeight: '800', color: colors.primary },
  tag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  tagText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4 },

  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.backdrop, alignItems: 'center', justifyContent: 'center' },
  sheet: { width: '100%', maxWidth: 520, maxHeight: '100%', backgroundColor: colors.card, borderRadius: 22, overflow: 'hidden', ...shadow },
  sheetFooter: { padding: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.divider, gap: 8 },
  closesIn: { textAlign: 'center', fontSize: 13, color: colors.faint, fontWeight: '500' },

  hero: { alignItems: 'center', paddingTop: 26, paddingBottom: 20, paddingHorizontal: 20 },
  heroCompact: { paddingTop: 18, paddingBottom: 14 },
  heroIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  heroIconCompact: { width: 56, height: 56, borderRadius: 28, marginBottom: 8 },
  heroLabel: { fontSize: 14, fontWeight: '800', letterSpacing: 1.4 },
  heroTime: { fontSize: 42, fontWeight: '800', color: colors.text, marginTop: 2 },
  heroDate: { fontSize: 15, color: colors.textSoft, fontWeight: '500', textAlign: 'center' },
  heroTitle: { fontSize: 26, fontWeight: '800', textAlign: 'center' },

  sheetBody: { padding: 20, gap: 14 },
  sheetBodyCompact: { padding: 16, gap: 12 },
  greeting: { fontSize: 17, fontWeight: '700', color: colors.text, textAlign: 'center' },

  empRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, backgroundColor: colors.bg },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 17, fontWeight: '800', color: '#fff' },
  empName: { fontSize: 18, fontWeight: '800', color: colors.text },
  empSub: { fontSize: 14, color: colors.textSoft, fontWeight: '600', marginTop: 1 },
  empDept: { fontSize: 13, color: colors.muted, marginTop: 1 },

  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 10 },
  statLabel: { fontSize: 12, color: colors.muted, fontWeight: '600' },
  statValue: { fontSize: 17, color: colors.text, fontWeight: '800', marginTop: 2 },

  sessions: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, paddingBottom: 4 },
  sessionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  sessionNo: { width: 20, fontSize: 13, fontWeight: '800', color: colors.faint },
  sessionTimes: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  sessionDur: { fontSize: 14, fontWeight: '700', color: colors.muted },

  noteRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  noteText: { fontSize: 13, color: colors.muted },

  codeForm: { alignSelf: 'stretch' },
  photoTip: { fontSize: 13, color: colors.muted, lineHeight: 18, textAlign: 'center' },
  codeHint: { fontSize: 13, color: colors.textSoft, marginTop: -6, lineHeight: 18 },
  failMsg: { fontSize: 16, color: colors.textSoft, textAlign: 'center', lineHeight: 23 },
  retry: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 14 },
  retryTitle: { fontSize: 17, fontWeight: '800' },
  retrySub: { fontSize: 13, color: colors.textSoft, marginTop: 2 },
  tips: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, gap: 6 },
  tipRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tipText: { fontSize: 15, color: colors.text, flex: 1 },
});
