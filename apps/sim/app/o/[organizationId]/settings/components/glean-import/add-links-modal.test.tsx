/** @vitest-environment jsdom */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import {
  type GleanOrganizationImport,
  type GleanOrganizationItem,
  listGleanOrganizationItemsContract,
} from '@/lib/api/contracts/glean-import'
import { AddLinksModal } from '@/app/o/[organizationId]/settings/components/glean-import/add-links-modal'
import { useStartGleanOrganizationRun } from '@/hooks/queries/glean-import'

const STATE: GleanOrganizationImport = {
  blocked: null,
  run: null,
  lastImport: null,
  listingRunId: 'yesterday',
  listingError: null,
}

const LINK: GleanOrganizationItem = {
  id: 'link',
  name: 'go/handbook',
  url: 'https://example.com/handbook',
  selected: true,
  isInSim: false,
  owner: null,
  problem: null,
}

let root: Root
let client: QueryClient
let look: ReturnType<typeof useStartGleanOrganizationRun>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
})

function Opened() {
  look = useStartGleanOrganizationRun('org-1')
  return <AddLinksModal organizationId='org-1' state={STATE} look={look} onClose={() => {}} />
}

const boxes = () => document.querySelectorAll('[role="checkbox"]').length

it('does not offer the links from before when looking again fails', async () => {
  apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract) => {
    if (contract === listGleanOrganizationItemsContract) return { items: [LINK], nextCursor: null }
    throw new Error('Down')
  })
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Opened />
      </QueryClientProvider>
    )
  )
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(boxes()).toBeGreaterThan(0)
  })
  await act(async () => look.mutate({ action: 'preview' }))
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(look.isError).toBe(true)
    expect(client.isFetching()).toBe(0)
  })
  expect(boxes()).toBe(0)
})
