import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as Device from 'expo-device';
import { ApiError, fetchSession, kioskLogin, kioskLogout } from '@/lib/api';
import { clearKiosk, loadKiosk, saveKiosk, saveKioskInfo, type KioskInfo } from '@/lib/kioskStore';

type Status = 'loading' | 'signedOut' | 'ready';

type KioskContextValue = {
  status: Status;
  token: string | null;
  kiosk: KioskInfo | null;
  maxAttempts: number;
  signIn: (loginId: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Call when an API call comes back 401 — the token was revoked (password reset / signed out elsewhere). */
  handleUnauthorized: () => Promise<void>;
};

const KioskContext = createContext<KioskContextValue | null>(null);

export function KioskProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [token, setToken] = useState<string | null>(null);
  const [kiosk, setKiosk] = useState<KioskInfo | null>(null);
  const [maxAttempts, setMaxAttempts] = useState(3);

  const reset = useCallback(async () => {
    await clearKiosk();
    setToken(null);
    setKiosk(null);
    setStatus('signedOut');
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await loadKiosk();
      if (!saved.token) {
        setStatus('signedOut');
        return;
      }
      setToken(saved.token);
      setKiosk(saved.info);
      try {
        const s = await fetchSession(saved.token);
        setKiosk(s.kiosk);
        setMaxAttempts(s.settings.max_attempts);
        await saveKioskInfo(s.kiosk);
        setStatus('ready');
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          await reset();
        } else {
          // Offline at boot — keep the saved kiosk; punches will report the network error.
          setStatus(saved.info ? 'ready' : 'signedOut');
        }
      }
    })();
  }, [reset]);

  const signIn = useCallback(async (loginId: string, password: string) => {
    const label = [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') || 'Kiosk device';
    const res = await kioskLogin(loginId.trim(), password, label);
    await saveKiosk(res.token, res.kiosk);
    setToken(res.token);
    setKiosk(res.kiosk);
    try {
      const s = await fetchSession(res.token);
      setMaxAttempts(s.settings.max_attempts);
    } catch {}
    setStatus('ready');
  }, []);

  const signOut = useCallback(async () => {
    if (token) await kioskLogout(token).catch(() => {});
    await reset();
  }, [token, reset]);

  const value = useMemo(
    () => ({ status, token, kiosk, maxAttempts, signIn, signOut, handleUnauthorized: reset }),
    [status, token, kiosk, maxAttempts, signIn, signOut, reset]
  );

  return <KioskContext.Provider value={value}>{children}</KioskContext.Provider>;
}

export function useKiosk() {
  const ctx = useContext(KioskContext);
  if (!ctx) throw new Error('useKiosk must be used inside KioskProvider');
  return ctx;
}
