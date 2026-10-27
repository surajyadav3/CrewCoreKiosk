import React, { forwardRef, useEffect, useState } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, type TextInputProps, useWindowDimensions, View, type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, shadow } from '@/constants/theme';

/** Screen shape. `compact` means a phone (or a phone-sized webview) rather than a kiosk tablet. */
export function useLayout() {
  const { width, height } = useWindowDimensions();
  return { width, height, landscape: width > height, compact: Math.min(width, height) < 600 };
}

export function Button({
  title, onPress, variant = 'primary', disabled, loading, style, large, icon,
}: {
  title: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  large?: boolean;
}) {
  const bg = { primary: colors.primary, secondary: colors.primarySoft, danger: colors.danger, ghost: 'transparent' }[variant];
  const fg = variant === 'primary' || variant === 'danger' ? '#fff' : colors.primary;
  const { compact } = useLayout();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.btn,
        large && (compact ? styles.btnLargeCompact : styles.btnLarge),
        { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : (
        <View style={styles.btnRow}>
          {icon ? <Ionicons name={icon} size={large ? (compact ? 22 : 26) : 19} color={fg} /> : null}
          <Text style={[styles.btnText, large && (compact ? styles.btnTextLargeCompact : styles.btnTextLarge), { color: fg }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export const Field = forwardRef<TextInput, TextInputProps & { label: string }>(function Field(props, ref) {
  const { label, style, ...rest } = props;
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput ref={ref} placeholderTextColor={colors.faint} style={[styles.input, style]} {...rest} />
    </View>
  );
});

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function LiveClock({ color = colors.text, size = 40 }: { color?: string; size?: number }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase();
  const date = now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <View style={{ alignItems: 'center' }}>
      <Text style={{ color, fontSize: size, fontWeight: '800', letterSpacing: 0.5 }}>{time}</Text>
      <Text style={{ color, opacity: 0.75, fontSize: Math.max(14, size * 0.38), fontWeight: '500', textAlign: 'center' }}>{date}</Text>
    </View>
  );
}

export function fmt12(t?: string | null) {
  if (!t) return '—';
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** "2h 05m" from decimal hours. */
export function fmtHours(h?: number | null) {
  const mins = Math.max(0, Math.round((h || 0) * 60));
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}

/** "Tuesday, 27 October 2026" from an ISO date (YYYY-MM-DD). */
export function fmtDate(d?: string | null) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function initials(name?: string | null) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

const styles = StyleSheet.create({
  btnRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  btn: { paddingVertical: 14, paddingHorizontal: 20, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  btnLarge: { paddingVertical: 20, borderRadius: 16 },
  btnText: { fontSize: 16, fontWeight: '700' },
  btnTextLarge: { fontSize: 22 },
  btnLargeCompact: { paddingVertical: 16, borderRadius: 14 },
  btnTextLargeCompact: { fontSize: 19 },
  label: { fontSize: 14, fontWeight: '600', color: colors.muted, marginBottom: 6 },
  input: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 17,
    color: colors.text,
  },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 18, borderWidth: 1, borderColor: colors.border, ...shadow },
});
