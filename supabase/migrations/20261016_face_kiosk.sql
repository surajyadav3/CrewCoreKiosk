-- =============================================================================
-- CrewCore Face Kiosk — one shared device per outlet that punches employees
-- in/out by face + employee code.
--
-- Flow: the kiosk computes a FaceNet-512 embedding of the face on-device and
-- sends it with the employee code the person typed. kiosk-api (Edge Function,
-- service role) runs kiosk_match_face() across every enrolled face in the
-- tenant and accepts the punch only when the BEST match is the same employee
-- the typed code belongs to, above the tenant's similarity threshold. The
-- punch itself goes through kiosk_record_punch(), which writes the same
-- attendance/punches rows as the ESSL biometric devices (source = 'device'),
-- so the existing triggers score status/hours and the punch shows up on the
-- CrewCore app and crewcore.in exactly like any other device punch.
--
-- Everything here is additive: new tables/functions/bucket only, plus
-- employee codes (profiles.employee_id) generated for tenants that switch the
-- kiosk on. Kiosk devices never get a Supabase Auth account — they hold a
-- kiosk_sessions token issued by the kiosk-login Edge Function, the same
-- device-key model essl_devices uses.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- 1. Per-tenant settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_settings (
  tenant_id              uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  enabled                boolean NOT NULL DEFAULT true,
  -- profiles.employee_id is unique across ALL tenants, so each tenant's codes
  -- carry a prefix (IW1001). Employees type only the digits on the kiosk.
  code_prefix            text    NOT NULL,
  auto_assign_codes      boolean NOT NULL DEFAULT true,
  -- Cosine similarity (0..1) the best match must reach. Every attempt logs its
  -- similarity, so this can be tuned from real data in kiosk_attempts.
  match_threshold        numeric NOT NULL DEFAULT 0.60 CHECK (match_threshold BETWEEN 0.3 AND 0.95),
  -- Enrolling a face that already matches ANOTHER employee this closely is refused.
  duplicate_threshold    numeric NOT NULL DEFAULT 0.75 CHECK (duplicate_threshold BETWEEN 0.4 AND 0.99),
  max_attempts           int     NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  lockout_minutes        int     NOT NULL DEFAULT 5 CHECK (lockout_minutes BETWEEN 0 AND 120),
  -- Blocks an accidental second punch right after the first.
  min_punch_gap_minutes  int     NOT NULL DEFAULT 2 CHECK (min_punch_gap_minutes BETWEEN 0 AND 60),
  -- An open punch-in from yesterday younger than this is closed by today's
  -- punch (night shifts) instead of starting a new day.
  night_shift_hours      int     NOT NULL DEFAULT 16 CHECK (night_shift_hours BETWEEN 0 AND 24),
  require_liveness       boolean NOT NULL DEFAULT true,
  store_success_photos   boolean NOT NULL DEFAULT true,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2. Kiosk logins (one per outlet) and device sessions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_logins (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id      uuid NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  login_id       text NOT NULL,
  password_hash  text NOT NULL,
  is_active      boolean NOT NULL DEFAULT true,
  failed_count   int  NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (outlet_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kiosk_logins_login_id ON kiosk_logins (upper(login_id));

CREATE TABLE IF NOT EXISTS kiosk_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kiosk_login_id  uuid NOT NULL REFERENCES kiosk_logins(id) ON DELETE CASCADE,
  token_hash      text NOT NULL UNIQUE,
  device_label    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_kiosk_sessions_login ON kiosk_sessions (kiosk_login_id);

-- ---------------------------------------------------------------------------
-- 3. Enrolled faces (several embeddings per employee)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_face_embeddings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id)  ON DELETE CASCADE,
  profile_id   uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  embedding    extensions.vector(512) NOT NULL,
  model        text NOT NULL DEFAULT 'facenet512-v1',
  photo_path   text,
  enrolled_by  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  outlet_id    uuid REFERENCES outlets(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kiosk_faces_tenant  ON kiosk_face_embeddings (tenant_id);
CREATE INDEX IF NOT EXISTS idx_kiosk_faces_profile ON kiosk_face_embeddings (profile_id);

-- ---------------------------------------------------------------------------
-- 4. Every punch attempt — successes and failures — for audit / review
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_attempts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           uuid REFERENCES outlets(id) ON DELETE SET NULL,
  kiosk_login_id      uuid REFERENCES kiosk_logins(id) ON DELETE SET NULL,
  typed_code          text,
  typed_profile_id    uuid REFERENCES profiles(id) ON DELETE SET NULL,
  matched_profile_id  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  similarity          numeric,
  typed_similarity    numeric,
  liveness_score      numeric,
  is_live             boolean,
  result              text NOT NULL CHECK (result IN (
                        'success','face_mismatch','code_not_found','not_enrolled',
                        'spoof','locked','already_punched','error')),
  message             text,
  punch_id            uuid REFERENCES punches(id) ON DELETE SET NULL,
  punch_type          text,
  attempt_no          int,
  flagged             boolean NOT NULL DEFAULT false,
  photo_path          text,
  reviewed_by         uuid REFERENCES profiles(id) ON DELETE SET NULL,
  reviewed_at         timestamptz,
  review_note         text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kiosk_attempts_tenant_time ON kiosk_attempts (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kiosk_attempts_lockout    ON kiosk_attempts (kiosk_login_id, typed_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kiosk_attempts_flagged    ON kiosk_attempts (tenant_id, created_at DESC) WHERE flagged;

-- ---------------------------------------------------------------------------
-- 5. RLS — kiosk devices only ever reach these through the Edge Functions
--    (service role). HR/admins read them from the website / app.
-- ---------------------------------------------------------------------------
ALTER TABLE kiosk_settings         ENABLE ROW LEVEL SECURITY;
ALTER TABLE kiosk_logins           ENABLE ROW LEVEL SECURITY;
ALTER TABLE kiosk_sessions         ENABLE ROW LEVEL SECURITY;
ALTER TABLE kiosk_face_embeddings  ENABLE ROW LEVEL SECURITY;
ALTER TABLE kiosk_attempts         ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kiosk_settings_admin_read   ON kiosk_settings;
DROP POLICY IF EXISTS kiosk_settings_admin_write  ON kiosk_settings;
DROP POLICY IF EXISTS kiosk_logins_admin_read     ON kiosk_logins;
DROP POLICY IF EXISTS kiosk_faces_admin_read      ON kiosk_face_embeddings;
DROP POLICY IF EXISTS kiosk_faces_admin_delete    ON kiosk_face_embeddings;
DROP POLICY IF EXISTS kiosk_attempts_admin_read   ON kiosk_attempts;
DROP POLICY IF EXISTS kiosk_attempts_admin_review ON kiosk_attempts;

CREATE POLICY kiosk_settings_admin_read ON kiosk_settings FOR SELECT TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin','manager'));
CREATE POLICY kiosk_settings_admin_write ON kiosk_settings FOR UPDATE TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin'))
  WITH CHECK (tenant_id = (select my_tenant_id()));

CREATE POLICY kiosk_logins_admin_read ON kiosk_logins FOR SELECT TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin'));

-- Supabase's default privileges grant ALL on new tables to anon/authenticated,
-- and a column-level REVOKE is a no-op under a table-level grant — so replace
-- the table grants with explicit column lists. The password hash, session
-- tokens and raw face embeddings are never readable through the API.
REVOKE ALL ON kiosk_settings, kiosk_logins, kiosk_sessions, kiosk_face_embeddings, kiosk_attempts FROM anon;
REVOKE ALL ON kiosk_logins, kiosk_sessions, kiosk_face_embeddings, kiosk_attempts FROM authenticated;
REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER ON kiosk_settings FROM authenticated;
GRANT SELECT (id, tenant_id, outlet_id, login_id, is_active, failed_count, locked_until, last_login_at, created_at)
  ON kiosk_logins TO authenticated;
GRANT SELECT (id, tenant_id, profile_id, model, photo_path, enrolled_by, outlet_id, created_at)
  ON kiosk_face_embeddings TO authenticated;
GRANT DELETE ON kiosk_face_embeddings TO authenticated;
GRANT SELECT ON kiosk_attempts TO authenticated;
GRANT UPDATE (reviewed_by, reviewed_at, review_note) ON kiosk_attempts TO authenticated;

CREATE POLICY kiosk_faces_admin_read ON kiosk_face_embeddings FOR SELECT TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin','manager'));
CREATE POLICY kiosk_faces_admin_delete ON kiosk_face_embeddings FOR DELETE TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin'));

CREATE POLICY kiosk_attempts_admin_read ON kiosk_attempts FOR SELECT TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin','manager'));
CREATE POLICY kiosk_attempts_admin_review ON kiosk_attempts FOR UPDATE TO authenticated
  USING (tenant_id = (select my_tenant_id()) AND (select my_role()) IN ('admin','superadmin','manager'))
  WITH CHECK (tenant_id = (select my_tenant_id()));

-- ---------------------------------------------------------------------------
-- 6. Photo storage — private; path = <tenant_id>/<kind>/<yyyy-mm-dd>/<file>.jpg
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('kiosk-photos', 'kiosk-photos', false, 2097152, ARRAY['image/jpeg'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS kiosk_photos_admin_read ON storage.objects;
CREATE POLICY kiosk_photos_admin_read ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'kiosk-photos'
    AND (storage.foldername(name))[1] = (select my_tenant_id())::text
    AND (select my_role()) IN ('admin','superadmin','manager')
  );

-- ---------------------------------------------------------------------------
-- 7. Employee codes
-- ---------------------------------------------------------------------------

/** Next free <prefix><number> code for a tenant (numbers start at 1001). */
CREATE OR REPLACE FUNCTION kiosk_next_employee_code(p_tenant uuid, p_prefix text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_next int;
BEGIN
  SELECT GREATEST(1000, COALESCE(max(substring(employee_id FROM length(p_prefix) + 1)::int), 1000)) + 1
  INTO v_next
  FROM profiles
  WHERE upper(employee_id) LIKE upper(p_prefix) || '%'
    AND substring(employee_id FROM length(p_prefix) + 1) ~ '^\d+$';
  RETURN upper(p_prefix) || v_next::text;
END;
$$;

/**
 * Gives every employee of the tenant without an employee_id a code, ordered by
 * outlet then name so each outlet's codes come out roughly contiguous.
 * Existing codes are never touched. Returns how many were assigned.
 */
CREATE OR REPLACE FUNCTION kiosk_assign_employee_codes(p_tenant uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix text;
  v_count  int := 0;
  r        record;
BEGIN
  SELECT code_prefix INTO v_prefix FROM kiosk_settings WHERE tenant_id = p_tenant;
  IF v_prefix IS NULL THEN
    RAISE EXCEPTION 'Face kiosk is not set up for this tenant (no kiosk_settings row).';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('kiosk_codes:' || upper(v_prefix)));

  FOR r IN
    SELECT p.id
    FROM profiles p
    LEFT JOIN outlets o ON o.id = p.outlet_id
    WHERE p.tenant_id = p_tenant
      AND NULLIF(trim(p.employee_id), '') IS NULL
    ORDER BY o.name NULLS LAST, p.first_name, p.last_name, p.created_at
  LOOP
    UPDATE profiles SET employee_id = kiosk_next_employee_code(p_tenant, v_prefix) WHERE id = r.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

/** New employees of a kiosk tenant get a code automatically. */
CREATE OR REPLACE FUNCTION trg_profiles_kiosk_employee_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix text;
BEGIN
  IF NULLIF(trim(NEW.employee_id), '') IS NOT NULL OR NEW.tenant_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT code_prefix INTO v_prefix
  FROM kiosk_settings
  WHERE tenant_id = NEW.tenant_id AND enabled AND auto_assign_codes;
  IF v_prefix IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('kiosk_codes:' || upper(v_prefix)));
  NEW.employee_id := kiosk_next_employee_code(NEW.tenant_id, v_prefix);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_kiosk_employee_code ON profiles;
CREATE TRIGGER profiles_kiosk_employee_code
  BEFORE INSERT ON profiles
  FOR EACH ROW EXECUTE FUNCTION trg_profiles_kiosk_employee_code();

-- ---------------------------------------------------------------------------
-- 8. Kiosk login management
-- ---------------------------------------------------------------------------

/**
 * Creates or resets the kiosk login for an outlet. Callable by the service
 * role, or by a tenant admin/superadmin from the website for their own outlets.
 */
CREATE OR REPLACE FUNCTION kiosk_upsert_login(p_outlet uuid, p_login_id text, p_password text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tenant uuid;
  v_id     uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM outlets WHERE id = p_outlet;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Outlet not found'; END IF;

  -- auth.role() IS NULL = a direct DB session (SQL editor / migration), no JWT.
  IF NOT (auth.role() IS NULL
          OR auth.role() = 'service_role'
          OR COALESCE(my_tenant_id() = v_tenant AND my_role() IN ('admin','superadmin'), false)) THEN
    RAISE EXCEPTION 'Not permitted';
  END IF;
  IF length(coalesce(p_password, '')) < 6 THEN
    RAISE EXCEPTION 'Kiosk password must be at least 6 characters';
  END IF;
  IF coalesce(trim(p_login_id), '') !~ '^[A-Za-z0-9_-]{3,40}$' THEN
    RAISE EXCEPTION 'Kiosk ID may only use letters, digits, - and _ (3-40 characters)';
  END IF;

  INSERT INTO kiosk_logins (tenant_id, outlet_id, login_id, password_hash)
  VALUES (v_tenant, p_outlet, upper(trim(p_login_id)), crypt(p_password, gen_salt('bf', 10)))
  ON CONFLICT (outlet_id) DO UPDATE
    SET login_id = EXCLUDED.login_id,
        password_hash = EXCLUDED.password_hash,
        failed_count = 0,
        locked_until = NULL,
        is_active = true
  RETURNING id INTO v_id;

  -- A password reset signs every device of that outlet out.
  UPDATE kiosk_sessions SET revoked_at = now() WHERE kiosk_login_id = v_id AND revoked_at IS NULL;
  RETURN v_id;
END;
$$;

/** Password check for kiosk-login. Returns the login row id, or NULL. Service role only. */
CREATE OR REPLACE FUNCTION kiosk_check_login(p_login_id text, p_password text)
RETURNS TABLE (kiosk_login_id uuid, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v kiosk_logins%ROWTYPE;
BEGIN
  SELECT * INTO v FROM kiosk_logins WHERE upper(login_id) = upper(trim(p_login_id));
  IF NOT FOUND OR NOT v.is_active THEN
    RETURN QUERY SELECT NULL::uuid, 'invalid'::text; RETURN;
  END IF;
  IF v.locked_until IS NOT NULL AND v.locked_until > now() THEN
    RETURN QUERY SELECT NULL::uuid, 'locked'::text; RETURN;
  END IF;
  IF v.password_hash = crypt(p_password, v.password_hash) THEN
    UPDATE kiosk_logins SET failed_count = 0, locked_until = NULL, last_login_at = now() WHERE id = v.id;
    RETURN QUERY SELECT v.id, 'ok'::text; RETURN;
  END IF;
  UPDATE kiosk_logins
  SET failed_count = CASE WHEN failed_count + 1 >= 5 THEN 0 ELSE failed_count + 1 END,
      locked_until = CASE WHEN failed_count + 1 >= 5 THEN now() + interval '15 minutes' END
  WHERE id = v.id;
  RETURN QUERY SELECT NULL::uuid, 'invalid'::text;
END;
$$;

-- ---------------------------------------------------------------------------
-- 9. Face matching
-- ---------------------------------------------------------------------------

/**
 * Best cosine similarity per employee across the tenant's enrolled faces,
 * highest first. Active employees only.
 */
CREATE OR REPLACE FUNCTION kiosk_match_face(p_tenant uuid, p_embedding extensions.vector(512), p_limit int DEFAULT 3)
RETURNS TABLE (profile_id uuid, similarity double precision)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT e.profile_id, max(1 - (e.embedding <=> p_embedding)) AS similarity
  FROM kiosk_face_embeddings e
  JOIN profiles p ON p.id = e.profile_id AND p.status = 'Active'
  WHERE e.tenant_id = p_tenant
  GROUP BY e.profile_id
  ORDER BY similarity DESC
  LIMIT p_limit;
$$;

/** Best similarity of the embedding against ONE employee's enrolled faces. */
CREATE OR REPLACE FUNCTION kiosk_profile_similarity(p_profile uuid, p_embedding extensions.vector(512))
RETURNS double precision
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT max(1 - (embedding <=> p_embedding)) FROM kiosk_face_embeddings WHERE profile_id = p_profile;
$$;

/** Replaces an employee's enrolled faces. Service role only (kiosk-api enroll). */
CREATE OR REPLACE FUNCTION kiosk_replace_enrollment(
  p_tenant uuid, p_profile uuid, p_outlet uuid, p_enrolled_by uuid,
  p_embeddings jsonb, p_photo_path text
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_count int := 0;
  v_emb   jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_profile AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Employee does not belong to this tenant';
  END IF;
  DELETE FROM kiosk_face_embeddings WHERE profile_id = p_profile;
  FOR v_emb IN SELECT * FROM jsonb_array_elements(p_embeddings) LOOP
    INSERT INTO kiosk_face_embeddings (tenant_id, profile_id, embedding, photo_path, enrolled_by, outlet_id)
    VALUES (p_tenant, p_profile, (v_emb::text)::extensions.vector(512),
            CASE WHEN v_count = 0 THEN p_photo_path END, p_enrolled_by, p_outlet);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- 10. The punch itself
-- ---------------------------------------------------------------------------

/**
 * Records a verified kiosk punch, deciding in vs out from the employee's open
 * punch. Writes attendance + punches exactly like essl-punch (source 'device',
 * auto-approved), then touches the attendance row so
 * trg_recompute_attendance_from_punches scores status / Late / total_hours
 * with the tenant's own rules — the same path every device punch takes.
 *
 * Raises 'KIOSK_TOO_SOON|<type>|<HH:MM>' when the employee punched less than
 * min_punch_gap_minutes ago (double tap / walked past twice).
 */
CREATE OR REPLACE FUNCTION kiosk_record_punch(p_tenant uuid, p_profile uuid, p_outlet uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_set        kiosk_settings%ROWTYPE;
  v_now_ist    timestamp := now() AT TIME ZONE 'Asia/Kolkata';
  v_today      date      := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_time       text      := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'HH24:MI');
  v_last       record;
  v_att_id     uuid;
  v_att_date   date;
  v_type       text;
  v_punch_id   uuid;
  v_lat        numeric;
  v_lng        numeric;
  v_att        record;
  v_first_in   text;
BEGIN
  SELECT * INTO v_set FROM kiosk_settings WHERE tenant_id = p_tenant;
  IF NOT FOUND OR NOT v_set.enabled THEN
    RAISE EXCEPTION 'Face kiosk is disabled for this company.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_profile AND tenant_id = p_tenant AND status = 'Active') THEN
    RAISE EXCEPTION 'Employee is not active.';
  END IF;

  -- Serialise concurrent punches for the same employee (two kiosks, double tap).
  PERFORM pg_advisory_xact_lock(hashtext('kiosk_punch:' || p_profile::text));

  -- Latest punch in the last two days.
  SELECT pu.punch_type, pu.punch_time, pu.created_at, a.id AS att_id, a.date
  INTO v_last
  FROM punches pu
  JOIN attendance a ON a.id = pu.attendance_id
  WHERE a.profile_id = p_profile
    AND a.date >= v_today - 1
    AND pu.approval_status <> 'rejected'
  ORDER BY pu.created_at DESC
  LIMIT 1;

  IF v_last.created_at IS NOT NULL
     AND v_last.created_at > now() - make_interval(mins => v_set.min_punch_gap_minutes) THEN
    RAISE EXCEPTION 'KIOSK_TOO_SOON|%|%', v_last.punch_type, left(v_last.punch_time, 5);
  END IF;

  IF v_last.punch_type = 'in'
     AND (v_last.date = v_today
          OR v_last.created_at > now() - make_interval(hours => v_set.night_shift_hours)) THEN
    -- Close the open shift (same day, or a night shift that started yesterday).
    v_type := 'out';
    v_att_id := v_last.att_id;
    v_att_date := v_last.date;
  ELSE
    v_type := 'in';
    v_att_date := v_today;
  END IF;

  SELECT geofence_lat, geofence_lng INTO v_lat, v_lng FROM outlets WHERE id = p_outlet;

  IF v_att_id IS NULL THEN
    INSERT INTO attendance (tenant_id, profile_id, date, status, location, punch_in_lat, punch_in_lng, out_of_geofence)
    VALUES (p_tenant, p_profile, v_att_date, 'Present', 'Office (Kiosk)', v_lat, v_lng, false)
    ON CONFLICT (profile_id, date) DO NOTHING;
    SELECT id INTO v_att_id FROM attendance WHERE profile_id = p_profile AND date = v_att_date;
  END IF;

  INSERT INTO punches (attendance_id, punch_time, punch_type, source, approval_status)
  VALUES (v_att_id, v_time, v_type, 'device', 'approved')
  RETURNING id INTO v_punch_id;

  -- Re-score the day (status / Late / total_hours) through the existing trigger.
  IF v_type = 'out' THEN
    UPDATE attendance SET punch_out_lat = v_lat, punch_out_lng = v_lng WHERE id = v_att_id;
  ELSE
    UPDATE attendance SET total_hours = total_hours WHERE id = v_att_id;
  END IF;

  SELECT status, total_hours INTO v_att FROM attendance WHERE id = v_att_id;
  SELECT min(punch_time) INTO v_first_in FROM punches
  WHERE attendance_id = v_att_id AND punch_type = 'in' AND approval_status = 'approved';

  RETURN jsonb_build_object(
    'punch_id', v_punch_id,
    'punch_type', v_type,
    'punch_time', v_time,
    'attendance_id', v_att_id,
    'date', v_att_date,
    'status', v_att.status,
    'total_hours', v_att.total_hours,
    'first_in', v_first_in
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 11. Lock the functions down
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION kiosk_next_employee_code(uuid, text)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_assign_employee_codes(uuid)               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION trg_profiles_kiosk_employee_code()              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_check_login(text, text)                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_match_face(uuid, extensions.vector, int)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_profile_similarity(uuid, extensions.vector) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_replace_enrollment(uuid, uuid, uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_record_punch(uuid, uuid, uuid)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION kiosk_upsert_login(uuid, text, text)            FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION kiosk_upsert_login(uuid, text, text)         TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION kiosk_next_employee_code(uuid, text), kiosk_assign_employee_codes(uuid),
  kiosk_check_login(text, text), kiosk_match_face(uuid, extensions.vector, int),
  kiosk_profile_similarity(uuid, extensions.vector),
  kiosk_replace_enrollment(uuid, uuid, uuid, uuid, jsonb, text),
  kiosk_record_punch(uuid, uuid, uuid) TO service_role;
