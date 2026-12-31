---
title: Limitations and not-yet-built items
description: An honest register of what MarichiHR does not do yet, with the effect on you and the workaround or plan for each item.
order: 4
---

**In short.** This is the list of things a careful reviewer should know are missing, partial or risky. It exists so that nobody discovers them by surprise. Each item says what is not there, what the effect is, and what to do about it today. Items are grouped by theme. Where an item is waiting on another team or a decision, it says so.

> **Note:** this register describes the product on 27 December 2026. It was written from the code, not from plans. Items marked *Not built yet* have no code. Items marked *Built, with a limit* work, and the limit is stated.

## Architecture and deployment

### Modular monolith, not microservices
*Not built yet, and not planned.* The API is one program with the scheduled jobs and event delivery loop inside it, plus a separate web app. Modules cannot be deployed or scaled on their own. **Effect:** a deployment updates every module at once, and heavy work in one module shares the process with the rest. **Workaround:** modules are switched on and off per company, and the code is organised so a split would be possible later. See [Architecture overview](/architecture/overview).

### No separate API gateway
*Not built yet.* Authentication, role checks and rate limits run inside the API, and the host (Railway) provides the public edge and HTTPS. **Effect:** no central place for features such as per-customer quotas, request transformation or a web application firewall. **Workaround:** use your own gateway in front of the API if you need those. See [API security](/security/api-security).

### Rate limits cover chosen endpoints only
*Built, with a limit.* Limits exist for sign-in, sign-up, password reset, API keys (120 a minute), the public careers page and the assistant. There is no general per-user limit on every ordinary app endpoint. **Effect:** a signed-in person or script could send many requests to other endpoints. **Plan:** add a general limit if abuse appears.

### Scheduled jobs are opt-in on the MongoDB API
*Built, with a limit.* Jobs such as absent marking, contract changes, backups and reminders run inside the API only when `JOBS_ENABLED=true`. **Effect:** a deployment that forgets the setting silently runs no jobs. **Workaround:** check the jobs list after each deployment. See [Events and jobs](/architecture/events-and-jobs) and [Monitoring](/operations/monitoring).

### Events are delivered inside the API process
*Built, with a limit.* There is no separate message queue on the MongoDB API: a loop in the API process claims events every five seconds. Claims are atomic, so several instances will not send the same event twice, and pending events wait safely if the server is down. **Effect:** delivery is only as available as the API, and very high event volumes share the API's resources. **Plan:** a dedicated worker if volumes grow.

### Single database mode in production
*Built, with a limit.* The older Postgres mode still exists in the code, but the maintained and tested path is MongoDB. **Effect:** moving back to Postgres is not a supported step. See [Two database modes](/architecture/two-database-modes).

### Google Cloud is prepared, not deployed
*Built, but unused.* The build and deployment pipeline for Google Cloud Run exists and passes its checks. No resources have been created. **Effect:** none today. See [Deployment](/operations/deployment).

## Dependencies and operations

### Redis dependence
*Built, with a limit.* The API will not start without `REDIS_URL`. Rate limits and failure counters skip themselves after 1.5 seconds if Redis does not answer, so login and most work continue, but **single sign-on, one-time sign-in codes and the readiness check need Redis**. A hosted Redis plan has already exceeded its request cap once, which stopped it answering. **Effect:** while Redis is down, rate limiting is off (a security reduction) and SSO fails. **Workaround:** use a plan with enough requests and watch it. See [Monitoring](/operations/monitoring) and [External services](/integration/external-services).

### Uploaded files need a file store
*Built, with a limit.* Employee documents, expense receipts, CVs, helpdesk attachments and proof photos are kept in a private S3-compatible or Cloudinary store, not in MongoDB. A deployment that only has MongoDB can run everything else, but the upload features answer that file storage is not set up. **Effect:** until a file store is configured, files cannot be attached. **Workaround or plan:** use Cloudinary, which is already supported. On the API host set `STORAGE_PROVIDER=cloudinary` and `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` (see [Configuration](/operations/configuration)); files are stored as private and handed out through short-lived signed links. The `storage:check` script uploads a test file, downloads it by signed link, checks it is private, and deletes it. Cloudinary's free plan limits the size of one file (about 10 MB), which is the same as the largest document the app accepts, so check the plan's limit if people upload big scans. Storing files inside MongoDB itself has not been built.

### Backups sit in the same cluster
*Built, with a limit.* The nightly encrypted backup (14 days) is stored in a second database on the same MongoDB cluster. It protects against mistakes and bad changes, but not against losing the cluster. **Effect:** a cluster-level failure could take backups with it. **Workaround:** run the download script to copy a day to another computer or storage regularly, and keep the backup encryption key safe, because without it a backup is unreadable. See [Backups](/operations/backups).

### No documented uptime commitment or support process
*Not built yet.* There is a public health page, but no published service-level agreement, status history beyond recent samples, or release notes. **Effect:** you cannot rely on a written availability target. **Plan:** agree terms with your Marichi contact.

### Single region
*Built, with a limit.* The database, API and storage are in the regions chosen at set-up. There is no automatic multi-region failover. **Effect:** a regional outage takes the service down.

## Multi-tenancy and data

### No whole-company export, restore or delete button
*Not built yet.* One person's data can be exported or erased, and reports can be downloaded, but a customer cannot export or delete everything about its company in one action. The restore script can restore one company from a backup, but it is an operator tool. **Workaround:** ask the operator; use report and CSV exports for the main records. See [Backups](/operations/backups).

### Isolation is logical
*Built, with a limit.* All companies share one database, separated by the company id on every record. **Effect:** it relies on every query including that id, which tests check but a database-level wall would not need. A customer who requires physically separate storage needs a separate deployment.

### Money is stored as numbers
*Built, with a limit.* Amounts are stored as numbers and rounded to cents at the API. **Effect:** tiny rounding differences are possible for very large calculations. Payslip totals are rounded line by line. See [Payslips and rounding](/payroll/payslips-rounding).

## Identity and access

### No SAML
*Not built yet.* Single sign-on is OpenID Connect only. **Effect:** a company whose identity provider offers only SAML cannot connect directly. **Workaround:** most providers (Entra ID, Okta, Google Workspace, Keycloak) also speak OpenID Connect. SAML would need a library and per-company certificates. See [SSO](/integration/sso).

### Single sign-on does not create or remove people
*Built, with a limit.* There is no automatic provisioning or SCIM. HR adds and archives people in MarichiHR, or an integration does it with the API. SSO also has no sign-out link to the provider.

### No custom roles
*Not built yet.* The roles are fixed (employee, manager, HR admin, payroll admin, compliance officer, system admin, plus the restricted alumni role). **Effect:** a company cannot define a role such as "regional HR clerk". **Workaround:** combine existing roles, and limit an HR admin to departments with the HR business partner scope. See [Roles and permissions](/security/roles-and-permissions).

### Google sign-in and browser push are off
*Built but disabled.* Both exist in code and are switched off by settings, per the product owner's decision. See [External services](/integration/external-services).

## Integration

### API keys cannot deactivate people
*Not built yet.* A key can add and change people, but not archive them. **Effect:** an outside HR feed cannot complete the leaver step. **Workaround:** archive in the app. **Plan:** a deactivate call with its own scope. See [REST API](/integration/rest-api).

### API version 1 only
*Built, with a limit.* There is one version, and no breaking-change process has been exercised. The intention is to add, not change. See [Integration overview](/integration/overview#versioning-and-stability-promises).

### Webhooks cover 24 events
*Built, with a limit.* Other internal events are not offered. A webhook can subscribe to pay events such as `payslip.released`, which carry amounts, while automation rules on them are limited to Payroll admins. **Effect:** a System admin could send pay amounts to an address they choose. **Workaround:** review webhook registrations. See [Webhooks](/integration/webhooks).

### No event bus adapter
*Not built yet.* Webhooks are the only outbound event mechanism. **Workaround:** a small relay that receives webhooks and publishes to your bus.

### No CRM connector
*Not built yet; waiting on decisions.* Payroll inputs and incentives can take sales figures by entry or CSV, but nothing pulls them from a CRM automatically. See [Marichi ecosystem](/integration/marichi-ecosystem).

### No Marichi Pulse link
*Not built yet; waiting on Pulse's technical documents.* A proposal exists. Generic clock-in intake already works. See [Marichi ecosystem](/integration/marichi-ecosystem).

### No Marichi central login connected
*Built (OIDC), not proven.* No central Marichi login service has yet been connected, so that combination has not been tested end to end. See [SSO](/integration/sso).

### No direct link to mobile-money or banks
*Not built yet.* MarichiHR records each person's payment method (bank, mobile money or cash) and exports payment files and details, but it does not send payments. **Workaround:** upload the bank file at your bank, or use the mobile-money provider's bulk tool. See [Payment files](/payroll/payment-methods-files).

### Accounting layouts for Xero and Tally need checking
*Built, with a limit.* The QuickBooks layout follows the vendor's documentation. The Xero and Tally file layouts should be checked against their import screens before first use. The direct OAuth connectors for QuickBooks, Xero, Zoho Books and Sage need the platform operator to register an app with each vendor first. See [Accounting export](/payroll/accounting-export).

### DigiTax is built for one company, tested with a test key
*Built, with a limit.* Expense purchases go to ZRA Smart Invoice through one platform key tied to one company, and only the test business has been used. A live key must not be used without written approval, because a real record cannot be deleted through the API. A per-company key screen is not built. PAYE, NAPSA and NHIMA returns are filed on the authorities' portals and recorded in MarichiHR. The India filing adapter is a placeholder with no documented endpoints. See [External services](/integration/external-services).

## Attendance devices

### Not tried with a real terminal
*Built, not field-tested.* ZKTeco and eSSL push and Hikvision events are tested with a simulated terminal. The Hikvision event layouts follow community guides and should be checked against the first real device. Many terminals cannot use https, so a small plain-http forwarder is needed, which is an extra machine to run. See [Time devices](/modules/time-devices).

### Face matching is advisory and untuned
*Built, with a limit.* Face matching on clock-in only flags, and never blocks. The similarity thresholds are starting points, and scores for the same person across different cameras have not been measured at scale. **Effect:** some false flags or misses. **Plan:** tune using real scores from the review list. There is no stronger external provider behind it yet.

### GPS tracking runs only while the web app is open
*Built, with a limit.* There is no native mobile app, so a phone reports its position only while the app page is open. A person starts each session themselves. Maps need a Mapbox token. See [Time devices](/modules/time-devices).

## Payroll and statutory accuracy

### Rates not all confirmed with the authorities
*Built, with a limit.* Statutory tables cite their source, and rows not yet confirmed carry `verified = false`. The 2026 NAPSA ceiling was taken from a secondary source and awaits confirmation from NAPSA. Kenya and Nigeria rows are unverified. India TDS uses the new regime with no surcharge. **Effect:** payslips could differ from the authority's figures. **Workaround:** compare a trial run to your own calculation before the first real payroll, and use the Compliance sign-off for overrides. See [Statutory tax](/payroll/statutory-tax).

### Bank file layouts: only some verified
*Built, with a limit.* ISO 20022 and the Union Bank of India layout are verified. The FNB Zambia and NIBSS layouts say "confirm with bank". For most other banks no public layout was found, and the bank must send its own template. See [Payment files](/payroll/payment-methods-files).

### No billing module
*Not built yet.* Plans and add-ons control access, but MarichiHR does not invoice or take payment for itself. Changing a plan is an operator action.

### Working-week assumptions in some views
*Built, with a limit.* Gaps recorded in November 2026 (not re-checked since) include a dashboard and reports that assume a Monday to Friday working week in places, though the company working week is configurable elsewhere. Check your own calendar after set-up.

## Languages and interface

### Languages
*Built, with a limit.* English is complete, Hindi covers the main screens, and Bemba is a draft. Other languages are not available.

### Web only, with a light app shell
*Built, with a limit.* There is no native mobile app. The web app can be installed to the home screen and shows an offline page, but cannot work offline.

## How this register is kept

Items are removed when the code that closes them is released, and new ones are added when a review or customer finds a gap. If you find something that is missing and not listed here, tell your Marichi contact so it can be added.
