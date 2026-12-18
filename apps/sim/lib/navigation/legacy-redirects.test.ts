/**
 * @vitest-environment node
 *
 * Failure mode: a saved link, email, or stored chat reference to a moved workspace URL lands on a
 * 404, or on another organization, instead of the page that replaced it, or reaches a renamed
 * Settings section through a second redirect.
 */
import { describe, expect, it } from 'vitest'
import { mapLegacyWorkspaceUrl } from '@/lib/navigation/legacy-redirects'

function map(path: string, organizationId: string | null = 'org-1') {
  const [pathname, search = ''] = path.split('?')
  return mapLegacyWorkspaceUrl({
    workspaceId: 'ws-1',
    segments: pathname.split('/').filter(Boolean),
    query: new URLSearchParams(search),
    organizationId,
  })
}

describe('mapLegacyWorkspaceUrl', () => {
  it.each([
    ['home', '/o/org-1/home'],
    ['home?resource=file-1', '/o/org-1/home?resource=file-1'],
    ['chat/chat-1', '/o/org-1/chat/chat-1'],
    ['skills', '/o/org-1/connect?tab=skills&workspace=ws-1'],
    ['skills?skillId=skill-1', '/o/org-1/connect?tab=skills&workspace=ws-1&resource=skill-1'],
    ['skills/new', '/o/org-1/connect?tab=skills&workspace=ws-1&resource=new'],
    ['skills/skill-1', '/o/org-1/connect?tab=skills&workspace=ws-1&resource=skill-1'],
    ['integrations', '/o/org-1/connect?workspace=ws-1'],
    ['integrations?slack=connected', '/o/org-1/connect?slack=connected&workspace=ws-1'],
    ['integrations/github', '/o/org-1/connect/github?workspace=ws-1'],
    ['integrations/connected/cred-1', '/o/org-1/connect/accounts/cred-1?workspace=ws-1'],
    ['upgrade', '/o/org-1/settings/billing/plans'],
    [
      'upgrade?reason=credits&ref=email',
      '/o/org-1/settings/billing/plans?reason=credits&ref=email',
    ],
    [
      'upgrade?upgraded=true&session_id=cs_1',
      '/o/org-1/settings/billing/plans?upgraded=true&session_id=cs_1',
    ],
    ['settings/general', '/o/org-1/settings/general'],
    ['settings/subscription', '/o/org-1/settings/billing'],
    ['settings/team?tab=pending', '/o/org-1/settings/members?tab=pending'],
    ['settings/privacy', '/o/org-1/settings/general?view=privacy'],
    ['settings/billing/credit-usage', '/o/org-1/settings/billing/credit-usage'],
    ['settings/usage/events?period=7d', '/o/org-1/settings/usage/events?period=7d'],
    ['settings/access-control', '/o/org-1/settings/access-control'],
    [
      'settings/access-control?access-view=requests&request-id=req-1',
      '/workspace/ws-1/settings/requests?request-id=req-1',
    ],
    ['settings/apikeys', '/workspace/ws-1/settings/api-keys'],
    [
      'access-requests?requestId=req-1',
      '/workspace/ws-1/settings/requests?view=requests&requestId=req-1',
    ],
    [
      'access-requests?view=admin&requestId=req-1',
      '/workspace/ws-1/settings/requests?request-id=req-1&view=review',
    ],
    ['settings/recently-deleted', '/o/org-1/settings/recently-deleted?workspace=ws-1&tab=all'],
    [
      'settings/recently-deleted?tab=table&search=q3',
      '/o/org-1/settings/recently-deleted?tab=table&search=q3&workspace=ws-1',
    ],
    ['settings/integrations', '/o/org-1/connect?workspace=ws-1'],
    ['settings/skills', '/o/org-1/connect?tab=skills&workspace=ws-1'],
    ['settings/mcp', '/o/org-1/connect?tab=mcps&workspace=ws-1'],
    ['settings/mcp?mcpServerId=srv-1', '/o/org-1/connect?tab=mcps&resource=srv-1&workspace=ws-1'],
  ])('sends /workspace/ws-1/%s to %s', (path, expected) => {
    expect(map(path)).toBe(expected)
  })

  it('encodes each decoded id exactly once', () => {
    expect(
      mapLegacyWorkspaceUrl({
        workspaceId: 'ws-1',
        segments: ['chat', 'a/b c'],
        query: new URLSearchParams(),
        organizationId: 'org-1',
      })
    ).toBe('/o/org-1/chat/a%2Fb%20c')
  })

  it.each(['home', 'chat/chat-1', 'skills', 'integrations', 'upgrade', 'settings/general'])(
    'gives a viewer who cannot open the workspace no destination for %s',
    (path) => {
      expect(map(path, null)).toBeNull()
    }
  )

  it.each([
    'settings',
    'settings/unknown-section',
    'settings/teammates',
    'chat',
    'skills/a/b',
    'home/extra',
  ])('gives an unmapped path %s no destination', (path) => {
    expect(map(path)).toBeNull()
  })
})
