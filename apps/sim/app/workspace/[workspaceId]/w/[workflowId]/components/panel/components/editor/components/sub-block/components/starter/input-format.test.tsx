/**
 * @vitest-environment jsdom
 *
 * The file field of the input-format editor against the real stores. Only the transfer, the
 * collaborative socket, and the surrounding controls are replaced.
 */
import { act, type ReactNode } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn() }))

function Passthrough({ children }: { children?: ReactNode }) {
  return <div>{children}</div>
}
function Empty() {
  return null
}

vi.mock('@sim/emcn', () => ({
  ...emcnMock,
  Badge: Passthrough,
  Button: Empty,
  CollapsibleCardBody: Passthrough,
  CollapsibleCardHeader: Passthrough,
  CollapsibleCardRoot: Passthrough,
  Combobox: Empty,
  Expandable: Passthrough,
  ExpandableContent: Passthrough,
  Input: Empty,
  Label: Passthrough,
  Spinner: Empty,
  Tooltip: { Root: Passthrough, Trigger: Passthrough, Content: Empty },
  focusRingOutsetClass: '',
  handleKeyboardActivation: () => {},
}))
vi.mock('@sim/emcn/prism', () => ({ languages: {}, highlight: (code: string) => code }))
vi.mock('@sim/emcn/icons', () => emcnIconsMock)
vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/lib/uploads/client/session-upload', () => ({
  uploadWorkspaceFileSession: mockUpload,
}))
vi.mock('@/hooks/use-collaborative-workflow', async () => {
  const { useSubBlockStore } = await import('@/stores/workflows/subblock/store')
  return {
    useCollaborativeWorkflow: () => ({
      collaborativeSetSubblockValue: (blockId: string, subBlockId: string, value: unknown) =>
        useSubBlockStore.getState().setValue(blockId, subBlockId, value),
    }),
  }
})
vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tag-dropdown/tag-dropdown',
  () => ({ TagDropdown: () => null })
)
vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-input',
  () => ({
    useSubBlockInput: () => ({
      fieldHelpers: {
        getFieldState: () => ({}),
        createFieldHandlers: () => ({}),
        createTagSelectHandler: () => () => {},
      },
    }),
  })
)
vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-accessible-reference-prefixes',
  () => ({ useAccessibleReferencePrefixes: () => undefined })
)

import { WorkflowScopeProvider } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { InputFormat } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/starter/input-format'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

it('keeps JSON typed into a file field after the editor closed on a running upload', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const upload = createDeferred<unknown>()
  mockUpload.mockReturnValue(upload.promise)
  apiClientRequestMockFns.mockRequestJson.mockResolvedValue({ files: [] })
  useWorkflowRegistry.setState({ activeWorkflowId: 'wf-1' })
  useWorkflowStore.setState({
    blocks: {
      'block-1': {
        id: 'block-1',
        type: 'start_trigger',
        name: 'Start',
        position: { x: 0, y: 0 },
        subBlocks: {},
        outputs: {},
        enabled: true,
      },
    },
  })
  const field = { id: 'field-1', name: 'docs', type: 'file[]', value: '' }
  useSubBlockStore.setState({
    workflowValues: { 'wf-1': { 'block-1': { inputFormat: [field] } } },
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkflowScopeProvider workspaceId='ws-1' workflowId='wf-1'>
          <InputFormat blockId='block-1' subBlockId='inputFormat' showValue />
        </WorkflowScopeProvider>
      </QueryClientProvider>
    )
  )

  const input = container.querySelector<HTMLInputElement>('input[type="file"]')
  if (!input) throw new Error('File input is missing')
  Object.defineProperty(input, 'files', { value: [new File(['content'], 'slow.pdf')] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })

  const typed = [{ ...field, value: '[{ "url": "https://example.com/a.pdf" }]' }]
  act(() => root.render(null))
  useSubBlockStore.getState().setValue('block-1', 'inputFormat', typed)
  await act(async () =>
    upload.resolve({ id: 'file-1', name: 'slow.pdf', key: 'slow.pdf', size: 7, type: 'text/plain' })
  )

  expect(useSubBlockStore.getState().getValue('block-1', 'inputFormat')).toEqual(typed)
  expect(emcnMockFns.mockToast.error).toHaveBeenCalledWith("Couldn't add files to block", {
    description: 'Select them from your workspace files: slow.pdf',
  })
  act(() => root.unmount())
})
