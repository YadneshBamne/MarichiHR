import { invalidateOnWrite } from './shared/utils/shortCache'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import { errorMiddleware } from './middleware/error.middleware'
import { redactSensitiveResponse } from './middleware/redact.middleware'
import { authRouter } from './modules/auth/auth.router'
import { employeeRouter } from './modules/employees/employees.router'
import { leaveRouter } from './modules/leave/leave.router'
import { attendanceRouter } from './modules/attendance/attendance.router'
import { activitiesRouter } from './modules/activities/activities.router'
import { salaryRouter } from './modules/salary/salary.router'
import { payrollRouter } from './modules/payroll/payroll.router'
import { expensesRouter } from './modules/expenses/expenses.router'
import { exitsRouter } from './modules/exits/exits.router'
import { notificationsRouter, systemRouter } from './modules/notifications/notifications.router'
import { companyRouter } from './modules/company/company.router'
import { holidaysRouter } from './modules/holidays/holidays.router'
import { announcementsRouter } from './modules/announcements/announcements.router'
import { policiesRouter } from './modules/policies/policies.router'
import { grievancesRouter } from './modules/grievances/grievances.router'
import { auditRouter } from './modules/audit/audit.router'
import { reportsRouter } from './modules/reports/reports.router'
import { incentivesRouter } from './modules/incentives/incentives.router'
import { revisionsRouter } from './modules/salary/revisions.router'
import { compReviewRouter } from './modules/salary/comp-review.router'
import { approvalsRouter } from './modules/approvals/approvals.router'
import { requestsRouter } from './modules/employees/requests.router'
import { mastersRouter } from './modules/masters/masters.router'
import { taxRouter } from './modules/tax/tax.router'
import { recruitmentRouter } from './modules/recruitment/recruitment.router'
import { dashboardRouter } from './modules/dashboard/dashboard.router'
import { authenticate } from './middleware/auth.middleware'
import { requireModule, requireFeature } from './middleware/module.middleware'
import { automationRouter } from './modules/automation/automation.router'
import { integrationApiRouter } from './modules/automation/integration-api.router'
import { performanceRouter } from './modules/performance/performance.router'
import { forumsRouter } from './modules/forums/forums.router'
import { privacyRouter } from './modules/privacy/privacy.router'
import { healthRouter } from './infrastructure/health/health'

export function createApp() {
  const app = express()
  // Behind Render's proxy: trust the configured number of hops so req.ip is the visitor, not the proxy (see clientIp)
  const hops = Number(process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? 1 : 0))
  if (hops > 0) app.set('trust proxy', hops)

  app.use(helmet())
  app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173', credentials: true, exposedHeaders: ['Content-Disposition'] }))
  app.use(redactSensitiveResponse)
  // Biometric terminals (ZKTeco, eSSL and the like) push plain text, so this sits before the JSON and form parsers
  if (process.env.DB_PROVIDER === 'mongo') app.use('/iclock', require('./modules/devices/adms.router').admsRouter)
  // Hikvision face terminals post their events here (JSON, XML or multipart with a photo)
  if (process.env.DB_PROVIDER === 'mongo') app.use('/hik', require('./modules/devices/hikvision.router').hikvisionRouter)
  app.use(express.json({ limit: '10mb' }))
  app.use(express.urlencoded({ extended: true }))

  if (process.env.NODE_ENV === 'development') {
    app.use(morgan('dev'))
  }

  app.use('/api/v1', invalidateOnWrite) // any change in a company clears its short-lived saved answers (see shortCache)
  app.use(healthRouter())

  // MongoDB mode only: the few routes that sit inline in the Postgres routers (pay groups, legal entities, flexi check)
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1', require('./mongo-extras.router').mongoExtras)
  // New apps built on MongoDB only (no Postgres version): helpdesk and timesheets
  if (process.env.DB_PROVIDER === 'mongo') {
    app.use('/api/v1/auth', require('./modules/auth/password-reset.mongo').passwordResetRouter)
    // The public careers page: no sign-in, only published openings of a company that switched it on
    app.use('/api/v1/public/careers', require('./modules/recruitment/careers.mongo.router').careersPublicRouter)
    app.use('/api/v1/holidays/optional', require('./modules/holidays/optional.mongo.router').optionalHolidaysRouter)
    app.use('/api/v1/connections', require('./modules/connections/connections.mongo.router').connectionsCallbackRouter)
    app.use('/api/v1/connections', require('./modules/connections/connections.mongo.router').connectionsRouter)
    app.use('/api/v1/notification-settings', require('./modules/notifications/notification-settings.mongo.router').notificationSettingsRouter)
    app.use('/api/v1/helpdesk',require('./modules/helpdesk/helpdesk.mongo.router').helpdeskRouter)
    // files on grievances and how long closed cases are kept (before the main grievances router, which owns /:id)
    app.use('/api/v1/grievances', require('./modules/grievances/grievance-extras.mongo.router').grievanceExtrasRouter)
    app.use('/api/v1/alumni', require('./modules/alumni/alumni.mongo.router').alumniRouter)
    app.use('/api/v1/sso', require('./modules/auth/oidc.sso').ssoRouter)
    app.use('/api/v1/geomark', require('./modules/geomark/geomark.mongo.router').geomarkRouter)
    app.use('/api/v1/tracking', require('./modules/tracking/tracking.mongo.router').trackingRouter)
    app.use('/api/v1/devices', require('./modules/devices/devices.mongo.router').devicesRouter)
    app.use('/api/v1/approvals/inbox', require('./modules/approvals/inbox.mongo').inboxRouter)
    app.use('/api/v1/performance', require('./modules/performance/performance.extras.mongo').performanceExtras)
    app.use('/api/v1/appraisal', require('./modules/performance/appraisal.mongo.router').appraisalRouter)
    app.use('/api/v1/confirmation', require('./modules/employees/confirmation.mongo.router').confirmationRouter)
    app.use('/api/v1/assistant', require('./modules/assistant/assistant.mongo.router').assistantRouter)
    app.use('/api/v1/timesheets', require('./modules/timesheets/timesheets.mongo.router').timesheetsRouter)
  }

  app.use('/api/v1/auth', authRouter)
  // proof that bank details were checked (photo or PDF of the bank letter, statement or cheque) answers first on MongoDB
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/employees', authenticate, require('./modules/employees/bank-proof.mongo.router').bankProofRouter)
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/employees', authenticate, require('./modules/employees/payment-method.mongo.router').paymentMethodRouter)
  app.use('/api/v1/employees', employeeRouter)
  // Installable apps are gated per company; contracts (under /leave) belong to core employment records
  app.use('/api/v1/leave', authenticate, requireModule('leave', ['/contracts']), leaveRouter)
  app.use('/api/v1/attendance', authenticate, requireModule('attendance'), attendanceRouter)
  app.use('/api/v1/activities', activitiesRouter)
  app.use('/api/v1/salary', authenticate, requireModule('payroll'), salaryRouter)
  // the run screen's extras (checklist, review summary, paged people, payslip layout) answer first on MongoDB; the rest falls through to the payroll router
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/payroll', authenticate, requireModule('payroll'), require('./modules/payroll/payroll.extras.mongo.router').payrollExtrasRouter)
  app.use('/api/v1/payroll', authenticate, requireModule('payroll'), payrollRouter)
  // receipts on a claim (photos and PDFs) answer first on MongoDB; the rest falls through to the expenses router
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/expenses', authenticate, requireModule('expenses'), require('./modules/expenses/expenses.receipts.mongo.router').expenseReceiptsRouter)
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/expenses', authenticate, requireModule('expenses'), require('./modules/expenses/expenses.policy.mongo.router').expensePolicyRouter)
  app.use('/api/v1/expenses', authenticate, requireModule('expenses'), expensesRouter)
  app.use('/api/v1/exits', authenticate, requireModule('exits'), exitsRouter)
  app.use('/api/v1/company', companyRouter)
  app.use('/api/v1/holidays', holidaysRouter)
  app.use('/api/v1/announcements', announcementsRouter)
  app.use('/api/v1/policies', policiesRouter)
  app.use('/api/v1/grievances', grievancesRouter)
  app.use('/api/v1/audit', auditRouter)
  app.use('/api/v1/reports', reportsRouter)
  app.use('/api/v1/incentives', authenticate, requireModule('payroll'), incentivesRouter)
  app.use('/api/v1/masters', mastersRouter)
  app.use('/api/v1/profile-requests', requestsRouter)
  app.use('/api/v1/forums', forumsRouter)
  app.use('/api/v1/privacy', privacyRouter)
  app.use('/api/v1/performance', authenticate, requireFeature('pms'), performanceRouter)
  app.use(['/api/v1/automation/api-keys', '/api/v1/automation/webhooks', '/api/v1/automation/deliveries'], authenticate, requireFeature('api'))
  app.use('/api/v1/automation', automationRouter)
  app.use('/api/v1/docs', require('./modules/automation/docs.router').docsRouter) // the public guide to the integration API
  app.use('/docs', require('./modules/docs/docs-site.router').docsSiteRouter()) // the documentation website (a static site built into the image)
  app.use('/api/v1/integration', integrationApiRouter)
  app.use('/api/v1/approvals', approvalsRouter)
  app.use('/api/v1/salary-revisions', authenticate, requireModule('payroll'), revisionsRouter)
  app.use('/api/v1/comp-reviews', authenticate, requireModule('payroll'), compReviewRouter)
  // MongoDB API: the extras (email templates, candidate emails, calendar files, CV upload) sit in front of the main router
  app.use('/api/v1/recruitment', authenticate, requireFeature('recruitment'), ...(process.env.DB_PROVIDER === 'mongo' ? [require('./modules/recruitment/careers.mongo.router').careersAdminRouter, require('./modules/recruitment/recruitment.extras.mongo.router').recruitmentExtrasRouter] : []), recruitmentRouter)
  if (process.env.DB_PROVIDER === 'mongo') app.use('/api/v1/tax/statutory', authenticate, requireModule('payroll'), require('./modules/tax/statutory/statutory.mongo.router').statutoryRouter)
  app.use('/api/v1/tax', authenticate, requireModule('payroll'), taxRouter)
  app.use('/api/v1/dashboard', dashboardRouter)
  app.use('/api/v1/notifications', notificationsRouter)
  app.use('/api/v1/system', systemRouter)

  app.use(errorMiddleware)
  return app
}
