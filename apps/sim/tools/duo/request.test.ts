import crypto from 'crypto'
import { describe, expect, it } from 'vitest'
import { duoFindUserTool } from '@/tools/duo/find_user'
import { duoRequest, signDuoRequest } from '@/tools/duo/request'
import { duoSendPushTool } from '@/tools/duo/send_push'
import type { DuoAuthParams } from '@/tools/duo/types'
import { duoUpdateUserTool } from '@/tools/duo/update_user'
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
        'c454639d75b4e3d99b8b1d5e41cd7bb2d2d8ba55f6811f786dfb0edd4facd2f3a5e6d6c837f31f6826706325b4ed7dcdc5f11164948e57a7032a524990e01583',
    },
    {
      name: 'a POST without parameters',
      method: 'POST' as const,
      queryString: '',
      body: '{}',
      expected:
        '12a05d783b2e58e36f37df8a6907835496fbe20fb3d04b15036c82b1694fc58d1c0451b937fb9ba6e7c2b44d89b473af708166183d216aea13e52742a57f239f',
    },
    {
      name: 'a GET with a parameter',
      method: 'GET' as const,
      queryString: 'foo=bar',
      body: '',
      expected:
        '88fe80f3b242b992f4b301408d524a886274d3ed0c4c7bd184e1b4ff378e68ea05d9433c09938078c49517a6c4264c950be9ff5cc28ad2d448cea24bc93887ca',
    },
    {
      name: 'a POST with a parameter',
      method: 'POST' as const,
      queryString: '',
      body: '{"foo":"bar"}',
      expected:
        '643770af31006c584a758d926250e46a90d79100d21f7a0313c3e77d64fa3c5d2c94e2c9081a2b65343cc3d5f2ed21f7300ea50b00640cb1760f323192307d37',
    },
  ])("matches Duo's published signature for $name", ({ method, queryString, body, expected }) => {
    const { Authorization } = signDuoRequest({
      method,
      host: 'api-xxxxxxxx.duosecurity.com',
      path: '/api/path',
      queryString,
      body,
      integrationKey: AUTH.providerWorkspaceId,
      secretKey: AUTH.accessToken,
      date: 'Fri, 24 May 2024 12:00:00 -0000',
    })
    expect(atob(Authorization.slice('Basic '.length))).toBe(
      `${AUTH.providerWorkspaceId}:${expected}`
    )
  })
})

describe('duoRequest', () => {
  it('signs the exact query string and path the transport sends', () => {
    const request = prepared(
      duoRequest('GET', () => ({
        path: `/admin/v1/users/${encodeURIComponent("a!'()*b é")}`,
        query: { username: "o'brien+(x)*! é", email: 'a@b.co', limit: 5, blank: '', absent: null },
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

describe('duo_send_push', () => {
  it.each([{}, { username: ' ' }, { username: 'ana', userId: 'DU1' }])(
    'refuses a call that does not name exactly one person: %j',
    (who) => {
      expect(() => duoSendPushTool.operation.input({ ...AUTH, ...who })).toThrow(
        /username or a user ID/
      )
    }
  )
})

describe('duo_update_user', () => {
  it('refuses an update whose only value is blank instead of writing the blank', () => {
    expect(() =>
      prepareToolRequest(duoUpdateUserTool, { ...AUTH, userId: 'DU1', newUsername: '  ' })
    ).toThrow(/at least one field/)
  })
})

describe('duo_find_user', () => {
  /** Duo answers a blank lookup with every user, and a later block would act on the first one. */
  it.each([{}, { username: '' }, { username: ' ', email: null }, { username: 'a', email: 'b' }])(
    'refuses to send a lookup that does not name one person: %j',
    (lookup) => {
      expect(() => prepareToolRequest(duoFindUserTool, { ...AUTH, ...lookup })).toThrow(
        /username or an email/
      )
    }
  )
})
