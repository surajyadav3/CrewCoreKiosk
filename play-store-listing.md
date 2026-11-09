# Google Play — CrewCore Attendance (com.crewcore.kiosk)

Paste-ready answers for Play Console. Character limits noted where Play enforces them.

---

## 1. Create app

| Field | Answer |
|---|---|
| App name | CrewCore Attendance |
| Default language | English (United States) – en-US |
| App or game | App |
| Free or paid | Free |

---

## 2. Main store listing (Grow → Store presence → Main store listing)

**App name** (30 max)
```
CrewCore Attendance
```

**Short description** (80 max)
```
Face punch-in attendance kiosk for CrewCore teams. Liveness-checked, fast.
```

**Full description** (4000 max)
```
CrewCore Attendance turns a tablet at your outlet into a shared attendance kiosk for CrewCore.

Employees punch in and out with just their face. Each punch goes straight into your CrewCore account, where it shows up in the CrewCore app and on crewcore.in right away.

HOW IT WORKS
• Sign the tablet in once with your outlet's Kiosk ID and password.
• An employee fits their face in the oval and taps Punch In / Out.
• The face is checked on the device for liveness, so printed photos and phone screens are rejected.
• CrewCore recognises the employee and decides whether it's a punch-in or a punch-out, including night shifts.
• The screen confirms the punch with the employee's name, time, late or on-time status, hours worked and today's sessions.
• The employee also gets a "Clocked In" notification in the CrewCore app.

FOR MANAGERS
• Register an employee's face in three guided photos.
• See who at the outlet is registered and who isn't, with search.
• Review failed and flagged attempts, with the photos captured.
• Repeated failed attempts are flagged with a photo and HR is alerted.

PRIVACY
Face photos are converted into a numeric face template that is used only to verify the employee's identity for attendance. It is never used for advertising and never sold or shared with third parties.

CrewCore Attendance needs a CrewCore company account. Ask your HR or admin team for your outlet's kiosk login.
```

**Graphics** (required — not in the repo yet)
- App icon: 512×512 PNG, ≤1 MB → resize `assets/icon.png`
- Feature graphic: 1024×500 PNG/JPG (no transparency)
- Phone screenshots: at least 2 (16:9 or 9:16, 320–3840 px per side)
- 7" and 10" tablet screenshots: recommended, since this is a tablet kiosk app

**Store settings**
| Field | Answer |
|---|---|
| Category | Business |
| Tags | Business, Productivity, Time tracking (pick the closest Play offers) |
| Contact email | prakashgovtportal@gmail.com |
| Website | https://crewcore.in |
| Phone (optional) | +91 9306017727 |

---

## 3. App content (Policy → App content)

### Privacy policy
```
https://crewcore.in/privacy
```
The policy page must explicitly cover face photos / face templates (what is collected, why, retention, deletion), or the review will fail.

### App access
"All or some functionality is restricted" → Add instructions:

| Field | Value |
|---|---|
| Name | Demo kiosk |
| Username | CC-DEMO |
| Password | FEjdwjXs |
| Other info | see below |

```
1) On the sign-in screen enter Kiosk ID CC-DEMO and password FEjdwjXs.
2) A face must be registered before it can punch: tap "Register" at the top right, enter employee code CC1008 (demo employee "Test 01"), tap Find, take the 3 guided photos and tap Save face.
3) Back on the kiosk screen: fit your face in the oval and tap "Punch In / Out". Punching again within 2 minutes is blocked on purpose and shows a countdown.
4) "Tools" (top right) opens the roster and failed-attempt review; the kiosk login is all that's needed.
Face data is converted to a numeric template used only to verify the employee for attendance.
```

### Ads
No, my app does not contain ads.

### Content rating (IARC questionnaire)
- Category: **All other app types** (Utility, Productivity, Communication, or Other)
- Violence, sexuality, language, controlled substances, gambling: **No** to all
- Users can interact or exchange content: **No**
- Shares user's current physical location with other users: **No**
- Allows users to purchase digital goods: **No**
- Unrestricted internet / web browser: **No**
- Expected result: **Everyone / PEGI 3 / IARC 3+**

### Target audience and content
- Target age group: **18 and over** only
- Appeal to children: **No**

### News app: No
### COVID-19 contact tracing/status: No
### Government app: No
### Financial features: My app doesn't provide any financial features
### Health: My app does not have any health features

---

## 4. Data safety

### Overview questions
| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** (all calls go to Supabase over HTTPS) |
| Which account creation methods does your app support? | **None of the above / My app does not allow users to create an account** — accounts are created by the employer in CrewCore, not in the app. Users log in with credentials provided by their organization. |
| Do you provide a way for users to request that their data is deleted? | **Yes** — via the employer's HR/admin or the support contact on https://crewcore.in |

### Data types collected

None of the data below is **shared** (Supabase acts as a service provider, which Play does not count as sharing). None of it is processed ephemerally. All of it is **required** (users can't turn it off).

| Category → Type | Collected | Shared | Purposes | Why |
|---|---|---|---|---|
| Personal info → **Email address** | Yes | No | App functionality, Account management | Manager sign-in |
| Personal info → **User IDs** | Yes | No | App functionality, Fraud prevention / security / compliance | Employee code typed at each punch; kiosk ID |
| Personal info → **Other info** | Yes | No | App functionality, Fraud prevention / security / compliance | Face template (numeric embedding) used to match the employee |
| Photos and videos → **Photos** | Yes | No | App functionality, Fraud prevention / security / compliance | Enrollment photo; photo saved on flagged/failed attempts (and on successful punches if the company enables it) |
| App activity → **Other actions** | Yes | No | App functionality | Punch-in / punch-out records and attempt logs |

**Not collected:** location, financial info, health, messages, contacts, calendar, audio, files, web history, installed apps, advertising ID, crash logs / diagnostics (no analytics or crash SDKs in the app).

---

## 5. Release

1. Download the AAB (versionCode 2, 103.6 MB) from the latest Android production build on expo.dev → surajyadav3 → crewcore-face-kiosk → Builds.
2. Testing → **Internal testing** (or Production) → Create new release → upload the AAB.
3. Release name: `1.0.0 (2)` · Release notes:
   ```
   <en-US>
   First release of CrewCore Attendance.
   </en-US>
   ```
4. Review the release → **Start rollout** → Publishing overview → **Send for review**.

Note: personal developer accounts created after Nov 2023 must run a **closed test with at least 12 testers for 14 days** before Production access is granted. Organization accounts are exempt.

After this first manual upload, later releases can use `eas submit -p android` once a Play service-account key is added to `eas.json`.
