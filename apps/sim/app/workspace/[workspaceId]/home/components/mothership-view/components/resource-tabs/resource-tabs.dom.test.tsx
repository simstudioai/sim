/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MothershipResourcesProvider } from '@/app/workspace/[workspaceId]/home/components/mothership-resources-context'
import { ResourceTabs } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tabs'
import type { MothershipResource } from '@/app/workspace/[workspaceId]/home/types'

vi.mock(
  '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry',
  () => ({ getResourceConfig: () => ({ label: 'Resource', renderTabIcon: () => null }) })
)
vi.mock(
  '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown',
  () => ({ AddResourceDropdown: () => null })
)

const mounted: Array<() => void> = []

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const CONTRACTS: MothershipResource = { type: 'knowledgebase', id: 'kb-1', title: 'Contracts' }
const LEADS: MothershipResource = { type: 'table', id: 'table-1', title: 'Leads' }

/**
 * The strip showing Contracts, whose content holds every departure: each `leave` the strip hands
 * its guard waits in `held` until the test confirms it.
 */
function renderStrip() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  const ops = {
    selectResource: vi.fn(),
    addResource: vi.fn(),
    removeResource: vi.fn(),
    reorderResources: vi.fn(),
  }
  const held: Array<() => void> = []
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MothershipResourcesProvider {...ops}>
          <ResourceTabs
            desktopScopeId='scope'
            allowBuildControls={false}
            resources={[CONTRACTS, LEADS]}
            activeId='kb-1'
            guardLeave={(leave) => held.push(leave)}
          />
        </MothershipResourcesProvider>
      </QueryClientProvider>
    )
  })
  mounted.push(() => {
    act(() => root.unmount())
    container.remove()
  })
  const button = (selector: string) => {
    const found = container.querySelector<HTMLButtonElement>(selector)
    if (!found) throw new Error(`${selector} not rendered`)
    return found
  }
  return { ops, held, button }
}

describe('ResourceTabs leaving the shown tab', () => {
  afterEach(() => {
    for (const unmount of mounted.splice(0)) unmount()
  })

  it("closes the shown tab only once its content lets go, so the X can't drop unsaved edits", async () => {
    const { ops, held, button } = renderStrip()

    await act(async () => button('button[aria-label="Close Contracts"]').click())
    expect(ops.removeResource).not.toHaveBeenCalled()
    expect(held).toHaveLength(1)

    act(() => held[0]())
    expect(ops.selectResource).toHaveBeenCalledWith('table-1')
    expect(ops.removeResource).toHaveBeenCalledWith(CONTRACTS)
  })

  it('closes a tab in the background at once, since nothing of it is showing', async () => {
    const { ops, held, button } = renderStrip()

    await act(async () => button('button[aria-label="Close Leads"]').click())
    expect(held).toHaveLength(0)
    expect(ops.removeResource).toHaveBeenCalledWith(LEADS)
  })

  it('switches to another tab only once the shown content lets go', () => {
    const { ops, held, button } = renderStrip()

    act(() => button('button[data-tab-strip-button="table-1"]').click())
    expect(ops.selectResource).not.toHaveBeenCalled()

    act(() => held[0]())
    expect(ops.selectResource).toHaveBeenCalledWith('table-1')
  })
})
