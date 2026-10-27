import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { colors } from '@/constants/theme';

export type FaceCameraHandle = {
  /** Takes a full-resolution photo; resolves to its local URI. */
  takePhoto: () => Promise<string>;
};

type Props = {
  /** Colour of the face guide — e.g. green on success, red on failure. */
  guideColor?: string;
  hint?: string;
  busy?: boolean;
};

/** Always-on front camera with an oval face guide. */
export const FaceCamera = forwardRef<FaceCameraHandle, Props>(function FaceCamera({ guideColor = '#FFFFFF', hint, busy }, ref) {
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  // Set on every branch: react-native-web only starts measuring a view when it mounts with onLayout,
  // and React reuses this root view as the permission check resolves.
  const onLayout = (e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });

  useImperativeHandle(ref, () => ({
    async takePhoto() {
      if (!camera.current || !ready) throw new Error('Camera is still starting. Try again in a moment.');
      const photo = await camera.current.takePictureAsync({ quality: 0.85, skipProcessing: false, shutterSound: false });
      if (!photo?.uri) throw new Error('Could not take a photo. Please try again.');
      return photo.uri;
    },
  }), [ready]);

  if (!permission) {
    return <View style={[styles.fill, styles.center]} onLayout={onLayout}><ActivityIndicator color="#fff" /></View>;
  }
  if (!permission.granted) {
    return (
      <View style={[styles.fill, styles.center, { padding: 20 }]} onLayout={onLayout}>
        <Text style={styles.permTitle}>Camera access needed</Text>
        <Text style={styles.permBody}>The kiosk needs the camera to verify faces.</Text>
        <Pressable style={styles.permBtn} onPress={requestPermission}>
          <Text style={styles.permBtnText}>Allow camera</Text>
        </Pressable>
      </View>
    );
  }

  // Size the oval from the camera box so it fits short phone layouts too, leaving room for the hint below it.
  const ovalW = box ? Math.max(120, Math.min(box.w * 0.58, 340, (box.h - (hint ? 96 : 32)) * OVAL_RATIO)) : undefined;
  const compact = !!box && (box.w < 420 || box.h < 420);

  return (
    <View style={styles.fill} onLayout={onLayout}>
      <CameraView
        ref={camera}
        style={StyleSheet.absoluteFill}
        facing="front"
        animateShutter={false}
        onCameraReady={() => setReady(true)}
      />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
        <View style={[styles.oval, { borderColor: guideColor }, ovalW ? { width: ovalW } : null, hint ? { marginBottom: compact ? 44 : 56 } : null]} />
        {hint ? (
          <View style={[styles.hintPill, compact && styles.hintPillCompact]}>
            {busy ? <ActivityIndicator color="#fff" size="small" style={{ marginRight: 8 }} /> : null}
            <Text style={[styles.hintText, compact && { fontSize: 15 }]}>{hint}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
});

const OVAL_RATIO = 0.78;

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center' },
  oval: {
    width: '58%',
    maxWidth: 340,
    aspectRatio: OVAL_RATIO,
    // A true ellipse on web; native has no percentage radius, so it gets a stadium.
    borderRadius: Platform.OS === 'web' ? ('50%' as any) : 999,
    borderWidth: 3,
  },
  hintPill: {
    position: 'absolute',
    bottom: 24,
    maxWidth: '92%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.overlay,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  hintPillCompact: { bottom: 12, paddingHorizontal: 14, paddingVertical: 8 },
  hintText: { color: '#fff', fontSize: 17, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  permTitle: { color: '#fff', fontSize: 22, fontWeight: '700', marginBottom: 8, textAlign: 'center' },
  permBody: { color: '#ddd', fontSize: 16, textAlign: 'center', marginBottom: 20 },
  permBtn: { backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 12 },
  permBtnText: { color: '#fff', fontSize: 17, fontWeight: '700' },
});
