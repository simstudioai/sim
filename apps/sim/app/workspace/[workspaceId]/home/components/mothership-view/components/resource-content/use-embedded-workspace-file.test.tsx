/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { useEmbeddedWorkspaceFile } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-content/use-embedded-workspace-file'
import { workspaceFilesKeys } from '@/hooks/queries/utils/workspace-file-keys'

const { mockRequestJson } = apiClientRequestMockFns

const WORKSPACE_ID = 'ws-1'
const FILE_ID = 'file-1'
const FILE = { id: FILE_ID, name: 'notes.md', workspaceId: WORKSPACE_ID } as WorkspaceFileRecord

type Result = ReturnType<typeof useEmbeddedWorkspaceFile>

let root: Root | undefined
let queryClient: QueryClient | undefined

function render(seed?: WorkspaceFileRecord) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient = client
  if (seed) client.setQueryData(workspaceFilesKeys.record(WORKSPACE_ID, FILE_ID), seed)
  let latest: Result | undefined
  function Probe() {
    latest = useEmbeddedWorkspaceFile(WORKSPACE_ID, FILE_ID)
    return null
  }
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  root = createRoot(document.createElement('div'))
  act(() =>
    root?.render(
      <Wrapper>
        <Probe />
      </Wrapper>
    )
  )
  return () => latest as Result
}

async function settle(result: () => Result) {
  await vi.waitFor(() => expect(result().isResolving).toBe(false))
  expect(mockRequestJson).toHaveBeenCalled()
}

function failWith(status: number) {
  mockRequestJson.mockRejectedValue(
    new ApiClientError({ status, message: `HTTP ${status}`, body: null })
  )
}

afterEach(() => {
  act(() => root?.unmount())
  queryClient?.clear()
  mockRequestJson.mockReset()
})

describe('useEmbeddedWorkspaceFile', () => {
  it('reports a failed read as a load error, not a missing file', async () => {
    failWith(500)
    const result = render()
    await settle(result)

    expect(result().file).toBeUndefined()
    expect(result().error).toBeInstanceOf(ApiClientError)
  })

  it('drops the file it had when a refetch is refused', async () => {
    failWith(403)
    const result = render(FILE)
    await act(async () => {
      await queryClient?.refetchQueries({
        queryKey: workspaceFilesKeys.record(WORKSPACE_ID, FILE_ID),
      })
    })
    await vi.waitFor(() => expect(result().error).toBeInstanceOf(ApiClientError))

    expect(result().file).toBeUndefined()
  })

  it('reads a 404 as a missing file with no load error', async () => {
    failWith(404)
    const result = render()
    await settle(result)

    expect(result().file).toBeUndefined()
    expect(result().error).toBeNull()
  })
})
