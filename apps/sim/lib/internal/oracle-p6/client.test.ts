import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

const { mockValidateUrlWithDNS, mockSecureFetchWithPinnedIP: mockSecureFetch } =
  inputValidationMockFns

import { requestOracleP6 } from '@/lib/internal/oracle-p6/client'
import { OracleP6Error } from '@/lib/internal/oracle-p6/errors'

/** Obvious non-secret so credential scanners do not flag these fixtures. */
const PLACEHOLDER_PASSWORD = 'not-a-real-password'
const RESOLVED_IP = '203.0.113.10'

const connection = {
  accessToken: Buffer.from(`planner:${PLACEHOLDER_PASSWORD}`, 'utf8').toString('base64'),
  instanceUrl: 'https://p6.example.com/p6ws',
  databaseName: 'PMDB',
}

function response(init: { status?: number; text?: string; setCookie?: string[] }) {
  const status = init.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: {
      get: () => null,
      getSetCookie: () => init.setCookie ?? [],
      toRecord: () => ({}),
    },
    body: null,
    text: async () => init.text ?? '',
    json: async () => JSON.parse(init.text ?? 'null'),
    arrayBuffer: async () => new ArrayBuffer(0),
  }
}

const SESSION = response({ setCookie: ['JSESSIONID=abc123; Path=/p6ws; Secure; HttpOnly'] })

beforeEach(() => {
  mockValidateUrlWithDNS.mockReset()
  mockSecureFetch.mockReset()
  mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: RESOLVED_IP })
})

function call(index: number) {
  const [url, ip, options] = mockSecureFetch.mock.calls[index]
  return { url: String(url), ip, options }
}

describe('requestOracleP6', () => {
  it('signs in to the bound database, sends only the session cookie with the request, then signs out', async () => {
    mockSecureFetch
      .mockResolvedValueOnce(SESSION)
      .mockResolvedValueOnce(response({ text: '[{"ObjectId":42,"Name":"Tower"}]' }))
      .mockResolvedValueOnce(response({}))

    const result = await requestOracleP6(connection, {
      method: 'GET',
      path: 'project',
      query: { Fields: 'ObjectId,Name', Filter: "Id :eq: 'T-1'" },
    })

    expect(result).toEqual([{ ObjectId: 42, Name: 'Tower' }])
    expect(mockSecureFetch).toHaveBeenCalledTimes(3)

    const login = call(0)
    expect(login.url).toBe('https://p6.example.com/p6ws/restapi/login?DatabaseName=PMDB')
    expect(login.ip).toBe(RESOLVED_IP)
    expect(login.options).toMatchObject({ method: 'POST', maxRedirects: 0 })
    expect(login.options.headers).toMatchObject({
      authToken: connection.accessToken,
      username: 'planner',
      password: PLACEHOLDER_PASSWORD,
    })

    const data = call(1)
    expect(new URL(data.url).pathname).toBe('/p6ws/restapi/project')
    expect(new URL(data.url).searchParams.get('Filter')).toBe("Id :eq: 'T-1'")
    expect(data.ip).toBe(RESOLVED_IP)
    expect(data.options).toMatchObject({ method: 'GET', maxRedirects: 0 })
    expect(data.options.headers).toMatchObject({ Cookie: 'JSESSIONID=abc123' })
    expect(JSON.stringify(data.options.headers)).not.toContain(PLACEHOLDER_PASSWORD)
    expect(data.options.headers).not.toHaveProperty('authToken')

    const logout = call(2)
    expect(logout.url).toBe('https://p6.example.com/p6ws/restapi/logout')
    expect(logout.options.headers).toMatchObject({ Cookie: 'JSESSIONID=abc123' })
  })

  it('refuses a host that does not resolve to a public address before sending credentials', async () => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: false, error: 'private address' })

    await expect(
      requestOracleP6(connection, { method: 'GET', path: 'project', query: { Fields: 'Id' } })
    ).rejects.toBeInstanceOf(OracleP6Error)
    expect(mockSecureFetch).not.toHaveBeenCalled()
  })

  it('reports a rejected sign-in as a credential problem without sending the request', async () => {
    mockSecureFetch.mockResolvedValueOnce(response({ status: 401, text: 'denied' }))

    const error = await requestOracleP6(connection, {
      method: 'GET',
      path: 'project',
      query: { Fields: 'Id' },
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OracleP6Error)
    expect((error as OracleP6Error).status).toBe(401)
    expect((error as OracleP6Error).message).toMatch(/database name/i)
    expect(mockSecureFetch).toHaveBeenCalledTimes(1)
  })

  it('reports a missing REST API as a wrong path, not a wrong password', async () => {
    mockSecureFetch.mockResolvedValueOnce(response({ status: 404 }))

    const error = await requestOracleP6(connection, {
      method: 'GET',
      path: 'project',
      query: { Fields: 'Id' },
    }).catch((caught: unknown) => caught)

    expect((error as OracleP6Error).status).toBe(404)
    expect((error as OracleP6Error).message).toMatch(/path/)
  })

  it('refuses to follow a redirect and says to use the final URL', async () => {
    mockSecureFetch.mockRejectedValueOnce(new Error('Too many redirects (max: 0)'))

    const error = await requestOracleP6(connection, {
      method: 'GET',
      path: 'project',
      query: { Fields: 'Id' },
    }).catch((caught: unknown) => caught)

    expect((error as OracleP6Error).status).toBe(400)
    expect((error as OracleP6Error).message).toMatch(/redirect/)
  })

  it('fails closed when sign-in returns no session cookie', async () => {
    mockSecureFetch.mockResolvedValueOnce(response({}))

    await expect(
      requestOracleP6(connection, { method: 'GET', path: 'project', query: { Fields: 'Id' } })
    ).rejects.toThrow(/session/i)
    expect(mockSecureFetch).toHaveBeenCalledTimes(1)
  })

  it('surfaces the P6 refusal text and still signs out', async () => {
    mockSecureFetch
      .mockResolvedValueOnce(SESSION)
      .mockResolvedValueOnce(response({ status: 400, text: 'Field PercentComplete is read-only' }))
      .mockResolvedValueOnce(response({}))

    const error = await requestOracleP6(connection, {
      method: 'PUT',
      path: 'activity',
      body: [{ ObjectId: 1, PercentComplete: 50 }],
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OracleP6Error)
    expect((error as OracleP6Error).status).toBe(400)
    expect((error as OracleP6Error).message).toContain('Field PercentComplete is read-only')
    expect(call(2).url).toBe('https://p6.example.com/p6ws/restapi/logout')
  })

  it('reports an oversized response with a hint to narrow it, and still signs out', async () => {
    mockSecureFetch
      .mockResolvedValueOnce(SESSION)
      .mockRejectedValueOnce(new PayloadSizeLimitError({ label: 'response', maxBytes: 10 }))
      .mockResolvedValueOnce(response({}))

    await expect(
      requestOracleP6(connection, { method: 'GET', path: 'activity', query: { Fields: 'Id' } })
    ).rejects.toThrow(/Filter/)
    expect(mockSecureFetch).toHaveBeenCalledTimes(3)
  })

  it('returns the result when signing out fails', async () => {
    mockSecureFetch
      .mockResolvedValueOnce(SESSION)
      .mockResolvedValueOnce(response({ text: 'true' }))
      .mockRejectedValueOnce(new Error('socket hang up'))

    await expect(
      requestOracleP6(connection, { method: 'DELETE', path: 'activity', query: { ObjectId: '7' } })
    ).resolves.toBe(true)
  })
})
