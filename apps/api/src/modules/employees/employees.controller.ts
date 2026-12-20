import { Request, Response } from 'express'
import { asyncHandler } from '../../shared/utils/asyncHandler'
import { employeeService, orgUnitService, jobPositionService, workLocationService } from './employees.service'
import { assertInHrScope, hrScope } from '../../shared/utils/access'
import { AppError } from '../../shared/utils/AppError'
import { notify, userIdsWithRole } from '../../infrastructure/notifications/notify'

// An HR Business Partner (an HR admin limited to some departments) changes records only inside those departments; a person may always edit their own skills and resume
const inScope = (req: Request, id: string) => assertInHrScope(req.user!, id)
const ownOrScope = (req: Request, id: string) => (req.user!.employeeId === id ? Promise.resolve() : assertInHrScope(req.user!, id))

// ─── ORG UNITS ────────────────────────────────────────────────

export const orgUnitController = {
  getTree: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const tree = await orgUnitService.getTree(tenantId)
    res.json({ success: true, data: tree })
  }),

  getById: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const unit = await orgUnitService.getById(req.params['id'] as string, tenantId)
    res.json({ success: true, data: unit })
  }),

  create: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    const unit = await orgUnitService.create(tenantId, req.body)
    res.status(201).json({ success: true, data: unit })
  }),

  update: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    const unit = await orgUnitService.update(req.params['id'] as string, tenantId, req.body, userId)
    res.json({ success: true, data: unit })
  }),

  archive: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await orgUnitService.archive(req.params['id'] as string, tenantId, userId, req.body.reason)
    res.json({ success: true, message: 'Org unit archived' })
  }),
}

// ─── JOB POSITIONS ────────────────────────────────────────────

export const jobPositionController = {
  list: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const positions = await jobPositionService.list(tenantId, req.query.orgUnitId as string)
    res.json({ success: true, data: positions })
  }),

  create: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const position = await jobPositionService.create(tenantId, req.body)
    res.status(201).json({ success: true, data: position })
  }),

  update: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const position = await jobPositionService.update(req.params['id'] as string, tenantId, req.body)
    res.json({ success: true, data: position })
  }),
}

// ─── WORK LOCATIONS ───────────────────────────────────────────

export const workLocationController = {
  list: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const locations = await workLocationService.list(tenantId)
    res.json({ success: true, data: locations })
  }),

  create: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const location = await workLocationService.create(tenantId, req.body)
    res.status(201).json({ success: true, data: location })
  }),

  update: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const location = await workLocationService.update(req.params['id'] as string, tenantId, req.body)
    res.json({ success: true, data: location })
  }),
}

// ─── EMPLOYEES ────────────────────────────────────────────────

export const employeeController = {
  list: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const result = await employeeService.list(tenantId, req.query, req.user!)
    res.json({ success: true, ...result })
  }),

  getById: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const employee = await employeeService.getById(req.params['id'] as string, tenantId, req.user!)
    res.json({ success: true, data: employee })
  }),

  create: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    const units = await hrScope(req.user!)
    if (units && !units.has(req.body.orgUnitId)) throw new AppError('You look after other departments. Choose a department you manage.', 403)
    const result = await employeeService.create(tenantId, req.body, userId)
    res.status(201).json({ success: true, data: result })
  }),

  update: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await inScope(req, req.params['id'] as string)
    const employee = await employeeService.update(req.params['id'] as string, tenantId, req.body, userId)
    res.json({ success: true, data: employee })
  }),

  updateBank: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await inScope(req, req.params['id'] as string)
    const employee = await employeeService.updateBank(req.params['id'] as string, tenantId, userId, req.body)
    // Tell the person and the Payroll admins: an unexpected change of bank account is the quickest way to spot payroll fraud
    void (async () => {
      try {
        const who = `${employee.firstName} ${employee.lastName}`, link = `/employees/${employee.id}`
        const admins = (await userIdsWithRole(tenantId, 'payroll_admin')).filter((u) => u !== userId && u !== employee.userId)
        await notify({ tenantId, userIds: [employee.userId], type: 'payroll.bank_changed', title: 'Your bank details were changed', body: 'Your bank details were changed today. If you did not ask for this, tell HR straight away.', link, entityType: 'employee', entityId: employee.id })
        await notify({ tenantId, userIds: admins, type: 'payroll.bank_changed', title: `${who}'s bank details were changed`, body: 'A different Payroll admin must check them before they can be paid. Make sure the change is genuine.', link, entityType: 'employee', entityId: employee.id })
      } catch (e) { console.error('[bank] change notice failed', (e as Error).message) }
    })()
    res.json({ success: true, data: employee })
  }),

  verifyBank: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await inScope(req, req.params['id'] as string)
    const employee = await employeeService.verifyBank(req.params['id'] as string, tenantId, userId, req.body ?? {})
    res.json({ success: true, data: employee })
  }),

  verifyAllBanks: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    res.json({ success: true, data: await employeeService.verifyAllBanks(tenantId, userId, req.body ?? {}) })
  }),

  archive: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await inScope(req, req.params['id'] as string)
    await employeeService.archive(req.params['id'] as string, tenantId, userId, req.body.reason, { newManagerId: req.body.newManagerId, lastWorkingDay: req.body.lastWorkingDay })
    res.json({ success: true, message: 'Employee archived successfully' })
  }),

  reinstate: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId, userId } = req.user!
    await inScope(req, req.params['id'] as string)
    res.json({ success: true, data: await employeeService.reinstate(req.params['id'] as string, tenantId, userId) })
  }),

  addSkill: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    await ownOrScope(req, req.params['id'] as string)
    const skill = await employeeService.addSkill(req.params['id'] as string, tenantId, req.body)
    res.status(201).json({ success: true, data: skill })
  }),

  removeSkill: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    await ownOrScope(req, req.params['id'] as string)
    await employeeService.removeSkill(req.params['skillId'] as string, req.params['id'] as string, tenantId)
    res.json({ success: true, message: 'Skill removed' })
  }),

  getSkillTypes: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    const types = await employeeService.getSkillTypes(tenantId)
    res.json({ success: true, data: types })
  }),

  addResumeLine: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    await ownOrScope(req, req.params['id'] as string)
    const line = await employeeService.addResumeLine(req.params['id'] as string, tenantId, req.body)
    res.status(201).json({ success: true, data: line })
  }),

  updateResumeLine: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    await ownOrScope(req, req.params['id'] as string)
    await employeeService.updateResumeLine(req.params['lineId'] as string, req.params['id'] as string, tenantId, req.body)
    res.json({ success: true, message: 'Resume line updated' })
  }),

  removeResumeLine: asyncHandler(async (req: Request, res: Response) => {
    const { tenantId } = req.user!
    await ownOrScope(req, req.params['id'] as string)
    await employeeService.removeResumeLine(req.params['lineId'] as string, req.params['id'] as string, tenantId)
    res.json({ success: true, message: 'Resume line removed' })
  }),
}
