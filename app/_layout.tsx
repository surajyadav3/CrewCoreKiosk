import { Pressable, Text, View } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KioskProvider } from '@/context/KioskContext';
import { colors } from '@/constants/theme';
import '@/lib/webAlert';

/** A render error would otherwise close the app in release builds — show a retry screen instead. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: colors.bg }}>
      <Text style={{ fontSize: 24, fontWeight: '800', color: colors.text, marginBottom: 8 }}>Something went wrong</Text>
      <Text style={{ fontSize: 16, color: colors.muted, textAlign: 'center', marginBottom: 24 }}>{error.message}</Text>
      <Pressable onPress={retry} style={{ backgroundColor: colors.primary, paddingHorizontal: 28, paddingVertical: 14, borderRadius: 12 }}>
        <Text style={{ color: '#fff', fontSize: 17, fontWeight: '700' }}>Try again</Text>
      </Pressable>
    </View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <KioskProvider>
        <StatusBar hidden />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: 'fade' }} />
      </KioskProvider>
    </SafeAreaProvider>
  );
}
