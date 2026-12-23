/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'

vi.mock('@sim/emcn', () => ({ ...emcnMock, Chip: () => null, useInsideModal: () => false }))
vi.mock('@sim/emcn/icons', () => emcnIconsMock)
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { LoadFailureNotices } from '@/components/resource-states'
import { FoldersLoadError } from '@/app/workspace/[workspaceId]/components/folders/folders-load-error'
import { useFolderAncestors } from '@/app/workspace/[workspaceId]/components/folders/use-folder-ancestors'

const { mockRequestJson } = apiClientRequestMockFns
const { mockToast } = emcnMockFns

let root: Root | undefined
let queryClient: QueryClient | undefined

/** A foldered list page's folder wiring: the tree read and its failure notice. */
function FolderedList() {
  const ancestry = useFolderAncestors({
    resourceType: 'table',
    workspaceId: 'ws-1',
    folderId: null,
  })
  return <FoldersLoadError read={ancestry.foldersRead} />
}

afterEach(() => {
  act(() => root?.unmount())
  queryClient?.clear()
  mockRequestJson.mockReset()
  mockToast.error.mockClear()
})

describe('a foldered list whose folder read fails', () => {
  it('raises the load notice instead of silently hiding every filed item', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    mockRequestJson.mockRejectedValue(
      new ApiClientError({ status: 500, message: 'HTTP 500', body: null })
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient = client
    root = createRoot(document.createElement('div'))
    act(() =>
      root?.render(
        <QueryClientProvider client={client}>
          <LoadFailureNotices>
            <FolderedList />
          </LoadFailureNotices>
        </QueryClientProvider>
      )
    )

    await vi.waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        "Couldn't load folders",
        expect.objectContaining({ id: "load-failure:Couldn't load folders" })
      )
    )
  })
})
