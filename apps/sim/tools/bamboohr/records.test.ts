import { describe, expect, it } from 'vitest'
import { bambooHRFileIdFromLocation } from '@/lib/internal/bamboohr/operations'
import {
  bamboohrCreateTimeOffRequestTool,
  bamboohrGetApplicationTool,
  bamboohrGetEmployeeFileTool,
  bamboohrGetTimeOffBalancesTool,
  bamboohrListTimeOffRequestsTool,
  bamboohrListWhosOutTool,
} from '@/tools/bamboohr'

const AUTH = { accessToken: 'token', domain: 'acme' }
const respond = (body: unknown) => new Response(JSON.stringify(body))
const REQUEST = {
  id: 5,
  employeeId: 12,
  status: 'APPROVED',
  employeeNote: 'Recovering from surgery',
  managerNote: 'Get well soon',
}

describe('BambooHR time off', () => {
  it('leaves notes, which can describe health, out unless asked for', async () => {
    const page = { data: [REQUEST], meta: {} }
    const plain = await bamboohrListTimeOffRequestsTool.transformResponse?.(respond(page), AUTH)
    expect(JSON.stringify(plain?.output)).not.toContain('surgery')
    const withNotes = await bamboohrListTimeOffRequestsTool.transformResponse?.(respond(page), {
      ...AUTH,
      includeNotes: true,
    })
    expect(withNotes?.output.requests[0]).toMatchObject({ employeeNote: 'Recovering from surgery' })
  })

  it.each([
    [
      'both an amount and daily amounts',
      { amount: 8, dailyAmounts: [{ date: '2026-04-01', amount: 8 }] },
    ],
    ['neither an amount nor daily amounts', {}],
  ])('refuses %s', (_case, amounts) => {
    expect(() =>
      bamboohrCreateTimeOffRequestTool.request.body?.({
        ...AUTH,
        employeeId: '12',
        categoryId: '3',
        startDate: '2026-04-01',
        endDate: '2026-04-01',
        ...amounts,
      })
    ).toThrow('exactly one')
  })

  it('names who is out without passing on their photo', async () => {
    const result = await bamboohrListWhosOutTool.transformResponse?.(
      respond({
        data: [
          { id: '1', employeeId: 12, timeOffTypeId: 3, start: '2026-04-01', end: '2026-04-02' },
        ],
        persons: { '12': { displayName: 'Ana Diaz', photoUrl: 'https://photos.test/12' } },
        meta: {},
      }),
      { ...AUTH, startDate: '2026-04-01', endDate: '2026-04-30' }
    )
    expect(result?.output.entries).toEqual([
      expect.objectContaining({ employeeId: '12', displayName: 'Ana Diaz' }),
    ])
    expect(JSON.stringify(result?.output)).not.toContain('photos.test')
  })
})

it('reads balances BambooHR sends as text', async () => {
  const result = await bamboohrGetTimeOffBalancesTool.transformResponse?.(
    respond([{ timeOffType: '3', balance: '12.50', usedYearToDate: '4.00' }]),
    { ...AUTH, employeeId: '12' }
  )
  expect(result?.output.balances[0]).toMatchObject({ balance: 12.5, usedYearToDate: 4 })
})

describe('BambooHR files and hiring', () => {
  it('reads the new file ID from where BambooHR says it is', () => {
    expect(
      bambooHRFileIdFromLocation('https://acme.bamboohr.com/api/v1/employees/12/files/345')
    ).toBe('345')
    expect(bambooHRFileIdFromLocation('/files/345/?x=1')).toBe('345')
    expect(bambooHRFileIdFromLocation('https://acme.bamboohr.com/files/view')).toBeNull()
    expect(bambooHRFileIdFromLocation(null)).toBeNull()
  })

  it("keeps a downloaded file's name, and never a path from it", async () => {
    const result = await bamboohrGetEmployeeFileTool.transformResponse?.(
      new Response('pdf', {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="../../offer letter.pdf"',
        },
      }),
      { ...AUTH, employeeId: '12', fileId: '345' }
    )
    expect(result?.output.file.name).toBe('offer letter.pdf')
    const url = bamboohrGetEmployeeFileTool.request.url
    if (typeof url !== 'function') throw new Error('Expected a URL builder')
    expect(url({ ...AUTH, employeeId: '12', fileId: '345' })).toBe(
      'https://acme.bamboohr.com/api/v1/employees/12/files/345'
    )
  })

  it("leaves an applicant's phone, address, salary, and answers out unless asked for", async () => {
    const application = {
      id: 8,
      desiredSalary: '120000',
      applicant: { id: 2, firstName: 'Ana', phoneNumber: '555-0100' },
      questionsAndAnswers: [{ question: { label: 'Visa?' }, answer: { label: 'No' } }],
    }
    const plain = await bamboohrGetApplicationTool.transformResponse?.(respond(application), {
      ...AUTH,
      applicationId: '8',
    })
    expect(JSON.stringify(plain?.output)).not.toMatch(/120000|555-0100|Visa/)
    const detailed = await bamboohrGetApplicationTool.transformResponse?.(respond(application), {
      ...AUTH,
      applicationId: '8',
      includeDetails: true,
    })
    expect(detailed?.output.application.details).toMatchObject({ desiredSalary: '120000' })
  })
})
