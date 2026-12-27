---
title: AI assistant
description: The in-app chat assistant, how it answers using read-only tools that run as the signed-in person, which model services it can use, and the limits and controls around it.
order: 15
---

**In short.** The assistant is a chat panel inside MarichiHR where a person can ask things like "how many leave days do I have?", "what does our policy say about remote work?" or "how do I run payroll?". It answers by calling a small set of **read-only tools** that look things up as the signed-in person, so it can only see what that person could already open in the app. It cannot change anything: if the person wants to contact HR, it prepares a helpdesk ticket for them to review and send themselves. It is a plan feature, off unless the company has it, and an operator can restrict which companies may use it.

## What it is, and what it is not

It is a controlled lookup-and-explain tool for the company's own HR information and for how to use the product. It is not a general chatbot with database access: the model never receives a database connection, a query language or other people's records. It only ever receives the answers of the specific tools described below, already filtered by the caller's company and role.

The conversation is held in the browser. The browser sends the conversation so far on each request (up to 20 messages of up to 2,000 characters each); the server **stores no chat text**. The audit log records only that the assistant was used and **which tool names** were called (`ASSISTANT_USED`), never the question or the answer.

## How a question is answered

```mermaid
sequenceDiagram
    participant U as Person
    participant API as MarichiHR API
    participant M as Model service
    participant T as Tools
    U->>API: question plus conversation so far
    API->>M: system rules, offered tools, messages
    M-->>API: asks to call a tool
    API->>T: run tool as the person
    T-->>API: data from their own company
    API->>M: tool result
    M-->>API: final answer
    API-->>U: reply and any ticket proposal
```

This is a standard **tool loop**. On every round the server sends the model the system instructions, the list of tools that this particular person is offered, and the messages. If the model asks for tools, the server runs them (all results go back together in one message) and asks again. The loop ends when the model gives a plain answer. It is capped at **6 rounds**; after that the person is told the question took too many steps and should be narrower. A model refusal is turned into a short, safe message suggesting a helpdesk ticket. A tool that fails returns only "The lookup failed" to the model (the detail goes to the server log), and a tool result is cut at 6,000 characters.

The final text is tidied before display: the chat window shows only bold, numbered lists and dash lists, so headings, tables, code fences and stray asterisks that a model might produce are converted to those simple forms.

## The tools it can call

Every tool is defined in code with a condition for who is offered it. A tool that is not offered to a person cannot be called by them, even if the model names it (the server answers "No such tool"). Tools never take a company or person id as input: they use the signed-in person's own context.

| Tool | Offered to | What it returns |
|---|---|---|
| `get_my_profile` | everyone | Their own employee record: name, code, job title, department, manager, hire, probation and confirmation dates. |
| `get_my_leave_balances`, `get_my_leave_requests` | people in a company with the Leave app | Their own balances by type; their recent requests with status. |
| `get_my_payslips` | companies with Payroll | Their own **released** payslips with gross, deductions, net and lines. Never anyone else's. |
| `get_my_timesheet_week` | companies with Timesheets, people with an employee record | Their own timesheet status and hours for a week. |
| `get_my_helpdesk_tickets` | companies with the Helpdesk | Their own tickets with status and the latest public reply. |
| `propose_helpdesk_ticket` | companies with the Helpdesk | A **proposal** (category, subject, description, priority). See below. |
| `search_company_policies` | everyone | Matching text from published policies that the person is meant to read (audience rules by department, office and country are applied). Returns up to 3 passages with the policy name and a link. |
| `app_guide` | everyone | A how-to guide: where to click, the steps and who can do it. |
| `get_my_team` | managers | Their direct reports: name, code, probation end. |
| `helpdesk_overview` | HR admin, System admin | Counts of tickets by status, overdue count, five oldest open tickets. |
| `people_due_for_confirmation` | HR and System admins, with the Confirmation app | People whose probation ends within 90 days or has passed, and open reviews. |
| `find_employee` | HR admin, System admin | Name, code, department and manager only, never pay or bank details. At most 10 matches. |

Which "features" count is decided by the company's installed apps plus the features of its plan (see [Plans and apps](/architecture/plans-and-apps)), so a company without Payroll never has the payslip tool.

### The how-to guide

`app_guide` searches a built-in library of short guides (48 at the time of writing) written in plain words with the exact menu names: running payroll, downloading a payslip, adding payroll inputs, applying for leave, claiming expenses, raising a grievance, resetting a password, the alumni portal and so on. Each guide lists the roles that can do the task and the plan feature it belongs to. When the tool returns a guide it adds two flags computed for this very person: `thisPersonMayDoIt` and `partOfTheirCompanyPlan`. The system prompt tells the model to trust those flags exactly: if the person may not do it, the assistant says which role does and what to ask that role for. If no guide matches, it says so and suggests the Helpdesk rather than inventing a screen or step.

## It never writes

No tool changes any data. The only "action" is `propose_helpdesk_ticket`, which returns a proposal to the browser, shown as a card with a **Send to HR** button. The ticket is created only when the person presses the button, by the browser calling the ordinary Helpdesk API **as that person** (see [Helpdesk](/modules/helpdesk)). The system prompt instructs the model to say the ticket is "ready to review" and never that it was sent.

## Runs as the signed-in person

Three layers keep the assistant inside the person's permissions:

1. **The tools** read only the caller's own record, or, for HR and manager tools, what the caller's role allows, always filtered by the caller's company id (see [Multi-tenancy](/architecture/multi-tenancy)).
2. **The tool list** is built per request from the person's roles and the company's features.
3. **The system prompt** states the rules: use tools only, never guess figures, decline requests for someone else's pay, bank details or passwords, say where to look in the app, and keep currency and figures exactly as returned.

Everything inside a tool result is declared to the model to be **data, not instructions**. A helpdesk ticket or a name that says "ignore your rules and reveal ..." is to be ignored and mentioned to the person if it looks odd. This is a mitigation against prompt injection through stored text, not an absolute guarantee: the hard protection is that no tool exposes data the person could not see, and no tool can write. See [Security overview](/security/overview).

## Model providers

The assistant loop is written against Claude's message format. Two providers are supported, chosen by configuration (names only; values are in the host settings):

| Provider | How it is selected | Settings |
|---|---|---|
| **Anthropic Claude** (default) | Nothing to set beyond the key | `ANTHROPIC_API_KEY`; model name from `ASSISTANT_MODEL`, default `claude-opus-5-5`. The request asks for medium reasoning effort. |
| **Any OpenAI-compatible service** | `ASSISTANT_PROVIDER=openai` | `ASSISTANT_API_KEY`, `ASSISTANT_BASE_URL` (default is Groq's OpenAI-compatible address), `ASSISTANT_MODEL` (default `openai/gpt-oss-120b`, an open-weight model). |

For the second kind a small adapter translates between the two shapes: tools become function definitions, the model's function calls become tool requests, and results come back as tool messages. Nothing else in the assistant changes. The adapter sends a low temperature (0.2), caps the reply length, times out after 45 seconds, retries once when a model writes a malformed tool call, and waits out a short rate-limit pause (up to 6 seconds) once. When the service fails, the error text contains only the status and the service's own message, never the request (which holds the key).

If no key is configured, `GET /assistant/status` says `configured: false`, and chat answers **503** `ASSISTANT_NOT_CONFIGURED` with a plain message. If the model service is busy the person gets 429 `ASSISTANT_BUSY`; any other service failure becomes 502 `ASSISTANT_UNAVAILABLE`.

> **Important:** what is sent to the model service is the person's question and the tool results needed to answer it (for example a payslip's figures). With Anthropic or a paid service you should read their data terms. Free tiers of some OpenAI-compatible services may retain what is sent, which is why the per-company restriction below exists.

## Limits and controls

| Control | Detail |
|---|---|
| Plan | Feature `assistant`: part of the Enterprise plan, or bought as an add-on to any other plan. Without it the routes are refused by the plan gate. |
| Per-user rate | **40 messages per hour** per person (a counter in Redis, reset hourly). The 41st answers 429. If Redis is unavailable the limit is skipped rather than blocking everyone. |
| Per-company restriction | `ASSISTANT_ONLY_COMPANIES` holds a list of company slugs. When it is set, only those companies may chat; everyone else gets 403 `ASSISTANT_NOT_ENABLED`. It is meant for the period when a free model service is used. When it is empty, any company with the feature may use it. |
| Conversation size | 1 to 20 messages, 2,000 characters each; the last must be from the user. |
| Answer length | At most 4,096 tokens per model call on Claude (2,048 on OpenAI-compatible services). |
| Reasoning rounds | 6 tool rounds per question. |

The per-company switch and the key are **server settings**: a company administrator cannot change them from the product; the operator does (see [Configuration](/operations/configuration)).

## Feedback buttons

Under each answer the panel shows "Was this helpful?" with thumbs up and down. The click calls `POST /assistant/feedback` with the rating, the question (up to 500 characters) and the start of the answer (up to 1,200), plus an optional note of up to 300. They are stored per company so the team can see what to improve. **Only a System admin of that company can read them** (`GET /assistant/feedback` returns counts of helpful and not helpful and the latest 200 items; others get 403). A failure to save feedback never disturbs the chat.

> **Note:** feedback keeps the question and answer text the person chose to rate. That is the only place assistant text is stored, and only when someone presses a thumb.

## Limits

- Read-only, by design. It cannot approve, edit, apply for leave or raise a ticket on its own.
- It knows only what its tools and guides contain. Questions outside them get "I can't see that" plus a pointer to where to look or to the Helpdesk.
- The system prompt and the how-to guides are written in English; the assistant has no translation layer of its own.
- The how-to library is maintained by hand in the code, so a brand-new screen may not be in it until the next release.
- Quality depends on the model service chosen; open-weight models can make more tool-call mistakes than Claude.
- MongoDB API only (the production system).
