import { describe, expect, it } from 'vitest'
import {
  bamboohrCreateTimeOffRequestTool,
  bamboohrGetApplicationTool,
  bamboohrGetEmployeeFileTool,
  bamboohrGetTimeOffBalancesTool,
  bamboohrListApplicationsTool,
  bamboohrListEmployeesTool,
  bamboohrListTimeOffRequestsTool,
  bamboohrListWhosOutTool,
  bamboohrUpdateTimeOffRequestTool,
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

  it.each([
    ['an amount of 0', { amount: 0 }, 'greater than 0'],
    ['daily amounts that are not JSON', { dailyAmounts: '[{"date": ' }, 'JSON array'],
  ])('refuses %s with a clear message', (_case, amounts, message) => {
    expect(() =>
      bamboohrCreateTimeOffRequestTool.request.body?.({
        ...AUTH,
        employeeId: '12',
        categoryId: '3',
        startDate: '2026-04-01',
        endDate: '2026-04-01',
        ...amounts,
      })
    ).toThrow(message)
  })

  it('refuses new dates without daily amounts, which BambooHR would reject', () => {
    expect(() =>
      bamboohrUpdateTimeOffRequestTool.request.body?.({
        ...AUTH,
        timeOffRequestId: '5',
        endDate: '2026-04-03',
      })
    ).toThrow('Daily Amounts')
  })

  it("clears the requester's note by sending it as null", () => {
    const update = { ...AUTH, timeOffRequestId: '5', clearEmployeeNote: true }
    expect(bamboohrUpdateTimeOffRequestTool.request.body?.(update)).toEqual({ employeeNote: null })
    expect(() =>
      bamboohrUpdateTimeOffRequestTool.request.body?.({ ...update, employeeNote: 'Back early' })
    ).toThrow('not both')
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

it('pages applications by the next page URL', async () => {
  const page = (nextPageUrl: string | null, paginationComplete: boolean) =>
    bamboohrListApplicationsTool.transformResponse?.(
      respond({ applications: [], nextPageUrl, paginationComplete }),
      { ...AUTH, page: 1 }
    )
  expect((await page('https://acme.bamboohr.com/next', true))?.output.nextPage).toBe(2)
  expect((await page(null, false))?.output.nextPage).toBeNull()
})

it('refuses a nested employee filter instead of sending [object Object]', () => {
  const url = bamboohrListEmployeesTool.request.url
  if (typeof url !== 'function') throw new Error('Expected a URL builder')
  expect(() => url({ ...AUTH, filters: { hireDate: { gte: '2026-01-01' } } })).toThrow(
    'Filter "hireDate"'
  )
  expect(url({ ...AUTH, filters: { ids: [1, 2], status: 'active' } })).toContain(
    'filter%5Bids%5D=1%2C2'
  )
})

it('returns each filtered field, so a substring match can be checked before acting on it', () => {
  const url = bamboohrListEmployeesTool.request.url
  if (typeof url !== 'function') throw new Error('Expected a URL builder')
  const fields = (built: string) => new URL(built).searchParams.get('fields')
  expect(
    fields(url({ ...AUTH, filters: '{"workEmail": "jo@acme.com"}', fields: 'hireDate' }))
  ).toBe('hireDate,workEmail')
  expect(fields(url({ ...AUTH, filters: { workEmail: 'jo@acme.com' }, fields: 'workEmail' }))).toBe(
    'workEmail'
  )
  expect(fields(url({ ...AUTH, filters: { ids: [1], status: 'active' } }))).toBeNull()
})

it('reads a filters editor left holding only a newline as no filters', () => {
  const url = bamboohrListEmployeesTool.request.url
  if (typeof url !== 'function') throw new Error('Expected a URL builder')
  expect(url({ ...AUTH, filters: '\n  ' })).toBe('https://acme.bamboohr.com/api/v1/employees')
})
