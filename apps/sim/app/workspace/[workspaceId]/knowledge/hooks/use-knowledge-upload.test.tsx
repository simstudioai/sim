/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { reactQueryMock, reactQueryMockFns } from '@sim/testing/mocks/react-query.mock'
import { createRoot, type Root } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

const { mockUploadKnowledgeDocumentSession } = vi.hoisted(() => ({
  mockUploadKnowledgeDocumentSession: vi.fn(),
}))

vi.mock('@tanstack/react-query', () => reactQueryMock)

vi.mock('@/lib/uploads/client/session-upload', () => ({
  uploadKnowledgeDocumentSession: mockUploadKnowledgeDocumentSession,
}))

import { MULTI_FILE_UPLOAD_MAX_FILE_BYTES } from '@/lib/uploads/client/admission'
import { useKnowledgeUpload } from '@/app/workspace/[workspaceId]/knowledge/hooks/use-knowledge-upload'

const mockInvalidateQueries = reactQueryMockFns.mockQueryClient.invalidateQueries

interface HookHarness {
  result: () => ReturnType<typeof useKnowledgeUpload>
  unmount: () => void
}

function renderKnowledgeUploadHook(onError: ReturnType<typeof vi.fn>): HookHarness {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const root: Root = createRoot(document.createElement('div'))
  let latest: ReturnType<typeof useKnowledgeUpload>

  function Probe() {
    latest = useKnowledgeUpload({ workspaceId: 'workspace-1', onError })
    return null
  }

  act(() => root.render(<Probe />))
  return {
    result: () => latest,
    unmount: () => act(() => root.unmount()),
  }
}

function sizedFile(name: string, size: number): File {
  const file = new File([], name, { type: 'application/octet-stream' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

describe('useKnowledgeUpload admission', () => {
  it('rejects aggregate bytes before allocating upload progress or sessions', async () => {
    const onError = vi.fn()
    const { result, unmount } = renderKnowledgeUploadHook(onError)
    const files = Array.from({ length: 6 }, (_, index) =>
      sizedFile(`file-${index}.bin`, MULTI_FILE_UPLOAD_MAX_FILE_BYTES)
    )

    await act(async () => {
      await expect(result().uploadFiles(files, 'kb-1')).rejects.toMatchObject({
        code: 'UPLOAD_TOTAL_SIZE_EXCEEDED',
      })
    })

    expect(mockUploadKnowledgeDocumentSession).not.toHaveBeenCalled()
    expect(mockInvalidateQueries).not.toHaveBeenCalled()
    expect(result().isUploading).toBe(false)
    expect(result().uploadProgress).toEqual({
      stage: 'idle',
      filesCompleted: 0,
      totalFiles: 0,
    })
    expect(result().uploadError).toMatchObject({
      code: 'UPLOAD_TOTAL_SIZE_EXCEEDED',
      message: 'Select files totaling 500 MiB or less.',
    })
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'UPLOAD_TOTAL_SIZE_EXCEEDED' })
    )

    unmount()
  })
})

describe('useKnowledgeUpload partial failure', () => {
  it('names each file that failed and still refreshes the ones that uploaded', async () => {
    mockUploadKnowledgeDocumentSession.mockImplementation(async ({ file }: { file: File }) => {
      if (file.name !== 'good.pdf') throw new Error('Storage limit exceeded')
      return { id: 'doc-1' }
    })
    const { result, unmount } = renderKnowledgeUploadHook(vi.fn())
    const files = ['bad.pdf', 'good.pdf', 'worse.pdf'].map((name) => sizedFile(name, 10))

    await act(async () => {
      await expect(result().uploadFiles(files, 'kb-1')).rejects.toThrow(
        'Failed to upload 2 of 3 files: bad.pdf (Storage limit exceeded), worse.pdf (Storage limit exceeded)'
      )
    })

    expect(mockInvalidateQueries).toHaveBeenCalled()
    unmount()
  })
})
