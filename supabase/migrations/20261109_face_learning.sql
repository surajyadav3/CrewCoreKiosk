-- ===========================================================================
-- Face kiosk: keep recognising people as their face changes
-- ===========================================================================
-- A face registered on day 1 matches less well every day after (light, time
-- of day, hair, beard, glasses). Real logs showed one employee going from 0.94
-- on registration day to 0.65 four days later, below the face-only cut-off.
--
-- So a confident kiosk punch also saves that face (source 'punch') next to the
-- registration faces (source 'enroll'). Matching already takes the best score
-- across all of an employee's faces, so recent faces keep them recognised.
-- One learned face is kept per day (the latest), for the last p_keep days the
-- employee punched, so the set spans different days and light, not one
-- morning. Registration faces are never removed here: they stay until an
-- admin deletes the registration or the employee is registered again
-- (kiosk_replace_enrollment deletes every row for the employee).
-- ===========================================================================

ALTER TABLE kiosk_face_embeddings
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'enroll';
ALTER TABLE kiosk_face_embeddings DROP CONSTRAINT IF EXISTS kiosk_face_embeddings_source_check;
ALTER TABLE kiosk_face_embeddings
  ADD CONSTRAINT kiosk_face_embeddings_source_check CHECK (source IN ('enroll', 'punch'));
GRANT SELECT (source) ON kiosk_face_embeddings TO authenticated;

/** Saves a face from a confident punch: one per IST day, for the last p_keep days. Service role only (kiosk-api). */
CREATE OR REPLACE FUNCTION kiosk_learn_face(
  p_tenant uuid, p_profile uuid, p_outlet uuid, p_embedding extensions.vector(512), p_keep int DEFAULT 20
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  -- Only for someone who is still registered.
  IF NOT EXISTS (
    SELECT 1 FROM kiosk_face_embeddings
    WHERE profile_id = p_profile AND tenant_id = p_tenant AND source = 'enroll'
  ) THEN
    RETURN;
  END IF;

  -- Today's newest face replaces today's earlier one.
  DELETE FROM kiosk_face_embeddings
  WHERE profile_id = p_profile AND source = 'punch'
    AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date;

  INSERT INTO kiosk_face_embeddings (tenant_id, profile_id, embedding, outlet_id, source)
  VALUES (p_tenant, p_profile, p_embedding, p_outlet, 'punch');

  DELETE FROM kiosk_face_embeddings
  WHERE id IN (
    SELECT id FROM kiosk_face_embeddings
    WHERE profile_id = p_profile AND source = 'punch'
    ORDER BY created_at DESC, id
    OFFSET greatest(p_keep, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION kiosk_learn_face(uuid, uuid, uuid, extensions.vector, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION kiosk_learn_face(uuid, uuid, uuid, extensions.vector, int) TO service_role;
