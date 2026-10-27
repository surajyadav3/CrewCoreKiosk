// Website version of kioskStore.ts — expo-secure-store has no web support, so
// the kiosk sign-in is kept in the browser's localStorage instead.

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
    const token = localStorage.getItem(TOKEN_KEY);
    const raw = localStorage.getItem(INFO_KEY);
    return { token, info: raw ? (JSON.parse(raw) as KioskInfo) : null };
  } catch {
    return { token: null, info: null };
  }
}

export async function saveKiosk(token: string, info: KioskInfo) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(INFO_KEY, JSON.stringify(info));
}

export async function saveKioskInfo(info: KioskInfo) {
  localStorage.setItem(INFO_KEY, JSON.stringify(info));
}

export async function clearKiosk() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(INFO_KEY);
  } catch {}
}
