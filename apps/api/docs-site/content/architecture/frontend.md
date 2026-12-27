---
title: Web application (frontend)
description: How the React web app is organised, covering routing and role gates, data fetching, the design system, navigation, the dashboard, languages, installability and the public pages.
order: 10
---

**In short.** The web app is a React single-page application. It holds no business rules of its own: every figure and every permission decision comes from the API. It decides *what to show* from the signed-in person's roles, their company's installed apps and their plan, but the API enforces the same rules again on every call, so hiding a button is a convenience, never the protection.

## Structure

The code lives in `apps/web/src`. The shape is deliberately simple:

| Part | Role |
|---|---|
| `main.tsx` | Mounts `<App />` in React `StrictMode`, starts the page-text translator, and registers the service worker in production builds. |
| `App.tsx` | Providers (error boundary, TanStack Query, auth, toasts, router) and the full route table. |
| `pages/<area>/` | One folder per product area; each page is a lazy-loaded chunk. |
| `components/` | The app shell, the command palette, the notification bell, the assistant panel, the product tour, and reusable `ui/` pieces. |
| `lib/` | `api.ts` (HTTP client), `nav.ts` (the product map), `queryClient.ts`, `i18n.ts`, `motion.ts`, `format.ts`, `apps.ts` and `hooks/` (data-access hooks per area). |
| `contexts/AuthContext.tsx` | Who is signed in, their roles and company, plus helpers such as `hasRole()`, `hasApp()`, `isAdmin`. |
| `styles/theme.css` | The single stylesheet: design tokens and reusable classes. |

Because every page is its own chunk (`React.lazy`), the first load fetches only the shell and the page being opened. Vite builds the chunks; `tsc -b` type-checks everything before the build succeeds.

## Routing and role gates

Routes are declared in `App.tsx` with React Router. A small wrapper, `ProtectedRoute`, applies gates in a fixed order:

```mermaid
flowchart TD
  A[Open a page] --> B{Signed in}
  B -- no --> L[Go to login]
  B -- yes --> C{Temporary password}
  C -- yes --> P[Change password page]
  C -- no --> D{Company set up}
  D -- no, admin --> O[Onboarding wizard]
  D -- no, other --> W[Being set up message]
  D -- yes --> E{Role allowed}
  E -- no --> F[Forbidden page]
  E -- yes --> G{App installed}
  G -- no --> H[App not installed page]
  G -- yes --> OK[Show the page]
```

In code the same order reads: signed in, temporary password replaced, company set up, role, installed app. A route is written like `guard(<EmployeeListPage />, { roles: DIRECTORY })` or `guard(<RostersPage />, { roles: [...], app: 'attendance' })`. Shared role groups (`HR`, `DIRECTORY`, `ADMINS`) are defined once at the top of `App.tsx` and **must match the role lists in the navigation map**; the two are kept in step by hand.

Two routes sit outside the shell on purpose: `/change-password` and `/onboarding`, because they must work before everything else is allowed. The public pages (`/login`, `/signup`, `/reset-password`, `/careers/:slug`) need no sign-in.

> **Important:** The gates are for usability. A person who bypasses the web app and calls the API directly meets the same checks on the server: authentication, app and plan gates, permissions and company scoping. See [Security overview](/security/overview).

## Talking to the API

All calls go through one Axios instance in `lib/api.ts`.

- **Base address.** `MARICHI_API_URL`, injected at build time (the build exposes variables prefixed `MARICHI_` or `VITE_`; hosting dashboards reject some `VITE_` names). Without it the app targets a local API.
- **Tokens.** After login the API returns a short-lived **access token** and a long-lived **refresh token**. The access token is kept only in memory. The refresh token is kept in `localStorage`, which lets the sign-in survive a browser restart without cookies between the web and API domains.
- **Attaching.** A request interceptor adds `Authorization: Bearer <access token>` to every call.
- **Refreshing.** On a `401` the response interceptor makes one refresh attempt and replays the original request. Refresh tokens **rotate** (each use issues a new one), so two tabs refreshing at once could invalidate each other. The client therefore takes a browser lock (`navigator.locks`) around the refresh and re-reads the stored token inside it. If the refresh fails with a network or server error, the session is kept and the caller sees the error; the person is signed out only when the server actually refuses the token.
- **Waking up.** While the API is unreachable (a redeploy, for instance) the loading screen retries for about a minute instead of dropping to the login page.
- **Special codes.** Some `403` answers redirect: `PASSWORD_CHANGE_REQUIRED` goes to the change-password page, `MFA_SETUP_REQUIRED` to the Security page and `POLICY_ACCEPTANCE_REQUIRED` back to the dashboard, where the shell shows the policy to accept. Public pages (careers, password reset, sign-up, login) never bounce a visitor to login.

## Data fetching and caching

**TanStack Query** owns server data. Pages call hooks such as `useEmployees()` or `usePayroll()` (in `lib/hooks/`) or `useQuery` directly; results are cached by a query key, and a successful write invalidates the keys that changed. Defaults live in `queryClient.ts`:

| Setting | Value | Reason |
|---|---|---|
| `staleTime` | 5 minutes | Reference data is not refetched on every click. |
| `refetchOnWindowFocus` | off | Avoids surprise reloads and needless API load. |
| Retry on `401`, `403`, `404` | never | These answers will not change on retry. |
| Retry on other errors | up to 2 times | Helps with brief network trouble. |
| Mutations | no retry | A write must not be repeated by accident. |

Live-ish parts of the shell poll on a timer rather than hold a socket open: the notification bell every 45 seconds, the sidebar counts every 60 seconds and the exit sign-offs every two minutes.

## Design system

There is no CSS framework. Every colour, radius, shadow, font and spacing value is a **token** (a CSS variable) in `styles/theme.css`, and the same file defines the reusable classes. The look is a warm paper background, a honey accent and charcoal text, with Outfit for headings and Inter for body text.

- **Tokens.** Examples: `var(--ink)`, `var(--honey)`, `var(--night)`, `var(--card)`, `var(--r-card)`, status colours (`--ok`, `--warn`, `--danger`, `--info`). New code uses only these, never hard-coded colours.
- **Classes.** `.card`, `.btn` (with `-primary`, `-ghost`, `-honey`, `-sm`, `-icon`), `.chip`, `.pill` (with `ok`, `warn`, `danger`, `info`, `honey`, `night`, `mute`), `.tbl`, `.input`, `.skeleton`, `.seg` (a coloured segment, not a tab control) and `.dgrid` (the 12-column dashboard grid).
- **Components.** `PageHeader` starts every page; `Modal`, `Popover`, `Avatar`, `Icon`, `Switch`, `PersonPicker`, `MasterSelect`, `ReasonModal` and a toast system (`useToast()`). Icons are inline SVG paths in one `Icon` component; there is no icon library.
- **Motion.** All animation goes through `lib/motion.ts` and GSAP: `useReveal` makes elements marked `data-rise` and `data-card` ease into place, `useRowsIn` animates rows, `useCountUp` counts numbers up, `pop` gives a small confirmation bounce. Motion is skipped when the person's system asks for reduced motion. One rule matters because of React `StrictMode` (which runs effects twice in development): never use `gsap.from` or `clearProps: 'all'`; use `fromTo` and clear only `opacity,transform`, otherwise inline styles get wiped.

## Navigation model

`lib/nav.ts` is the **product map**. It defines the sidebar sections (Home, Time & Attendance, Payroll & Expenses, People, Workplace, Reports & Audit, Administration) and, for every item, its path, icon, the roles that may see it, the app it belongs to, the plan feature it needs and search keywords. The same map feeds the sidebar, the command palette, page titles and the product tour.

- **Per-role labels.** Some items carry a `selfLabel`. A person who only sees their own records sees "My leave", "My payslips" or "My team" where an approver sees "Leave", "Payroll" or "Employees".
- **App gating.** An item with `app: 'attendance'` is hidden unless the company installed that app (`user.tenant.modules`).
- **Plan gating.** An item with `feature: 'pms'` is hidden unless the company's plan, plus add-ons, includes it. The list of entitled features comes from the company endpoint; while it is still loading nothing is hidden.
- **Hidden pages.** A company can hide a short list of optional pages (tasks, holidays, org chart, announcements, community, policies, grievances, reports, audit) from its own menu. The dashboard and settings can never be hidden.
- **Former employees.** A person whose only role is `alumni` sees a single menu entry, their alumni page.
- **Keyboard.** `Ctrl+K` (or `⌘K`) opens the command palette to jump to any page the person may see; `Ctrl+\` collapses the sidebar, which also serves as the mobile drawer.

Plans and apps themselves are explained in [Plans and apps](/architecture/plans-and-apps).

## The dashboard

`GET /api/v1/dashboard` returns only the sections the caller may see: their own day (clock-in, hours, leave balance, tasks, holidays, latest payslip), their team, the company, and payroll, according to role and installed apps. The page turns those sections into **cards** of three sizes: small key-number tiles, half-width cards and full-width cards.

- **Rearranging.** Cards sit in slots. The **Swapy** library lets a person drag any card onto any other and the two trade places; a card takes the size of the slot it lands in. A card in a small slot is drawn as a compact tile showing its key number, so one tall card never stretches a row.
- **Choosing cards.** A **Customize** button opens a list of every card the person has; unticked cards are hidden.
- **Persistence.** The arrangement and the hidden list are saved per person on the server (`GET` and `PUT /api/v1/dashboard/layout`, kept in `dashboard_layouts`), so they follow the person to another device. Resetting clears them.
- **Counts.** `GET /api/v1/dashboard/counts` feeds the badges in the sidebar (approvals, tasks, announcements, policies waiting).

## Languages

The interface supports English, Hindi and a draft Bemba dictionary. Translation is **phrase based**: the English text is the key, so anything without a translation simply stays English. Two layers cooperate (`lib/i18n.ts`):

1. `tr('text')` in code that builds labels (navigation, titles, the palette, greetings).
2. A DOM translator that watches the page and swaps exact-match text, placeholders, titles and aria labels as React renders. It keeps the original English on the node so a language change, or a React re-render, can translate afresh. Text inside `code`, `textarea` and elements marked `data-no-i18n` is skipped.

The choice is stored in `localStorage` and in the person's profile (`locale`), and applied after sign-in. Adding a language is one dictionary file plus an entry in the language list. The honest limit: fixed interface text translates; sentences that mix in names or numbers need an explicit `tr()` at the call site.

## Installable app (PWA)

The web app can be installed on a phone or desktop. `manifest.webmanifest` names the app, sets the start page (`/dashboard`) and offers shortcuts (apply for leave, my attendance, approvals). The service worker (`sw.js`) does very little on purpose: it caches only an offline page and a few icons, so application code and API data always come from the network and nobody sees stale pay or leave figures. It also shows web-push notifications and opens the right page when one is clicked (push is built but off unless enabled). `sw.js` is served with `no-cache` so a new deployment is picked up on the next load.

## Product tour and onboarding aids

A first-login **product tour** (`ProductTour.tsx`) highlights parts of the shell using `data-tour="..."` attributes. Steps whose target is not on screen, or that do not apply to the person's role, are skipped. Completion is stored on the user (`tourDoneAt`) through `POST /api/v1/auth/me/tour`, and it can be restarted from the account menu. Company admins also see a **Next steps** setup checklist on their dashboard.

## Public pages

| Page | How it is served |
|---|---|
| **Landing page** | A static file, `public/landing.html`, adapted from an MIT-licensed template (the licence text ships with it). Vercel, nginx and the Vite dev server serve it at `/`. The React route for `/` only redirects: signed-out visitors to the static page, signed-in people to the dashboard. |
| **Sign-up and login** | `/signup`, `/login`, `/reset-password`: React pages with no shell. The login page shows the company's name and logo when a workspace address is given. |
| **Careers** | `/careers/:slug` and `/careers/:slug/:openingId`: a public job list and application form for a company that switched the careers page on. They call a public, no-login API with spam protection (see [Recruitment](/modules/recruitment)). |

## Limits

- Hiding a menu item or route is not a security control; the API repeats every check.
- The role lists in `App.tsx` and `nav.ts` are separate and must be kept in agreement by hand.
- Real-time updates are polling, not push, except for optional browser push notifications.
- Touch dragging of dashboard cards on a phone has not been tested thoroughly.
