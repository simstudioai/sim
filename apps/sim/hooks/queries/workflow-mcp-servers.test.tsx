/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { sleep } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

import { listWorkflowMcpToolsContract } from '@/lib/api/contracts/workflow-mcp-servers'
import { useWorkflowMcpTools } from '@/hooks/queries/workflow-mcp-servers'

const mockRequestJson = apiClientRequestMockFns.mockRequestJson

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

async function flushQueries() {
  await act(async () => {
    for (let index = 0; index < 5; index++) {
      await Promise.resolve()
      await sleep(1)
    }
  })
}

describe('workflow MCP server queries', () => {
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    root = createRoot(container)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  afterEach(() => {
    act(() => root.unmount())
    queryClient.clear()
  })

  it('does not carry protected tool data between server keys', async () => {
    mockRequestJson.mockImplementation((contract, input) => {
      if (contract !== listWorkflowMcpToolsContract) throw new Error('Unexpected request')
      const serverId = input.params.id
      if (serverId === 'server-a') {
        return Promise.resolve({ data: { tools: [{ id: 'tool-a', name: 'Tool A' }] } })
      }
      return new Promise(() => undefined)
    })

    function Probe({ serverId }: { serverId: string }) {
      const query = useWorkflowMcpTools('workspace-1', serverId)
      return <span>{query.data?.[0]?.name ?? 'loading'}</span>
    }

    act(() => root.render(<Wrapper>{<Probe serverId='server-a' />}</Wrapper>))
    await flushQueries()
    expect(container.textContent).toBe('Tool A')

    act(() => root.render(<Wrapper>{<Probe serverId='server-b' />}</Wrapper>))
    expect(container.textContent).toBe('loading')
  })
})
