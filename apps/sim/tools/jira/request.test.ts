import { beforeEach, describe, expect, it, vi } from 'vitest'
import { jiraListBoardsTool } from '@/tools/jira/list_boards'

const { mockOutboundFetch } = vi.hoisted(() => ({ mockOutboundFetch: vi.fn() }))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockOutboundFetch }))

const sites = [
  { id: 'cloud-1', url: 'https://acme.atlassian.net', name: 'acme', scopes: [], avatarUrl: '' },
]

describe('Jira calls made with an OAuth credential', () => {
  beforeEach(() => mockOutboundFetch.mockReset())

  it('asks for a reconnect when the account was connected without a scope the action needs', async () => {
    mockOutboundFetch.mockResolvedValue(
      new Response('{"code":401,"message":"Unauthorized; scope does not match"}', { status: 401 })
    )

    await expect(
      jiraListBoardsTool.transformResponse?.(new Response(JSON.stringify(sites)), {
        accessToken: 'token',
        domain: 'acme.atlassian.net',
      })
    ).rejects.toThrow(/Reconnect the Jira account/)
  })

  it('keeps Atlassian’s message for a 401 that is not about scopes', async () => {
    mockOutboundFetch.mockResolvedValue(
      new Response('{"code":401,"message":"Unauthorized"}', { status: 401 })
    )

    await expect(
      jiraListBoardsTool.transformResponse?.(new Response(JSON.stringify(sites)), {
        accessToken: 'token',
        domain: 'acme.atlassian.net',
      })
    ).rejects.not.toThrow(/Reconnect the Jira account/)
  })
})
