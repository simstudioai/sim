import { describe, expect, it } from 'vitest'
import { bambooHRUploadEmployeeFileInputSchema } from '@/lib/internal/bamboohr/schema'
import * as bamboohrTools from '@/tools/bamboohr'
import {
  bamboohrGetDirectoryTool,
  bamboohrGetEmployeeTool,
  bamboohrGetReportTool,
  bamboohrGetTableRowsTool,
  bamboohrListEmployeesTool,
  bamboohrUpdateEmployeeTool,
} from '@/tools/bamboohr'
import { bambooHRHeaders } from '@/tools/bamboohr/utils'

const AUTH = { accessToken: 'token', domain: 'acme' }

describe('BambooHR credentials', () => {
  const requestTools = Object.values(bamboohrTools).flatMap((tool) =>
    tool.request ? [{ id: tool.id, headers: tool.request.headers }] : []
  )
  const authorization = (tool: (typeof requestTools)[number], credentialType?: string) =>
    tool.headers({ ...AUTH, credentialType } as never).Authorization

  it('signs in with HTTP Basic, the key as the username, for an API key on every request', () => {
    const basic = `Basic ${Buffer.from('token:x').toString('base64')}`
    for (const tool of requestTools) {
      expect([tool.id, authorization(tool, 'service_account')]).toEqual([tool.id, basic])
    }
  })

  it('keeps sending an OAuth token as a bearer token on every request', () => {
    for (const tool of requestTools) {
      expect([tool.id, authorization(tool, 'oauth')]).toEqual([tool.id, 'Bearer token'])
      expect([tool.id, authorization(tool)]).toEqual([tool.id, 'Bearer token'])
    }
  })

  it('hands the upload operation the credential type, so it does not send an API key as a bearer token', () => {
    const params = {
      ...AUTH,
      credentialType: 'service_account',
      employeeId: '1',
      fileCategoryId: '2',
      file: { key: 'k', name: 'a.txt', size: 1, type: 'text/plain' },
    }
    const input = bamboohrTools.bamboohrUploadEmployeeFileTool.operation?.input(params as never)
    const parsed = bambooHRUploadEmployeeFileInputSchema.parse(input)
    expect(bambooHRHeaders(parsed).Authorization).toMatch(/^Basic /)
  })
})

describe('BambooHR requests', () => {
  it.each(['all', '1/../2', '12 34', ''])('refuses %j as an employee', (employeeId) => {
    const url = bamboohrGetTableRowsTool.request.url
    if (typeof url !== 'function') throw new Error('Expected a URL builder')
    expect(() => url({ ...AUTH, employeeId, table: 'jobInfo' })).toThrow('Employee ID')
  })

  it.each([',', '[]'])('refuses %j as the fields of one employee', (fields) => {
    const url = bamboohrGetEmployeeTool.request.url
    if (typeof url !== 'function') throw new Error('Expected a URL builder')
    expect(() => url({ ...AUTH, employeeId: '1', fields })).toThrow('Name at least one')
  })

  it('does not report a field asked for by numeric ID as missing', async () => {
    const result = await bamboohrGetEmployeeTool.transformResponse?.(
      new Response(JSON.stringify({ id: '1', hireDate: '2026-01-01' })),
      { ...AUTH, employeeId: '1', fields: '1349,workEmail' }
    )
    expect(result?.output.missingFields).toEqual(['workEmail'])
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

it('drops the signed photo URL and reports the fields access hides', async () => {
  const result = await bamboohrListEmployeesTool.transformResponse?.(
    Response.json({
      data: [
        {
          employeeId: '1',
          photoUrl: 'https://photos.test/signed',
          workEmail: null,
          _restrictedFields: ['workEmail'],
        },
      ],
    }),
    AUTH
  )
  expect(JSON.stringify(result?.output)).not.toContain('photos.test')
  expect(result?.output.employees[0]).toMatchObject({
    fields: { workEmail: null },
    restrictedFields: ['workEmail'],
  })
})

describe('BambooHR record fields', () => {
  it('returns only the fields asked for, or the default, from directory, report and table reads', async () => {
    const respond = (body: unknown) => new Response(JSON.stringify(body))
    const directory = await bamboohrGetDirectoryTool.transformResponse?.(
      respond({
        fields: [{ id: 'firstName' }, { id: 'homePhone' }],
        employees: [{ id: '1', firstName: 'Ana', homePhone: '555', photoUrl: 'https://p.test' }],
      }),
      { ...AUTH }
    )
    expect(directory?.output).toMatchObject({ employees: [{ id: '1', firstName: 'Ana' }] })
    expect(directory?.output.missingFields).toContain('workEmail')

    const row = { id: '7', employeeId: '1', date: '2026-01-01', rate: '90000 USD' }
    const table = await bamboohrGetTableRowsTool.transformResponse?.(respond([row]), {
      ...AUTH,
      employeeId: '1',
      table: 'compensation',
    })
    expect(table?.output.rows).toEqual([{ id: '7', employeeId: '1', date: '2026-01-01' }])

    const report = await bamboohrGetReportTool.transformResponse?.(
      respond({ fields: [], data: [{ firstName: 'Ana', ssn: '1' }], pagination: {} }),
      { ...AUTH, reportId: '3', fields: 'firstName' }
    )
    expect(report?.output.rows).toEqual([{ firstName: 'Ana' }])
  })
})
