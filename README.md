# CrewCore Face Kiosk

A separate app for a **shared device at each outlet** (Android tablet / iPad).
Employees punch in and out with **just their face**. Punches land in the same Supabase project as the
CrewCore app and crewcore.in, so they show up there immediately, and the employee gets a "Clocked In ✅" notification.

## How a punch works

1. The kiosk is signed in once with the outlet's **Kiosk ID + password**. The camera stays on.
2. The employee looks at the camera and taps **Punch**. On the device:
   - ML Kit finds the face and checks it (one person, close enough, facing the camera, eyes open)
   - **MiniFASNet** anti-spoofing rejects printed photos and phone screens
   - **FaceNet-512** turns the face into a 512-number embedding
3. `kiosk-api` compares the embedding with **every enrolled face in the company**. The best match is punched only if
   its similarity is at least `max(match_threshold, 0.68)` **and** it beats the next-closest employee by 0.05.
   Otherwise the employee is asked to try again.
4. `kiosk_record_punch()` writes `attendance` + `punches` with `source = 'device'`, the same path the eSSL biometric
   devices use, so the existing triggers work out Present/Late/Half Day and hours. Whether it's IN or OUT is
   decided on the server: an open punch-in gets closed, and a night shift that started yesterday is closed too.
5. The employee gets an `app_notifications` row plus an Expo push, which shows in the CrewCore app and on the website.

**Failures.** Every attempt is logged in `kiosk_attempts` with its similarity score. Every `max_attempts`-th failure in a
row at a kiosk (within 10 minutes) is **flagged**: the photo is saved to the private `kiosk-photos` bucket and
HR/admins are notified. Older app builds that still send an employee code keep the old code + face check and lockout.

## Outlet tools

The outlet's Kiosk ID + password is the only login. There is no separate manager sign-in.
On the kiosk screen, **Register face** opens enrollment directly and the **⚙ icon** opens the outlet tools:

- **Register a face:** enter the code, then take 3 live photos and save. Only employees of this outlet can be
  registered here. A face that's already registered to another employee is refused.
- **Outlet roster:** who at this outlet is registered and who isn't.
- **Failed attempts:** this outlet's flagged and other attempts, with photos and match scores.
- **Sign out kiosk:** unlinks the device from the outlet.

## Backend pieces

| Piece | Where |
|---|---|
| Tables, functions, bucket | `supabase/migrations/20261016_face_kiosk.sql` |
| IndWell setup (codes + outlet logins) | `supabase/provision_indwell.sql` |
| Device sign-in | `supabase/functions/kiosk-login` |
| Punch / enroll / review API | `supabase/functions/kiosk-api` |

Settings per company are in `kiosk_settings`: `match_threshold`, `max_attempts`, `lockout_minutes`,
`min_punch_gap_minutes`, `night_shift_hours`, `require_liveness`, `store_success_photos`.

To reset an outlet's kiosk password (this signs out that outlet's devices), run this from SQL or the website as an admin:

```sql
select kiosk_upsert_login('<outlet uuid>', 'IW-SUTRAVS', 'new-password');
```

## Build & run

The app uses native modules (camera, ML Kit, TFLite), so it needs a dev build. **Expo Go won't work.**

```bash
npm install
npx expo prebuild --platform android
npx expo run:android            # dev build on a connected tablet
# release APK:
cd android && ./gradlew assembleRelease
```

`.env` needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (same as the CrewCore app).

**Kiosk device tips:** turn on Android **screen pinning** (or a kiosk/MDM launcher) so staff can't leave the app.
Mount the tablet at face height with even, front-facing light, and keep it on a charger.

## Models

`assets/models/` contains FaceNet-512 (from shubham0204/FaceRecognition_With_FaceNet_Android) and MiniFASNet anti-spoof
models (minivision-ai/Silent-Face-Anti-Spoofing, TFLite conversion by shubham0204). Both are Apache-2.0.
**Changing the FaceNet model means everyone has to re-enroll.**
