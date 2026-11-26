import { supabase } from '@/lib/supabase';
import type { KioskInfo } from '@/lib/kioskStore';

export class ApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

// A kiosk on flaky Wi-Fi must never sit on "Verifying…" forever.
const REQUEST_TIMEOUT_MS = 30_000;

async function invoke<T>(fn: string, body: Record<string, unknown>, kioskToken?: string | null): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ApiError('The server took too long to answer. Check the Wi-Fi and try again.')),
      REQUEST_TIMEOUT_MS,
    );
  });
  const { data, error } = await Promise.race([
    supabase.functions.invoke(fn, {
      body,
      headers: kioskToken ? { 'x-kiosk-token': kioskToken } : {},
    }),
    timeout,
  ]).finally(() => clearTimeout(timer));
  if (error) {
    const ctx: any = (error as any).context;
    let message = error.message || 'Something went wrong.';
    let status: number | undefined;
    if (ctx && typeof ctx.status === 'number') {
      status = ctx.status;
      try {
        const parsed = await ctx.clone().json();
        message = parsed?.error || parsed?.message || message;
      } catch {}
    } else if ((error as any).name === 'FunctionsFetchError') {
      message = 'No internet connection. Please check the Wi-Fi and try again.';
    }
    throw new ApiError(message, status);
  }
  return data as T;
}

// ---------------------------------------------------------------------------

export type LoginResponse = { token: string; kiosk: KioskInfo };

export function kioskLogin(loginId: string, password: string, deviceLabel: string) {
  return invoke<LoginResponse>('kiosk-login', { login_id: loginId, password, device_label: deviceLabel });
}

export type SessionResponse = {
  kiosk: KioskInfo;
  settings: { max_attempts: number; require_liveness: boolean };
  server_time: { date: string; time: string };
};

const api = (token: string | null, action: string, params: Record<string, unknown> = {}) =>
  invoke<any>('kiosk-api', { action, ...params }, token);

export const fetchSession = (token: string) => api(token, 'session') as Promise<SessionResponse>;
export const kioskLogout = (token: string) => api(token, 'logout');

export type PunchResult = {
  ok: boolean;
  result: 'success' | 'face_mismatch' | 'code_not_found' | 'not_enrolled' | 'spoof' | 'locked' | 'already_punched';
  message?: string;
  attempts_left?: number;
  locked?: boolean;
  employee?: { name: string; code: string; designation?: string; department?: string };
  punch?: {
    type: 'in' | 'out';
    time: string;
    date: string;
    status: string;
    total_hours: number;
    first_in: string | null;
  };
  /** Every punch on this attendance day, oldest first (success only). */
  today?: { type: 'in' | 'out'; time: string }[];
  /** already_punched: the punch that blocked this one, and when the next one is allowed. */
  last_punch?: { type: 'in' | 'out'; time: string };
  retry_in_seconds?: number;
};

/**
 * Without `code` the server finds whoever the face matches. With `code` it checks
 * the face against that one employee, which also accepts a face that has changed
 * a lot since it was last seen.
 */
export function punch(
  token: string,
  params: { embedding: number[]; liveness: { live: boolean; score: number }; photo: string; code?: string }
) {
  return api(token, 'punch', params) as Promise<PunchResult>;
}

// ---- Outlet tools (the kiosk's outlet login is enough) ---------------------

export type EmployeeLookup = {
  employee: { id: string; name: string; code: string; designation: string; department: string; outlet: string };
  enrolled: boolean;
  enrolled_at: string | null;
};

export const lookupEmployee = (token: string, code: string) =>
  api(token, 'lookup', { code }) as Promise<EmployeeLookup>;

export type EnrollResult = {
  ok: boolean;
  duplicate?: boolean;
  message?: string;
  saved?: number;
  employee?: { name: string; code: string };
};

export const enrollFace = (token: string, params: { code: string; embeddings: number[][]; photo: string }) =>
  api(token, 'enroll', params) as Promise<EnrollResult>;

export type RosterEntry = { name: string; code: string; designation: string; enrolled: boolean };

export const fetchRoster = (token: string) =>
  api(token, 'roster') as Promise<{ employees: RosterEntry[] }>;

export type Attempt = {
  id: string;
  created_at: string;
  typed_code: string | null;
  result: string;
  message: string | null;
  similarity: number | null;
  typed_similarity: number | null;
  liveness_score: number | null;
  attempt_no: number | null;
  flagged: boolean;
  reviewed_at: string | null;
  review_note: string | null;
  outlet: string;
  typed_name: string | null;
  matched_name: string | null;
  photo_url: string | null;
};

export const fetchAttempts = (token: string, opts: { flagged_only?: boolean; limit?: number }) =>
  api(token, 'attempts', opts) as Promise<{ attempts: Attempt[] }>;

export const reviewAttempt = (token: string, attemptId: string, note?: string) =>
  api(token, 'review', { attempt_id: attemptId, note });
