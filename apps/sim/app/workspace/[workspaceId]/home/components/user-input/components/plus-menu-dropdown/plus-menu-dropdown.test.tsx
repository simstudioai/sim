/**
 * @vitest-environment jsdom
 */
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlusMenuHandle } from '@/app/workspace/[workspaceId]/home/components/user-input/components/constants'
import { PlusMenuDropdown } from '@/app/workspace/[workspaceId]/home/components/user-input/components/plus-menu-dropdown/plus-menu-dropdown'

const state = vi.hoisted(() => ({ searchLoading: false }))

vi.mock(
  '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown/organization-resources',
  () => ({
    useOrganizationResources: () => ({
      groups: [
        {
          type: 'workflow',
          items: [
            { id: 'wf-old', name: 'Quarterly report', workspaceId: 'ws-1', workspaceName: 'Ops' },
          ],
        },
      ],
      structureFolders: { table: [], knowledgebase: [] },
      isHydrating: state.searchLoading,
    }),
  })
)
vi.mock(
  '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown/available-resources',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useAvailableResources: () => ({
      groups: [],
      structureFolders: { table: [], knowledgebase: [] },
      isHydrating: false,
    }),
  })
)
vi.mock('@/hooks/queries/workspace', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrderedWorkspacesQuery: () => ({ data: [], isPending: false }),
}))
vi.mock('@/hooks/use-settled-terminal-commands', () => ({ useSettledTerminalCommands: () => [] }))

let unmount: (() => void) | undefined

HTMLElement.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  unmount?.()
  unmount = undefined
})

async function confirmMention(searchLoading: boolean) {
  state.searchLoading = searchLoading
  const onResourceSelect = vi.fn()
  const menu = createRef<PlusMenuHandle>()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  unmount = () => {
    act(() => root.unmount())
    container.remove()
  }
  const render = () =>
    root.render(
      <PlusMenuDropdown
        ref={menu}
        workspaceId='ws-1'
        organizationId='org-1'
        mentionQuery='report'
        onResourceSelect={onResourceSelect}
        onWorkspaceSelect={vi.fn()}
        onClose={vi.fn()}
        textareaRef={{ current: null }}
        pendingCursorRef={{ current: null }}
      />
    )
  await act(async () => render())
  await act(async () => menu.current?.open({ left: 0, top: 0 }, { mention: true }))
  let outcome: ReturnType<PlusMenuHandle['selectActive']> | undefined
  await act(async () => {
    outcome = menu.current?.selectActive()
  })
  return { outcome, onResourceSelect }
}

describe('PlusMenuDropdown organization mention confirmation', () => {
  it('holds Enter while the organization search loads, even when an older match is shown', async () => {
    const { outcome, onResourceSelect } = await confirmMention(true)

    expect(outcome).toBe('hydrating')
    expect(onResourceSelect).not.toHaveBeenCalled()
  })

  it('selects the match once the organization search has settled', async () => {
    const { outcome, onResourceSelect } = await confirmMention(false)

    expect(outcome).toBe('selected')
    expect(onResourceSelect).toHaveBeenCalledTimes(1)
  })
})
