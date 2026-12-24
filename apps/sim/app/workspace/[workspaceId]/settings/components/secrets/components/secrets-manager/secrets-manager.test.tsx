/** @vitest-environment jsdom */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import { apiClientRequestMockFns } from '@sim/testing/mocks/api-client-request.mock'
import { nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import {
  getPersonalEnvironmentContract,
  getWorkspaceEnvironmentContract,
} from '@/lib/api/contracts/environment'
import { SecretsManager } from '@/app/workspace/[workspaceId]/settings/components/secrets/components/secrets-manager/secrets-manager'

vi.mock(
  '@/lib/api/client/request',
  async () => (await import('@sim/testing/mocks/api-client-request.mock')).apiClientRequestMock
)
vi.mock(
  'next/navigation',
  async () => (await import('@sim/testing/mocks/next-navigation.mock')).nextNavigationMock
)
vi.mock('@/app/workspace/[workspaceId]/providers/workspace-permissions-context', () => ({
  useUserPermissionsContext: () => ({ hasEditRole: true, hasAdminRole: true }),
}))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  nextNavigationMockFns.mockUseParams.mockReturnValue({ workspaceId: 'workspace-1' })
  apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract: unknown) => {
    if (contract === getPersonalEnvironmentContract) throw new Error('Database unavailable')
    if (contract === getWorkspaceEnvironmentContract)
      return { data: { workspace: { TOKEN: 'workspace value' }, personal: {}, conflicts: [] } }
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Element.prototype.scrollTo = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('SecretsManager', () => {
  it('shows the load error, not an editable grid that would save over unseen personal secrets, when the personal read fails', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter hasMemory>
            <ToastProvider>
              <SettingsHeaderProvider>
                <SettingsHeaderShell>
                  <SecretsManager />
                </SettingsHeaderShell>
              </SettingsHeaderProvider>
            </ToastProvider>
          </NuqsTestingAdapter>
        </QueryClientProvider>
      )
    )
    await act(() =>
      vi.waitFor(() => expect(document.body.textContent).toContain('Database unavailable'))
    )
    expect(document.body.querySelector('input:not([aria-label="Search secrets"])')).toBeNull()
  })
})
