import { useEffect } from 'react';
import { Platform } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

const TAG = 'crewcore-kiosk';

/**
 * Keeps the screen on while the kiosk screen is open.
 *
 * Replaces expo-keep-awake's useKeepAwake, which on the website throws
 * "The wake lock with tag … has not activated yet" when the screen closes
 * before the browser has granted the lock (or after it refused it). Here the
 * lock is released only if it is actually held, and failures are ignored:
 * a screen that may dim is no reason to crash the kiosk.
 *
 * Browsers also drop the lock whenever the tab is hidden, so on the website it
 * is requested again each time the kiosk tab comes back into view.
 */
export function useKioskKeepAwake() {
  useEffect(() => {
    let mounted = true;
    let held = false;

    const release = () => {
      if (!held) return;
      held = false;
      deactivateKeepAwake(TAG).catch(() => {});
    };

    const acquire = async () => {
      try {
        await activateKeepAwakeAsync(TAG);
        held = true;
      } catch {
        return; // No wake-lock support, tab hidden, or permission refused.
      }
      if (!mounted) release(); // The screen closed while the request was pending.
    };

    acquire();

    const web = Platform.OS === 'web' && typeof document !== 'undefined';
    const onVisibility = () => {
      if (mounted && document.visibilityState === 'visible') acquire();
    };
    if (web) document.addEventListener('visibilitychange', onVisibility);

    return () => {
      mounted = false;
      if (web) document.removeEventListener('visibilitychange', onVisibility);
      release();
    };
  }, []);
}
