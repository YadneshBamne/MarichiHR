---
title: Single sign-on (OpenID Connect)
description: How a company connects its own identity provider so staff sign in with their work account, and exactly what MarichiHR checks along the way.
order: 5
---

**In short.** Single sign-on (SSO) lets people sign in to MarichiHR with the account their company already uses, such as Microsoft Entra ID, Okta, Google Workspace or Keycloak. It uses the OpenID Connect standard (OIDC). It is set up separately for each company. It only signs in people who **already exist** in MarichiHR: it never creates users. SAML is not supported.

## What it needs from the identity provider

OpenID Connect is a layer on top of OAuth 2.0 that lets an application learn who a person is. The identity provider (IdP) is the service that knows the person's password and proves their identity.

The company's IT team registers MarichiHR as an application in their IdP, as a *web application using the authorization code flow*, and notes down three things:

| You give the IdP | You get from the IdP |
|---|---|
| The **redirect address** (also called callback or reply URL): `https://<api-host>/api/v1/sso/callback` | The **issuer** address, such as `https://login.example.com/<tenant>/v2.0` |
| | The **client id** |
| | The **client secret** |

MarichiHR shows the exact redirect address on its Settings, then Single sign-on page, so it can be copied. It is built from the API's public address (`API_PUBLIC_URL`, or the host of the request if that is not set). The IdP must publish a standard discovery document at `<issuer>/.well-known/openid-configuration` that names the authorization endpoint, token endpoint, signing-keys address and issuer. If any of these is missing, MarichiHR refuses the address with a message that it is not an OpenID Connect provider.

The IdP must also release the person's **email** in the ID token and ideally say it is verified (see the checks below). MarichiHR asks for the scopes `openid email profile`.

## Setting it up in MarichiHR

SSO is a plan feature (`sso`, included in Enterprise or bought as an add-on) and is configured only by a System admin. The page is Settings, then Single sign-on.

| Setting | Meaning |
|---|---|
| Enabled | Turns SSO on for the company |
| Issuer | The IdP address. Must be public https |
| Client id and client secret | From the IdP. The secret is write-only |
| Allowed domains | Optional list such as `example.com`. Only emails in these domains are accepted |
| Label | The text on the sign-in button (2 to 40 characters) |
| Enforce | Stops password sign-in for ordinary users |

A **Test** button checks that the issuer answers and has what sign-in needs, without signing anyone in. Saving with SSO enabled runs the same check, so a wrong address is caught immediately. Every change is written to the [audit log](/security/audit-log) as `SSO_CONFIGURED`, recording the issuer, enforce flag, allowed domains and whether the secret changed, never the secret.

The calls behind the page, all for a signed-in System admin: `GET /api/v1/sso/config`, `PUT /api/v1/sso/config` and `POST /api/v1/sso/config/test`.

## The sign-in flow

The flow is the *authorization code flow with PKCE*. PKCE (Proof Key for Code Exchange) means the request that finishes sign-in must prove it comes from the same party that started it, which blocks a stolen code from being used.

```mermaid
sequenceDiagram
  participant U as Person
  participant W as MarichiHR web app
  participant A as MarichiHR API
  participant I as Identity provider
  U->>W: Press the SSO button
  W->>A: GET sso slug start
  A->>A: make state, nonce, PKCE verifier and keep them 10 min
  A->>U: redirect to the provider
  U->>I: sign in at the provider
  I->>A: callback with code and state
  A->>A: use up state, load saved nonce and verifier
  A->>I: exchange code, verifier and secret for tokens
  I->>A: ID token
  A->>A: verify signature, issuer, audience, nonce, email
  A->>A: find existing active user by email
  A->>U: redirect to web app with a one time code
  W->>A: POST auth google exchange with the code
  A->>W: normal session tokens
```

In detail:

1. **Start.** The browser goes to `GET /api/v1/sso/<company-slug>/start`. The server finds the company, reads its settings, and discovers the provider's endpoints. It creates three random values: `state` (a random 48-character token that ties the callback to this attempt), `nonce` (a value the provider must put inside the ID token) and a PKCE `verifier`. These are kept in Redis for **10 minutes**, along with the company id. The browser is redirected to the provider with `response_type=code`, the PKCE `code_challenge` (an S256 hash of the verifier) and the other standard parameters.
2. **Sign-in at the provider.** MarichiHR never sees the person's password.
3. **Callback.** The provider sends the browser to `/api/v1/sso/callback` with a `code` and the `state`. The state is **used up at once** (read and deleted in one step), so each attempt works only once. An unknown or expired state ends in an `expired` message.
4. **Token exchange.** The server sends the code, the PKCE verifier and the client secret to the provider's token endpoint. It uses `client_secret_post`, or HTTP Basic authentication if that is all the provider supports. Redirects are refused.
5. **ID token checks.** The returned ID token is a signed JSON Web Token. MarichiHR verifies:
   - the **signature**, against the provider's published keys, matched by key id. The keys are cached for 10 minutes. If the key is unknown or the check fails, the keys are fetched once more, which covers a provider that rotated its keys. Accepted algorithms are RS256, RS384, RS512, PS256 and ES256;
   - the **issuer** equals the one in the provider's discovery document;
   - the **audience** equals this company's client id;
   - the expiry, with 30 seconds of clock tolerance;
   - the **nonce** equals the one saved at the start.
6. **Email checks.** Only the `email` claim is used. A username-style claim such as `preferred_username` or `upn` is never used, because a person can sometimes choose it and could pick someone else's name. If the provider says `email_verified` is false, sign-in is refused. If it does not say either way, the email is accepted **only when the company has set allowed domains**. When allowed domains are set, the email's domain must be on the list.
7. **Matching.** The email is matched, ignoring upper and lower case, to an **existing active user** of that company. If there is none, sign-in fails with `no_account`. HR must add the person first.
8. **Hand-off.** The browser must not receive tokens in a web address, where they could leak through history or logs. So the server stores a **one-time code** (48 hex characters, valid 60 seconds, in Redis) and redirects to the web app at `/auth/sso?code=…`. The web app exchanges it with `POST /api/v1/auth/google/exchange` and receives the normal session. This is the same hand-off the Google button uses. The code is single-use. The sign-in is written to the audit log with the method `sso`.

If anything fails, the browser returns to the login page with a short reason: `not_configured`, `provider_error`, `cancelled`, `expired`, `no_email`, `email_unverified`, `domain_not_allowed`, `no_account` or `state_mismatch`. The login page shows a plain-language message.

## Matching and user creation

> **Important:** SSO never creates users. The IdP says *who the person is*; MarichiHR decides *whether that person has an account here*. This means a person who joins the company's IdP but has not been added to MarichiHR cannot get in, and a person removed from MarichiHR cannot get back in by SSO. Roles and permissions always come from MarichiHR, not from the IdP. See [Roles and permissions](/security/roles-and-permissions).

## Enforce mode

With **Enforce** on, ordinary users can no longer sign in with a password. The password screen answers `403 SSO_REQUIRED` with the message "Your company requires single sign-on". **HR admins and System admins are exempt.** This is a safety net: if the IdP is misconfigured or down, an administrator can still get in with a password and fix the settings. The enforce flag is ignored unless SSO is enabled.

## What is stored, and how the secret is protected

SSO settings live on the company record, in an `sso` object:

| Field | Notes |
|---|---|
| `enabled`, `enforce`, `label` | Plain settings |
| `issuer`, `clientId`, `allowedDomains` | Plain settings |
| `clientSecret` | Encrypted with AES-256-GCM through the field-encryption helper, using the platform's `BANK_ENCRYPTION_KEY`. See [Data protection](/security/data-protection) |

The settings page can only learn whether a secret exists (`hasSecret`), never its value. Leaving the secret blank when saving keeps the stored one.

## Safety of the outbound calls

MarichiHR calls the provider's discovery, keys and token addresses. These addresses are company-supplied, so they go through the same public-address check as webhooks: https only, and never a private or internal network address. Redirects are refused and each call times out after 8 to 10 seconds. A test-only switch (`SSO_ALLOW_PRIVATE`) allows a provider on localhost, and it is **refused in production**.

## Limits

- **OpenID Connect only.** SAML is not built. Adding it would need a SAML library and per-company certificates. See [Limitations](/reference/limitations).
- **One provider per company.**
- **No automatic user creation or removal** (no just-in-time provisioning, no SCIM). HR adds and archives people in MarichiHR, or through the [REST API](/integration/rest-api).
- **Signing out** of MarichiHR does not sign the person out of the IdP, and the other way round.
- **MFA.** SSO finishes through the same sign-in step as a password does. A person who has turned on MarichiHR's own authenticator-app code is still asked for it after SSO. The company's IdP can add its own second factor on top.
- **Redis is required.** The state, nonce and one-time code are kept in Redis. If Redis is unavailable, SSO sign-in fails, whereas password sign-in still works.
- Only the MongoDB API has SSO.
- Google sign-in is a separate older feature. It is built but switched off.

## Testing

The test suite `mongo-sso.test.js` (27 checks) runs a throw-away OpenID provider on the local machine and covers the full flow: correct sign-in, a token signed with the wrong key, a token for another application, a domain outside the allowed list, an account that does not exist, reuse of a one-time code or a state, encrypted storage of the secret, plan and role checks on the settings, and enforce mode (including that an admin can still use a password). The nonce check, the email-verified rule and key rotation are implemented in the code but are not separately covered by that suite. To test with your own provider, register the redirect address, press **Test** on the settings page, then sign in with a person who exists in MarichiHR. Use the [sandbox](/operations/sandbox) company if you do not want to touch real accounts.
