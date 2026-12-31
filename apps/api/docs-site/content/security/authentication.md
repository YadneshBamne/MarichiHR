---
title: Authentication
description: How people prove who they are: passwords, tokens, forced password change, reset links, lockout, multi-factor authentication, single sign-on and sessions.
order: 2
---

**In short.** A person signs in with their email and password, and if they have switched on multi-factor authentication (MFA) they also enter a six-digit code. The API then gives their browser a short-lived access token (15 minutes) and a long-lived, rotating refresh token (30 days). Tokens stop working immediately when a password changes or a person's access ends. Repeated wrong passwords lock the account for 15 minutes. Companies can add single sign-on through their own identity provider, and can require MFA for all administrators.

The code lives in `apps/api/src/modules/auth/` (`auth.mongo.ts` for the production MongoDB API, `password-reset.mongo.ts`, `oidc.sso.ts`) with the token check in `apps/api/src/middleware/auth.middleware.ts`.

## Email and password

### The login form

`POST /api/v1/auth/login` takes an email and a password. The email is trimmed, lower-cased and stripped of invisible characters (people often paste addresses with a hidden space). If the password has leading or trailing spaces, the server also tries it without them.

Passwords are stored as **bcrypt** hashes with cost factor 12. They are never returned by any endpoint and never written to the audit log. When someone chooses a password the rule is: at least 10 characters, including a letter and a number (`strongPassword` in `auth.mongo.ts`).

### The organisation prompt

One email address can exist in more than one company (a consultant, or someone with two employers on the platform). The login form first tries the email alone:

- If the email and password match in exactly one company, the person is signed in; no organisation is asked for.
- If they match in **several** companies, the API answers `400 ORG_REQUIRED` and the form asks for the organisation's workspace address (its *slug*).

Only someone who knows the password learns that the email is used in several organisations: the server checks the password against every account with that email first, and a wrong password gets the same generic `Invalid credentials` answer whether or not the email exists. This avoids leaking which addresses are registered.

### Who may sign in

A login succeeds only if the user account is active, the company is active, and the person has not left. A terminated employee is refused ("Account has been deactivated"), with one exception: a person whose only role is `alumni` (see below).

## Tokens

### The access token

A JSON Web Token (JWT) signed with `JWT_ACCESS_SECRET`. It lives for 15 minutes unless `JWT_ACCESS_EXPIRES_IN` says otherwise. The browser sends it in the `Authorization: Bearer ...` header. It carries these claims:

| Claim | Meaning |
|---|---|
| `userId`, `tenantId` | Who, and which company. The company comes from here, never from the request. |
| `employeeId` | The person's employee record, if they have one |
| `roleIds` | The role **names** (for example `hr_admin`) |
| `email` | The sign-in address |
| `pwc` | Present and true while the person must change their password |
| `msu` | Present and true while the company requires MFA and this administrator has not set it up |
| `iat`, `exp` | Issued at, expires |

The token is not stored on the server. Because roles are inside it, a role change takes effect when the next access token is issued (within 15 minutes, or at once if the person signs in again).

### The refresh token

A random 512-bit value (`crypto.randomBytes(64)`), kept in the `refresh_tokens` collection with an expiry. `POST /api/v1/auth/refresh` exchanges it for a new access token **and a new refresh token** (rotation). Each refresh slides the window another 30 days, so someone who uses the app regularly stays signed in, while a token unused for 30 days dies (a TTL index removes expired rows).

To keep a page that reloads in the middle of a refresh from being signed out, the old refresh token is given a 60-second grace period instead of being cancelled instantly. After that it is dead. If a person's account has been deactivated, a refresh revokes all their tokens and fails.

> **Note:** only a SHA-256 fingerprint of each refresh token is stored (a 64-character value), never the token itself. The token lives only in the person's browser, so a copy of the database cannot be used to sign in. Tokens saved before this was introduced are converted to fingerprints automatically when the server starts, so nobody is signed out by the change.

### Revocation

Ending someone's access must not wait for the 15-minute token to expire. Three events revoke immediately: a **password change or reset**, **archiving** a person, and an **exit that is paid**. Each one:

1. marks every refresh token of the user as revoked, and
2. records a "tokens valid from" moment (`users.tokensValidFrom`, `apps/api/src/infrastructure/auth/revoke.ts`).

Every request compares the token's `iat` to that moment, using an in-memory map that needs no database call. A refresh on every API instance picks up revocations made by another instance once a minute. An access token issued before the moment gets `401 ACCESS_REVOKED`.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant D as Database
    B->>A: POST /auth/login
    A->>D: check password, MFA, active
    A-->>B: access token 15 min, refresh token 30 days
    B->>A: request with Bearer access token
    A->>A: verify signature, expiry, revocation, pwc, msu
    A-->>B: data
    B->>A: POST /auth/refresh with refresh token
    A->>D: rotate: store new token, old one has 60 s grace
    A-->>B: new access token and new refresh token
```

## Forced password change

When HR creates a login with a temporary password, the user is flagged `mustChangePassword`. The access token then carries `pwc: true`, and the token middleware refuses **every** endpoint except reading the profile (`/auth/me`), changing the password and signing out, answering `403 PASSWORD_CHANGE_REQUIRED`. The web app routes the person to the change-password page. Changing the password clears the flag and issues a fresh session.

## Forgot-password and welcome links

Implemented in `password-reset.mongo.ts`:

- **Forgot password** (`POST /auth/forgot-password`) always answers "sent", the same way whether or not the email has an account, and the reply is sent *before* the work happens so timing does not leak either. It is limited to 3 requests per email and 20 per address per hour.
- Accounts with no password (someone HR never gave a login, or a Google-only account) and people who have left get no reset email.
- The link carries a random 256-bit token. Only its **SHA-256 hash** is stored (`password_resets`). It can be used **once** (claimed with an atomic update), it expires after **1 hour** for a reset or **7 days** for a welcome link, and creating a newer link of the same kind cancels the older ones.
- Using a link sets the new password, revokes all sessions, and writes `PASSWORD_RESET` or `PASSWORD_SET_FROM_WELCOME` to the audit log. Attempts to use links are limited to 30 per address per hour.
- **Welcome emails** are sent when a workspace is created (to the owner) and when HR first gives someone a login. A temporary password from HR still works instead of the link.

## Lockout and rate limits

| Limit | Value | Result |
|---|---|---|
| Failed sign-ins per email and address | 10 in 15 minutes | `429`, locked for the rest of the window |
| Failed sign-ins per email, all addresses together | 10 in 15 minutes | `429`; stops attackers who rotate addresses |
| Failed MFA codes per user | 5 in 15 minutes | `429` |
| Reset requests | 3 per email, 20 per address per hour | `429` |
| New workspaces (sign-ups) | 10 per address and 3 per email per hour | `429` |

The 5th failure on a real account writes `LOGIN_FAILED_REPEATED` to the audit log and the 10th writes `ACCOUNT_LOCKED`, so administrators can see an attack. The counters live in Redis. If Redis is unreachable, they are skipped and sign-in continues (see [API security](/security/api-security) for why).

## Multi-factor authentication

Anyone can switch on **authenticator-app MFA** on the Security page (`/auth/mfa/setup`, `/auth/mfa/enable`). It follows the standard time-based one-time password (TOTP, RFC 6238): six digits, 30-second steps, so it works with Google Authenticator, Microsoft Authenticator, 1Password, Authy and similar (`apps/api/src/shared/utils/totp.ts`).

- The secret is generated on the server and stored encrypted (AES-256-GCM).
- Codes from the previous, current and next 30-second step are accepted (clock drift), but a step is accepted **once**: the last used step is remembered so a code cannot be replayed.
- Enabling MFA returns **eight one-time recovery codes** (`xxxxx-xxxxx`), shown once. Only their SHA-256 hashes are stored. Using one removes it. A person can make a new set (the old ones stop working) by entering a current authenticator code.
- At sign-in, a person with MFA gets back `mfaRequired` and a five-minute MFA token instead of a session, then sends the code or a recovery code to `/auth/mfa/verify`.
- Disabling MFA needs a current code.

**Requiring MFA for a company.** A system administrator can set "require two-step sign-in for admins" (`tenants.mfaRequiredForAdmins`). Administrators (system, HR, payroll and compliance roles) without MFA then get a restricted token (`msu`) that opens only the Security page, until they set it up. Those administrators cannot turn MFA off again. The change is recorded as `SECURITY_POLICY_CHANGED`.

## Single sign-on (OpenID Connect)

A company on the right plan can connect its own identity provider (Microsoft Entra ID, Okta, Google Workspace, Keycloak and others). The summary:

- Authorisation-code flow with PKCE and a nonce; the ID token's signature is checked against the provider's published keys.
- The person is matched to an **existing** active user by verified email. Signing in never creates an account.
- The client secret is stored encrypted. A company can enforce SSO for non-administrators; administrators keep their password so a provider outage cannot lock everyone out.
- The browser never sees tokens in a URL: the callback hands over a one-time code (60 seconds) that the app exchanges for a session.

Full details are on [Single sign-on](/integration/sso). No SAML.

## Google sign-in

A "Sign in with Google" button is **built but switched off**: it appears only when `GOOGLE_SIGNIN_ENABLED=true` and Google credentials are configured (`google.sso.ts`). When someone signs in with it, they are matched by verified email to an existing user and no account is created. In production it is off by decision.

## Alumni restricted login

A person who has left can be given a login limited to the alumni portal. Their only role is `alumni`, which carries no permission string, and the token middleware allows them only `/alumni`, `/auth` and `/notifications`; anything else answers `403 ALUMNI_RESTRICTED`. They are also not asked to accept company policies. See [Alumni](/modules/alumni).

## Sessions and signing out

- **Sign out** (`POST /auth/logout`) revokes that device's refresh token.
- **Sign out everywhere** is what a password change, a password reset, archiving or a paid exit does: all refresh tokens are revoked and all earlier access tokens stop working.
- There is no page that lists a person's devices or ends one session remotely. An administrator who needs to end someone's access archives the person or resets their login.

## Other gates on the token

Besides identity, `authenticate` enforces three company rules on every request: password change (`pwc`), mandatory MFA set-up (`msu`), and **critical policies** that must be read and accepted. While a policy is open for acceptance, only the policies, notifications, documents, grievances and auth endpoints stay open (`POLICY_ACCEPTANCE_REQUIRED`). If the policy check itself fails, the request is let through rather than locking people out.

## Limits

- No SAML; no hardware security keys (passkeys, WebAuthn) as an MFA method; no SMS codes.
- No device list or remote single-session sign-out.
- A refresh token sits in the browser's `localStorage` (see [API security](/security/api-security)); the database holds only its fingerprint.
- Role changes reach an already-issued access token only when it is renewed (at most 15 minutes).
