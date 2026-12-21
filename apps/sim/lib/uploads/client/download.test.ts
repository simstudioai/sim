/** @vitest-environment jsdom */

import { apiClientRequestMock } from '@sim/testing/mocks/api-client-request.mock'
import { PASTE_LIMITS } from '@sim/utils/paste'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestJson, requestRaw } from '@/lib/api/client/request'
import {
  downloadWorkspaceFileUrlContract,
  exportWorkspaceFileSnapshotContract,
} from '@/lib/api/contracts/workspace-files'
import { type FileDownloadSource, triggerFileDownload } from '@/lib/uploads/client/download'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

const file: WorkspaceFileRecord = {
  id: 'file-1',
  workspaceId: 'workspace-1',
  name: 'document.md',
  key: 'stored-version',
  path: '/document.md',
  type: 'text/markdown',
  size: 4,
  uploadedBy: 'user-1',
  uploadedAt: new Date('2026-01-01T00:00:00Z'),
}

const fetchMock = vi.fn<typeof fetch>()
const createObjectURL = vi.fn((_blob: Blob) => 'blob:download')
const click = vi.fn()
let downloadedName = ''

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = vi.fn()
    }
  )
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    downloadedName = this.download
    click()
  })
  downloadedName = ''
  fetchMock.mockResolvedValue(new Response('stored'))
  vi.mocked(requestRaw).mockResolvedValue(new Response('snapshot'))
  vi.mocked(requestJson).mockResolvedValue({})
})

afterEach(() => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
})

function source(content = 'latest visible content'): FileDownloadSource {
  return { fileId: file.id, workspaceId: file.workspaceId, getContent: vi.fn(() => content) }
}

describe('file download snapshots', () => {
  it('downloads an oversized source draft directly instead of rejecting it or using stale storage', async () => {
    const content = '😀'.repeat(Math.floor(PASTE_LIMITS.RICH_MARKDOWN_BYTES / 4) + 1)
    await triggerFileDownload(file, source(content))
    expect(requestRaw).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    const blob = createObjectURL.mock.calls[0]![0]
    const reader = new FileReader()
    const read = new Promise<string>((resolve) => {
      reader.onload = () => resolve(reader.result as string)
    })
    reader.readAsText(blob)
    await vi.runAllTimersAsync()
    expect(await read).toBe(content)
    expect(downloadedName).toBe(file.name)
    expect(click).toHaveBeenCalledOnce()
  })
  it('still saves an oversized draft when recording it fails', async () => {
    vi.mocked(requestJson).mockRejectedValueOnce(new Error('offline'))
    await triggerFileDownload(file, source('x'.repeat(PASTE_LIMITS.RICH_MARKDOWN_BYTES + 1)))
    expect(click).toHaveBeenCalledOnce()
  })

  it.each(['latest local and peer text', ''])(
    'captures the mounted content immediately: %j',
    async (content) => {
      const mounted = source(content)
      const pending = Promise.withResolvers<Response>()
      vi.mocked(requestRaw).mockReturnValueOnce(pending.promise)
      const download = triggerFileDownload(file, mounted)
      expect(mounted.getContent).toHaveBeenCalledOnce()
      expect(requestRaw).toHaveBeenCalledExactlyOnceWith(
        exportWorkspaceFileSnapshotContract,
        { params: { id: file.workspaceId, fileId: file.id }, body: { content } },
        { cache: 'no-store' }
      )
      expect(fetchMock).not.toHaveBeenCalled()
      pending.resolve(new Response(content))
      await download
      expect(click).toHaveBeenCalledOnce()
      expect(downloadedName).toBe(file.name)
    }
  )

  it.each([{ fileId: 'another-file' }, { workspaceId: 'another-workspace' }])(
    'does not read another mounted document: %j',
    async (scope) => {
      const mounted = { ...source(), ...scope }
      await triggerFileDownload(file, mounted)
      expect(mounted.getContent).not.toHaveBeenCalled()
      expect(requestRaw).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledWith('/api/files/export/file-1', { cache: 'no-store' })
    }
  )

  it('does not send non-workspace storage to the workspace snapshot endpoint', async () => {
    const mounted = source()
    await triggerFileDownload({ ...file, storageContext: 'mothership' }, mounted)
    expect(mounted.getContent).not.toHaveBeenCalled()
    expect(requestRaw).not.toHaveBeenCalled()
  })

  it.each(['Access denied', 'Markdown snapshot is too large'])(
    'does not silently fall back to stale storage after snapshot failure: %s',
    async (message) => {
      vi.mocked(requestRaw).mockRejectedValueOnce(new Error(message))
      await expect(triggerFileDownload(file, source())).rejects.toThrow(message)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(click).not.toHaveBeenCalled()
    }
  )
})

describe('large file downloads', () => {
  const video: WorkspaceFileRecord = {
    ...file,
    name: 'clip.mp4',
    key: 'workspace/workspace-1/clip.mp4',
    type: 'video/mp4',
    size: 300_000_000,
  }
  let downloadedHref = ''

  beforeEach(() => {
    downloadedHref = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      downloadedHref = this.getAttribute('href') ?? ''
      downloadedName = this.download
      click()
    })
  })

  it('hands a file too large to hold in the tab to the browser instead of buffering it', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }))

    await triggerFileDownload(video)

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ headers: { Range: 'bytes=0-0' } })
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(downloadedHref).toMatch(/^\/api\/files\/serve\/workspace%2Fworkspace-1%2Fclip\.mp4\?/)
    expect(downloadedName).toBe('clip.mp4')
  })

  it('surfaces a refused download in place rather than starting one that fails', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))

    await expect(triggerFileDownload(video)).rejects.toThrow('Failed to download "clip.mp4"')
    expect(click).not.toHaveBeenCalled()
  })

  it.each([
    ['a large file', 300_000_000],
    ['a small file', 1024],
  ])('reads no bytes of %s when the audited download is refused', async (_label, size) => {
    vi.mocked(requestJson).mockRejectedValueOnce(new Error('Access denied'))

    await expect(triggerFileDownload({ ...video, size })).rejects.toThrow('Access denied')

    expect(requestJson).toHaveBeenCalledWith(downloadWorkspaceFileUrlContract, {
      params: { id: video.workspaceId, fileId: video.id },
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
  })

  it('keeps fetching a file small enough to hold, so a rejection still surfaces as an error', async () => {
    await triggerFileDownload({ ...video, size: 1024 })

    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('headers')
    expect(createObjectURL).toHaveBeenCalledOnce()
  })

  it.each([
    ['a generated document', { name: 'report.pdf', type: 'text/x-pdflibjs' }],
    ['a page recorded as one', { name: 'guide', type: 'text/x-sim-page' }],
    ['an .html page', { name: 'guide.html', type: 'text/html' }],
  ])(
    'keeps fetching %s, which the server renders before it can be served',
    async (_label, kind) => {
      await triggerFileDownload({ ...video, ...kind })

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('headers')
      expect(createObjectURL).toHaveBeenCalledOnce()
    }
  )
})
