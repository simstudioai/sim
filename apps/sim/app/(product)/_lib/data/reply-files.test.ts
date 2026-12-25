/**
 * @vitest-environment jsdom
 */
import { Blob as NodeBlob } from 'node:buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReplyFile } from '@/app/(product)/_lib/data/models/chat'
import { downloadReplyFile, replyFilePreview } from '@/app/(product)/_lib/data/reply-files'

const storedImage: ReplyFile = {
  id: 'file-image',
  name: 'generated.png',
  key: 'execution/generated.png',
  url: 'https://files.example.com/generated.png',
  detail: '3 Bytes',
  type: 'image/png',
}

const fetchMock = vi.fn<typeof fetch>()
const createObjectURL = vi.fn((_blob: Blob) => 'blob:download')
const downloadedNames: string[] = []

beforeEach(() => {
  downloadedNames.length = 0
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = vi.fn()
    }
  )
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloadedNames.push(this.download)
  })
})

describe('replyFilePreview', () => {
  it('shows a file with an unsafe URL through the serve route', () => {
    expect(replyFilePreview({ ...storedImage, url: 'javascript:alert(1)' })).toBe(
      '/api/files/serve/execution%2Fgenerated.png?context=execution'
    )
  })
})

describe('downloadReplyFile', () => {
  it.each(['s3', 'blob', 'gcs', 'local'])(
    'saves a stored %s file from the serve route, not from its stale URL',
    async (provider) => {
      fetchMock.mockResolvedValue(new Response('current stored bytes'))
      const key = `execution/workspace/workflow/run/${provider}.png`
      await downloadReplyFile({
        ...storedImage,
        key,
        url: 'https://files.example.com/expired?X-Amz-Expires=300',
      })
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        `/api/files/serve/${encodeURIComponent(key)}?context=execution`,
        { cache: 'no-store' }
      )
      expect(await createObjectURL.mock.lastCall?.[0].text()).toBe('current stored bytes')
      expect(downloadedNames).toEqual(['generated.png'])
    }
  )

  it.each(['', ' \t\n'].flatMap((url) => [false, true].map((stored) => ({ url, stored }))))(
    'never saves the chat page for a blank URL (%j)',
    async ({ url, stored }) => {
      if (stored) fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }))
      fetchMock.mockResolvedValue(new Response('<html>Chat page</html>'))
      const key = stored ? storedImage.key : 'url/external'
      await expect(downloadReplyFile({ ...storedImage, key, url })).rejects.toThrow()
      expect(fetchMock).toHaveBeenCalledTimes(stored ? 1 : 0)
      expect(downloadedNames).toEqual([])
    }
  )

  it.each([403, 404])(
    'does not retry a denied or deleted stored file through its old URL (%s)',
    async (status) => {
      fetchMock.mockResolvedValue(new Response(null, { status }))
      await expect(downloadReplyFile(storedImage)).rejects.toThrow()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(downloadedNames).toEqual([])
    }
  )

  it('refuses an unsafe external URL', async () => {
    const file = { ...storedImage, key: 'url/external', url: 'javascript:alert(1)' }
    await expect(downloadReplyFile(file)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(downloadedNames).toEqual([])
  })
})
