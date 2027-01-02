/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@sim/emcn', () => emcnMock)
vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { duplicateWorkflowContract } from '@/lib/api/contracts/workflows'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import { useDuplicateSelection } from '@/app/workspace/[workspaceId]/w/hooks/use-duplicate-selection'
import { workflowKeys } from '@/hooks/queries/utils/workflow-keys'

describe('duplicating a selection', () => {
  it('continues past an item the server refuses and names it', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const duplicated: string[] = []
    apiClientRequestMockFns.mockRequestJson.mockImplementation(async (contract, input) => {
      if (contract !== duplicateWorkflowContract) return {}
      if (input.params.id === 'locked') throw new Error('Folder is locked')
      duplicated.push(input.params.id)
      return { id: `${input.params.id}-copy`, name: input.body.name }
    })
    const queryClient = getQueryClient()
    queryClient.setQueryData(workflowKeys.list('ws-1', 'active'), [
      { id: 'locked', name: 'Locked flow', folderId: 'folder-1' },
      { id: 'open', name: 'Open flow', folderId: null },
    ])

    let duplicate: ReturnType<typeof useDuplicateSelection>['handleDuplicateSelection']
    function Probe() {
      duplicate = useDuplicateSelection({ workspaceId: 'ws-1' }).handleDuplicateSelection
      return null
    }
    const root = createRoot(document.createElement('div'))
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      )
    )

    await act(() => duplicate(['locked', 'open'], []))

    expect(duplicated).toEqual(['open'])
    expect(emcnMockFns.mockToast.warning).toHaveBeenCalledWith("Couldn't duplicate 1 of 2 items", {
      description: 'Locked flow: Folder is locked',
    })
    act(() => root.unmount())
  })
})
