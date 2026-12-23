/** @vitest-environment jsdom */

import { act } from 'react'
import { apiClientRequestMockFns } from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import { SecretReferencesPanel } from '@/app/workspace/[workspaceId]/settings/secrets/[credentialId]/components/secret-references-panel/secret-references-panel'

vi.mock(
  '@/lib/api/client/request',
  async () => (await import('@sim/testing/mocks/api-client-request.mock')).apiClientRequestMock
)

const REFERENCES = {
  workflows: [
    {
      workflowId: 'workflow-1',
      workflowName: 'Payments',
      blocks: [{ blockId: 'block-1', blockName: 'Charge', blockType: 'api', fieldLabel: 'Key' }],
    },
  ],
  resources: [],
  truncated: false,
}

const blockLink = () => container.querySelector('a[href*="workflow-1"]')

let root: Root
let container: HTMLDivElement
let queryClient: QueryClient
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  apiClientRequestMockFns.mockRequestJson.mockResolvedValue(REFERENCES)
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <SecretReferencesPanel workspaceId='workspace-1' secretName='STRIPE_KEY' shadowed={false} />
      </QueryClientProvider>
    )
  )
  await act(() => vi.waitFor(() => expect(blockLink()).not.toBeNull()))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('SecretReferencesPanel', () => {
  it('stops showing cached references once a refetch is refused, so revoked access hides them', async () => {
    apiClientRequestMockFns.mockRequestJson.mockRejectedValue(
      new ApiClientError({ status: 403, message: 'Forbidden', body: null })
    )
    await act(() => queryClient.refetchQueries())

    await act(() =>
      vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull())
    )
    expect(blockLink()).toBeNull()
  })

  it('keeps cached references through a server fault but still reports the failed refresh', async () => {
    apiClientRequestMockFns.mockRequestJson.mockRejectedValue(
      new ApiClientError({ status: 503, message: 'Unavailable', body: null })
    )
    await act(() => queryClient.refetchQueries())

    await act(() =>
      vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull())
    )
    expect(blockLink()).not.toBeNull()
  })
})
