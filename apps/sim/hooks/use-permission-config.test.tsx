/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockUseUserPermissionConfig } = vi.hoisted(() => ({
  mockUseUserPermissionConfig: vi.fn(),
}))

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/blocks/custom/client-overlay', () => ({ useCustomBlockOverlayVersion: () => 0 }))
vi.mock('@/blocks/visibility/context', () => ({
  overlayVisibility: () => null,
  isHiddenUnder: () => false,
}))
vi.mock('@/ee/access-control/hooks/permission-groups', () => ({
  useUserPermissionConfig: mockUseUserPermissionConfig,
}))
vi.mock('@/app/workspace/[workspaceId]/providers/workspace-host-provider', () => ({
  useOptionalWorkspaceHostContext: () => null,
}))
vi.mock('@/lib/permission-groups/model-access', () => ({ createModelAccessGate: () => () => true }))
vi.mock('@/lib/permission-groups/operation-access', () => ({
  createToolAccessGate: () => () => true,
}))

import type { GetAllowedIntegrationsResponse } from '@/lib/api/contracts/common'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { integrationAvailabilityKeys } from '@/hooks/queries/utils/integration-availability-keys'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { type PermissionConfigResult, usePermissionConfig } from '@/hooks/use-permission-config'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace-1' })

const AVAILABILITY: GetAllowedIntegrationsResponse = {
  allowedIntegrations: null,
  integrationAvailability: [{ type: 'github_v2', state: 'ready', oauthAvailable: false }],
  oauthServiceAvailability: [{ providerId: 'github-repositories', available: false }],
}

describe('usePermissionConfig deployment readiness', () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  let current: PermissionConfigResult
  let access: ReturnType<typeof useIntegrationAccess>

  function Probe() {
    current = usePermissionConfig()
    access = useIntegrationAccess('workspace-1')
    return null
  }

  beforeEach(() => {
    vi.useFakeTimers()
    mockUseUserPermissionConfig.mockReturnValue({ data: undefined, isLoading: false })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
    container.remove()
    vi.useRealTimers()
  })

  function render() {
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      )
    )
  }

  it('offers requests only for group restrictions within the deployment allowlist', () => {
    mockUseUserPermissionConfig.mockReturnValue({
      data: { config: { ...DEFAULT_PERMISSION_GROUP_CONFIG, allowedIntegrations: [] } },
      isLoading: false,
      isSuccess: true,
    })
    queryClient.setQueryData(integrationAvailabilityKeys.environments(), {
      ...AVAILABILITY,
      allowedIntegrations: ['gmail'],
    })
    render()
    expect(current!.isBlockAllowed('gmail')).toBe(false)
    expect(current!.isBlockRequestable('gmail')).toBe(true)
    expect(current!.isBlockRequestable('slack')).toBe(false)
    expect(current!.isBlockRequestable('credential_group')).toBe(false)
  })

  it('leaves the Generic Webhook trigger out of the blocks to add when the group withholds webhook triggers', () => {
    const blocks = [{ type: 'generic_webhook' }, { type: 'slack_v2' }]
    queryClient.setQueryData(integrationAvailabilityKeys.environments(), AVAILABILITY)
    mockUseUserPermissionConfig.mockReturnValue({
      data: { config: DEFAULT_PERMISSION_GROUP_CONFIG },
      isLoading: false,
      isSuccess: true,
    })
    render()
    expect(current.filterBlocks(blocks)).toEqual(blocks)

    mockUseUserPermissionConfig.mockReturnValue({
      data: { config: { ...DEFAULT_PERMISSION_GROUP_CONFIG, disableWebhookTriggers: true } },
      isLoading: false,
      isSuccess: true,
    })
    render()
    expect(current.filterBlocks(blocks)).toEqual([{ type: 'slack_v2' }])
  })

  it('withholds an access verdict until the permission group loads, while the legacy gate fails open', () => {
    mockUseUserPermissionConfig.mockReturnValue({
      data: undefined,
      isLoading: true,
      isSuccess: false,
    })
    queryClient.setQueryData(integrationAvailabilityKeys.environments(), AVAILABILITY)
    render()
    expect(access.getAccess('slack_v2')).toBeUndefined()
    expect(current.isBlockAllowed('slack_v2')).toBe(true)
  })

  it('does not offer a request before deployment availability resolves', () => {
    mockUseUserPermissionConfig.mockReturnValue({
      data: { config: { ...DEFAULT_PERMISSION_GROUP_CONFIG, allowedIntegrations: [] } },
      isLoading: false,
      isSuccess: true,
    })
    mockRequestJson.mockReturnValue(new Promise(() => {}))
    render()
    expect(current!.isBlockRequestable('gmail')).toBe(false)
  })

  it('does not treat cached readiness as successful after a failed refresh', async () => {
    queryClient.setQueryData(integrationAvailabilityKeys.environments(), {
      ...AVAILABILITY,
      oauthServiceAvailability: [{ providerId: 'github-repositories', available: true }],
    })
    render()
    expect(current!.isIntegrationAvailabilityReady).toBe(true)
    mockRequestJson.mockRejectedValueOnce(new Error('Network unavailable'))
    await act(async () => {
      await current!.refetchIntegrationAvailability()
      await vi.runOnlyPendingTimersAsync()
    })
    expect(current!.oauthServiceAvailability.get('github-repositories')).toBe(true)
    expect(current!.isIntegrationAvailabilityReady).toBe(false)
    expect(current!.integrationAvailabilityError?.message).toBe('Network unavailable')
  })
})
