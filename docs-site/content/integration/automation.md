---
title: Automation rules
description: No-code rules of the form "when this happens and these conditions are true, notify people or create a task", with a dry run and a run log.
order: 4
---

**In short.** An automation rule says: *when* something happens (a trigger), *and* some conditions are true, *then* do up to five actions. An action either sends a notification or creates a task. Rules need no code and no outside server. They listen to the same 24 events as [webhooks](/integration/webhooks). HR admins and System admins manage them in Settings, then Automation, and every run is recorded in a log.

## How rules relate to events

Almost every change in MarichiHR produces an *event*: a small record such as `leave.request.approved` with the facts of what happened. See [Events and jobs](/architecture/events-and-jobs). Three things consume events: the built-in handlers (which send ordinary notifications), automation rules, and webhooks. Rules and webhooks are siblings. Choose by where the action must happen.

| If the action is... | Use |
|---|---|
| Inside MarichiHR: tell a role or a manager, or give someone a task | Automation rule |
| Outside MarichiHR: call another system | [Webhook](/integration/webhooks) |

A rule cannot call an outside address. That is deliberate, because outbound calls to company-supplied addresses need the special safety checks that webhooks have.

```mermaid
flowchart LR
  E[Event happens] --> P[Event pump]
  P --> H[Built in handlers]
  P --> R[Automation rules]
  P --> W[Webhooks]
  R -->|conditions match| N[Notify]
  R -->|conditions match| T[Create task]
  R -->|not met| S[Logged as skipped]
```

The event pump handles events in a loop every five seconds, so a rule normally acts within seconds of the event.

## Anatomy of a rule

```json
{
  "name": "Warn HR about short-notice leave",
  "trigger": "leave.request.submitted",
  "conditions": [
    { "field": "totalDays", "op": "gte", "value": "5" },
    { "field": "employee.department", "op": "eq", "value": "Finance" }
  ],
  "actions": [
    { "type": "notify", "to": ["hr_admin", "manager"],
      "title": "{{employee.name}} asked for {{totalDays}} days",
      "body": "{{leaveTypeName}} from {{startDate}} to {{endDate}}" }
  ],
  "active": true
}
```

| Part | Rules |
|---|---|
| `name` | 2 to 80 characters |
| `trigger` | One of the 24 event names |
| `conditions` | Up to 10. **All** must be true (AND). An empty list means always |
| `actions` | 1 to 5, performed in order |
| `active` | Switch a rule off without deleting it |

Unknown fields are refused. A rule is stored per company and never visible to another.

### Triggers and their fields

The 24 triggers are grouped as People, Leave, Attendance, Contracts, Exits, Payroll and Workplace. The full list with when each fires is in [Webhooks](/integration/webhooks#the-events). Each trigger exposes **fields** that conditions and message text can use. For example `leave.request.approved` offers `leaveTypeName`, `totalDays`, `startDate` and `endDate`; `employee.probation.ending` offers `daysRemaining` and `probationEndDate`.

Triggers that are about **one person** also offer these `employee.*` fields, filled in when the rule runs: `employee.name`, `employee.employeeCode`, `employee.department`, `employee.workLocation`, `employee.employmentType`, `employee.taxCountry`, `employee.manager` and `employee.hireDate`.

Four triggers are not about one person: `payroll.cycle.disbursed`, `policy.published`, `announcement.published` and `grievance.raised`. A rule on these cannot notify "the employee" or "their manager", because there is no single person. MarichiHR refuses such a rule when you save it, with an explanation.

### Conditions

A condition is a field, an operator and a value.

| Operator | Meaning | Applies to |
|---|---|---|
| `eq`, `neq` | Equals, does not equal (ignoring case) | any |
| `in` | Is one of a comma-separated list | any |
| `contains` | Text contains the value (ignoring case) | any |
| `gt`, `gte`, `lt`, `lte` | Greater, at least, smaller, at most | number and date fields only |
| `set`, `not_set` | Has a value, has no value | any |

Comparing text with `gt` and similar is refused when saving ("this field is text; use equals, in or contains"), and a number field needs a real number. Dates are compared by their day.

### Actions

**Notify** sends an in-app notification, plus email or WhatsApp where the company and the person have those channels switched on (see [Notifications](/architecture/notifications)). Fields: `to` (one to five of `employee`, `manager`, `hr_admin`, `payroll_admin`, `system_admin`), `title` (2 to 120 characters) and `body` (up to 500). The message links to the relevant page, such as the approvals inbox for a leave request. Notifications are de-duplicated per event and person, so a retry never sends twice.

**Task** creates a task on someone's task list. Fields: `assignTo` (`employee`, `manager`, or the id of a specific active employee), `title`, optional `note`, and `dueInDays` (0 to 365, default 3). The task appears in that person's Tasks and on the dashboard, with a link to the employee record. If nobody can be assigned (a person without a manager, for example), the run notes `task skipped: nobody to assign` and carries on.

In both, text can contain `{{field}}` placeholders, such as `{{employee.name}}`. A field that is unknown or empty becomes an empty string. The text is **filled in as plain text and never evaluated as code**, so a field value cannot run anything.

## Who may build rules

- HR admins and System admins can create, change and test rules. Others get `403`.
- Rules on pay events, `payslip.released` and `fnf.paid`, can be built only by a Payroll admin. Those events carry amounts, and HR never sees pay. HR cannot even see such rules in the list.
- Rules are audited: `AUTOMATION_RULE_CREATED` and `AUTOMATION_RULE_UPDATED` entries record who changed what. See [Audit log](/security/audit-log).
- Automation is open to every company. It does not need the `api` plan feature.

## Testing a rule: the dry run

Before switching a rule on, use **Test**. It checks the rule against the most recent real event of the same trigger in your company. The answer says whether the conditions would have matched and shows the exact messages with the placeholders filled in. Nothing is sent and nothing is created. If no event of that kind has happened yet, it says so, because there is nothing to test against.

The calls behind the screen are `POST /api/v1/automation/rules/test`, `POST /api/v1/automation/rules` to create, `PUT /api/v1/automation/rules/<id>` to change, and `GET /api/v1/automation/catalog` which lists the triggers, fields, operators and recipients that the screen offers to the current person.

## The run log

Every time a rule meets an event, one row is written to the run log, with exactly one row per rule and event:

| Status | Meaning |
|---|---|
| `done` | The conditions matched and the actions ran. The detail says what happened, for example `notified 2; task created` |
| `skipped` | The conditions were not met |
| `failed` | Something went wrong. The first 300 characters of the error are kept |

The log shows the last 100 runs, filterable by rule, with the event type. Each rule also keeps a run count and the time of its last run. One row per rule and event is what keeps a retry from repeating an action: an event that is processed again skips rules already `done` or `skipped` for it, and a failed rule is simply attempted again. A failure in one rule never stops other rules or webhooks for the same event.

## Examples

**Welcome task for a manager.** Trigger `employee.created`. No conditions. Action: task assigned to `manager`, title `Plan the first week of {{employee.name}}`, due in 2 days. Result: every new hire gives their manager a task. If a new person has no manager yet, the run records that the task was skipped.

**Chase an expiring contract.** Trigger `contract.expiring.soon`, condition `daysRemaining` `lte` `30`. Action: notify `hr_admin` with title `Contract for {{employee.name}} ends in {{daysRemaining}} days`.

**Celebrate anniversaries.** Trigger `employee.work_anniversary`, condition `years` `in` `5,10,15`. Action: notify `manager` with `{{employee.name}} reaches {{years}} years today`. Because the daily job publishes anniversaries only when something listens, creating this rule is what switches them on.

**Escalate overdue approvals.** Trigger `leave.approval.escalated`. Action: notify `hr_admin` and `manager`, and create a task for `manager`.

**Tell HR when a policy goes out.** Trigger `policy.published`. Action: notify `hr_admin` with `Policy version {{version}} was published`. Choosing `employee` or `manager` as the recipient here would be refused when saving, because a policy is not about one person.

## Limits

- Actions are limited to notifying people and creating tasks. Calling outside systems needs a [webhook](/integration/webhooks).
- Conditions are combined with AND only. For "A or B", make two rules.
- Rules read the event data plus the `employee.*` fields. They cannot look up other records, such as the manager's phone number.
- Tasks use the company's first task type in alphabetical order, and are linked to the employee record.
- On the MongoDB API, rules run in the in-process event pump, not in a separate worker. See [Events and jobs](/architecture/events-and-jobs).
