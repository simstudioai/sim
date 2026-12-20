/**
 * HTTP Request Tool Unit Tests
 *
 * This file contains unit tests for the HTTP Request tool, which is used
 * to make HTTP requests to external APIs and services.
 */

import { ToolTester } from '@sim/testing/builders'
import { mockHttpResponses } from '@sim/testing/factories'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestTool } from '@/tools/http/request'
import type { RequestParams } from '@/tools/http/types'
import { processUrl } from '@/tools/http/utils'
import { prepareToolRequest } from '@/tools/request-transport'

process.env.VITEST = 'true'

describe('HTTP Request Tool', () => {
  let tester: ToolTester<any, any>

  beforeEach(() => {
    tester = new ToolTester(requestTool as any)
    process.env.NEXT_PUBLIC_APP_URL = 'https://sim.ai'
  })

  afterEach(() => {
    tester.cleanup()
    vi.resetAllMocks()
    process.env.NEXT_PUBLIC_APP_URL = undefined
  })

  describe('URL Construction', () => {
    it.concurrent('should construct URLs correctly', () => {
      expect(tester.getRequestUrl({ url: 'https://api.example.com/data' })).toBe(
        'https://api.example.com/data'
      )

      expect(
        tester.getRequestUrl({
          url: 'https://api.example.com/users/:userId/posts/:postId',
          pathParams: { userId: '123', postId: '456' },
        })
      ).toBe('https://api.example.com/users/123/posts/456')

      expect(
        tester.getRequestUrl({
          url: 'https://api.example.com/search',
          params: [
            { Key: 'q', Value: 'test query' },
            { Key: 'limit', Value: '10' },
          ],
        })
      ).toBe('https://api.example.com/search?q=test+query&limit=10')

      expect(
        tester.getRequestUrl({
          url: 'https://api.example.com/search?sort=desc',
          params: [{ Key: 'q', Value: 'test' }],
        })
      ).toBe('https://api.example.com/search?sort=desc&q=test')

      const url = tester.getRequestUrl({
        url: 'https://api.example.com/users/:userId',
        pathParams: { userId: 'user name+special&chars' },
      })
      expect(url.startsWith('https://api.example.com/users/user')).toBe(true)
      expect(url.includes('name')).toBe(true)
      expect(url.includes('special')).toBe(true)
      expect(url.includes('chars')).toBe(true)
    })

    it.concurrent('substitutes path parameters only by their whole name', () => {
      expect(processUrl('https://www.google.com', { '': '' })).toBe('https://www.google.com')
      expect(processUrl('https://api.example.com:8443/users/:id', { '8443': 'x', id: '42' })).toBe(
        'https://api.example.com:8443/users/42'
      )
      expect(processUrl('https://api.example.com/users/:idx/:id', { id: '1', idx: '2' })).toBe(
        'https://api.example.com/users/2/1'
      )
      expect(processUrl('https://api.example.com/users/:id-profile', { id: '7' })).toBe(
        'https://api.example.com/users/7-profile'
      )
      expect(processUrl('https://api.example.com/users/:user-id', { 'user-id': '9' })).toBe(
        'https://api.example.com/users/9'
      )
      expect(processUrl('https://api.example.com/users/:id', { id: '$&' })).toBe(
        'https://api.example.com/users/%24%26'
      )
      expect(processUrl('https://api.example.com/users/:user.name', { 'user.name': 'ada' })).toBe(
        'https://api.example.com/users/ada'
      )
      expect(processUrl('https://api.example.com/v1/:$ref', { $ref: 'x' })).toBe(
        'https://api.example.com/v1/x'
      )
      expect(processUrl('https://api.example.com/users/:id', { '/': 'x', '1': 'y' })).toBe(
        'https://api.example.com/users/:id'
      )
      expect(
        processUrl('https://api.example.com/:user-id/:user', { user: 'alice', 'user-id': '42' })
      ).toBe('https://api.example.com/42/alice')
      expect(
        processUrl('https://api.example.com/:user.name', { user: 'alice', 'user.name': 'ada' })
      ).toBe('https://api.example.com/ada')
      expect(processUrl('https://api.example.com/:é/:éa', { é: '42', éa: '7' })).toBe(
        'https://api.example.com/42/7'
      )
    })

    it.concurrent('canonicalizes first-party API calls before the apex redirect', () => {
      expect(
        processUrl('https://sim.ai/api/v2/workflows', undefined, [
          { cells: { Key: 'limit', Value: '10' } },
        ])
      ).toBe('https://www.sim.ai/api/v2/workflows?limit=10')
      expect(processUrl('https://sim.ai/pricing')).toBe('https://sim.ai/pricing')
      expect(processUrl('https://www.sim.ai/api/v2/workflows')).toBe(
        'https://www.sim.ai/api/v2/workflows'
      )
      expect(processUrl('https://sim.ai:8443/api/v2/workflows')).toBe(
        'https://sim.ai:8443/api/v2/workflows'
      )
      expect(processUrl('https://staging.sim.ai/api/v2/workflows')).toBe(
        'https://www.staging.sim.ai/api/v2/workflows'
      )
      expect(processUrl('https://dev.sim.ai/api/v2/workflows')).toBe(
        'https://www.dev.sim.ai/api/v2/workflows'
      )
      expect(processUrl('https://preview.dev.sim.ai/api/v2/workflows')).toBe(
        'https://preview.dev.sim.ai/api/v2/workflows'
      )
    })
  })

  describe('Redirect Policy', () => {
    it.concurrent('keeps missing policy fields on legacy behavior', () => {
      expect(requestTool.request.redirectPolicy?.({ url: 'https://api.example.com' })).toEqual({
        mode: 'legacy',
        sendCredentialsOnCrossOriginRedirect: true,
        sensitiveHeaders: [],
      })
    })

    it.concurrent('uses the standard safe policy for newly versioned blocks', () => {
      expect(
        requestTool.request.redirectPolicy?.({
          url: 'https://api.example.com',
          redirectPolicyVersion: 'standard-v1',
          sendCredentialsOnCrossOriginRedirect: false,
          headers: {
            Authorization: 'Bearer token',
            'X-Api-Key': 'key',
            'X-Trace': 'trace',
          },
        })
      ).toEqual({
        mode: 'standard',
        sendCredentialsOnCrossOriginRedirect: false,
        sensitiveHeaders: ['Authorization', 'X-Api-Key'],
      })
    })

    it.concurrent('keeps an existing block legacy when credential forwarding is enabled', () => {
      expect(
        requestTool.request.redirectPolicy?.({
          url: 'https://api.example.com',
          sendCredentialsOnCrossOriginRedirect: true,
        })
      ).toMatchObject({
        mode: 'legacy',
        sendCredentialsOnCrossOriginRedirect: true,
      })
    })

    it.concurrent('uses the standard policy with credential forwarding on by default', () => {
      expect(
        requestTool.request.redirectPolicy?.({
          url: 'https://api.example.com',
          redirectPolicyVersion: 'standard-v1',
          sendCredentialsOnCrossOriginRedirect: true,
        })
      ).toMatchObject({
        mode: 'standard',
        sendCredentialsOnCrossOriginRedirect: true,
      })
    })
  })

  describe('Headers Construction', () => {
    it.concurrent('should set headers correctly', () => {
      expect(tester.getRequestHeaders({ url: 'https://api.example.com', method: 'GET' })).toEqual(
        {}
      )

      expect(
        tester.getRequestHeaders({
          url: 'https://api.example.com',
          method: 'GET',
          headers: [
            { Key: 'Authorization', Value: 'Bearer token123' },
            { Key: 'Accept', Value: 'application/json' },
          ],
        })
      ).toEqual({
        Authorization: 'Bearer token123',
        Accept: 'application/json',
      })

      expect(
        tester.getRequestHeaders({
          url: 'https://api.example.com',
          method: 'POST',
          body: { key: 'value' },
        })
      ).toEqual({
        'Content-Type': 'application/json',
      })
    })

    it.concurrent('should respect custom Content-Type headers', () => {
      const headers = tester.getRequestHeaders({
        url: 'https://api.example.com',
        method: 'POST',
        body: { key: 'value' },
        headers: [{ Key: 'Content-Type', Value: 'application/x-www-form-urlencoded' }],
      })
      expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')

      const headers2 = tester.getRequestHeaders({
        url: 'https://api.example.com',
        method: 'POST',
        body: { key: 'value' },
        headers: [{ Key: 'content-type', Value: 'text/plain' }],
      })
      expect(headers2['content-type']).toBe('text/plain')
    })

    it('should not set a default Referer header', async () => {
      tester.setup(mockHttpResponses.simple)

      await tester.execute({
        url: 'https://api.example.com',
        method: 'GET',
      })

      const fetchCall = (global.fetch as any).mock.calls[0]
      expect(fetchCall[1].headers.Referer).toBeUndefined()
    })

    it('should set dynamic Host header correctly', async () => {
      tester.setup(mockHttpResponses.simple)

      await tester.execute({
        url: 'https://api.example.com/endpoint',
        method: 'GET',
      })

      const fetchCall = (global.fetch as any).mock.calls[0]
      expect(fetchCall[1].headers.Host).toBe('api.example.com')

      await tester.execute({
        url: 'https://api.example.com/endpoint',
        method: 'GET',
        headers: [{ cells: { Key: 'Host', Value: 'custom-host.com' } }],
      })

      const userHeaderCall = (global.fetch as any).mock.calls[1]
      expect(userHeaderCall[1].headers.Host).toBe('custom-host.com')
    })
  })

  describe('Request Execution', () => {
    it('should reject responses that exceed the workflow data cap', async () => {
      const response = new Response('too large', {
        status: 200,
        headers: {
          'content-type': 'text/plain',
          'content-length': '10485761',
        },
      })

      await expect(requestTool.transformResponse?.(response, {} as any)).rejects.toMatchObject({
        name: 'PayloadSizeLimitError',
      })
    })

    it('should handle POST requests with URL-encoded form data', async () => {
      tester.setup({ result: 'success' })

      const body = { username: 'testuser123', password: 'testpass456', email: 'test@example.com' }

      await tester.execute({
        url: 'https://api.example.com/oauth/token',
        method: 'POST',
        body,
        headers: [{ cells: { Key: 'Content-Type', Value: 'application/x-www-form-urlencoded' } }],
      })

      const fetchCall = (global.fetch as any).mock.calls[0]
      expect(fetchCall[0]).toBe('https://api.example.com/oauth/token')
      expect(fetchCall[1].method).toBe('POST')
      expect(fetchCall[1].headers['Content-Type']).toBe('application/x-www-form-urlencoded')

      expect(fetchCall[1].body).toBe(
        'username=testuser123&password=testpass456&email=test%40example.com'
      )
    })

    it('should handle nested objects and arrays in URL-encoded form data', async () => {
      tester.setup({ result: 'success' })

      const body = {
        name: 'test',
        data: { nested: 'value' },
        items: [1, 2, 3],
      }

      await tester.execute({
        url: 'https://api.example.com/submit',
        method: 'POST',
        body,
        headers: [{ cells: { Key: 'Content-Type', Value: 'application/x-www-form-urlencoded' } }],
      })

      const fetchCall = (global.fetch as any).mock.calls[0]
      const bodyStr = fetchCall[1].body

      expect(bodyStr).toContain('name=test')
      expect(bodyStr).toContain('data=%7B%22nested%22%3A%22value%22%7D')
      expect(bodyStr).toContain('items=%5B1%2C2%2C3%5D')
    })
  })

  describe('Default Headers', () => {
    it('should allow overriding default headers', async () => {
      tester.setup(mockHttpResponses.simple)

      await tester.execute({
        url: 'https://api.example.com/data',
        method: 'GET',
        headers: [
          { cells: { Key: 'User-Agent', Value: 'Custom Agent' } },
          { cells: { Key: 'Accept', Value: 'application/json' } },
        ],
      })

      const fetchCall = (global.fetch as any).mock.calls[0]
      const headers = fetchCall[1].headers

      expect(headers['User-Agent']).toBe('Custom Agent')
      expect(headers.Accept).toBe('application/json')

      expect(headers['Accept-Encoding']).toBe('gzip, deflate, br')
      expect(headers['Cache-Control']).toBe('no-cache')
    })
  })
})

describe('HTTP Request Tool - Stringified Params Fix', () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
  })

  it('should handle stringified params from UI storage', () => {
    const stringifiedParams = JSON.stringify([
      { id: 'test-1', cells: { Key: 'id', Value: '311861947611' } },
      { id: 'test-2', cells: { Key: 'language', Value: 'tr' } },
    ])

    const stringifiedHeaders = JSON.stringify([
      { id: 'test-3', cells: { Key: 'Authorization', Value: 'Bearer token' } },
    ])

    const params = {
      url: 'https://api.example.com/tracking',
      method: 'GET' as const,
      params: stringifiedParams,
      headers: stringifiedHeaders,
    }

    const url = (requestTool.request.url as (params: RequestParams) => string)(params)
    expect(url).toBe('https://api.example.com/tracking?id=311861947611&language=tr')

    const headers = (
      requestTool.request.headers as (params: RequestParams) => Record<string, string>
    )(params)
    expect(headers.Authorization).toBe('Bearer token')
  })

  it('should handle stringified object params and headers', () => {
    const params = {
      url: 'https://api.example.com/oauth/token',
      method: 'POST' as const,
      body: { grant_type: 'client_credentials' },
      params: JSON.stringify({ q: 'test' }),
      headers: JSON.stringify({ 'Content-Type': 'application/x-www-form-urlencoded' }),
    }

    const url = (requestTool.request.url as (input: RequestParams) => string)(params)
    expect(url).toBe('https://api.example.com/oauth/token?q=test')

    const headers = (
      requestTool.request.headers as (input: RequestParams) => Record<string, string>
    )(params)
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')

    const body = (
      requestTool.request.body as (input: RequestParams) => Record<string, any> | string | FormData
    )(params)
    expect(body).toBe('grant_type=client_credentials')
  })

  it('should handle invalid JSON strings gracefully', () => {
    const params = {
      url: 'https://api.example.com/test',
      method: 'GET' as const,
      params: 'not-valid-json',
      headers: '{broken',
    }

    const url = (requestTool.request.url as (input: RequestParams) => string)(params)
    expect(url).toBe('https://api.example.com/test')

    const headers = (
      requestTool.request.headers as (input: RequestParams) => Record<string, string>
    )(params)
    expect(headers).toBeDefined()
  })
})

describe('HTTP Request Tool - form data', () => {
  function send(params: Partial<RequestParams>) {
    const { body, headers } = prepareToolRequest(requestTool, {
      url: 'https://api.example.com/form',
      method: 'POST',
      ...params,
    })
    return { contentType: headers.get('content-type'), body }
  }

  const fields = {
    grant_type: 'client_credentials',
    scope: 'read & write = 日本語 🎉',
    count: 3,
    active: false,
    meta: { region: 'eu' },
    skipped: null,
  }

  it.each([
    ['an object', fields],
    ['a JSON string', JSON.stringify(fields)],
  ])('sends formData given as %s as URL-encoded fields a form parser reads back', (_, formData) => {
    const { contentType, body } = send({ formData })
    expect(contentType).toBe('application/x-www-form-urlencoded')
    expect([...new URLSearchParams(body)]).toEqual([
      ['grant_type', 'client_credentials'],
      ['scope', 'read & write = 日本語 🎉'],
      ['count', '3'],
      ['active', 'false'],
      ['meta', '{"region":"eu"}'],
    ])
  })

  it('replaces a Content-Type the caller set in any letter case with the form type', () => {
    const { contentType } = send({
      headers: { 'CONTENT-TYPE': 'multipart/form-data' },
      formData: { a: 'b' },
    })
    expect(contentType).toBe('application/x-www-form-urlencoded')
  })

  it.each([
    ['encoded text', 'grant_type=client_credentials'],
    ['JSON text of a string', '"grant_type"'],
    ['a list that is not table rows', [{ grant_type: 'client_credentials' }]],
    ['a list holding null', [null]],
  ])('refuses formData given as %s, pointing to body instead', (_label, formData) => {
    expect(() => send({ formData: formData as RequestParams['formData'] })).toThrow(
      /formData must be an object.*put it in body/
    )
  })

  it.each(['', ' {} ', '{ }', '[\n]', '[]'])('treats formData %j as no form data', (formData) => {
    const { contentType, body } = send({ body: { a: 'b' }, formData })
    expect(contentType).toBe('application/json')
    expect(body).toBe('{"a":"b"}')
  })

  it.each([
    ['with a charset', { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }],
    ['in capitals', { 'CONTENT-TYPE': 'application/x-www-form-urlencoded' }],
  ])('URL-encodes body when the form Content-Type is set %s', (_label, headers) => {
    const { contentType, body } = send({ headers, body: { a: 'b c', n: 1 } })
    expect(contentType).toBe(Object.values(headers)[0])
    expect(body).toBe('a=b+c&n=1')
  })

  it.each([
    ['JSON text', '{"a":"b c","n":1}'],
    ['table rows', [{ cells: { Key: 'a', Value: 'b c' } }, { cells: { Key: 'n', Value: 1 } }]],
  ])('URL-encodes a form body given as %s', (_label, body) => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    expect(send({ headers, body }).body).toBe('a=b+c&n=1')
  })

  it('still encodes a form body array that is not table rows by its indexes', () => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    expect(send({ headers, body: ['a', null, 'b'] }).body).toBe('0=a&2=b')
  })

  it('sends a form body that is already encoded unchanged', () => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    expect(send({ headers, body: 'a=b%20c&n=1' }).body).toBe('a=b%20c&n=1')
  })

  it('still sends the JSON body when formData is empty', () => {
    const { contentType, body } = send({ body: { a: 'b' }, formData: {} })
    expect(contentType).toBe('application/json')
    expect(body).toBe('{"a":"b"}')
  })
})
