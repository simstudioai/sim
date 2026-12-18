/**
 * @vitest-environment jsdom
 *
 * Removing several members at once can partly fail. Failure mode: the confirm keeps every target,
 * so the retry re-sends the removals that already succeeded.
 */
import { act, useState } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { stubDialog, stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/app/(product)/_lib/data/organization', () => ({
  useOrganization: () => ({ organization: { id: 'org-1' } }),
}))

import {
  type RemovalTarget,
  RemoveMemberModal,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/remove-member-modal'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson
const IMPACT_ROUTE = 'GET /api/organizations/[id]/removal-impact'
const REMOVE_ROUTE = 'DELETE /api/organizations/[id]/members/[memberId]'

const route = (contract: { method: string; path: string }) => `${contract.method} ${contract.path}`

const TARGETS: RemovalTarget[] = ['ada', 'grace', 'linus'].map((userId) => ({
  userId,
  isSelf: false,
  name: userId,
  isExternal: false,
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  stubResizeObserver()
  stubDialog()
  mockRequestJson.mockReset()
  mockRequestJson.mockImplementation(async (contract, input) => {
    if (route(contract) === IMPACT_ROUTE) return { credentials: [] }
    if (route(contract) === REMOVE_ROUTE && input.params.memberId === 'grace')
      throw new Error('Grace owns a billing seat')
    return { success: true }
  })
  container = document.createElement('div')
  container.setAttribute('data-emcn', '')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** Holds the dialog's targets as the Members panel does. */
function Harness() {
  const [targets, setTargets] = useState<readonly RemovalTarget[] | null>(TARGETS)
  return (
    <RemoveMemberModal
      targets={targets}
      onClose={() => setTargets(null)}
      onRemaining={setTargets}
    />
  )
}

function removedMemberIds() {
  return mockRequestJson.mock.calls.flatMap(([contract, input]) =>
    route(contract) === REMOVE_ROUTE ? [input.params.memberId] : []
  )
}

/** Clicks Remove once the removal-impact check has answered and the confirm is enabled. */
async function confirmRemove() {
  const button = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(
      (candidate) => candidate.textContent === 'Remove' && !candidate.disabled
    )
    if (!found) throw new Error('Remove is not ready')
    return found
  })
  await act(async () => button.click())
}

it('retries only the removals that failed', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    )
  )

  await confirmRemove()
  await vi.waitFor(() => expect(removedMemberIds()).toHaveLength(3))
  mockRequestJson.mockClear()

  await confirmRemove()
  await vi.waitFor(() => expect(removedMemberIds()).toEqual(['grace']))
})
