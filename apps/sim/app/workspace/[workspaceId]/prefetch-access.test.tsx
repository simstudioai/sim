/** @vitest-environment jsdom */

import type { ReactNode } from 'react'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { integrationsAvailabilityMock } from '@sim/testing/mocks/integrations-availability.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { oauthUtilsMock, oauthUtilsMockFns } from '@sim/testing/mocks/oauth-utils.mock'
import { dehydrate, hydrate, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  policy: vi.fn(),
  discovery: vi.fn(),
}))
vi.mock('@/lib/permission-groups/application/read-user-config', () => ({
  readUserPermissionConfig: { execute: mocks.policy },
}))
vi.mock('@/lib/access-requests/application/requests', () => ({
  discoverAccessRequests: { execute: mocks.discovery },
}))
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)
vi.mock('@/lib/oauth/utils', () => oauthUtilsMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@sim/emcn', () => ({
  cn: (...values: string[]) => values.join(' '),
  Spinner: () => null,
  Chip: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type='button' onClick={onClick}>
      {children}
    </button>
  ),
  ChipLink: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock('@sim/emcn/icons', () => emcnIconsMock)
vi.mock('@/components/access-requests/request-access-action', () => ({
  RequestAccessAction: ({ pendingRequestId }: { pendingRequestId: string | null }) => (
    <button type='button'>{pendingRequestId ? 'Pending' : 'Request access'}</button>
  ),
}))

import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { prefetchWorkspaceAccess } from '@/app/workspace/[workspaceId]/prefetch-access'
import {
  accessRequestKeys,
  workspaceFeatureDiscoveryQuery,
} from '@/hooks/queries/utils/access-request-keys'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'

nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace' })

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

const principal = createSessionPrincipal({ userId: 'viewer', sessionId: 'session' })
const policy = {
  permissionGroupId: 'group',
  groupName: 'Group',
  config: DEFAULT_PERMISSION_GROUP_CONFIG,
  entitled: true,
  organizationId: 'org',
  isOrgAdmin: false,
}
const discovery = {
  enabled: true,
  organizationId: 'org',
  entries: [
    {
      target: { kind: 'feature', configKey: 'hideCopilot' },
      label: 'Chat',
      state: 'requestable',
      reason: null,
      pendingRequestId: null,
      pendingRequestByAnother: false,
    },
  ],
  total: 1,
  hasMore: false,
}

describe('workspace access hydration', () => {
  let server: QueryClient
  let client: QueryClient

  beforeEach(() => {
    nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace' })
    mocks.policy.mockResolvedValue(policy)
    mocks.discovery.mockResolvedValue(discovery)
    oauthUtilsMockFns.mockGetAllOAuthServices.mockReturnValue([])
    mockRequestJson.mockImplementation(() => new Promise(() => {}))
    server = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })
  afterEach(() => {
    server.clear()
    client.clear()
  })
  async function prefetch() {
    await prefetchWorkspaceAccess(server, 'workspace', principal)
    hydrate(client, dehydrate(server))
  }
  function tree() {
    return (
      <QueryClientProvider client={client}>
        <PermissionAccessBoundary configKey='hideCopilot'>
          <div>Workspace chat</div>
        </PermissionAccessBoundary>
      </QueryClientProvider>
    )
  }
  function restrict() {
    mocks.policy.mockResolvedValue({ ...policy, config: { ...policy.config, hideCopilot: true } })
  }
  it.each(['rejected', 'invalid'])(
    'never hydrates a permissive policy after a %s server read',
    async (failure) => {
      if (failure === 'rejected') mocks.policy.mockRejectedValue(new Error('unavailable'))
      else mocks.policy.mockResolvedValue({ config: null })
      await prefetch()
      expect(client.getQueryData(permissionGroupKeys.userConfig('workspace'))).toBeUndefined()
      expect(mocks.discovery).not.toHaveBeenCalled()
      expect(renderToString(tree())).toContain('Checking access')
      expect(renderToString(tree())).not.toContain('Workspace chat')
    }
  )
  it('keeps restricted content closed when discovery fails', async () => {
    restrict()
    mocks.discovery.mockRejectedValue(new Error('unavailable'))
    await prefetch()
    expect(
      client.getQueryData(accessRequestKeys.discovery(workspaceFeatureDiscoveryQuery('workspace')))
    ).toBeUndefined()
    expect(renderToString(tree())).toContain('Checking access')
    expect(renderToString(tree())).not.toContain('Workspace chat')
  })
  it('isolates workspace keys during navigation', async () => {
    await prefetch()
    nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'different-workspace' })
    expect(renderToString(tree())).toContain('Checking access')
    expect(renderToString(tree())).not.toContain('Workspace chat')
  })
})
