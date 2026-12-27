// The published guide to MarichiHR's integration API (OpenAPI 3.1), served at /api/v1/docs (a readable page) and /api/v1/docs/openapi.json
// (for Postman, Swagger and code generators). It describes the routes in integration-api.router.ts and the webhooks in integrations.service.ts.
// Keep it in step with them: the self-check at the foot fails when a route is missing from this guide.

const err = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } })
const page = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 }, description: 'How many rows to return.' },
  { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 }, description: 'How many rows to skip.' },
]
const dateParam = (name: string, description: string) => ({ name, in: 'query', required: true, schema: { type: 'string', format: 'date', example: '2026-12-01' }, description })
const common = { 401: err('The key is missing, wrong, revoked or expired.'), 403: err('The key lacks the scope this call needs, or the company plan has no API access.'), 429: err('More than 120 requests in a minute for this key. Wait and retry.') }

export const EVENTS = [
  'employee.created', 'employee.updated', 'employee.archived', 'employee.birthday', 'employee.work_anniversary', 'employee.probation.ending',
  'leave.request.submitted', 'leave.request.approved', 'leave.request.rejected', 'leave.approval.escalated',
  'attendance.absent.marked', 'attendance.exception.flagged',
  'contract.activated', 'contract.expiring.soon', 'contract.expired',
  'exit.initiated', 'exit.clearance.completed', 'exit.cancelled', 'fnf.paid',
  'payroll.cycle.disbursed', 'payslip.released', 'policy.published', 'announcement.published', 'grievance.raised',
]

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'MarichiHR Integration API',
    version: '1.0.0',
    description: [
      'For other systems that need to read people, leave and attendance from MarichiHR, send clock-ins from devices, add or update people, or apply leave for someone.',
      '',
      '**Who can use it.** A company needs the API feature in its plan. A System admin creates a key in Settings > Integrations > API keys and chooses its scopes. The key is shown once.',
      '',
      '**Signing in.** Send the key on every request: `Authorization: Bearer mhr_...`. A key only ever sees its own company.',
      '',
      '**Limits.** 120 requests a minute per key. Lists are paged with `limit` (up to 500) and `offset`.',
      '',
      '**People are identified by employee code** (for example `EMP0007`) or work email. Departments, job titles and offices are given by name.',
      '',
      '**Test first.** Create a key in the sandbox company (see the Sandbox section) to try these calls without touching real data.',
      '',
      '**Errors.** Failed calls return `{ "success": false, "message": "..." }` with a plain-words message and the matching HTTP status.',
      '',
      '**Webhooks.** MarichiHR can also call you when something happens. See the Webhooks section at the end of this document.',
    ].join('\n'),
  },
  servers: [{ url: '/api/v1/integration', description: 'This server' }],
  security: [{ ApiKey: [] }],
  tags: [{ name: 'People' }, { name: 'Leave' }, { name: 'Attendance' }, { name: 'Organisation' }],
  paths: {
    '/employees': {
      get: {
        tags: ['People'], summary: 'List people', operationId: 'listEmployees', description: 'Work details only: no personal, identity, pay or bank data. Scope: `employees:read`.',
        parameters: [...page, { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'all'], default: 'active' } }, { name: 'updatedSince', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Only people changed at or after this time.' }],
        responses: { 200: { description: 'A page of people.', content: { 'application/json': { schema: { $ref: '#/components/schemas/EmployeeList' } } } }, ...common },
      },
      post: {
        tags: ['People'], summary: 'Add a person', operationId: 'createEmployee', description: 'The person has no login; HR grants that in the app. The department is required unless the company has only one. Scope: `employees:write`. The same rules, audit log and notifications apply as in the app.',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NewEmployee' } } } },
        responses: { 201: { description: 'Created.', content: { 'application/json': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/EmployeeRef' } } } } } }, 400: err('Something is missing or wrong, for example an unknown department.'), ...common },
      },
    },
    '/employees/{code}': {
      patch: {
        tags: ['People'], summary: 'Change a person', operationId: 'updateEmployee', description: 'Send only the fields to change. Scope: `employees:write`.',
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' }, description: 'Employee code or work email.' }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/EditEmployee' } } } },
        responses: { 200: { description: 'Updated.', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: { employeeId: { type: 'string' }, updated: { type: 'array', items: { type: 'string' } } } } } } } } }, 404: err('No such person.'), 400: err('A value is not allowed.'), ...common },
      },
    },
    '/org-units': {
      get: { tags: ['Organisation'], summary: 'List departments', operationId: 'listOrgUnits', description: 'Scope: `org:read`.', responses: { 200: { description: 'All active departments.', content: { 'application/json': { schema: { type: 'object', properties: { total: { type: 'integer' }, data: { type: 'array', items: { $ref: '#/components/schemas/OrgUnit' } } } } } } }, ...common } },
    },
    '/leave': {
      get: {
        tags: ['Leave'], summary: 'Approved leave in a date range', operationId: 'listLeave', description: 'Scope: `leave:read`. The range can be at most 366 days.',
        parameters: [dateParam('from', 'First day.'), dateParam('to', 'Last day.'), ...page],
        responses: { 200: { description: 'A page of approved leave.', content: { 'application/json': { schema: { $ref: '#/components/schemas/LeaveList' } } } }, 400: err('`from` must be before `to`, at most 366 days apart.'), ...common },
      },
      post: {
        tags: ['Leave'], summary: 'Apply leave for someone', operationId: 'applyLeave', description: 'For example from a time-off kiosk. The request goes to their manager for approval like any other. Scope: `leave:write`.',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/NewLeave' } } } },
        responses: { 201: { description: 'Applied.', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, status: { type: 'string', example: 'pending' }, totalDays: { type: ['number', 'null'] } } } } } } } }, 400: err('Unknown leave type or dates not allowed (for example overlapping leave).'), 404: err('No such person.'), ...common },
      },
    },
    '/attendance': {
      get: {
        tags: ['Attendance'], summary: 'Attendance by day', operationId: 'listAttendance', description: 'Scope: `attendance:read`. The range can be at most 31 days.',
        parameters: [dateParam('from', 'First day.'), dateParam('to', 'Last day.'), ...page],
        responses: { 200: { description: 'A page of daily records.', content: { 'application/json': { schema: { $ref: '#/components/schemas/AttendanceList' } } } }, 400: err('`from` must be before `to`, at most 31 days apart.'), ...common },
      },
    },
    '/punches': {
      post: {
        tags: ['Attendance'], summary: 'Send clock-ins and clock-outs', operationId: 'sendPunches', description: 'From biometric devices or turnstiles. Up to 500 per call. Punches for a day locked for payroll, unknown people, and repeated clock-ins are skipped and reported. Scope: `attendance:write`.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['punches'], additionalProperties: false, properties: { punches: { type: 'array', minItems: 1, maxItems: 500, items: { $ref: '#/components/schemas/Punch' } } } } } } },
        responses: { 200: { description: 'Result.', content: { 'application/json': { schema: { type: 'object', properties: { accepted: { type: 'integer' }, skipped: { type: 'array', items: { type: 'object', properties: { employeeId: { type: 'string' }, at: { type: 'string' }, status: { type: 'string', example: 'skipped' }, reason: { type: 'string', example: 'unknown person' } } } } } } } } }, 400: err('The body is not valid.'), ...common },
      },
    },
  },
  webhooks: Object.fromEntries(EVENTS.map((e) => [e, {
    post: {
      summary: e, description: `Sent to the address you register when \`${e}\` happens. Reply with any 2xx within 8 seconds. Otherwise it is retried (6 attempts in all, with growing gaps).`,
      requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/WebhookEvent' } } } },
      responses: { 200: { description: 'Received.' } },
    },
  }])),
  components: {
    securitySchemes: { ApiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'mhr_...', description: 'An API key made by a System admin. Shown once when made.' } },
    schemas: {
      Error: { type: 'object', properties: { success: { type: 'boolean', example: false }, message: { type: 'string', example: 'Missing, invalid, revoked or expired API key' } } },
      EmployeeRef: { type: 'object', properties: { employeeId: { type: 'string', example: 'EMP0007' }, firstName: { type: 'string' }, lastName: { type: 'string' }, workEmail: { type: 'string', format: 'email' } } },
      Employee: { type: 'object', properties: { employeeId: { type: 'string', example: 'EMP0007' }, firstName: { type: 'string' }, lastName: { type: 'string' }, workEmail: { type: 'string', format: 'email' }, department: { type: ['string', 'null'] }, jobTitle: { type: ['string', 'null'] }, office: { type: ['string', 'null'] }, managerEmployeeId: { type: ['string', 'null'] }, employmentType: { type: 'string' }, status: { type: 'string', description: 'The person\'s status, or exited when no longer active.' }, hireDate: { type: ['string', 'null'], format: 'date' }, exitDate: { type: ['string', 'null'], format: 'date' }, updatedAt: { type: 'string', format: 'date-time' } } },
      EmployeeList: { type: 'object', properties: { total: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' }, data: { type: 'array', items: { $ref: '#/components/schemas/Employee' } } } },
      NewEmployee: { type: 'object', additionalProperties: false, required: ['firstName', 'lastName', 'workEmail', 'hireDate'], properties: { firstName: { type: 'string', maxLength: 80 }, lastName: { type: 'string', maxLength: 80 }, workEmail: { type: 'string', format: 'email' }, hireDate: { type: 'string', format: 'date' }, employmentType: { type: 'string', default: 'full_time' }, mobileWork: { type: 'string' }, taxJurisdiction: { type: 'string', description: 'Two-letter country code.', example: 'ZM' }, department: { type: 'string', description: 'By name.' }, jobTitle: { type: 'string', description: 'By name.' }, office: { type: 'string', description: 'By name.' }, managerEmployeeId: { type: 'string', description: 'Employee code or work email of the manager.' } } },
      EditEmployee: { type: 'object', additionalProperties: false, properties: { firstName: { type: 'string' }, lastName: { type: 'string' }, mobileWork: { type: 'string' }, employmentType: { type: 'string' }, department: { type: 'string' }, jobTitle: { type: 'string' }, office: { type: 'string' }, managerEmployeeId: { type: 'string' } } },
      OrgUnit: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' }, type: { type: 'string' }, parentId: { type: ['string', 'null'] } } },
      LeaveItem: { type: 'object', properties: { employeeId: { type: 'string' }, leaveType: { type: 'string', example: 'ANNUAL' }, leaveTypeName: { type: 'string' }, paid: { type: 'boolean' }, startDate: { type: 'string', format: 'date' }, endDate: { type: 'string', format: 'date' }, days: { type: 'number' } } },
      LeaveList: { type: 'object', properties: { total: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' }, data: { type: 'array', items: { $ref: '#/components/schemas/LeaveItem' } } } },
      NewLeave: { type: 'object', additionalProperties: false, required: ['employeeId', 'leaveType', 'startDate', 'endDate'], properties: { employeeId: { type: 'string', description: 'Employee code or work email.' }, leaveType: { type: 'string', description: 'Leave type code or name.', example: 'ANNUAL' }, startDate: { type: 'string', format: 'date' }, endDate: { type: 'string', format: 'date' }, reason: { type: 'string', maxLength: 500 } } },
      AttendanceItem: { type: 'object', properties: { employeeId: { type: 'string' }, date: { type: 'string', format: 'date' }, status: { type: 'string', example: 'present' }, checkIn: { type: ['string', 'null'], format: 'date-time' }, checkOut: { type: ['string', 'null'], format: 'date-time' }, workedHours: { type: ['number', 'null'] } } },
      AttendanceList: { type: 'object', properties: { total: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' }, data: { type: 'array', items: { $ref: '#/components/schemas/AttendanceItem' } } } },
      Punch: { type: 'object', additionalProperties: false, required: ['employeeId', 'at', 'type'], properties: { employeeId: { type: 'string', description: 'Employee code or work email.' }, at: { type: 'string', format: 'date-time', description: 'With a time zone offset, for example 2026-12-01T08:02:11+02:00.' }, type: { type: 'string', enum: ['in', 'out'] }, deviceId: { type: 'string' } } },
      WebhookEvent: { type: 'object', properties: { id: { type: 'string', format: 'uuid', description: 'The event id. Use it to ignore a repeat delivery.' }, type: { type: 'string', example: 'leave.request.approved' }, createdAt: { type: 'string', format: 'date-time' }, data: { type: 'object', description: 'Details of the event. They differ by event type.' } } },
    },
  },
  'x-webhook-signature': [
    'Each delivery carries these headers: `X-MarichiHR-Event` (the event name), `X-MarichiHR-Delivery` (the delivery id) and `X-MarichiHR-Signature`.',
    'The signature looks like `t=1700000000,v1=<hex>`. Compute HMAC-SHA256 of the text `<t>.<raw request body>` with your webhook secret (shown once when you register it) and compare it with `v1`.',
    'Reject the call if `t` is more than a few minutes old. Register webhooks in Settings > Integrations > Webhooks. Only public https addresses are accepted.',
  ].join(' '),
}

// The routes the guide must cover (method path), checked against the router file
export const ROUTES = ['get /employees', 'post /employees', 'patch /employees/{code}', 'get /org-units', 'get /leave', 'post /leave', 'get /attendance', 'post /punches']

if (require.main === module) {
  const fs = require('fs'), path = require('path')
  const have = Object.entries(openapi.paths).flatMap(([p, m]) => Object.keys(m as object).map((k) => `${k} ${p}`))
  console.assert(ROUTES.every((r) => have.includes(r)) && have.length === ROUTES.length, 'the guide lists exactly the integration routes')
  const src = fs.readFileSync(path.join(__dirname, 'integration-api.router.ts'), 'utf8')
  const real = [...src.matchAll(/integrationApiRouter\.(get|post|patch|put|delete)\('([^']+)'/g)].map((m) => `${m[1]} ${m[2].replace(/:(\w+)/g, '{$1}')}`)
  console.assert(real.length === ROUTES.length && real.every((r) => ROUTES.includes(r)), `router and guide agree (${real.join(', ')})`)
  console.assert(Object.keys(openapi.webhooks).length === EVENTS.length && openapi.openapi === '3.1.0', 'webhooks listed')
  const copy = path.join(__dirname, '../../../docs-site/public/downloads/marichihr-integration-openapi.json')
  console.assert(!fs.existsSync(copy) || JSON.stringify(JSON.parse(fs.readFileSync(copy, 'utf8'))) === JSON.stringify(openapi), 'the OpenAPI copy in the docs site is out of date: run npm run openapi')
  console.log('openapi ok')
}
