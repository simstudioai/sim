/**
 * @vitest-environment jsdom
 *
 * The field against the real workflow and sub-block stores. Only the transfer itself, the
 * collaborative socket, and the picker's reads are replaced.
 */
import { act, type ComponentProps } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { emcnMock, emcnMockFns } from '@sim/testing/mocks/emcn.mock'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn() }))

vi.mock('@sim/emcn', () => ({
  ...emcnMock,
  Button: ({ variant: _variant, ...props }: ComponentProps<'button'> & { variant?: string }) => (
    <button {...props} />
  ),
  Combobox: () => null,
}))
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

import { fileDeleteContract } from '@/lib/api/contracts/storage-transfer'
import { WorkflowScopeProvider } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import {
  FileUpload,
  type UploadedFile,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/file-upload/file-upload'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const EXISTING: UploadedFile = {
  name: 'existing.pdf',
  path: '/files/existing.pdf',
  size: 10,
  type: 'application/pdf',
}

let root: Root
let container: HTMLDivElement

function uploadResult(name: string) {
  return { id: `id-${name}`, name, key: name, size: 10, type: 'application/pdf' }
}

function storedValue(subBlockId = 'file') {
  return useSubBlockStore.getState().workflowValues['wf-1']['block-1'][subBlockId]
}

function storedNames() {
  return (storedValue() as UploadedFile[]).map((file) => file.name)
}

function renderField(props: { multiple?: boolean; subBlockId?: string } = {}) {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkflowScopeProvider workspaceId='ws-1' workflowId='wf-1'>
          <FileUpload blockId='block-1' subBlockId='file' {...props} />
        </WorkflowScopeProvider>
      </QueryClientProvider>
    )
  )
}

async function chooseFiles(...names: string[]) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')
  if (!input) throw new Error('File input is missing')
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: names.map((name) => new File(['content'], name, { type: 'application/pdf' })),
  })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function removeFile() {
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Remove file"]')
  if (!button) throw new Error('Remove button is missing')
  await act(async () => button.click())
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  mockUpload.mockReset()
  apiClientRequestMockFns.mockRequestJson.mockResolvedValue({ files: [] })
  useWorkflowRegistry.setState({ activeWorkflowId: 'wf-1' })
  useWorkflowStore.setState({
    blocks: {
      'block-1': {
        id: 'block-1',
        type: 'file',
        name: 'File',
        position: { x: 0, y: 0 },
        subBlocks: {},
        outputs: {},
        enabled: true,
      },
    },
  })
  useSubBlockStore.setState({ workflowValues: { 'wf-1': { 'block-1': { file: EXISTING } } } })
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
})

describe('FileUpload', () => {
  it('keeps the current file when its replacement fails to upload', async () => {
    mockUpload.mockRejectedValue(new Error('Storage limit exceeded'))
    renderField()

    await chooseFiles('new.pdf')

    expect(storedValue()).toEqual(EXISTING)
    expect(container.textContent).toContain('new.pdf: Storage limit exceeded')
    expect(container.textContent).not.toContain('Upload complete!')
  })

  it('keeps the files that uploaded and names each one that did not', async () => {
    mockUpload.mockImplementation(async ({ file }: { file: File }) => {
      if (file.name !== 'good.pdf') throw new Error('Connection lost')
      return uploadResult(file.name)
    })
    renderField({ multiple: true })

    await chooseFiles('bad.pdf', 'good.pdf', 'worse.pdf')

    expect(storedNames()).toEqual(['existing.pdf', 'good.pdf'])
    expect(container.textContent).toContain('bad.pdf: Connection lost; worse.pdf: Connection lost')
    expect(container.textContent).not.toContain('Upload complete!')
  })

  it('keeps the current file and says so when the upload fails after the field closed', async () => {
    const upload = createDeferred<ReturnType<typeof uploadResult>>()
    mockUpload.mockReturnValue(upload.promise)
    renderField()
    await chooseFiles('new.pdf')

    act(() => root.render(null))
    await act(async () => upload.reject(new Error('Connection lost')))

    expect(storedValue()).toEqual(EXISTING)
    expect(emcnMockFns.mockToast.error).toHaveBeenCalledWith('Failed to upload files', {
      description: 'new.pdf: Connection lost',
    })
  })

  it('adds to what the field holds when the upload finishes, not when it started', async () => {
    const upload = createDeferred<ReturnType<typeof uploadResult>>()
    mockUpload.mockReturnValue(upload.promise)
    renderField({ multiple: true })
    await chooseFiles('slow.pdf')

    act(() => root.render(null))
    useSubBlockStore
      .getState()
      .setValue('block-1', 'file', [{ ...EXISTING, name: 'later.pdf', path: '/files/later.pdf' }])
    await act(async () => upload.resolve(uploadResult('slow.pdf')))

    expect(storedNames()).toEqual(['later.pdf', 'slow.pdf'])
  })

  it('writes nothing into another workflow opened during the upload', async () => {
    const upload = createDeferred<ReturnType<typeof uploadResult>>()
    mockUpload.mockReturnValue(upload.promise)
    renderField()
    await chooseFiles('new.pdf')

    act(() => root.render(null))
    useWorkflowRegistry.setState({ activeWorkflowId: 'wf-2' })
    await act(async () => upload.resolve(uploadResult('new.pdf')))

    expect(useSubBlockStore.getState().workflowValues['wf-2']).toBeUndefined()
    expect(emcnMockFns.mockToast.error).toHaveBeenCalledWith(
      'Uploaded files were not added to the block',
      { description: 'Select them from your workspace files: new.pdf' }
    )
  })
  it('does not report a tool file as added once the tool editor has closed', async () => {
    const upload = createDeferred<ReturnType<typeof uploadResult>>()
    mockUpload.mockReturnValue(upload.promise)
    renderField({ subBlockId: 'tools-tool-0-file' })
    await chooseFiles('new.pdf')

    act(() => root.render(null))
    await act(async () => upload.resolve(uploadResult('new.pdf')))

    expect(storedValue('tools-tool-0-file')).toBeUndefined()
    expect(emcnMockFns.mockToast.error).toHaveBeenCalledOnce()
  })
  it('leaves the block alone when a removal finishes after another workflow opened', async () => {
    const removal = createDeferred<unknown>()
    apiClientRequestMockFns.mockRequestJson.mockImplementation((contract) =>
      contract === fileDeleteContract ? removal.promise : Promise.resolve({ files: [] })
    )
    renderField()
    await removeFile()

    act(() => root.render(null))
    useWorkflowRegistry.setState({ activeWorkflowId: 'wf-2' })
    await act(async () => removal.resolve({}))

    expect(storedValue()).toEqual(EXISTING)
    expect(useSubBlockStore.getState().workflowValues['wf-2']).toBeUndefined()
    expect(emcnMockFns.mockToast.error).toHaveBeenCalledOnce()
  })

  it('keeps a file picked while the previous one was being removed', async () => {
    const removal = createDeferred<unknown>()
    apiClientRequestMockFns.mockRequestJson.mockImplementation((contract) =>
      contract === fileDeleteContract ? removal.promise : Promise.resolve({ files: [] })
    )
    renderField()
    await removeFile()

    const picked = { ...EXISTING, name: 'picked.pdf', path: '/files/picked.pdf' }
    act(() => useSubBlockStore.getState().setValue('block-1', 'file', picked))
    await act(async () => removal.resolve({}))

    expect(storedValue()).toEqual(picked)
  })
})
