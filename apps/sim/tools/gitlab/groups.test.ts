import { describe, expect, it } from 'vitest'
import { gitlabListGroupsTool } from '@/tools/gitlab/list_groups'

interface MockResponseOptions {
  ok?: boolean
  status?: number
  json?: unknown
  text?: string
  headers?: Record<string, string>
}

function mockResponse({
  ok = true,
  status = 200,
  json,
  text = '',
  headers = {},
}: MockResponseOptions): Response {
  return {
    ok,
    status,
    json: async () => json,
    text: async () => text,
    headers: {
      get: (key: string) => headers[key.toLowerCase()] ?? null,
    },
  } as unknown as Response
}

describe('gitlab_list_groups', () => {
  it('rejects an out-of-enum minimum access level instead of sending it to GitLab', () => {
    expect(() =>
      gitlabListGroupsTool.request.url({ accessToken: 'pat', minAccessLevel: 31 })
    ).toThrow(/Invalid GitLab access level/)
    expect(() =>
      gitlabListGroupsTool.request.url({ accessToken: 'pat', minAccessLevel: 0 })
    ).toThrow(/Invalid GitLab access level/)
  })

  it('rejects similarity ordering without a search term, but allows it with one', () => {
    expect(() =>
      gitlabListGroupsTool.request.url({ accessToken: 'pat', orderBy: 'similarity' })
    ).toThrow(/similarity/)
    expect(
      gitlabListGroupsTool.request.url({
        accessToken: 'pat',
        orderBy: 'similarity',
        search: 'plat',
      })
    ).toBe('https://gitlab.com/api/v4/groups?search=plat&order_by=similarity')
  })

  it('reads the total from the x-total header, falling back to length', async () => {
    const withHeader = await gitlabListGroupsTool.transformResponse?.(
      mockResponse({ json: [{ id: 1 }, { id: 2 }], headers: { 'x-total': '17' } }),
      {} as never
    )
    expect(withHeader?.output.total).toBe(17)

    const withoutHeader = await gitlabListGroupsTool.transformResponse?.(
      mockResponse({ json: [{ id: 1 }, { id: 2 }] }),
      {} as never
    )
    expect(withoutHeader?.output.total).toBe(2)
  })
})
