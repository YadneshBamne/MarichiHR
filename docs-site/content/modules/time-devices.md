---
title: Time devices, face check and GPS tracking
description: The hardware and proof options for recording attendance, covering biometric terminals, selfie-and-location clock-in with face matching, and GPS field tracking, and what has and has not been tried on real devices.
order: 5
---

**In short.** Beyond the plain "Clock in" button, MarichiHR has three optional ways to record working time with more evidence: **biometric terminals** at the door (fingerprint, face or card machines that push punches to the system), **face-checked clock-in** on a phone or laptop (selfie, location, face matching, flags for a human to review), and **GPS field tracking** for staff who work away from an office. All three feed the same attendance records described in [Attendance](/modules/attendance), and none of them lets a machine silently punish anyone: the system flags, a person decides.

> **Important: what has been tried on real hardware.** The terminal receivers (ZKTeco/eSSL-style push and Hikvision events) have been tested **only against simulated terminals** written for the automated tests. **No real terminal has been connected to the live system yet.** The message formats follow community descriptions of the protocols rather than a manufacturer document, and the code says so; the first real terminal is expected to need a check. The face check was exercised in a real browser with a **fake camera feed** (a prepared picture), not a real webcam or phone camera, and its thresholds are starting points that have not been tuned on real scores. GPS tracking and the map were tried on a small scale with a real map token and a short real phone test (a handful of points), and background tracking on phones has not been tried at all, because there is no native app.

All three features are **plan features**: GeoMark is included in the Enterprise plan; biometric terminals and GPS tracking are add-ons (any feature can be added to a plan as an add-on). See [Plans and apps](/architecture/plans-and-apps). Terminals and face-checked clock-in also require the Attendance app; GPS tracking needs only its plan feature. All three exist only on the MongoDB API.

## 1. Biometric terminals

### How the connection works

Terminals made by ZKTeco, and the brands built on its platform (eSSL, Realtime, Matrix and others), can be set to "push" their punches to a server. The important design fact is that the **terminal calls the server**, not the other way round, so the office needs no fixed address or open port. The system never reaches into the terminal and never asks for biometric templates.

```mermaid
sequenceDiagram
  participant T as Terminal
  participant S as MarichiHR API
  participant A as Attendance
  T->>S: GET /iclock/cdata?SN=serial (handshake)
  S-->>T: options, attendance logs only
  T->>S: POST /iclock/cdata?table=ATTLOG (punch lines)
  S->>S: store punch once, find person by terminal ID
  S->>A: clock in or out at the punch time
  S-->>T: OK: n
```

The endpoints, all under `/iclock` and mounted before the JSON and form parsers because the bodies are plain text:

| Endpoint | Purpose |
|---|---|
| `GET /iclock/cdata?SN=<serial>` | Handshake. The answer tells the terminal to send **attendance logs only** (`TransFlag=TransData AttLog`) and sets timing options. |
| `POST /iclock/cdata?SN=<serial>&table=ATTLOG` | Punch lines: employee ID on the terminal, date, time, an in/out state and a verify type. Any other table (user lists, templates, photos, operation logs) is acknowledged and **dropped, never stored**. |
| `GET /iclock/getrequest`, `POST /iclock/devicecmd` | The terminal polls for commands. The system never sends any and just answers `OK`. |

A **Hikvision** face terminal is also supported through a second route, `POST /hik/<serial>/<token>`, using the terminal's "HTTP listening" setting. It reads only who (the employee number set on the terminal) and when; a photo that arrives with the event is never kept. The token is derived from the serial and the server's secret, because these terminals have no login: only a terminal that was registered and told its exact address can post. The newest unrecognised body is kept on the terminal's row (text only) so the first real terminal can be checked against the layout.

### Registration and the "serial number only" limit

The terminal protocol has **no real login**: a serial number is all that identifies a machine. The system therefore treats the serial as an identifier, not a secret, and accepts a punch only when all of these hold:

1. the serial was **registered by HR** for a company (`POST /api/v1/devices`, serial 4 to 40 characters from the label on the back; unique across all companies, a clash answers 409);
2. the registration is active;
3. the owning company still has the **biometric terminals** feature and the **Attendance** app.

Anything else gets a 403 `ERROR: unknown terminal`. Registration records the name, an optional work location (used as the punch location) and an optional time zone: terminal timestamps are the machine's wall clock, so they are read in the terminal's zone, defaulting to the company's. Each terminal accepts punches only from **two days before its registration**; older history that a terminal may resend is marked `ignored_old`.

### Mapping people to terminal IDs

A terminal knows a person by an ID ("PIN") typed or enrolled on the machine. HR maps each employee to that ID (`PUT /devices/people/:id`, letters and digits up to 24 characters, unique within the company). "Use employee codes" (`POST /devices/people/use-codes`) fills the number part of each code for everyone without an ID (`EMP0007` becomes `7`), skipping clashes. When an ID is set, **punches that arrived earlier for that ID are replayed** automatically.

### What happens to a punch

Every punch is stored once (a unique key on device, ID and time makes the terminal's retries harmless) and then applied. The outcome is recorded as its status:

| Status | Meaning |
|---|---|
| `applied` | Became a clock-in or clock-out, with the direction. |
| `unknown_user` | No employee has this terminal ID yet. Replayed when HR sets it. |
| `rejected` | Refused, with a reason: the terminal clock is more than ten minutes ahead of real time, the person has left, a later punch is already recorded, or the attendance rules refused it (for example the day is locked). |
| `duplicate_tap` | A second tap within 60 seconds of the previous applied punch for that person. |
| `ignored_old` | Before the terminal's accept-from date. |
| `dismissed` | HR looked at an `unknown_user` or `rejected` punch and set it aside. |

Direction: the terminal's own out keys (states 1 and 5) clock the person **out**; otherwise the punch clocks them **in**, or **out** if they are already clocked in. The attendance service is called with the punch's own time and method `biometric`, so the policy, locks and overtime rules apply as for any punch, and a biometric punch counts as proof of place for geofence policies. Terminal punches that need a human (`unknown_user`, `rejected`) appear in the HR inbox on Home and in `/devices` › Punches (`GET /devices/punches`, `POST /devices/punches/:id/dismiss`).

### Privacy and limits

- **Templates stay on the device.** Fingerprint, face and iris templates, user lists and photos are never requested, stored or processed here.
- Only HR (`hr_admin`, `system_admin`) can manage terminals (`/api/v1/devices`), and every registration, change and mapping is audited.
- **Plain http is the open risk.** Many terminals cannot use https, while the hosting platform answers only https and redirects plain requests, which terminals do not follow. A small forwarder (`deploy/http-forwarder`) exists that accepts the terminal's plain-http post and relays it unchanged over https to the API (it only passes `/iclock/*` and `/hik/<serial>/<token>`, logs no bodies and stores nothing), and the API can show HR the plain-http address through `DEVICE_PUSH_HOST` and `DEVICE_PUSH_PORT`. The forwarder has **not** been run against a real terminal in production.
- The handshake and ATTLOG text formats come from community implementations of the protocol. A separate capture tool and a one-page procedure for a shop to record what a machine actually sends were prepared, but no capture result is recorded in the project.
- Not built: sending users or templates to a terminal, remote door control, a native device SDK.

## 2. Face-checked clock-in (GeoMark and Visage)

### What it does

With the feature switched on, a person clocks in or out by taking a **selfie** and sharing their **location**. The server checks the location against the office geofences, keeps the selfie in private storage, optionally compares a face reading with the person's registered face, and decides one of two statuses: **verified** (nothing odd) or **flagged** (a manager or HR should look). It **never blocks** a punch because of what it sees; it flags. The reason is honest: the face numbers are produced in the browser, so a determined person could send false numbers. The system treats them as evidence for a human reviewer, not as a lock.

### Settings (HR)

`GET/PUT /api/v1/geomark/settings`:

| Setting | Meaning |
|---|---|
| `enabled`, `requireProof` | Switch the feature on; when proof is required the plain clock-in button is refused (`PROOF_REQUIRED`) and only this route can clock people in. |
| `requireSelfie`, `requireLocation`, `maxAccuracyMeters` | What a punch must carry, and how vague a location may be (10 to 2,000 m). |
| `faceMatching`, `faceStrictness` | Compare faces; strictness `relaxed`, `normal` or `strict` means a similarity of 0.5, 0.6 or 0.7. |
| `livenessChallenge` | Ask for a head turn. |
| `locationRule` | `mobile_only` (default: computers skip the office-area check because they have no GPS) or `all`. |
| `retentionDays` | How long proof photos are kept: 7 to 730, default 90. |

### Registering a face

A person registers once on the **My face** page. They must **consent** (the photo is biometric data; consent is recorded and the request is refused without it). The browser reads three face readings with the open-source `@vladmandic/human` library (models served from the app's own static files, with no outside service) and uploads a reference photo (JPEG, PNG or WebP, up to 2 MB) with the readings. A reading is an *embedding*, a list of about 1,000 numbers from which the face cannot be rebuilt; the server **stores it encrypted** (the same field encryption used for bank numbers, see [Data protection](/security/data-protection)). The registration is `pending` until **HR approves the photo** (`POST /geomark/enrolments/:id/decision`, a reason is required to refuse). Later, `POST /geomark/enrol/sample` adds another device (a laptop webcam) if its reading matches the approved face closely enough; up to eight readings are kept. People can erase their face data at any time (`DELETE /geomark/enrol`).

### The punch and its flags

`POST /geomark/punch` takes the selfie, coordinates and accuracy, a device type, the liveness result, a virtual-camera hint and the face reading. The punch itself goes through the **same attendance code** as the plain button, so policy, locks and double-punch rules apply. The check record can carry these flags:

| Flag | Raised when |
|---|---|
| `outside_fence` | The location is outside the person's office fence (or the nearest one). |
| `low_accuracy` | The location accuracy is worse than the company's limit. |
| `face_mismatch` | The reading's best similarity to the registered readings is below the strictness threshold. |
| `face_not_checked` | A reference exists but no usable reading came with the punch. |
| `liveness_failed` | The head-turn challenge was required and failed (it accepts a turn in either direction, because the camera preview is mirrored). |
| `virtual_camera` | The camera's name looks like a virtual camera. |

With no approved face on file, the face status is simply "no reference" and nothing is flagged for it. Flagged punches notify the person's manager (HR if there is none) and appear in the Home inbox as "Clock-in checks".

### Review and retention

Managers (their reporting line) and HR review proofs at `GET /geomark/checks`, see the proof next to the reference photo through 5-minute signed links, and approve or reject each one (`POST /geomark/checks/:id/decision`), or accept many at once. Nobody reviews their own punch. A **rejection never changes the attendance day by itself**: the person is told why and receives an automatic task to fix it, and if their time was wrong they raise a regularisation. Accepting is audited.

The daily `geomark-purge` job (03:20 UTC) deletes proof photos older than each company's retention period and deletes the face profiles of people who have **left the company**.

> **Note:** The thresholds are starting points based on the library's guidance. A sample comparison placed different people around 0.45, but similarity for the *same* person across different cameras has not been measured, so HR should tune strictness using the real scores shown on the review list. A stronger face-recognition provider could sit behind the same flags; none is wired in.

## 3. GPS field tracking

### Built to be fair to the people tracked

Tracking is designed so that it can be explained to staff, and the rules are enforced by the server rather than promised in a policy document:

- **HR names who is tracked**, and the working hours. Nobody else is ever tracked (`PUT /tracking/settings`: hours, ping interval of 30 to 600 seconds, retention of 1 to 365 days with a default of 30, and the list of people).
- **The person starts each session themselves**, after agreeing to what is shared (`POST /tracking/start` requires consent) and only inside the working hours. The window may cross midnight for night shifts.
- **The phone reports only inside the hours.** A ping outside them ends the session. Pings closer than ten seconds are ignored. Removing a person from the list, or switching tracking off, closes their session at once.
- **Visibility is limited**: managers see their own reporting line, HR sees everyone, and each person always sees their own route. Viewing someone else's trail is written to the audit log.
- Points are deleted after the retention period by the `tracking-purge` job (03:40 UTC), which also closes sessions left open for over 20 hours.

### Live view, trail and map

`GET /tracking/live` shows each active person's last position and marks them *stale* when no ping has arrived for max(three intervals, five minutes). `GET /tracking/trail?date=` returns the points for a company-local day with the distance travelled. The web page draws the route on a map (Mapbox GL, loaded only when needed, with a replay slider); the API hands the browser a **public** map token only, and refuses to pass on a secret token. The route can be snapped to roads from the browser using the map provider's routing services, falling back to straight lines where a stretch cannot be matched; poor phone GPS stays poor.

The `tracking-watch` job (every five minutes) notifies a person's manager (HR if none) **once per silence** when someone stops reporting (tab closed, phone locked, no signal); a fresh ping re-arms the alert.

### Limits

- There is **no native app**. The web page reports only while it is open and the screen awake, so field staff who lock their phone will appear as "stopped reporting". Background tracking would need a native app, which is not built.
- The map and road snapping need a map-provider token configured on the host; without it the page shows the last position and says the map is not set up.
- Browser location on a computer is approximate (Wi-Fi or IP based), which is why the office-area check can be limited to phones.

## Notifications and jobs

| Event | Who is told |
|---|---|
| A face photo is submitted | HR admins |
| A face photo is approved or refused | The person |
| A punch is flagged | The person's manager, or HR |
| A clock-in is rejected on review | The person, plus a task |
| Someone stops reporting location | Their manager, or HR |

Jobs: `geomark-purge` (daily 03:20 UTC), `tracking-purge` (03:40), `tracking-watch` (every five minutes). See [Events and jobs](/architecture/events-and-jobs).

## API areas

`/api/v1/devices` (HR), `/iclock/*` and `/hik/*` (terminals, unauthenticated by design but gated by registration), `/api/v1/geomark`, `/api/v1/tracking`.
