// Face Kiosk API. Every call carries the device token from kiosk-login in
// `x-kiosk-token`; that resolves the tenant + outlet, so the kiosk never sends
// (and can't spoof) either.
//
// Body: { action, ...params }
//
//   session                                   -> kiosk + settings info
//   logout                                    -> revokes this device token
//   punch    { embedding, liveness, photo, code? }
//            Without a code (face only): the best-matching enrolled employee
//            across the whole tenant is punched if the match is at or above
//            kiosk_settings.match_threshold AND clearly ahead of the next-closest
//            employee (FACE_ONLY_MARGIN). With a code (older app builds): the best
//            match must be the employee the code belongs to. Then
//            kiosk_record_punch() writes the punch (in/out decided server-side)
//            and the employee is notified on the CrewCore app / website.
//            Repeated failures are flagged with the photo and HR is notified.
//
//   Outlet actions — the outlet's kiosk login is enough. lookup/enroll take
//   the full employee code of anyone in the company; the rest are scoped to
//   this outlet:
//   lookup   { code }                         -> employee + enrollment status
//   enroll   { code, embeddings[], photo }
//   roster   {}                                -> this outlet's employees + enrolled?
//   attempts { flagged_only?, limit? }         -> recent attempts with photo URLs
//   review   { attempt_id, note? }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-kiosk-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const EMBEDDING_DIM = 512;
const PHOTO_BUCKET = "kiosk-photos";
const FAILURE_RESULTS = ["face_mismatch", "code_not_found", "spoof"];
// Face-only punches: the best match must beat the next-closest employee by this
// much, so two similar-looking people are never confused for each other.
const FACE_ONLY_MARGIN = 0.05;
// Face-only punches pick from every enrolled employee rather than checking one
// typed code, so they need at least this similarity even if match_threshold is lower.
// Real logs: the same person scores 0.65-0.94, a different person below 0.25,
// so 0.60 accepts real faces on a bad day and still keeps a wide safety gap.
const FACE_ONLY_MIN_SIMILARITY = 0.60;
// With a typed employee code the face is checked against that one person, so a
// weaker match is enough: it is match_threshold minus this slack, never below
// CODE_MIN_SIMILARITY. This is the way back for someone whose face has changed
// a lot (long leave, new beard) since they last punched.
const CODE_MATCH_SLACK = 0.10;
const CODE_MIN_SIMILARITY = 0.45;
// Every accepted live punch that is well clear of every other employee also
// saves the face (one per day), so recognition follows a face as it changes
// over months and years. The registration faces are never touched by this.
const LEARN_MIN_MARGIN = 0.15;
const LEARN_KEEP_DAYS = 20;
// Consecutive face-only failures at a kiosk within this window are flagged.
const FACE_ONLY_WINDOW_MIN = 10;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Validates + L2-normalises an embedding and renders it as a pgvector literal. */
function toVector(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length !== EMBEDDING_DIM) {
    throw new HttpError(400, `Embedding must be ${EMBEDDING_DIM} numbers.`);
  }
  const v = raw.map(Number);
  if (v.some((x) => !Number.isFinite(x))) throw new HttpError(400, "Embedding contains invalid numbers.");
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (norm < 1e-6) throw new HttpError(400, "Empty embedding.");
  return `[${v.map((x) => (x / norm).toFixed(6)).join(",")}]`;
}

function cosine(a: string, b: string) {
  const x = JSON.parse(a) as number[];
  const y = JSON.parse(b) as number[];
  let dot = 0;
  for (let i = 0; i < x.length; i++) dot += x[i] * y[i];
  return dot; // both already unit length
}

function decodePhoto(b64: unknown): Uint8Array | null {
  if (typeof b64 !== "string" || !b64) return null;
  const clean = b64.replace(/^data:image\/\w+;base64,/, "");
  const bin = atob(clean);
  if (bin.length > 1_500_000) throw new HttpError(413, "Photo too large.");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function istNow() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}

function fmt12(t: string) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

function fullName(p: any) {
  return [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(" ").trim();
}

function normaliseCode(code: unknown) {
  return String(code ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------

type Kiosk = {
  sessionId: string;
  loginId: string;
  loginCode: string;
  tenantId: string;
  tenantName: string;
  outletId: string;
  outletName: string;
  /** The outlet's employee code letters (SUMN...), else the company prefix. Only used for digit-only codes from older app builds. */
  codePrefix: string;
  settings: any;
};

async function resolveKiosk(db: SupabaseClient, token: string | null): Promise<Kiosk> {
  if (!token) throw new HttpError(401, "Kiosk is not signed in.");
  const { data: sess } = await db
    .from("kiosk_sessions")
    .select("id, last_seen_at, revoked_at, kiosk_logins(id, login_id, tenant_id, outlet_id, is_active, outlets(name, employee_code_prefix), tenants(company_name))")
    .eq("token_hash", await sha256Hex(token))
    .maybeSingle();
  const login = (sess as any)?.kiosk_logins;
  if (!sess || sess.revoked_at || !login?.is_active) {
    throw new HttpError(401, "Kiosk session expired. Please sign in again.");
  }
  const { data: settings } = await db.from("kiosk_settings").select("*").eq("tenant_id", login.tenant_id).maybeSingle();
  if (!settings?.enabled) throw new HttpError(403, "Face kiosk is disabled for this company.");

  if (Date.now() - new Date(sess.last_seen_at).getTime() > 60_000) {
    await db.from("kiosk_sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", sess.id);
  }
  return {
    sessionId: sess.id,
    loginId: login.id,
    loginCode: login.login_id,
    tenantId: login.tenant_id,
    tenantName: login.tenants?.company_name ?? "",
    outletId: login.outlet_id,
    outletName: login.outlets?.name ?? "",
    codePrefix: String(login.outlets?.employee_code_prefix || settings.code_prefix || "").trim().toUpperCase(),
    settings,
  };
}

/** Any active employee of the company: faces are matched company-wide, so anyone can register and punch at any outlet. */
async function findCompanyEmployee(db: SupabaseClient, kiosk: Kiosk, rawCode: unknown) {
  const { code, employee } = await findEmployeeByCode(db, kiosk, rawCode);
  if (!employee) throw new HttpError(404, `No active employee with code ${code}. Type the full code, e.g. SUMN1005.`);
  return employee;
}

async function findEmployeeByCode(db: SupabaseClient, kiosk: Kiosk, rawCode: unknown) {
  const code = normaliseCode(rawCode);
  if (!code) return { code, employee: null };
  // The full code (SUMN1005) is matched as typed, so a code from any outlet works.
  // Older app builds send digits only: those try this outlet's letters, then the company prefix.
  const prefixes = /^\d+$/.test(code)
    ? [kiosk.codePrefix, String(kiosk.settings.code_prefix || "").toUpperCase()].filter(Boolean)
    : [];
  const candidates = [...new Set([code, ...prefixes.map((p) => p + code)])];
  const { data } = await db
    .from("profiles")
    .select("id, first_name, middle_name, last_name, employee_id, designation, department, outlet_id, status, outlets(name)")
    .eq("tenant_id", kiosk.tenantId)
    .eq("status", "Active")
    .in("employee_id", candidates);
  const rank = (e: any) => candidates.indexOf(String(e.employee_id).toUpperCase());
  const employee = [...(data ?? [])].sort((x, y) => rank(x) - rank(y))[0] ?? null;
  return { code, employee };
}

async function uploadPhoto(db: SupabaseClient, kiosk: Kiosk, kind: string, name: string, bytes: Uint8Array | null, upsert = false) {
  if (!bytes) return null;
  const { date } = istNow();
  const path = kind === "enroll"
    ? `${kiosk.tenantId}/enroll/${name}.jpg`
    : `${kiosk.tenantId}/${kind}/${date}/${name}_${Date.now()}.jpg`;
  const { error } = await db.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert });
  if (error) {
    console.error("photo upload failed:", error.message);
    return null;
  }
  return path;
}

/** In-app inbox rows (read by the CrewCore app + website) plus an Expo push — same as send-notification. */
async function notify(db: SupabaseClient, tenantId: string, profileIds: string[], n: { type: string; title: string; body: string; relatedId?: string | null; linkKey?: string | null }) {
  const ids = [...new Set(profileIds.filter(Boolean))];
  if (!ids.length) return;
  const { error } = await db.from("app_notifications").insert(ids.map((profile_id) => ({
    tenant_id: tenantId, profile_id, actor_id: null, type: n.type, title: n.title, body: n.body,
    link_key: n.linkKey ?? null, related_id: n.relatedId ?? null,
  })));
  if (error) console.error("notify insert failed:", error.message);

  const { data: tokenRows } = await db.from("push_tokens").select("token").in("profile_id", ids);
  const tokens = [...new Set((tokenRows || []).map((t: any) => t.token))];
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100).map((to) => ({
      to, title: n.title, body: n.body, sound: "default", data: { type: n.type, related_id: n.relatedId ?? null },
    }));
    try {
      const res = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(batch),
      });
      if (!res.ok) console.error("Expo push failed:", await res.text());
    } catch (e) {
      console.error("Expo push error:", e);
    }
  }
}

function background(p: Promise<unknown>) {
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p.catch((e) => console.error("background task failed:", e)));
  else p.catch((e) => console.error("background task failed:", e));
}

async function adminIds(db: SupabaseClient, tenantId: string) {
  const { data } = await db
    .from("profiles")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("status", "Active")
    .or("role.eq.admin,role.eq.superadmin,hr_support.eq.true");
  return (data || []).map((a: any) => a.id as string);
}

// ---------------------------------------------------------------------------
// punch
// ---------------------------------------------------------------------------

async function handlePunch(db: SupabaseClient, kiosk: Kiosk, body: any) {
  if (!normaliseCode(body.code)) return handleFacePunch(db, kiosk, body);
  const s = kiosk.settings;
  const { code, employee } = await findEmployeeByCode(db, kiosk, body.code);
  if (!code) throw new HttpError(400, "Enter your employee code.");
  const vector = toVector(body.embedding);
  const photo = decodePhoto(body.photo);
  const liveScore = Number(body?.liveness?.score);
  const isLive = body?.liveness?.live === true;

  // Consecutive failures for this code at this kiosk since its last success.
  const windowStart = new Date(Date.now() - 30 * 60_000).toISOString();
  const { data: recent } = await db
    .from("kiosk_attempts")
    .select("result, created_at")
    .eq("kiosk_login_id", kiosk.loginId)
    .eq("typed_code", code)
    .gte("created_at", windowStart)
    .order("created_at", { ascending: false })
    .limit(20);
  let priorFailures = 0;
  let lastFailureAt: string | null = null;
  for (const r of recent || []) {
    if (r.result === "success") break;
    if (FAILURE_RESULTS.includes(r.result)) {
      priorFailures++;
      lastFailureAt ??= r.created_at;
    }
  }

  if (s.lockout_minutes > 0 && priorFailures >= s.max_attempts && lastFailureAt) {
    const unlockAt = new Date(lastFailureAt).getTime() + s.lockout_minutes * 60_000;
    if (Date.now() < unlockAt) {
      const mins = Math.ceil((unlockAt - Date.now()) / 60_000);
      await db.from("kiosk_attempts").insert({
        tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
        typed_code: code, typed_profile_id: employee?.id ?? null, result: "locked",
        message: `Locked for ${mins} more min`,
      });
      return {
        ok: false, result: "locked",
        message: `Too many failed attempts for this code. Try again in ${mins} minute${mins === 1 ? "" : "s"} or contact your manager.`,
      };
    }
    priorFailures = 0; // lockout served — start a fresh count
  }

  // ---- Decide ---------------------------------------------------------------
  let result: string;
  let message: string;
  let best: { profile_id: string; similarity: number } | null = null;
  let runnerUpSim = 0;
  let typedSimilarity: number | null = null;

  if (!employee) {
    result = "code_not_found";
    message = "Employee code not found. Check the code and try again.";
  } else {
    const { count: enrolledCount } = await db
      .from("kiosk_face_embeddings")
      .select("id", { count: "exact", head: true })
      .eq("profile_id", employee.id);
    if (!enrolledCount) {
      // A setup gap, not a security event — no lockout, no flag.
      await db.from("kiosk_attempts").insert({
        tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
        typed_code: code, typed_profile_id: employee.id, result: "not_enrolled",
        message: "Face not registered",
      });
      return {
        ok: false, result: "not_enrolled",
        message: `${fullName(employee)}, your face is not registered yet. Please ask your manager to register you on this kiosk.`,
      };
    }

    const [{ data: matches, error: matchErr }, { data: typedSim }] = await Promise.all([
      db.rpc("kiosk_match_face", { p_tenant: kiosk.tenantId, p_embedding: vector, p_limit: 3 }),
      db.rpc("kiosk_profile_similarity", { p_profile: employee.id, p_embedding: vector }),
    ]);
    if (matchErr) throw matchErr;
    best = (matches as any[])?.[0] ?? null;
    runnerUpSim = (matches as any[])?.[1] ? Number((matches as any[])[1].similarity) : 0;
    typedSimilarity = typedSim == null ? null : Number(typedSim);

    if (s.require_liveness && !isLive) {
      result = "spoof";
      message = "Live face not detected. Please look at the camera yourself — photos or screens are not accepted.";
    } else if (
      best && best.profile_id === employee.id &&
      Number(best.similarity) >= Math.max(CODE_MIN_SIMILARITY, Number(s.match_threshold) - CODE_MATCH_SLACK)
    ) {
      result = "success";
      message = "";
    } else {
      result = "face_mismatch";
      message = "Face does not match this employee code. Please try again.";
    }
  }

  // ---- Failure --------------------------------------------------------------
  if (result !== "success") {
    const attemptNo = priorFailures + 1;
    const flagged = attemptNo >= s.max_attempts;
    const photoPath = flagged
      ? await uploadPhoto(db, kiosk, "flagged", employee?.employee_id || `code-${code}`, photo)
      : null;

    const { data: attempt } = await db.from("kiosk_attempts").insert({
      tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
      typed_code: code, typed_profile_id: employee?.id ?? null,
      matched_profile_id: best?.profile_id ?? null,
      similarity: best?.similarity ?? null, typed_similarity: typedSimilarity,
      liveness_score: Number.isFinite(liveScore) ? liveScore : null, is_live: isLive,
      result, message, attempt_no: attemptNo, flagged, photo_path: photoPath,
    }).select("id").single();

    if (flagged) {
      background((async () => {
        const who = employee ? `${fullName(employee)} (${employee.employee_id})` : `unknown code ${code}`;
        await notify(db, kiosk.tenantId, await adminIds(db, kiosk.tenantId), {
          type: "kiosk_flagged_attempt",
          title: "Face kiosk: repeated failed attempts",
          body: `${attemptNo} failed face checks for ${who} at the ${kiosk.outletName} kiosk. Photo saved for review.`,
          relatedId: attempt?.id ?? null,
        });
        if (employee) {
          await notify(db, kiosk.tenantId, [employee.id], {
            type: "kiosk_flagged_attempt",
            title: "Failed punch attempts with your code",
            body: `Someone failed face verification ${attemptNo} times using your employee code at the ${kiosk.outletName} kiosk. If this wasn't you, tell HR.`,
            relatedId: attempt?.id ?? null,
          });
        }
      })());
    }

    const left = Math.max(0, s.max_attempts - attemptNo);
    return {
      ok: false, result, message,
      attempts_left: left,
      locked: flagged && s.lockout_minutes > 0,
      ...(flagged ? { message: `${message} Too many failed attempts — your photo has been saved and HR has been notified.` } : {}),
    };
  }

  return recordPunch(db, kiosk, employee!, {
    code, best: best!, typedSimilarity, liveScore, isLive, photo, attemptNo: priorFailures + 1,
    vector, margin: Number(best!.similarity) - runnerUpSim,
  });
}

/**
 * Face-only punch: whoever the face best matches across the company is punched,
 * if the match is strong and clearly ahead of the next-closest employee.
 * There is no code to lock, so failures don't lock anyone out; every
 * `max_attempts`-th consecutive failure at the kiosk is flagged with the photo.
 */
async function handleFacePunch(db: SupabaseClient, kiosk: Kiosk, body: any) {
  const s = kiosk.settings;
  const vector = toVector(body.embedding);
  const photo = decodePhoto(body.photo);
  const liveScore = Number(body?.liveness?.score);
  const isLive = body?.liveness?.live === true;

  const { data: matches, error: matchErr } = await db.rpc("kiosk_match_face", { p_tenant: kiosk.tenantId, p_embedding: vector, p_limit: 2 });
  if (matchErr) throw matchErr;
  const [best, runnerUp] = (matches as any[]) || [];
  const bestSim = best ? Number(best.similarity) : 0;
  const gap = bestSim - (runnerUp ? Number(runnerUp.similarity) : 0);

  let employee: any = null;
  let result = "face_mismatch";
  let message: string;
  if (s.require_liveness && !isLive) {
    result = "spoof";
    message = "Live face not detected. Please look at the camera yourself — photos or screens are not accepted.";
  } else if (!best || bestSim < Math.max(Number(s.match_threshold), FACE_ONLY_MIN_SIMILARITY)) {
    message = "Face not recognised. Look straight at the camera and try again. If your face isn't registered yet, ask your manager.";
  } else if (gap < FACE_ONLY_MARGIN) {
    message = "Couldn't be sure who this is. Please look straight at the camera in good light and try again.";
  } else {
    const { data } = await db
      .from("profiles")
      .select("id, first_name, middle_name, last_name, employee_id, designation, department, outlet_id, status")
      .eq("id", best.profile_id)
      .eq("tenant_id", kiosk.tenantId)
      .eq("status", "Active")
      .maybeSingle();
    employee = data;
    message = "Face not recognised. Please try again.";
  }

  if (employee) {
    return recordPunch(db, kiosk, employee, {
      code: null, best, typedSimilarity: null, liveScore, isLive, photo, attemptNo: 1, vector, margin: gap,
    });
  }

  // Consecutive face-only failures at this kiosk since its last face-only success.
  const { data: recent } = await db
    .from("kiosk_attempts")
    .select("result")
    .eq("kiosk_login_id", kiosk.loginId)
    .is("typed_code", null)
    .gte("created_at", new Date(Date.now() - FACE_ONLY_WINDOW_MIN * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(20);
  let priorFailures = 0;
  for (const r of recent || []) {
    if (r.result === "success") break;
    if (FAILURE_RESULTS.includes(r.result)) priorFailures++;
  }
  const attemptNo = priorFailures + 1;
  const flagged = attemptNo % Math.max(1, s.max_attempts) === 0;
  const photoPath = flagged ? await uploadPhoto(db, kiosk, "flagged", "unrecognised", photo) : null;

  const { data: attempt } = await db.from("kiosk_attempts").insert({
    tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
    typed_code: null, matched_profile_id: best?.profile_id ?? null, similarity: best?.similarity ?? null,
    liveness_score: Number.isFinite(liveScore) ? liveScore : null, is_live: isLive,
    result, message, attempt_no: attemptNo, flagged, photo_path: photoPath,
  }).select("id").single();

  if (flagged) {
    background(notify(db, kiosk.tenantId, await adminIds(db, kiosk.tenantId), {
      type: "kiosk_flagged_attempt",
      title: "Face kiosk: repeated failed attempts",
      body: `${attemptNo} failed face checks in a row at the ${kiosk.outletName} kiosk. Photo saved for review.`,
      relatedId: attempt?.id ?? null,
    }));
  }

  return { ok: false, result, message };
}

/** Writes a verified punch, logs the attempt and notifies the employee. */
async function recordPunch(
  db: SupabaseClient,
  kiosk: Kiosk,
  employee: any,
  a: {
    code: string | null; best: { profile_id: string; similarity: number }; typedSimilarity: number | null;
    liveScore: number; isLive: boolean; photo: Uint8Array | null; attemptNo: number;
    /** The punch's embedding (pgvector literal) and how far the best match is ahead of the next employee. */
    vector: string; margin: number;
  },
) {
  const { data: punch, error: punchErr } = await db.rpc("kiosk_record_punch", {
    p_tenant: kiosk.tenantId, p_profile: employee.id, p_outlet: kiosk.outletId,
  });
  if (punchErr) {
    const m = punchErr.message || "";
    if (m.includes("KIOSK_TOO_SOON")) {
      const [, type, rawTime] = m.slice(m.indexOf("KIOSK_TOO_SOON")).split("|");
      const time = rawTime?.trim() || "";
      // How long until min_punch_gap_minutes has passed since that punch.
      const { data: last } = await db
        .from("punches")
        .select("created_at, attendance!inner(profile_id)")
        .eq("attendance.profile_id", employee.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const gapMs = Number(kiosk.settings.min_punch_gap_minutes || 0) * 60_000;
      const retryIn = last
        ? Math.max(1, Math.ceil((new Date(last.created_at).getTime() + gapMs - Date.now()) / 1000))
        : Math.ceil(gapMs / 1000);
      const next = type === "in" ? "OUT" : "IN";
      await db.from("kiosk_attempts").insert({
        tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
        typed_code: a.code, typed_profile_id: employee.id, matched_profile_id: a.best.profile_id,
        similarity: a.best.similarity, typed_similarity: a.typedSimilarity,
        liveness_score: Number.isFinite(a.liveScore) ? a.liveScore : null, is_live: a.isLive,
        result: "already_punched", message: m,
      });
      return {
        ok: false, result: "already_punched",
        employee: {
          name: fullName(employee),
          code: employee.employee_id,
          designation: employee.designation || "",
          department: employee.department || "",
        },
        last_punch: { type, time },
        retry_in_seconds: retryIn,
        message: `You punched ${type === "in" ? "IN" : "OUT"} at ${fmt12(time)}. To stop accidental double punches, you can punch ${next} again in a moment.`,
      };
    }
    throw punchErr;
  }

  const p = punch as any;
  const photoPath = kiosk.settings.store_success_photos
    ? await uploadPhoto(db, kiosk, "punch", employee.employee_id || employee.id, a.photo)
    : null;
  await db.from("kiosk_attempts").insert({
    tenant_id: kiosk.tenantId, outlet_id: kiosk.outletId, kiosk_login_id: kiosk.loginId,
    typed_code: a.code, typed_profile_id: employee.id, matched_profile_id: a.best.profile_id,
    similarity: a.best.similarity, typed_similarity: a.typedSimilarity,
    liveness_score: Number.isFinite(a.liveScore) ? a.liveScore : null, is_live: a.isLive,
    result: "success", punch_id: p.punch_id, punch_type: p.punch_type, attempt_no: a.attemptNo,
    photo_path: photoPath,
  });

  // Keep this face so the employee is still recognised as their look changes.
  if (a.isLive && a.best.profile_id === employee.id && a.margin >= LEARN_MIN_MARGIN) {
    background((async () => {
      const { error } = await db.rpc("kiosk_learn_face", {
        p_tenant: kiosk.tenantId, p_profile: employee.id, p_outlet: kiosk.outletId,
        p_embedding: a.vector, p_keep: LEARN_KEEP_DAYS,
      });
      if (error) console.error("learn face failed:", error.message);
    })());
  }

  const { data: dayPunches } = await db
    .from("punches")
    .select("punch_type, punch_time")
    .eq("attendance_id", p.attendance_id)
    .neq("approval_status", "rejected")
    .order("created_at", { ascending: true });

  const isIn = p.punch_type === "in";
  const hours = Number(p.total_hours || 0);
  background(notify(db, kiosk.tenantId, [employee.id], {
    type: isIn ? "clock_in" : "clock_out",
    title: isIn ? "Clocked In ✅" : "Clocked Out 👋",
    body: isIn
      ? `You clocked in at ${fmt12(p.punch_time)} at ${kiosk.outletName} (Face Kiosk).`
      : `You clocked out at ${fmt12(p.punch_time)} at ${kiosk.outletName} (Face Kiosk). Worked ${hours.toFixed(2)} h.`,
    relatedId: p.attendance_id,
  }));

  return {
    ok: true,
    result: "success",
    employee: {
      name: fullName(employee),
      code: employee.employee_id,
      designation: employee.designation || "",
      department: employee.department || "",
    },
    punch: {
      type: p.punch_type,
      time: p.punch_time,
      date: p.date,
      status: p.status,
      total_hours: hours,
      first_in: p.first_in,
    },
    today: (dayPunches || []).map((d: any) => ({ type: d.punch_type, time: String(d.punch_time).slice(0, 5) })),
  };
}

// ---------------------------------------------------------------------------
// outlet actions
// ---------------------------------------------------------------------------

async function handleLookup(db: SupabaseClient, kiosk: Kiosk, body: any) {
  const employee = await findCompanyEmployee(db, kiosk, body.code);
  const { data: faces } = await db
    .from("kiosk_face_embeddings")
    .select("created_at")
    .eq("profile_id", employee.id)
    .eq("source", "enroll") // faces learned from punches aren't a registration date
    .order("created_at", { ascending: false });
  return {
    employee: {
      id: employee.id,
      name: fullName(employee),
      code: employee.employee_id,
      designation: employee.designation || "",
      department: employee.department || "",
      outlet: (employee as any).outlets?.name || "",
    },
    enrolled: (faces?.length || 0) > 0,
    enrolled_at: faces?.[0]?.created_at ?? null,
  };
}

async function handleEnroll(db: SupabaseClient, kiosk: Kiosk, body: any) {
  const employee = await findCompanyEmployee(db, kiosk, body.code);

  const raw = Array.isArray(body.embeddings) ? body.embeddings : [];
  if (raw.length < 2 || raw.length > 6) throw new HttpError(400, "Capture 3 photos to register a face.");
  const vectors = raw.map(toVector);

  // The shots must look like one person.
  for (let i = 0; i < vectors.length; i++) {
    for (let j = i + 1; j < vectors.length; j++) {
      if (cosine(vectors[i], vectors[j]) < 0.5) {
        throw new HttpError(422, "The photos don't look like the same person. Please retake them with only the employee in front of the camera.");
      }
    }
  }

  // The face must not already be registered to someone else.
  const s = kiosk.settings;
  for (const v of vectors) {
    const { data: matches, error } = await db.rpc("kiosk_match_face", { p_tenant: kiosk.tenantId, p_embedding: v, p_limit: 3 });
    if (error) throw error;
    const clash = (matches as any[] || []).find((m) => m.profile_id !== employee.id && Number(m.similarity) >= Number(s.duplicate_threshold));
    if (clash) {
      const { data: other } = await db.from("profiles").select("first_name, middle_name, last_name, employee_id").eq("id", clash.profile_id).single();
      return {
        ok: false,
        duplicate: true,
        message: `This face is already registered as ${fullName(other)} (${other?.employee_id}). If that is wrong, ask HR to remove that registration first.`,
      };
    }
  }

  const photoPath = await uploadPhoto(db, kiosk, "enroll", employee.id, decodePhoto(body.photo), true);
  const { data: count, error } = await db.rpc("kiosk_replace_enrollment", {
    p_tenant: kiosk.tenantId,
    p_profile: employee.id,
    p_outlet: kiosk.outletId,
    p_enrolled_by: null,
    p_embeddings: vectors.map((v: string) => JSON.parse(v)),
    p_photo_path: photoPath,
  });
  if (error) throw error;

  return { ok: true, saved: count, employee: { name: fullName(employee), code: employee.employee_id } };
}

async function handleRoster(db: SupabaseClient, kiosk: Kiosk) {
  const { data: emps } = await db
    .from("profiles")
    .select("id, first_name, middle_name, last_name, employee_id, designation")
    .eq("tenant_id", kiosk.tenantId)
    .eq("outlet_id", kiosk.outletId)
    .eq("status", "Active")
    .order("employee_id");
  const ids = (emps || []).map((e: any) => e.id);
  const { data: faces } = ids.length
    ? await db.from("kiosk_face_embeddings").select("profile_id").in("profile_id", ids)
    : { data: [] as any[] };
  const enrolled = new Set((faces || []).map((f: any) => f.profile_id));
  return {
    employees: (emps || []).map((e: any) => ({
      name: fullName(e), code: e.employee_id, designation: e.designation || "", enrolled: enrolled.has(e.id),
    })),
  };
}

async function handleAttempts(db: SupabaseClient, kiosk: Kiosk, body: any) {
  let q = db
    .from("kiosk_attempts")
    .select("id, created_at, typed_code, result, message, similarity, typed_similarity, liveness_score, attempt_no, flagged, photo_path, reviewed_at, review_note, outlet_id, typed:typed_profile_id(first_name, last_name, employee_id), matched:matched_profile_id(first_name, last_name, employee_id), outlets(name)")
    .eq("tenant_id", kiosk.tenantId)
    .eq("outlet_id", kiosk.outletId)
    .order("created_at", { ascending: false })
    .limit(Math.min(Number(body.limit) || 50, 200));
  if (body.flagged_only) q = q.eq("flagged", true);
  const { data, error } = await q;
  if (error) throw error;

  const rows = await Promise.all((data || []).map(async (a: any) => {
    let photo_url: string | null = null;
    if (a.photo_path) {
      const { data: signed } = await db.storage.from(PHOTO_BUCKET).createSignedUrl(a.photo_path, 3600);
      photo_url = signed?.signedUrl ?? null;
    }
    return {
      id: a.id, created_at: a.created_at, typed_code: a.typed_code, result: a.result, message: a.message,
      similarity: a.similarity, typed_similarity: a.typed_similarity, liveness_score: a.liveness_score,
      attempt_no: a.attempt_no, flagged: a.flagged, reviewed_at: a.reviewed_at, review_note: a.review_note,
      outlet: a.outlets?.name || "",
      typed_name: a.typed ? `${fullName(a.typed)} (${a.typed.employee_id})` : null,
      matched_name: a.matched ? `${fullName(a.matched)} (${a.matched.employee_id})` : null,
      photo_url,
    };
  }));
  return { attempts: rows };
}

async function handleReview(db: SupabaseClient, kiosk: Kiosk, body: any) {
  if (!body.attempt_id) throw new HttpError(400, "attempt_id required");
  const { error } = await db
    .from("kiosk_attempts")
    .update({ reviewed_by: null, reviewed_at: new Date().toISOString(), review_note: body.note ? String(body.note).slice(0, 500) : null })
    .eq("id", body.attempt_id)
    .eq("tenant_id", kiosk.tenantId)
    .eq("outlet_id", kiosk.outletId);
  if (error) throw error;
  return { ok: true };
}

// ---------------------------------------------------------------------------

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const body = await req.json().catch(() => ({}));
    const kiosk = await resolveKiosk(db, req.headers.get("x-kiosk-token"));

    switch (body.action) {
      case "session": {
        const s = kiosk.settings;
        return json({
          kiosk: {
            tenant_id: kiosk.tenantId, tenant_name: kiosk.tenantName,
            outlet_id: kiosk.outletId, outlet_name: kiosk.outletName,
            // Empty so the app shows no fixed prefix: employees type their full code.
            login_id: kiosk.loginCode, code_prefix: "",
          },
          settings: {
            max_attempts: s.max_attempts,
            require_liveness: s.require_liveness,
          },
          server_time: istNow(),
        });
      }
      case "logout":
        await db.from("kiosk_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", kiosk.sessionId);
        return json({ ok: true });
      case "punch":
        return json(await handlePunch(db, kiosk, body));
      case "lookup":
        return json(await handleLookup(db, kiosk, body));
      case "enroll":
        return json(await handleEnroll(db, kiosk, body));
      case "roster":
        return json(await handleRoster(db, kiosk));
      case "attempts":
        return json(await handleAttempts(db, kiosk, body));
      case "review":
        return json(await handleReview(db, kiosk, body));
      default:
        return json({ error: `Unknown action: ${body.action}` }, 400);
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("kiosk-api error:", err);
    const msg = err instanceof Error ? err.message : (err as any)?.message || String(err);
    return json({ error: msg }, 500);
  }
});
