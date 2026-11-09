// Signs a Face Kiosk device in with its outlet's Kiosk ID + password
// (kiosk_logins, managed with kiosk_upsert_login()). Returns an opaque device
// token the kiosk sends as `x-kiosk-token` to kiosk-api. Only the token's
// SHA-256 is stored (kiosk_sessions), same idea as essl_devices.api_key but
// revocable per device and reset whenever the outlet password changes.
//
// Request:  { login_id, password, device_label? }
// Response: { token, kiosk: { tenant_id, tenant_name, outlet_id, outlet_name, login_id, code_prefix } }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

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

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const { login_id, password, device_label } = await req.json();
    if (!login_id || !password) return json({ error: "Kiosk ID and password are required." }, 400);

    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: check, error: checkErr } = await db
      .rpc("kiosk_check_login", { p_login_id: String(login_id), p_password: String(password) })
      .single();
    if (checkErr) throw checkErr;
    const result = check as { kiosk_login_id: string | null; status: string };
    if (result.status === "locked") {
      return json({ error: "Too many wrong passwords. This kiosk login is locked for 15 minutes." }, 423);
    }
    if (result.status !== "ok" || !result.kiosk_login_id) {
      return json({ error: "Wrong Kiosk ID or password." }, 401);
    }

    const { data: login, error: loginErr } = await db
      .from("kiosk_logins")
      .select("id, login_id, tenant_id, outlet_id, outlets(name, is_active), tenants(company_name)")
      .eq("id", result.kiosk_login_id)
      .single();
    if (loginErr) throw loginErr;

    const { data: settings } = await db
      .from("kiosk_settings")
      .select("enabled, code_prefix")
      .eq("tenant_id", login.tenant_id)
      .maybeSingle();
    if (!settings?.enabled) return json({ error: "Face kiosk is not enabled for this company." }, 403);
    if ((login as any).outlets?.is_active === false) return json({ error: "This outlet is inactive." }, 403);

    const token = randomToken();
    const { error: sessErr } = await db.from("kiosk_sessions").insert({
      kiosk_login_id: login.id,
      token_hash: await sha256Hex(token),
      device_label: device_label ? String(device_label).slice(0, 120) : null,
    });
    if (sessErr) throw sessErr;

    return json({
      token,
      kiosk: {
        tenant_id: login.tenant_id,
        tenant_name: (login as any).tenants?.company_name ?? "",
        outlet_id: login.outlet_id,
        outlet_name: (login as any).outlets?.name ?? "",
        login_id: login.login_id,
        // Empty so the app shows no fixed prefix: employees type their full code.
        code_prefix: "",
      },
    });
  } catch (err) {
    console.error("kiosk-login error:", err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
