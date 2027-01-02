/**
 * @vitest-environment jsdom
 */
import { act, createRef } from 'react'
import { idbKeyvalMock, idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { FileTextEncoding } from '@/lib/uploads/client/text-content'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { useEditableFileContent } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-editable-file-content'

const mocks = vi.hoisted(() => ({
  query: {
    content: 'original' as string | undefined,
    encoding: 'utf-8' as FileTextEncoding | undefined,
  },
  save: vi.fn(),
  reload: vi.fn(),
}))
vi.mock('@/hooks/queries/workspace-files', () => ({
  useWorkspaceFileContent: () => ({
    data: mocks.query.content,
    encoding: mocks.query.encoding,
    isLoading: false,
    error: null,
  }),
  useUpdateWorkspaceFileContent: () => ({ mutateAsync: mocks.save }),
  useReloadWorkspaceFileContent: () => ({ mutateAsync: mocks.reload, isPending: false }),
}))
vi.mock('idb-keyval', () => idbKeyvalMock)

const V1 = '2026-09-03T20:00:00.000Z'
const V2 = '2026-09-03T20:00:01.000Z'
const V3 = '2026-09-03T20:00:02.000Z'
const FILE: WorkspaceFileRecord = {
  id: 'file-1',
  workspaceId: 'workspace-1',
  name: 'notes.txt',
  type: 'text/plain',
  key: 'immutable-v1',
  path: '/file',
  size: 8,
  uploadedBy: 'user-1',
  uploadedAt: new Date(V1),
  updatedAt: new Date(V1),
  contentUpdatedAt: new Date(V1),
}
let latest: ReturnType<typeof useEditableFileContent>
let root: Root
let container: HTMLDivElement
let file = FILE
let streamingContent: string | undefined
let isAgentEditing = false
const discardRef = createRef<(() => void) | null>()

function Probe() {
  latest = useEditableFileContent({
    file,
    workspaceId: FILE.workspaceId,
    canEdit: true,
    discardRef,
    streamingContent,
    isAgentEditing,
  })
  return null
}
async function render() {
  await act(async () => root.render(<Probe />))
}
async function edit(content: string) {
  await act(async () => latest.setDraftContent(content))
}
async function advance(ms = 2000) {
  await act(async () => vi.advanceTimersByTimeAsync(ms))
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  )
  file = FILE
  streamingContent = undefined
  isAgentEditing = false
  mocks.query.content = 'original'
  mocks.query.encoding = 'utf-8'
  idbKeyvalMockFns.mockGet.mockResolvedValue(undefined)
  idbKeyvalMockFns.mockSet.mockResolvedValue(undefined)
  idbKeyvalMockFns.mockDel.mockResolvedValue(undefined)
  mocks.save.mockResolvedValue({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('versioned solo-file editing', () => {
  it('keeps a stream conflict and trailing draft when an earlier save finishes during the stream', async () => {
    const pending = Promise.withResolvers<{ success: boolean; file: WorkspaceFileRecord }>()
    mocks.save.mockReturnValueOnce(pending.promise)
    await render()
    await edit('first draft')
    let saving: Promise<void> | undefined
    act(() => {
      saving = latest.saveImmediately()
    })
    await edit('trailing draft')
    streamingContent = 'agent partial'
    await render()
    await act(async () => {
      pending.resolve({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
      await saving
    })
    expect(latest.content).toBe('trailing draft')
    expect(latest.hasConflict).toBe(true)
    expect(latest.isStreamInteractionLocked).toBe(true)
    await act(async () => root.unmount())
    root = createRoot(container)
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(expect.any(String), {
      content: 'trailing draft',
      savedContent: 'first draft',
    })
    expect(mocks.save).toHaveBeenCalledTimes(1)
  })

  it('persists a dirty draft on unmount when the agent lock arrives before the first stream chunk', async () => {
    await render()
    await edit('local not yet persisted')
    isAgentEditing = true
    await render()
    expect(latest.isStreamInteractionLocked).toBe(true)
    await act(async () => root.unmount())
    root = createRoot(container)
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(expect.any(String), {
      content: 'local not yet persisted',
      savedContent: 'original',
    })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('preserves and persists a dirty local draft when an agent stream starts', async () => {
    await render()
    await edit('local unsaved')
    streamingContent = 'agent partial'
    await render()
    expect(latest.content).toBe('local unsaved')
    expect(latest.hasConflict).toBe(true)
    expect(latest.isStreamInteractionLocked).toBe(true)
    await advance()
    expect(mocks.save).not.toHaveBeenCalled()
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(expect.any(String), {
      content: 'local unsaved',
      savedContent: 'original',
    })
    await act(async () => {
      await expect(latest.reloadLatestContent()).rejects.toThrow('Wait for the agent edit')
    })
    expect(mocks.reload).not.toHaveBeenCalled()
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = 'agent final'
    streamingContent = undefined
    await render()
    expect(latest.content).toBe('local unsaved')
    expect(latest.hasConflict).toBe(true)
    expect(latest.isStreamInteractionLocked).toBe(false)
    mocks.reload.mockResolvedValueOnce({ content: 'agent final', file })
    await act(async () => latest.reloadLatestContent())
    expect(latest.content).toBe('agent final')
    expect(latest.hasConflict).toBe(false)
  })

  it('sends the original content version even when metadata advances before bytes arrive', async () => {
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = undefined
    await render()
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'local', expectedUpdatedAt: V1 })
    )
  })

  it('retains both versions and pauses saves when dirty content receives a remote update', async () => {
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = 'remote'
    await render()
    expect(latest.content).toBe('local')
    expect(latest.hasConflict).toBe(true)
    expect(latest.isDirty).toBe(true)
    expect(latest.saveStatus).toBe('error')
    await edit('local continuing')
    await advance()
    await act(async () => latest.saveImmediately())
    expect(mocks.save).not.toHaveBeenCalled()
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(expect.any(String), {
      content: 'local continuing',
      savedContent: 'original',
    })
  })

  it('does not retry a rejected CAS on typing, manual save, or unmount', async () => {
    mocks.save.mockRejectedValue(
      new ApiClientError({ status: 409, message: 'File changed', body: {} })
    )
    await render()
    await edit('local')
    await act(async () => latest.saveImmediately())
    expect(latest.hasConflict).toBe(true)
    await edit('local newer')
    await advance(5000)
    await act(async () => latest.saveImmediately())
    await act(async () => root.unmount())
    root = createRoot(container)
    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ content: 'local newer' })
    )
  })

  it('keeps an unversioned remote conflict paused after an in-flight save succeeds', async () => {
    const pending = Promise.withResolvers<{ success: boolean; file: WorkspaceFileRecord }>()
    mocks.save.mockReturnValueOnce(pending.promise)
    await render()
    await edit('local saved')
    let saving: Promise<void> | undefined
    act(() => {
      saving = latest.saveImmediately()
    })
    await edit('local trailing')
    file = { ...FILE, key: 'unknown-version', contentUpdatedAt: null }
    mocks.query.content = 'remote'
    await render()
    expect(latest.hasConflict).toBe(true)
    await act(async () => {
      pending.resolve({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
      await saving
    })
    expect(latest.hasConflict).toBe(true)
    expect(latest.content).toBe('local trailing')
    await advance()
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenCalledTimes(1)
    file = { ...FILE, key: 'immutable-v3', contentUpdatedAt: new Date(V3) }
    mocks.reload.mockResolvedValueOnce({ content: 'latest remote', file })
    await act(async () => latest.reloadLatestContent())
    expect(latest.hasConflict).toBe(false)
    await edit('resolved')
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V3 }))
  })

  it('uses the successful response token for trailing edits before the file-list refetch', async () => {
    const pending = Promise.withResolvers<{ success: boolean; file: WorkspaceFileRecord }>()
    mocks.save.mockReturnValueOnce(pending.promise)
    await render()
    await edit('first')
    let saving: Promise<void> | undefined
    act(() => {
      saving = latest.saveImmediately()
    })
    await edit('second')
    await act(async () => {
      pending.resolve({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
      await saving
    })
    await advance(700)
    expect(mocks.save).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ content: 'second', expectedUpdatedAt: V2 })
    )
    expect(latest.content).toBe('second')
  })

  it('preserves the draft on reload failure, then accepts explicitly reloaded bytes and their token', async () => {
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = 'remote'
    await render()
    mocks.reload.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      await expect(latest.reloadLatestContent()).rejects.toThrow('offline')
    })
    expect(latest.content).toBe('local')
    expect(latest.hasConflict).toBe(true)
    mocks.reload.mockResolvedValueOnce({
      content: 'latest remote',
      file: { ...FILE, key: 'immutable-v3', contentUpdatedAt: new Date(V3) },
    })
    await act(async () => latest.reloadLatestContent())
    expect(latest.content).toBe('latest remote')
    expect(latest.hasConflict).toBe(false)
    expect(latest.isDirty).toBe(false)
    expect(latest.acceptedBaselineContent).toBe('latest remote')
    await edit('resolved')
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ expectedUpdatedAt: V3 }))
  })

  it('does not undo a deliberate reload when an older save acknowledgement arrives afterward', async () => {
    const pending = Promise.withResolvers<{ success: boolean; file: WorkspaceFileRecord }>()
    mocks.save.mockReturnValueOnce(pending.promise)
    await render()
    await edit('local saved')
    let saving: Promise<void> | undefined
    act(() => {
      saving = latest.saveImmediately()
    })
    file = { ...FILE, key: 'immutable-v3', contentUpdatedAt: new Date(V3) }
    mocks.query.content = 'latest remote'
    await render()
    expect(latest.hasConflict).toBe(true)
    mocks.reload.mockResolvedValueOnce({ content: 'latest remote', file })
    await act(async () => latest.reloadLatestContent())
    await act(async () => {
      pending.resolve({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
      await saving
    })
    await advance(5000)
    expect(latest.content).toBe('latest remote')
    expect(latest.isDirty).toBe(false)
    expect(mocks.save).toHaveBeenCalledTimes(1)
    await edit('resolved')
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V3 }))
  })

  it('preserves edits made while a conflict reload is pending', async () => {
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = 'remote'
    await render()
    const pending = Promise.withResolvers<{ content: string; file: WorkspaceFileRecord }>()
    mocks.reload.mockReturnValueOnce(pending.promise)
    let reloading: Promise<void> | undefined
    act(() => {
      reloading = latest.reloadLatestContent()
    })
    await edit('local newer')
    await act(async () => {
      pending.resolve({ content: 'remote', file })
      await expect(reloading).rejects.toThrow('Draft changed while reloading')
    })
    expect(latest.content).toBe('local newer')
    expect(latest.hasConflict).toBe(true)
  })

  it('does not re-enter conflict when a rejected older save arrives after explicit reload', async () => {
    const pending = Promise.withResolvers<{ success: boolean; file: WorkspaceFileRecord }>()
    mocks.save.mockReturnValueOnce(pending.promise)
    await render()
    await edit('local')
    let saving: Promise<void> | undefined
    act(() => {
      saving = latest.saveImmediately()
    })
    file = { ...FILE, key: 'immutable-v3', contentUpdatedAt: new Date(V3) }
    mocks.query.content = 'latest remote'
    await render()
    mocks.reload.mockResolvedValueOnce({ content: 'latest remote', file })
    await act(async () => latest.reloadLatestContent())
    await act(async () => {
      pending.reject(new ApiClientError({ status: 409, message: 'File changed', body: {} }))
      await saving
    })
    expect(latest.content).toBe('latest remote')
    expect(latest.hasConflict).toBe(false)
    expect(latest.isDirty).toBe(false)
    await edit('resolved')
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedUpdatedAt: V3 }))
  })
})

describe('stored text encoding', () => {
  it('keeps the byte order mark on saves made before the saved file is read back', async () => {
    mocks.query.encoding = 'utf-8-bom'
    await render()
    await edit('first')
    await act(async () => latest.saveImmediately())
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = undefined
    mocks.query.encoding = undefined
    await render()
    await advance()
    await edit('second')
    await act(async () => latest.saveImmediately())
    expect(mocks.save.mock.calls.map(([body]) => body.content)).toEqual([
      '\uFEFFfirst',
      '\uFEFFsecond',
    ])
  })

  it('downloads a draft with the byte order mark of the file it was edited from', async () => {
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return 'blob:draft'
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    mocks.query.encoding = 'utf-8-bom'
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.content = 'remote'
    mocks.query.encoding = 'utf-8'
    await render()
    act(() => latest.downloadDraft())
    expect(blobs[0].size).toBe(new TextEncoder().encode('\uFEFFlocal').length)
  })

  it('saves with the encoding of the version a reload accepted', async () => {
    await render()
    await edit('local')
    mocks.reload.mockResolvedValueOnce({
      content: 'latest',
      encoding: 'utf-8-bom',
      file: { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) },
    })
    await act(async () => latest.reloadLatestContent())
    await edit('resolved')
    await act(async () => latest.saveImmediately())
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ content: '\uFEFFresolved' }))
  })

  it('never writes a file that is not UTF-8', async () => {
    mocks.query.encoding = 'unsupported'
    await render()
    await edit('edited')
    await advance()
    await act(async () => latest.saveImmediately())
    await act(async () => root.unmount())
    root = createRoot(container)
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it.each(['original', 'earlier'])(
    'recovers a local draft of "%s" for download after the file stops being UTF-8',
    async (savedContent) => {
      mocks.query.encoding = 'unsupported'
      idbKeyvalMockFns.mockGet.mockResolvedValue({ content: 'unsaved draft', savedContent })
      await render()
      await advance()
      expect(latest.content).toBe('unsaved draft')
      expect(latest.hasConflict).toBe(true)
      expect(mocks.save).not.toHaveBeenCalled()
    }
  )

  it('keeps a draft recoverable when the file is replaced by the same text in another encoding', async () => {
    await render()
    await edit('local')
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    mocks.query.encoding = 'unsupported'
    await render()
    await advance()
    expect(latest.content).toBe('local')
    expect(latest.hasConflict).toBe(true)
    expect(mocks.save).not.toHaveBeenCalled()
    expect(idbKeyvalMockFns.mockSet).toHaveBeenCalledWith(expect.any(String), {
      content: 'local',
      savedContent: 'original',
    })
  })

  it('shows streamed content without the byte order mark a patch carries', async () => {
    streamingContent = '\uFEFF{"a":1}'
    await render()
    await advance()
    expect(latest.content).toBe('{"a":1}')
  })

  describe('a file only its own reader changed', () => {
    it('opens clean when the stored draft already reached the file', async () => {
      idbKeyvalMockFns.mockGet.mockResolvedValue({
        content: 'original',
        savedContent: 'before the save',
      })
      await render()
      await advance(0)
      expect(latest.hasConflict).toBe(false)
      expect(latest.isDirty).toBe(false)
      expect(idbKeyvalMockFns.mockDel).toHaveBeenCalled()
    })

    it('restores a draft typed while the save that reached the file was in flight', async () => {
      idbKeyvalMockFns.mockGet.mockResolvedValue({
        content: 'original and more',
        savedContent: 'before the save',
        submittedContent: 'original',
      })
      await render()
      await advance(0)
      expect(latest.hasConflict).toBe(false)
      expect(latest.content).toBe('original and more')
      expect(latest.isDirty).toBe(true)
    })

    it('stores the draft against the latest save when typing outlives it', async () => {
      let resolveSave: (result: { success: boolean; file: WorkspaceFileRecord }) => void = () => {}
      mocks.save.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSave = resolve
        })
      )
      await render()
      await edit('first')
      let saving: Promise<void> | undefined
      act(() => {
        saving = latest.saveImmediately()
      })
      await edit('first and more')
      await advance(400)
      await act(async () => {
        resolveSave({ success: true, file: { ...FILE, contentUpdatedAt: new Date(V2) } })
        await saving
      })
      await advance(400)
      expect(idbKeyvalMockFns.mockSet).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ content: 'first and more', savedContent: 'first' })
      )
    })

    it('settles when the save it flushed on leaving arrives after the draft is restored', async () => {
      idbKeyvalMockFns.mockGet.mockResolvedValue({ content: 'my edit', savedContent: 'original' })
      await render()
      await advance(0)
      expect(latest.content).toBe('my edit')
      file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
      mocks.query.content = 'my edit'
      await render()
      expect(latest.hasConflict).toBe(false)
      expect(latest.isDirty).toBe(false)
    })

    it('settles a refused save once the file turns out to hold the same text', async () => {
      mocks.save.mockRejectedValueOnce(
        new ApiClientError({ status: 409, message: 'File changed', body: {} })
      )
      await render()
      await edit('my edit')
      await act(async () => latest.saveImmediately())
      expect(latest.hasConflict).toBe(true)
      file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
      mocks.query.content = 'my edit'
      await render()
      await advance(5000)
      expect(latest.hasConflict).toBe(false)
      expect(latest.isDirty).toBe(false)
      expect(latest.saveStatus).toBe('idle')
      expect(mocks.save).toHaveBeenCalledTimes(1)
    })

    it('saves again when a refused save only met a newer version of the text it started from', async () => {
      mocks.save.mockRejectedValueOnce(
        new ApiClientError({ status: 409, message: 'File changed', body: {} })
      )
      await render()
      await edit('my edit')
      await act(async () => latest.saveImmediately())
      expect(latest.hasConflict).toBe(true)
      file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
      await render()
      expect(latest.hasConflict).toBe(false)
      await advance(5000)
      expect(mocks.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'my edit', expectedUpdatedAt: V2 })
      )
    })

    it('keeps typing when the saved bytes come back in their normalized form', async () => {
      await render()
      await edit('* item')
      await act(async () => latest.saveImmediately())
      await edit('* item two')
      file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
      mocks.query.content = '- item'
      await render()
      expect(latest.hasConflict).toBe(false)
      expect(latest.content).toBe('* item two')
    })
  })

  it('keeps a recovered draft in conflict when the newer file is written again unchanged', async () => {
    idbKeyvalMockFns.mockGet.mockResolvedValue({ content: 'my draft', savedContent: 'long gone' })
    await render()
    await advance(0)
    expect(latest.hasConflict).toBe(true)
    file = { ...FILE, key: 'immutable-v2', contentUpdatedAt: new Date(V2) }
    await render()
    await advance(5000)
    expect(latest.hasConflict).toBe(true)
    expect(latest.content).toBe('my draft')
    expect(mocks.save).not.toHaveBeenCalled()
  })
})
