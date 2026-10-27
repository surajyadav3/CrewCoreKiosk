-- One-time setup of the Face Kiosk for IndWell Hotel. Run AFTER
-- migrations/20261016_face_kiosk.sql. Safe to re-run: settings upsert, codes
-- are only given to employees who have none, and logins are only created for
-- outlets that don't have one yet.
--
-- Returns the generated Kiosk ID + password for every new outlet login —
-- passwords are stored only as bcrypt hashes, so save this output.

INSERT INTO kiosk_settings (tenant_id, code_prefix)
VALUES ('71a81994-32f4-428e-93ab-6f20f64a1858', 'IW')
ON CONFLICT (tenant_id) DO NOTHING;

SELECT kiosk_assign_employee_codes('71a81994-32f4-428e-93ab-6f20f64a1858') AS codes_assigned;

WITH outlets_ranked AS (
  SELECT o.id, o.name,
         'IW-' || upper(regexp_replace(o.name, '[^A-Za-z0-9]', '', 'g')) AS base_id,
         (SELECT count(*) FROM profiles p WHERE p.outlet_id = o.id AND p.status = 'Active') AS emps
  FROM outlets o
  WHERE o.tenant_id = '71a81994-32f4-428e-93ab-6f20f64a1858'
    AND o.is_active
    AND NOT EXISTS (SELECT 1 FROM kiosk_logins k WHERE k.outlet_id = o.id)
),
named AS (
  -- Outlets whose names collapse to the same ID (e.g. "Rustic CS" / "Rustic-Cs")
  -- get -2, -3…; the outlet with the most employees keeps the plain ID.
  SELECT id, name, emps,
         base_id || CASE WHEN row_number() OVER (PARTITION BY base_id ORDER BY emps DESC, name) > 1
                         THEN '-' || row_number() OVER (PARTITION BY base_id ORDER BY emps DESC, name) ELSE '' END AS login_id,
         -- 8 characters, no look-alikes (0/O, 1/l/I).
         (SELECT string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789',
                                   (get_byte(extensions.gen_random_bytes(1), 0) % 54) + 1, 1), '')
          FROM generate_series(1, 8) WHERE id IS NOT NULL) AS password
  FROM outlets_ranked
)
SELECT name AS outlet, emps AS employees, login_id AS kiosk_id, password,
       kiosk_upsert_login(id, login_id, password) IS NOT NULL AS created
FROM named
ORDER BY name;
