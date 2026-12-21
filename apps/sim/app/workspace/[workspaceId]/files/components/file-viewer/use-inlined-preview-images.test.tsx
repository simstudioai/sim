/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from 'react'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useInlinedPreviewImages } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-inlined-preview-images'
import {
  createPublicFileContentSource,
  createWorkspaceFileContentSource,
  FileContentSourceProvider,
} from '@/hooks/use-file-content-source'

const PNG_BYTES = new Uint8Array([137, 80, 78, 71])

let container: HTMLDivElement
let root: Root
let output: string
let fetchMock: ReturnType<typeof vi.fn>

interface ProbeProps {
  content: string
}

function Probe({ content }: ProbeProps) {
  output = useInlinedPreviewImages(content)
  return null
}

async function render(content: string, wrap: (node: ReactNode) => ReactNode) {
  await act(async () => {
    root.render(wrap(<Probe content={content} />))
  })
  await settle()
}

/** The fetch, the blob read and the FileReader each settle on a later task. */
async function settle() {
  for (let task = 0; task < 10; task++) await act(async () => vi.advanceTimersByTimeAsync(1))
}

const inWorkspace = (node: ReactNode) => (
  <FileContentSourceProvider value={createWorkspaceFileContentSource('ws-1')}>
    {node}
  </FileContentSourceProvider>
)

/** A fetch response whose body is a jsdom `Blob`, which jsdom's `FileReader` accepts. */
function fakeResponse(contentType: string, body: Blob) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': contentType }),
    blob: async () => body,
  }
}

function requestedUrls(): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  container = document.createElement('div')
  root = createRoot(container)
  output = ''
  fetchMock = vi.fn(async () =>
    fakeResponse('image/png', new Blob([PNG_BYTES], { type: 'image/png' }))
  )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('useInlinedPreviewImages', () => {
  it('never requests a path that leaves the file route', async () => {
    await render(
      [
        '<img src="/api/files/view/../../other-route">',
        '<img src="/api/files/view/%2e%2e/%2e%2e/other-route">',
        '<img src="/api/files/view/..\\..\\other-route">',
      ].join(''),
      inWorkspace
    )

    expect(requestedUrls()).toEqual([])
  })

  it('never requests a file reference outside an image src', async () => {
    await render(
      '<script>const u = "/api/files/view/file-1"</script><a href="/api/files/view/file-2">x</a>',
      inWorkspace
    )

    expect(requestedUrls()).toEqual([])
    expect(output).toContain('"/api/files/view/file-1"')
  })

  it('asks only its own workspace for a file that a link places in another', async () => {
    await render(
      [
        '<img src="/workspace/ws-other/files/file-1">',
        '<img src="/api/files/serve/workspace%2Fws-other%2Fa.png">',
        '<img src="sim:file/file-2?workspace=ws-other">',
      ].join(''),
      inWorkspace
    )

    expect(requestedUrls()).toEqual([
      '/api/workspaces/ws-1/files/inline?fileId=file-1',
      '/api/workspaces/ws-1/files/inline?key=workspace%2Fws-other%2Fa.png',
      '/api/workspaces/ws-1/files/inline?fileId=file-2',
    ])
  })

  it('fetches a share page image through the token route only', async () => {
    const source = createPublicFileContentSource('tok', '/api/files/public/tok/content', {
      entityType: 'workspace',
      entityId: 'ws-1',
    })
    await render('<img src="/api/files/view/file-1">', (node) => (
      <FileContentSourceProvider value={source}>{node}</FileContentSourceProvider>
    ))

    expect(requestedUrls()).toEqual(['/api/files/public/tok/inline?fileId=file-1'])
    expect(output).toContain('src="data:image/png;base64,')
  })

  it('fetches a workspace image through the scoped inline route and inlines it', async () => {
    await render('<p>chart</p><img alt="c" src="/api/files/view/file-1">', inWorkspace)

    expect(requestedUrls()).toEqual(['/api/workspaces/ws-1/files/inline?fileId=file-1'])
    expect(output).toMatch(/<img alt="c" src="data:image\/png;base64,[^"]+">/)
  })

  it('does not inline a response that is not an image', async () => {
    fetchMock.mockResolvedValue(fakeResponse('application/json', new Blob(['{"a":1}'])))

    await render('<img src="/api/files/view/file-1">', inWorkspace)

    expect(output).toBe('<img src="/api/files/view/file-1">')
  })

  it('drops content-type parameters, which could close the src attribute', async () => {
    const type = 'image/png; x="><script>alert(1)</script>"'
    fetchMock.mockResolvedValue(fakeResponse(type, new Blob([PNG_BYTES], { type })))

    await render('<img src="/api/files/view/file-1">', inWorkspace)

    expect(output).toMatch(/^<img src="data:image\/png;base64,[^"]+">$/)
  })

  it('keeps one download going when the content changes before its bytes arrive', async () => {
    const body = createDeferred<Blob>()
    fetchMock.mockResolvedValue({
      ...fakeResponse('image/png', new Blob()),
      blob: () => body.promise,
    })

    await render('<img src="/api/files/view/file-1">', inWorkspace)
    body.resolve(new Blob([PNG_BYTES]))
    await render('<img src="/api/files/view/file-1"><p>more</p>', inWorkspace)

    expect(requestedUrls()).toHaveLength(1)
    expect(output).toMatch(/^<img src="data:image\/png;base64,[^"]+"><p>more<\/p>$/)
  })

  describe('after a temporary failure', () => {
    const failure = (status: number, headers?: HeadersInit) => ({
      ok: false,
      status,
      headers: new Headers(headers),
    })

    async function passRetryDelay() {
      await act(async () => vi.advanceTimersByTimeAsync(5_000))
      await settle()
    }

    it.each([429, 503])('loads the image of an unchanged page after a %i', async (status) => {
      fetchMock.mockResolvedValueOnce(failure(status))

      await render('<img src="/api/files/view/file-1">', inWorkspace)
      expect(requestedUrls()).toHaveLength(1)
      await passRetryDelay()

      expect(requestedUrls()).toHaveLength(2)
      expect(output).toContain('src="data:image/png;base64,')
    })

    it('gives up after three requests, until the content changes', async () => {
      fetchMock.mockResolvedValue(failure(503))

      await render('<img src="/api/files/view/file-1">', inWorkspace)
      for (let wait = 0; wait < 4; wait++) await passRetryDelay()
      expect(requestedUrls()).toHaveLength(3)

      await render('<img src="/api/files/view/file-1"><p>more</p>', inWorkspace)
      expect(requestedUrls()).toHaveLength(4)
    })

    it('does not retry sooner than a rate limit allows', async () => {
      fetchMock.mockResolvedValue(failure(429, { 'retry-after': '60' }))

      await render('<img src="/api/files/view/file-1">', inWorkspace)
      await passRetryDelay()

      expect(requestedUrls()).toHaveLength(1)
    })

    it('does not request an image twice when the content changes before its retry', async () => {
      fetchMock.mockResolvedValueOnce(failure(503))

      await render('<img src="/api/files/view/file-1">', inWorkspace)
      await render('<img src="/api/files/view/file-1"><p>more</p>', inWorkspace)
      expect(requestedUrls()).toHaveLength(1)
      await passRetryDelay()

      expect(requestedUrls()).toHaveLength(2)
    })

    it('cancels a pending retry when the preview closes', async () => {
      fetchMock.mockResolvedValue(failure(503))
      await render('<img src="/api/files/view/file-1">', inWorkspace)
      act(() => root.unmount())

      expect(requestedUrls()).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('requests nothing without a scoped content source', async () => {
    await render('<img src="/api/files/view/file-1">', (node) => node)

    expect(requestedUrls()).toEqual([])
  })
})
