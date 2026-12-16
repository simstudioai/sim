/** @vitest-environment jsdom */

import { act, useEffect } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { FileViewer } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-viewer'
import type { PdfDocumentSource } from '@/app/workspace/[workspaceId]/files/components/file-viewer/pdf-viewer'

const { BROKEN_BYTE, pdfMounted } = vi.hoisted(() => ({ BROKEN_BYTE: 0, pdfMounted: vi.fn() }))

/** pdf.js needs a canvas and a worker; this stand-in shows the bytes and breaks on demand. */
vi.mock('@/app/workspace/[workspaceId]/files/components/file-viewer/pdf-viewer', () => ({
  PdfViewerCore: ({ source }: { source: PdfDocumentSource }) => {
    const byte = source.kind === 'buffer' ? new Uint8Array(source.buffer)[0] : undefined
    if (byte === BROKEN_BYTE) throw new Error('broken PDF')
    useEffect(() => {
      pdfMounted()
    }, [])
    return <p>page {byte}</p>
  },
}))
vi.mock('@/app/workspace/[workspaceId]/files/components/file-viewer/text-editor', () => ({
  TextEditor: () => null,
}))

const FILE: WorkspaceFileRecord = {
  id: 'file-1',
  workspaceId: 'ws-1',
  name: 'report.pdf',
  type: 'application/pdf',
  key: 'workspace/ws-1/report.pdf',
  path: '/report.pdf',
  size: 1,
  uploadedBy: 'user-1',
  uploadedAt: new Date('2026-09-03T20:00:00.000Z'),
  updatedAt: new Date('2026-09-03T20:00:00.000Z'),
  contentUpdatedAt: new Date('2026-09-03T20:00:00.000Z'),
}

let container: HTMLDivElement
let root: Root
let client: QueryClient
let servedByte: number
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  servedByte = 1
  fetchMock = vi.fn(async () => new Response(new Uint8Array([servedByte])))
  vi.stubGlobal('fetch', fetchMock)
  container = document.createElement('div')
  root = createRoot(container)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  focusManager.setFocused(undefined)
})

async function render(file: WorkspaceFileRecord, isAgentEditing?: boolean) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <FileViewer
          file={file}
          workspaceId='ws-1'
          canEdit={false}
          isAgentEditing={isAgentEditing}
        />
      </QueryClientProvider>
    )
  })
  await act(flushMacrotask)
}

async function refocus() {
  const before = fetchMock.mock.calls.length
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before))
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
  })
  await act(flushMacrotask)
}

describe('PDF preview on refocus', () => {
  it('stays mounted while the bytes are unchanged and shows new bytes when they change', async () => {
    await render(FILE)
    await vi.waitFor(() => expect(container.textContent).toBe('page 1'))

    await refocus()
    expect(pdfMounted).toHaveBeenCalledTimes(1)

    servedByte = 2
    await refocus()
    expect(container.textContent).toBe('page 2')
    expect(pdfMounted).toHaveBeenCalledTimes(2)
  })

  it('recovers from a render failure once the bytes change', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    servedByte = BROKEN_BYTE
    await render(FILE)
    await vi.waitFor(() => expect(container.textContent).toContain('broken PDF'))

    servedByte = 2
    await refocus()
    expect(container.textContent).toBe('page 2')
  })
})

describe('empty documents', () => {
  it.each(['report.pdf', 'report.docx', 'report.pptx', 'report.xlsx'])(
    'says %s has no data instead of loading forever',
    async (name) => {
      await render({ ...FILE, name, type: '', size: 0 })
      expect(container.textContent).toBe('No data to display')
    }
  )

  it.each([
    ['has no stored content yet', { ...FILE, size: 0, key: '' }, false],
    ['is being written by the agent', { ...FILE, size: 0 }, true],
  ])('keeps loading a document that %s', async (_name, file, isAgentEditing) => {
    await render(file, isAgentEditing)
    expect(container.textContent).not.toContain('No data to display')
  })
})
