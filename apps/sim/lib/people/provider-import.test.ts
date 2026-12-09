import { jsonResponse } from '@sim/testing/helpers/http'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { describe, expect, it, vi } from 'vitest'
import { externalDirectoryUsers, readProviderProfiles } from '@/lib/people/provider-import'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

const fetchPage = inputValidationMockFns.mockSecureFetchWithValidation
const entra = { source: 'entra', token: 'test-token', apply: false, organizationId: 'org' } as const
const okta = {
  source: 'okta',
  domain: 'example.okta.com',
  token: 'test-token',
  apply: false,
  organizationId: 'org',
} as const

describe('directory imports', () => {
  it.each([
    [entra, jsonResponse({ value: [], '@odata.nextLink': 'https://other.example/v1.0/users' })],
    [
      okta,
      jsonResponse([], {
        headers: { Link: '<https://else.okta.com/api/v1/users?after=x>; rel="next"' },
      }),
    ],
  ] as const)(
    'refuses to send the directory credential to a different origin',
    async (source, firstPage) => {
      fetchPage.mockResolvedValueOnce(firstPage)
      await expect(readProviderProfiles(source)).rejects.toThrow(/pagination/i)
      expect(fetchPage).toHaveBeenCalledTimes(1)
    }
  )

  it('imports enabled accounts when disabled Entra accounts span the one-time row limit', async () => {
    fetchPage.mockImplementation(async (href) => {
      const page = Number(new URL(href).searchParams.get('$skiptoken') || 0)
      if (page === 51)
        return jsonResponse({
          value: [{ id: 'active', accountEnabled: true, mail: 'active@example.test' }],
        })
      return jsonResponse({
        value: Array.from({ length: 200 }, (_, i) => ({
          id: String(200 * page + i),
          accountEnabled: false,
        })),
        '@odata.nextLink': `https://graph.microsoft.com/v1.0/USERS?$skiptoken=${page + 1}`,
      })
    })
    await expect(readProviderProfiles(entra)).resolves.toMatchObject({
      rows: [{ email: 'active@example.test' }],
    })
  })

  it('refuses an incomplete Okta pagination header instead of accepting a partial import', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse([], {
        headers: { Link: '<https://example.okta.com/api/v1/users?after=x>; rel="nex' },
      })
    )
    await expect(readProviderProfiles(okta)).rejects.toThrow(/pagination/i)
  })

  it('refuses a truncated Okta import if a subsequent page fails', async () => {
    fetchPage
      .mockResolvedValueOnce(
        jsonResponse(
          [
            {
              id: 'first',
              status: 'ACTIVE',
              profile: { email: 'first@example.com', department: 'Support' },
            },
          ],
          { headers: { Link: '<https://example.okta.com/api/v1/users?after=x>; rel="next"' } }
        )
      )
      .mockResolvedValueOnce(jsonResponse({}, 429))
    await expect(readProviderProfiles(okta)).rejects.toThrow(/rate limit/i)
  })

  it.each([
    [
      'Okta',
      okta,
      [
        {
          id: 'okta-dated',
          status: 'ACTIVE',
          profile: {
            email: 'dated@example.test',
            timezone: 'America/Denver',
            hireDate: '2022-08-01T00:00:00.000Z',
          },
        },
        {
          id: 'okta-invalid',
          status: 'ACTIVE',
          profile: {
            email: 'invalid@example.test',
            timezone: 'Not/AZone',
            startDate: '31/12/2022',
          },
        },
      ],
      'America/Denver',
    ],
    [
      'Entra',
      entra,
      {
        value: [
          {
            id: 'entra-dated',
            accountEnabled: true,
            mail: 'dated@example.test',
            employeeHireDate: '2022-08-01T00:00:00Z',
          },
          {
            id: 'entra-invalid',
            accountEnabled: true,
            mail: 'invalid@example.test',
            employeeHireDate: 'not-a-date',
          },
        ],
      },
      null,
    ],
  ] as const)(
    'reads %s start dates and time zones, dropping values that are not a date or zone',
    async (_name, source, page, zone) => {
      fetchPage.mockResolvedValueOnce(jsonResponse(page))
      const { people } = await externalDirectoryUsers(source).users(null)
      expect(people.map(({ startDate, timezone }) => ({ startDate, timezone }))).toEqual([
        { startDate: '2022-08-01', timezone: zone },
        { startDate: null, timezone: null },
      ])
    }
  )

  it('imports the rest of an Okta page when an email is missing or unreadable', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 'okta-readable',
          status: 'ACTIVE',
          profile: { email: 'readable@example.test', department: 'Ops' },
        },
        { id: 'okta-no-email', status: 'ACTIVE', profile: { firstName: 'Nobody' } },
        {
          id: 'okta-unreadable-email',
          status: 'ACTIVE',
          profile: { email: `${'x'.repeat(2100)}@example.test`, login: 'login@example.test' },
        },
      ])
    )
    const { rows } = await readProviderProfiles(okta)
    expect(rows).toEqual([
      { email: '' },
      { email: '' },
      { email: 'readable@example.test', department: 'Ops' },
    ])
  })

  it('imports an Entra account whose mail is unreadable without its sign-in name, clearing a non-text title', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse({
        value: [
          {
            id: 'entra-readable',
            accountEnabled: true,
            mail: 'readable@example.test',
            jobTitle: 42,
            department: 'Ops',
          },
          {
            id: 'entra-unreadable-mail',
            accountEnabled: true,
            mail: ['not text'],
            userPrincipalName: 'upn@example.test',
          },
        ],
      })
    )
    const { rows } = await readProviderProfiles(entra)
    expect(rows).toEqual([{ email: '' }, { email: 'readable@example.test', department: 'Ops' }])
  })

  it('falls back to the Okta hire date when the start date attribute is not a date', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 'okta-fallback',
          status: 'ACTIVE',
          profile: { email: 'fallback@example.test', startDate: 'soon', hireDate: '2021-05-06' },
        },
      ])
    )
    const { people } = await externalDirectoryUsers(okta).users(null)
    expect(people[0]?.startDate).toBe('2021-05-06')
  })

  it('reads Okta people who still work there, leaving out staged and suspended accounts', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse(
        ['ACTIVE', 'LOCKED_OUT', 'PROVISIONED', 'STAGED', 'SUSPENDED'].map((status) => ({
          id: status,
          status,
          profile: { email: `${status.toLowerCase()}@example.test` },
        }))
      )
    )
    const { people } = await externalDirectoryUsers(okta).users(null)
    expect(people.map((person) => person.externalId)).toEqual([
      'ACTIVE',
      'LOCKED_OUT',
      'PROVISIONED',
    ])
  })

  it('names an imported manager by employee number or login in any case, leaving a self-named head and a shared reference unnamed', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 'head',
          status: 'ACTIVE',
          profile: {
            email: 'head@example.test',
            login: 'Head.Login',
            employeeNumber: 'W1',
            managerId: 'W1',
          },
        },
        {
          id: 'by-number',
          status: 'ACTIVE',
          profile: { email: 'by-number@example.test', managerId: 'w1' },
        },
        {
          id: 'by-login',
          status: 'ACTIVE',
          profile: { email: 'by-login@example.test', managerId: 'head.login' },
        },
        {
          id: 'twin-a',
          status: 'ACTIVE',
          profile: { email: 'twin-a@example.test', employeeNumber: 'E7' },
        },
        {
          id: 'twin-b',
          status: 'ACTIVE',
          profile: { email: 'twin-b@example.test', employeeNumber: 'E7' },
        },
        {
          id: 'shared',
          status: 'ACTIVE',
          profile: { email: 'shared@example.test', managerId: 'E7' },
        },
      ])
    )
    const { rows } = await readProviderProfiles(okta)
    expect(rows).toEqual([
      { email: 'by-login@example.test', managerEmail: 'head@example.test' },
      { email: 'by-number@example.test', managerEmail: 'head@example.test' },
      { email: 'head@example.test' },
      { email: 'shared@example.test', managerEmail: '(unavailable in this directory)' },
      { email: 'twin-a@example.test' },
      { email: 'twin-b@example.test' },
    ])
  })

  it('keeps an Okta name built from first and last names within the display limit', async () => {
    fetchPage.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 'okta-long-name',
          status: 'ACTIVE',
          profile: { email: 'long@example.test', firstName: 'a'.repeat(2048), lastName: 'b' },
        },
      ])
    )
    const { people } = await externalDirectoryUsers(okta).users(null)
    expect(people[0]?.name).toBe('a'.repeat(2048))
  })
})
