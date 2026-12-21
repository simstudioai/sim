import { describe, expect, it } from 'vitest'
import { getRouteFamily } from '@/lib/telemetry/route-family'

describe('getRouteFamily', () => {
  it('replaces ids and names in the path with the page pattern', () => {
    expect(getRouteFamily('/workspace/4f1c2b9e-77aa-4d1e/settings/general')).toBe(
      '/workspace/[workspaceId]/settings/[section]'
    )
    expect(getRouteFamily('/workspace/ws1/w/my-private-workflow')).toBe(
      '/workspace/[workspaceId]/w/[workflowId]'
    )
  })

  it('prefers a static segment over a dynamic one, as Next does', () => {
    expect(getRouteFamily('/workspace/ws1/skills/new')).toBe('/workspace/[workspaceId]/skills/new')
    expect(getRouteFamily('/workspace/ws1/settings/billing/credit-usage')).toBe(
      '/workspace/[workspaceId]/settings/billing/credit-usage'
    )
  })

  it('matches optional catch-all pages with and without trailing segments', () => {
    expect(getRouteFamily('/sim')).toBe('/sim/[[...path]]')
    expect(getRouteFamily('/sim/acme/secret-project')).toBe('/sim/[[...path]]')
  })

  it('reports a path no page serves as unmatched, without echoing it', () => {
    expect(getRouteFamily('/customer-acme/billing')).toBe('unmatched')
    expect(getRouteFamily('/workspace/ws1/settings/general/extra')).toBe('unmatched')
    expect(getRouteFamily('/')).toBe('unmatched')
  })

  it('ignores a trailing slash', () => {
    expect(getRouteFamily('/workspace/ws1/logs/')).toBe('/workspace/[workspaceId]/logs')
  })
})
