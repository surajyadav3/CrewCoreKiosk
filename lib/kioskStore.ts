import * as SecureStore from 'expo-secure-store';

const TOKEN_KEY = 'kiosk_token';
const INFO_KEY = 'kiosk_info';

export type KioskInfo = {
  tenant_id: string;
  tenant_name: string;
  outlet_id: string;
  outlet_name: string;
  login_id: string;
  code_prefix: string;
};

export async function loadKiosk(): Promise<{ token: string | null; info: KioskInfo | null }> {
  try {
    const [token, raw] = await Promise.all([
      SecureStore.getItemAsync(TOKEN_KEY),
      SecureStore.getItemAsync(INFO_KEY),
    ]);
    return { token, info: raw ? (JSON.parse(raw) as KioskInfo) : null };
  } catch {
    return { token: null, info: null };
  }
}

export async function saveKiosk(token: string, info: KioskInfo) {
  await SecureStore.setItemAsync(TOKEN_KEY, token);
  await SecureStore.setItemAsync(INFO_KEY, JSON.stringify(info));
}

export async function saveKioskInfo(info: KioskInfo) {
  await SecureStore.setItemAsync(INFO_KEY, JSON.stringify(info));
}

export async function clearKiosk() {
  await Promise.all([
    SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {}),
    SecureStore.deleteItemAsync(INFO_KEY).catch(() => {}),
  ]);
}
