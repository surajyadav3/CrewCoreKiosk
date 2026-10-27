import { ActivityIndicator, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useKiosk } from '@/context/KioskContext';
import { colors } from '@/constants/theme';

export default function Index() {
  const { status } = useKiosk();
  if (status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }
  return <Redirect href={status === 'ready' ? '/kiosk' : '/login'} />;
}
