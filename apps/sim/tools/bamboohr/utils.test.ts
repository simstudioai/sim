import { describe, expect, it } from 'vitest'
import { bamboohrGetTableRowsTool, bamboohrUpdateEmployeeTool } from '@/tools/bamboohr'
import { mapBambooHREmployee } from '@/tools/bamboohr/utils'

const AUTH = { accessToken: 'token', domain: 'acme' }

describe('BambooHR requests', () => {
  it.each(['all', '1/../2', '12 34', ''])('refuses %j as an employee', (employeeId) => {
    const url = bamboohrGetTableRowsTool.request.url
    if (typeof url !== 'function') throw new Error('Expected a URL builder')
    expect(() => url({ ...AUTH, employeeId, table: 'jobInfo' })).toThrow('Employee ID')
  })

  it('refuses a termination BambooHR would report as saved and ignore', () => {
    expect(() =>
      bamboohrUpdateEmployeeTool.request.body?.({
        ...AUTH,
        employeeId: '1',
        values: '{"terminationDate": "2026-02-01", "department": "Sales"}',
      })
    ).toThrow('employmentStatus table')
  })
})

it('drops the signed photo URL and reports the fields access hides', () => {
  const employee = mapBambooHREmployee({
    employeeId: '1',
    photoUrl: 'https://photos.test/signed',
    workEmail: null,
    _restrictedFields: ['workEmail'],
  })
  expect(JSON.stringify(employee)).not.toContain('photos.test')
  expect(employee).toMatchObject({ fields: { workEmail: null }, restrictedFields: ['workEmail'] })
})
