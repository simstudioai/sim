/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { ImagePreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/image-preview'
import { workspaceFilesKeys } from '@/hooks/queries/utils/workspace-file-keys'

const FILE = {
  id: 'file-1',
  workspaceId: 'ws-1',
  key: 'workspace/ws-1/old-photo.png',
  name: 'photo.png',
  type: 'image/png',
  size: 4,
  updatedAt: new Date(1000),
} as WorkspaceFileRecord

let container: HTMLDivElement
let root: Root
let storedFile: WorkspaceFileRecord

/** Renders the preview as the viewer does: from the live record, keyed by its storage key. */
function Viewer({ initial }: { initial: WorkspaceFileRecord }) {
  const { data } = useQuery({
    queryKey: workspaceFilesKeys.record('ws-1', initial.id),
    queryFn: async () => storedFile,
    initialData: initial,
    staleTime: Number.POSITIVE_INFINITY,
  })
  return <ImagePreview key={data.key} file={data} workspaceId='ws-1' />
}

function image() {
  return container.querySelector('img')
}

function requestsRendition() {
  return new URL(image()?.src ?? '', 'http://localhost').searchParams.get('preview') === '1'
}

async function render(file: WorkspaceFileRecord) {
  storedFile = file
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Viewer key={file.key} initial={file} />
      </QueryClientProvider>
    )
  })
}

async function failToLoad(probe: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(probe))
  await act(async () => {
    image()?.dispatchEvent(new Event('error'))
  })
  for (let task = 0; task < 3; task++) await act(flushMacrotask)
}

const storedBytes = async () => new Response('x', { status: 206 })

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
})

describe('ImagePreview', () => {
  it('follows a file whose storage key was replaced', async () => {
    await render(FILE)
    storedFile = { ...FILE, key: 'workspace/ws-1/new-photo.png' }

    await failToLoad(async () => new Response(null, { status: 404 }))

    expect(decodeURIComponent(image()?.src ?? '')).toContain('new-photo.png')
  })

  it.each([
    ['a refused read', async () => new Response(null, { status: 403 })],
    ['a network failure', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('reports %s as a fetch failure, not an unsupported format', async (_case, probe) => {
    await render(FILE)
    await failToLoad(storedBytes)
    await failToLoad(storedBytes)
    const unsupported = container.textContent

    await render({ ...FILE, key: 'workspace/ws-1/other-photo.png' })
    await failToLoad(probe)

    expect(image()).toBeNull()
    expect(container.textContent).not.toBe(unsupported)
  })

  it('retries undecodable bytes once as a rendition before calling them unsupported', async () => {
    await render(FILE)
    expect(requestsRendition()).toBe(false)

    await failToLoad(storedBytes)
    expect(requestsRendition()).toBe(true)

    await failToLoad(storedBytes)
    expect(image()).toBeNull()
  })

  it('asks for a rendition straight away when a HEIC was stored without its type', async () => {
    await render({ ...FILE, name: 'photo.heic', type: 'application/octet-stream' })

    expect(requestsRendition()).toBe(true)
  })
})
