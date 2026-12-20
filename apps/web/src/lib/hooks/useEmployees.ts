import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import api from '../api'

export function useEmployees(params?: {
  page?: number
  limit?: number
  search?: string
  orgUnitId?: string
  employmentType?: string
  showArchived?: boolean
  status?: 'active' | 'archived' | 'all'
  sort?: 'name' | 'hireDate' | 'department' | 'code'
  dir?: 'asc' | 'desc'
  subUnits?: '0' | '1'
}, enabled = true) {
  return useQuery({
    queryKey: ['employees', params],
    enabled,
    queryFn: async () => {
      const res = await api.get('/employees', { params })
      return res.data
    },
  })
}

export function useEmployee(id: string) {
  return useQuery({
    queryKey: ['employee', id],
    queryFn: async () => {
      const res = await api.get(`/employees/${id}`)
      return res.data.data
    },
    enabled: !!id,
  })
}

export function useOrgTree() {
  return useQuery({
    queryKey: ['org-tree'],
    queryFn: async () => {
      const res = await api.get('/employees/org-units/tree')
      return res.data.data
    },
  })
}

export function useJobPositions(orgUnitId?: string) {
  return useQuery({
    queryKey: ['job-positions', orgUnitId],
    queryFn: async () => {
      const res = await api.get('/employees/job-positions', {
        params: orgUnitId ? { orgUnitId } : {},
      })
      return res.data.data
    },
  })
}

export function useWorkLocations() {
  return useQuery({
    queryKey: ['work-locations'],
    queryFn: async () => {
      const res = await api.get('/employees/work-locations')
      return res.data.data
    },
  })
}

export function useSkillTypes() {
  return useQuery({
    queryKey: ['skill-types'],
    queryFn: async () => {
      const res = await api.get('/employees/skill-types')
      return res.data.data
    },
  })
}

export function useCreateEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await api.post('/employees', data)
      return res.data.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employees'] }),
  })
}

export function useUpdateEmployee(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await api.patch(`/employees/${id}`, data)
      return res.data.data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', id] })
      qc.invalidateQueries({ queryKey: ['employees'] })
    },
  })
}

export function useArchiveEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, reason, newManagerId, lastWorkingDay }: { id: string; reason: string; newManagerId?: string; lastWorkingDay?: string }) => {
      const res = await api.post(`/employees/${id}/archive`, { reason, ...(newManagerId && { newManagerId }), ...(lastWorkingDay && { lastWorkingDay }) })
      return res.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employees'] }),
  })
}

export function useAddSkill(employeeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await api.post(`/employees/${employeeId}/skills`, data)
      return res.data.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', employeeId] }),
  })
}

export function useRemoveSkill(employeeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (skillId: string) => {
      await api.delete(`/employees/${employeeId}/skills/${skillId}`)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', employeeId] }),
  })
}

export function useAddResumeLine(employeeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: any) => {
      const res = await api.post(`/employees/${employeeId}/resume`, data)
      return res.data.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', employeeId] }),
  })
}

export function useUpdateBank(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: { bankName: string; bankAccountNo: string; bankIfscSwift?: string }) =>
      (await api.patch(`/employees/${id}/bank`, data)).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', id] }),
  })
}

export function useVerifyBank(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body?: { checkedAgainst?: string; note?: string }) => (await api.post(`/employees/${id}/bank/verify`, body ?? {})).data.data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', id] }),
  })
}

// Verify every unchecked bank detail at once (a Payroll admin; not the ones you entered yourself)
export function useVerifyAllBanks() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body?: { checkedAgainst?: string; note?: string }) => (await api.post('/employees/bank/verify-all', body ?? {})).data.data as { verified: number; skippedOwn: number },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['payroll-precheck'] }); qc.invalidateQueries({ queryKey: ['employee'] }) },
  })
}

export function useReinstateEmployee() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => (await api.post(`/employees/${id}/reinstate`)).data.data,
    onSuccess: (_d, id) => { qc.invalidateQueries({ queryKey: ['employees'] }); qc.invalidateQueries({ queryKey: ['employee', id] }); qc.invalidateQueries({ queryKey: ['employee-access', id] }) },
  })
}

export function useRemoveResumeLine(employeeId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (lineId: string) => { await api.delete(`/employees/${employeeId}/resume/${lineId}`) },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['employee', employeeId] }),
  })
}

// A photo or PDF of what the bank details were checked against
export async function uploadBankProof(id: string, file: File) {
  const form = new FormData(); form.append('file', file)
  return (await api.post(`/employees/${id}/bank/proof`, form, { headers: { 'Content-Type': 'multipart/form-data' } })).data.data
}
