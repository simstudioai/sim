import { describe, expect, it } from 'vitest'
import { batchTool } from '@/tools/servicenow/batch'
import { restRequestTool } from '@/tools/servicenow/rest_request'
import { readListPaging } from '@/tools/servicenow/utils'

const auth = {
  instanceUrl: 'https://acme.service-now.com',
  username: 'svc.user',
  password: 'not-a-real-password',
}

const buildUrl = restRequestTool.request.url as (params: unknown) => string

const urlFor = (path: string, query?: unknown) => buildUrl({ ...auth, path, query })

describe('a REST request can only reach the connected instance under /api/', () => {
  it.each([
    'https://evil.example/api/now/table/incident',
    '//evil.example/api/now',
    '/api/../login.do',
    '/api/now/./table',
    '/api//now',
    '/api/now/%2e%2e/x',
    '/api/now%2Ftable',
    '/api\\now',
    '/api/now#frag',
    '/api/..;/login.do',
    '/api/now/..;/..;/sys.scripts.do',
    '/api/..%3b/x',
    '/api/x;jsessionid=1',
    '/oauth_token.do',
    '/api',
    '@evil.example/api/now',
  ])('refuses %s', (path) => {
    expect(() => urlFor(path)).toThrow(/must be a ServiceNow REST path/)
  })

  it.each(['/api/now/batch', '/api/now/v1/batch'])('refuses the unchecked %s', (path) => {
    expect(() => urlFor(path)).toThrow(/Use the Batch Request operation/)
  })

  it('keeps the instance origin and merges query parameters', () => {
    const url = new URL(urlFor('/api/now/table/incident?sysparm_limit=1', { active: true }))
    expect(url.origin).toBe('https://acme.service-now.com')
    expect(url.pathname).toBe('/api/now/table/incident')
    expect(url.searchParams.get('sysparm_limit')).toBe('1')
    expect(url.searchParams.get('active')).toBe('true')
  })

  it.each(['Authorization', 'cookie', 'X-SN-APIKEY', 'Host'])(
    'refuses to send a %s header of its own',
    (name) => {
      expect(() =>
        restRequestTool.request.headers({ ...auth, path: '/api/now', headers: { [name]: 'x' } })
      ).toThrow(/set by the ServiceNow connection/)
    }
  )

  it('lets a header replace the default whatever its case', () => {
    const headers = restRequestTool.request.headers({
      ...auth,
      path: '/api/now',
      headers: { accept: 'text/csv' },
    } as never)
    expect(headers).not.toHaveProperty('Accept')
    expect(headers).toHaveProperty('accept', 'text/csv')
  })

  it('counts only a plain GET as a read', () => {
    const readsWhen = restRequestTool.readsWhen as (params: unknown) => boolean
    expect(readsWhen({ ...auth, path: '/api/now' })).toBe(true)
    expect(readsWhen({ ...auth, path: '/api/now', method: 'delete' })).toBe(false)
    expect(
      readsWhen({ ...auth, path: '/api/now', headers: { 'X-HTTP-Method-Override': 'DELETE' } })
    ).toBe(false)
  })
})

describe('a batch holds the same limits for every request', () => {
  it('refuses a request outside /api/ and counts a batch with any write as a write', () => {
    expect(() =>
      batchTool.request.body?.({ ...auth, requests: [{ method: 'GET', url: '/login.do' }] })
    ).toThrow(/must be a ServiceNow REST path/)
    const readsWhen = batchTool.readsWhen as (params: unknown) => boolean
    expect(readsWhen({ ...auth, requests: [{ url: '/api/now/table/incident' }] })).toBe(true)
    expect(
      readsWhen({
        ...auth,
        requests: [
          { url: '/api/now/table/incident' },
          { method: 'POST', url: '/api/now/table/incident' },
        ],
      })
    ).toBe(false)
  })
})

describe('a REST response labelled JSON that is not', () => {
  it('returns the body text instead of failing', async () => {
    const response = new Response('<html>Maintenance</html>', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const result = await restRequestTool.transformResponse?.(response, undefined as never)
    expect(result?.output.data).toBe('<html>Maintenance</html>')
  })
})

describe('paging read from list response headers', () => {
  it('reads the total and the next offset, and none on the last page', () => {
    const page = (link: string) =>
      readListPaging(new Response(null, { headers: { 'X-Total-Count': '250', Link: link } }))
    expect(
      page(
        '<https://acme.service-now.com/api/now/table/incident?sysparm_offset=0&sysparm_limit=100>;rel="first",<https://acme.service-now.com/api/now/table/incident?sysparm_offset=100&sysparm_limit=100>;rel="next"'
      )
    ).toEqual({ totalCount: 250, nextOffset: 100 })
    expect(
      page(
        '<https://acme.service-now.com/api/now/table/incident?sysparm_offset=200&sysparm_limit=100>;rel="last"'
      )
    ).toEqual({ totalCount: 250, nextOffset: null })
  })

  it('ignores a Link header it cannot parse', () => {
    expect(
      readListPaging(new Response(null, { headers: { Link: '<http://[bad>;rel="next"' } }))
    ).toEqual({ totalCount: null, nextOffset: null })
  })
})
