import crypto from 'crypto'
import { describe, expect, it } from 'vitest'
import { duoRequest, signDuoRequest } from '@/tools/duo/request'
import type { DuoAuthParams } from '@/tools/duo/types'
import { prepareToolRequest } from '@/tools/request-transport'
import type { ToolConfig } from '@/tools/types'

const AUTH: DuoAuthParams = {
  accessToken: 'testtesttesttesttesttesttesttesttesttest',
  domain: 'api-xxxxxxxx.duosecurity.com',
  providerWorkspaceId: 'DIABCDEFGHIJKLMNOPQR',
}

function prepared(request: ToolConfig<DuoAuthParams>['request'], params: DuoAuthParams = AUTH) {
  return prepareToolRequest(
    {
      id: 'duo_test',
      name: 'Duo test',
      description: 'Duo test',
      version: '1.0.0',
      effect: 'read',
      params: {},
      request,
    },
    params
  )
}

/** Checks a prepared request the way Duo does: from the bytes that go on the wire. */
function expectValidSignature(request: ReturnType<typeof prepared>) {
  const url = new URL(request.url)
  const sha = (value: string) => crypto.createHash('sha512').update(value).digest('hex')
  const date = request.headers.get('x-duo-date') ?? ''
  const canonical = [
    date,
    request.method,
    url.host,
    url.pathname,
    url.search.slice(1),
    sha(request.body ?? ''),
    sha(`x-duo-date\0${date}`),
  ].join('\n')
  const hmac = crypto.createHmac('sha512', AUTH.accessToken).update(canonical).digest('hex')
  expect(atob((request.headers.get('authorization') ?? '').slice('Basic '.length))).toBe(
    `${AUTH.providerWorkspaceId}:${hmac}`
  )
}

describe('signDuoRequest', () => {
  /** Published in https://github.com/duosecurity/duo_hmac_python/blob/main/test/test_hmac.py */
  it.each([
    {
      name: 'a GET without parameters',
      method: 'GET' as const,
      queryString: '',
      body: '',
      expected:
        'Basic RElBQkNERUZHSElKS0xNTk9QUVI6YzQ1NDYzOWQ3NWI0ZTNkOTliOGIxZDVlNDFjZDdiYjJkMmQ4YmE1NWY2ODExZjc4NmRmYjBlZGQ0ZmFjZDJmM2E1ZTZkNmM4MzdmMzFmNjgyNjcwNjMyNWI0ZWQ3ZGNkYzVmMTExNjQ5NDhlNTdhNzAzMmE1MjQ5OTBlMDE1ODM=',
    },
    {
      name: 'a POST without parameters',
      method: 'POST' as const,
      queryString: '',
      body: '{}',
      expected:
        'Basic RElBQkNERUZHSElKS0xNTk9QUVI6MTJhMDVkNzgzYjJlNThlMzZmMzdkZjhhNjkwNzgzNTQ5NmZiZTIwZmIzZDA0YjE1MDM2YzgyYjE2OTRmYzU4ZDFjMDQ1MWI5MzdmYjliYTZlN2MyYjQ0ZDg5YjQ3M2FmNzA4MTY2MTgzZDIxNmFlYTEzZTUyNzQyYTU3ZjIzOWY=',
    },
    {
      name: 'a GET with a parameter',
      method: 'GET' as const,
      queryString: 'foo=bar',
      body: '',
      expected:
        'Basic RElBQkNERUZHSElKS0xNTk9QUVI6ODhmZTgwZjNiMjQyYjk5MmY0YjMwMTQwOGQ1MjRhODg2Mjc0ZDNlZDBjNGM3YmQxODRlMWI0ZmYzNzhlNjhlYTA1ZDk0MzNjMDk5MzgwNzhjNDk1MTdhNmM0MjY0Yzk1MGJlOWZmNWNjMjhhZDJkNDQ4Y2VhMjRiYzkzODg3Y2E=',
    },
    {
      name: 'a POST with a parameter',
      method: 'POST' as const,
      queryString: '',
      body: '{"foo":"bar"}',
      expected:
        'Basic RElBQkNERUZHSElKS0xNTk9QUVI6NjQzNzcwYWYzMTAwNmM1ODRhNzU4ZDkyNjI1MGU0NmE5MGQ3OTEwMGQyMWY3YTAzMTNjM2U3N2Q2NGZhM2M1ZDJjOTRlMmM5MDgxYTJiNjUzNDNjYzNkNWYyZWQyMWY3MzAwZWE1MGIwMDY0MGNiMTc2MGYzMjMxOTIzMDdkMzc=',
    },
  ])("matches Duo's published signature for $name", ({ method, queryString, body, expected }) => {
    expect(
      signDuoRequest({
        method,
        host: 'api-xxxxxxxx.duosecurity.com',
        path: '/api/path',
        queryString,
        body,
        integrationKey: AUTH.providerWorkspaceId,
        secretKey: AUTH.accessToken,
        date: 'Fri, 24 May 2024 12:00:00 -0000',
      }).Authorization
    ).toBe(expected)
  })
})

describe('duoRequest', () => {
  it('signs the exact query string and path the transport sends', () => {
    const request = prepared(
      duoRequest('GET', () => ({
        path: `/admin/v1/users/${encodeURIComponent("a!'()*b é")}`,
        query: { username: "o'brien+(x)*! é", email: 'a@b.co', limit: 5, skipped: '' },
      }))
    )
    expect(new URL(request.url).search).toBe(
      '?email=a%40b.co&limit=5&username=o%27brien%2B%28x%29%2A%21%20%C3%A9'
    )
    expectValidSignature(request)
  })

  it.each([undefined, { name: 'Zoë "Z"', alias1: 'z' }])(
    'signs the exact body the transport sends',
    (body) => {
      const request = prepared(duoRequest('POST', () => ({ path: '/admin/v1/users', body })))
      expect(request.body).toBe(body ? '{"name":"Zoë \\"Z\\"","alias1":"z"}' : '{}')
      expectValidSignature(request)
    }
  )

  it.each([
    'api-x.duosecurity.com.evil.example',
    'evil.example/api-x.duosecurity.com',
    'api-x.duosecurity.com@evil.example',
    'api-x.duosecurity.com:8443',
    'http://api-x.duosecurity.com',
    'api-x.evil.example',
    'duosecurity.com',
    '127.0.0.1',
    '',
  ])('never builds a request for the host %j', (domain) => {
    expect(() =>
      prepared(
        duoRequest('GET', () => ({ path: '/auth/v2/check' })),
        { ...AUTH, domain }
      )
    ).toThrow(/Duo API hostname/)
  })
})
