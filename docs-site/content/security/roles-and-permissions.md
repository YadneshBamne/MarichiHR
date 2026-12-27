---
title: Roles and permissions
description: Every role and what it can do, how permissions are checked on routes, the pay-privacy rule, who can grant roles, maker-checker rules, approval chains and manager scope.
order: 3
---

**In short.** Each person has one or more roles. A role grants a set of permission strings such as `leave:approve` or `payroll:run`, and each API route asks for the permission it needs. On top of that, services apply finer rules: managers act only on their own reporting line, HR business partners only on their departments, nobody approves their own request, and anything that moves money needs a second person. The most important rule is that **HR administrators never see other people's pay**; salaries belong to payroll administrators.

The role table is in `apps/api/src/middleware/rbac.middleware.ts`; the helper functions are in `apps/api/src/shared/utils/access.ts` (and `access.mongo.ts`, the version the production MongoDB API uses).

## The roles

Role names travel inside the access token (`roleIds` holds names such as `hr_admin`). A user can hold several roles at once; their power is the union.

| Role | Who it is for | In one line |
|---|---|---|
| `employee` | Everyone | Own profile, leave, attendance, expenses, payslips, forums |
| `manager` | People who lead a team | Everything an employee can, plus approving the team's requests. No pay access. |
| `hr_admin` | HR staff | Manages people, leave policy, attendance, policies, audit. Never sees others' pay. |
| `payroll_admin` | Payroll and finance staff | Runs and disburses payroll, owns salary structures, contracts, tax and bank checks |
| `compliance_officer` | Auditors and tax compliance | Reads payroll, configures and files tax, reads the audit log |
| `system_admin` | The company's technical owner | Employees, integrations, plan, security settings, audit, payroll sign-off above the threshold |
| `alumni` | Former employees | A restricted portal and nothing else |

A company created through self-service signup gives its first person `employee`, `hr_admin` and `system_admin`. That owner can **not** see pay until someone grants `payroll_admin` (and, deliberately, only a system administrator can grant it).

### HR business partner

An `hr_admin` can be limited to some departments (`users.hrScopeUnitIds`). That person, usually called an HR business partner, then sees and approves only people in those departments and every department below them (`hrScope()` in `access.ts`). Outside their departments a person is simply "not found". They do not get company-wide reports or the company dashboard. The scope is set only by a system administrator, cannot be set on yourself, and is cached for a minute per process. A `system_admin` is always company-wide.

## Permission strings

A permission is `area:action`. `requirePermission('leave:approve')` is middleware that lets a request through only if one of the caller's roles holds that string, otherwise `403 Access denied: leave:approve`. A second helper, `requireRoles('hr_admin', 'system_admin')`, gates by role name for endpoints aimed at a staff group.

| Role | Permission strings |
|---|---|
| `employee` | `expenses:read/write`, `employees:read`, `leave:read/write`, `attendance:read/write`, `payroll:read`, `salary:read`, `tax:read`, `incentives:read`, `policy:read`, `forums:read/write` |
| `manager` | the employee set plus `expenses:approve`, `leave:approve`, `attendance:approve`, `incentives:nominate`, `forums:moderate` |
| `hr_admin` | the manager set plus `employees:write`, `expenses:finance/configure`, `leave:configure`, `attendance:lock`, `incentives:approve`, `policy:write/publish`, `audit:read` |
| `payroll_admin` | `expenses:read/finance/configure`, `employees:read`, `attendance:read/lock`, `payroll:read/run/disburse`, `salary:read/write/configure`, `tax:read/configure/file` |
| `compliance_officer` | `employees:read`, `payroll:read`, `tax:read/configure/file`, `audit:read` |
| `system_admin` | `employees:read/write`, `system:configure`, `audit:read` |
| `alumni` | none |

The permission strings are coarse on purpose. `payroll:read` is held by every employee because everyone may read **their own** payslip; the payroll routes then refuse everything else to people who are not payroll staff (for example `payrollStaffOnly` on the cycle list). Treat the table as "which doors exist", and the services as "which rooms you may enter".

## Capability by role

| Capability | Employee | Manager | HR admin | Payroll admin | Compliance | System admin |
|---|---|---|---|---|---|---|
| See and edit own profile, leave, attendance, expenses | Yes | Yes | Yes | Yes | Yes | Yes |
| See own payslips | Yes | Yes | Yes | Yes | Yes | Yes |
| Approve team leave, attendance, expenses | No | Own reporting line | Yes (scope) | No | No | No |
| Create and edit employees | No | No | Yes (scope) | No | No | Yes |
| Grant logins and ordinary roles | No | No | Yes | No | No | Yes |
| Grant `system_admin`, `payroll_admin`, `compliance_officer` | No | No | **No** | No | No | Yes |
| See other people's salary, contract, payslip | No | No | **No** | Yes | Read | **No** |
| Run, approve and disburse payroll | No | No | No | Yes | No | Sign-off only |
| Configure salary structures and tax | No | No | No | Yes | Tax | No |
| Verify bank and mobile money details | No | No | No | Yes | No | No |
| Configure leave and attendance policy | No | No | Yes | No | No | No |
| Finance-approve expenses | No | No | Yes | Yes | No | No |
| Read the audit log | No | No | Yes | No | Yes | Yes |
| Manage API keys, webhooks, SSO, plan | No | No | No | No | No | Yes |

Individual features add their own gates (for example, only a system administrator manages integrations, and the audit page hides pay figures from anyone who may not see pay).

## The pay-privacy rule

Salaries, contracts, payslips and payroll runs are visible only to the person themself, `payroll_admin` and `compliance_officer`. This is enforced by `canAccessCompensation()` in `access.ts`: self, payroll admin or compliance officer, and nobody else. Managers do not see their team's pay, HR administrators do not, and system administrators do not.

The rule reaches into side channels, too. The audit log hides every number from anyone who may not see pay, including bonuses and rates that a module happened to log. Dashboards give system administrators only run totals for sign-off, never individual pay. Compensation-review totals are hidden for teams under three people. Bank details can be seen as "last four digits" by the person, payroll admins and (within scope) HR; only payroll and compliance see the evidence of how a bank detail was checked.

## Who may grant which roles

Implemented in `employees.mongo.ts` (`accessService.set`):

- HR administrators and system administrators grant logins and ordinary roles (employee, manager, HR admin) from a person's profile.
- **Only a system administrator** can add or remove `system_admin`, `compliance_officer` or `payroll_admin`. This keeps an HR administrator from giving themselves pay access.
- **Only a system administrator** can change the password or disable the login of someone who holds one of those three roles, so an HR administrator cannot sign in as a payroll administrator.
- Nobody can remove their own admin role or disable their own login, and nobody can limit their own HR scope.
- Only a system administrator sets which departments an HR business partner covers.
- Time-limited roles are supported: a role with an end date stops counting once it passes.

Every change is written to the audit log.

## Maker-checker rules

Where an action affects money or who is paid, the system requires a second, different person.

| Action | Rule | Where |
|---|---|---|
| Payroll run | A first approval, then a **second approval by a different payroll administrator**. Disbursement needs both. | `payroll.mongo.ts` |
| Payroll sign-off | Above the company's `payrollSignoffAbove` amount, a system administrator who is **neither approver** must also sign off. | `payroll.mongo.ts` |
| Payroll inputs (one-off bonuses, overtime, loans) | Approved by a different user from the one who added them. | `payroll.mongo.ts` |
| Bank details | Verified by someone other than the user who last entered them; payroll admins verify. | `employees.mongo.ts` |
| Mobile money numbers | Checked by a different person than the one who entered them. | `payment-method.mongo.router.ts` |
| Contracts | You cannot create or change your own contract. A contract is activated by a different payroll administrator than its creator. | `contracts.mongo.ts` |
| Salary revisions | Approved by someone other than whoever raised it, never by the person whose salary it is; a large rise needs a system administrator's sign-off. | `revisions.service.ts` |
| Personal data erasure | Decided by HR, never by the requester, and not on yourself. | `privacy.service.ts` |

> **Important:** the two-approval rule for payroll is a per-company setting. A company with a single payroll administrator can choose "one approval" during setup (changeable later by a system administrator in Settings, Payroll); the one approval then counts as both, and the contract and input rules relax to match. With the default setting of two approvals, a company with only one payroll administrator cannot complete a run until a second person is given the role, which is the intended pressure.

## Approval chains and delegation

Leave, attendance corrections, overtime, pre-approvals and policy exceptions follow **approval chains** (`approvals.service.ts`). A chain has one to five levels, each being the direct manager, the manager's manager (skip level), HR, or a named person. Chains can be limited by leave type or number of days, and the first matching chain by priority applies. The first level is pending and the rest wait; an approval opens the next level, a rejection skips the rest. With no chain configured the older rule applies: the manager or HR approves once.

`assertCanApprove()` is the rule behind it: approval comes from the requester's direct manager, an HR administrator in scope, or (for a manager) someone higher in the same reporting line. **Never the requester.** The one exception is an HR administrator who has no manager on record (the top of the chain); that case is allowed and written to the audit log as `SELF_APPROVAL`.

**Delegation.** A person who will be away can name someone to approve for them between two dates; HR can set one up for anyone. A delegate acts on behalf of the original approver within those dates only, the delegation is audit-logged and can be ended early. HR can also override a stuck approval with a reason that is recorded.

## Manager scope

A manager's reach is their **reporting subtree**: direct reports and everyone below them, walked level by level up to ten levels deep (`getReportingSubtreeIds`, `isReportingChainOf`). Anyone above a person in the chain can open that person's profile, but not their pay. Team lists, the team dashboard, approvals and team calendars are all built from the same subtree.

## The access helpers

| Function | What it answers |
|---|---|
| `canAccessProfile` / `assertProfileAccess` | Self, HR (in scope), system or payroll admin, or anyone above in the reporting chain. Otherwise "not found". |
| `canAccessCompensation` / `assertCompensationAccess` | Self, payroll admin, compliance officer. |
| `canSeeBankLast4` | Self, payroll admin, HR in scope. |
| `assertCanApprove` | Manager chain or HR in scope, never yourself. |
| `hrScope`, `inHrScope`, `assertInHrScope` | The departments an HR business partner covers; writes outside them are refused. |
| `hrAdminsFor` | Which HR administrators look after a person (used for notifications). |
| `getReportingSubtreeIds` | All people below a manager. |

## Limits

> **Not built yet:** custom roles. The seven roles and their permissions are fixed in code; a company cannot define a new role or edit what a role may do. Per-field permissions are not configurable either. The usual workaround is the HR scope for departments and the plan and apps settings for which modules a company uses at all.

- Role changes reach a signed-in person when their access token is renewed, within 15 minutes.
- Manager visibility follows the reporting line as it is *now*; when a team is given a new manager, visibility moves with it.
