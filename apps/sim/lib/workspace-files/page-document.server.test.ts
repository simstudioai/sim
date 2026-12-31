import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import { describe, expect, it, vi } from 'vitest'

const { mockRenderSimPageDocument } = vi.hoisted(() => ({
  mockRenderSimPageDocument: vi.fn(),
}))

vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)

vi.mock('@/lib/workspace-files/page-document', () => ({
  renderSimPageDocument: mockRenderSimPageDocument,
}))

import {
  collectSimPageFileReferences,
  renderSimPageDocumentWithAssets,
  renderSimPageDocumentWithContributors,
} from '@/lib/workspace-files/page-document.server'

const mockReadContent = readWorkspaceFileContentMockFns.mockReadWorkspaceFileContent
const WORKSPACE_ID = 'ws-1'
const PRINCIPAL = createSessionPrincipal()
const OPTIONS = { workspaceId: WORKSPACE_ID, reader: () => PRINCIPAL }
const MB = 1024 * 1024

function imageRecord(id: string, size: number) {
  return {
    id,
    key: `workspace/${WORKSPACE_ID}/${id}.png`,
    storageContext: 'workspace',
    workspaceId: WORKSPACE_ID,
    type: 'image/png',
    size,
    contentUpdatedAt: new Date('2026-01-01T00:00:00Z'),
  }
}

/** Serves `bytes(id)` as the authorized read does: by file ID, or a refusal. */
function serveImages(bytes: (id: string) => Buffer) {
  mockReadContent.mockImplementation(async ({ input }: { input: { fileId: string } }) => ({
    file: imageRecord(input.fileId, 1024),
    content: bytes(input.fileId),
  }))
}

function documentReferencing(ids: string[]) {
  return ids.map((id) => `<img src="/api/files/view/${id}">`).join('')
}

describe('renderSimPageDocumentWithAssets memory bounds', () => {
  it('charges the budget by delivered bytes, not by what the metadata claimed', async () => {
    // Every row claims to be tiny; the objects are 8MB each. The budget must still
    // stop at 32MB — planning off the recorded size would admit all six.
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    mockRenderSimPageDocument.mockReturnValue(documentReferencing(ids))
    serveImages(() => Buffer.alloc(8 * MB))

    const html = await renderSimPageDocumentWithAssets('source', OPTIONS)

    expect(mockReadContent).toHaveBeenCalledTimes(4)
    // The images past the budget keep their URL reference rather than failing the render.
    expect(html).toContain('src="/api/files/view/e"')
    expect(html).toContain('src="/api/files/view/f"')
  })

  it('offers each download only what the budget has left', async () => {
    mockRenderSimPageDocument.mockReturnValue(documentReferencing(['a', 'b']))
    serveImages(() => Buffer.alloc(30 * MB))

    await renderSimPageDocumentWithAssets('source', OPTIONS)

    expect(mockReadContent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ input: expect.objectContaining({ maxBytes: 8 * MB }) })
    )
    // 30MB delivered leaves 2MB, which is below the per-image limit and becomes the cap.
    expect(mockReadContent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ input: expect.objectContaining({ maxBytes: 2 * MB }) })
    )
  })

  it('keeps the URL reference when a capped download rejects', async () => {
    mockRenderSimPageDocument.mockReturnValue(documentReferencing(['big']))
    mockReadContent.mockRejectedValue(new Error('storage download exceeds maximum size'))

    const html = await renderSimPageDocumentWithAssets('source', OPTIONS)

    expect(html).toContain('src="/api/files/view/big"')
  })

  it('reads each image as the reader within the page workspace, and keeps the rest as URLs', async () => {
    mockRenderSimPageDocument.mockReturnValue(documentReferencing(['mine', 'refused']))
    serveImages((id) => {
      if (id === 'refused') throw new Error('File not found')
      return Buffer.from('png-bytes')
    })

    const html = await renderSimPageDocumentWithAssets('source', OPTIONS)

    expect(mockReadContent).toHaveBeenCalledWith({
      principal: PRINCIPAL,
      input: { fileId: 'refused', assertedWorkspaceId: WORKSPACE_ID, maxBytes: 8 * MB },
    })
    expect(html).toContain(`data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`)
    expect(html).toContain('src="/api/files/view/refused"')
  })
})

describe('rendered page contributors', () => {
  it('reports only the canonical revisions whose bytes were embedded', async () => {
    mockRenderSimPageDocument.mockReturnValue(
      documentReferencing(['mine', 'failed', 'chat-upload', 'test-file', 'mine'])
    )
    const record = imageRecord('mine', 5)
    /** How the authorized read marks a file outside the workspace's own Files. */
    const markers: Record<string, object> = {
      'chat-upload': { storageContext: 'mothership', vfsNamespace: 'uploads' },
      'test-file': { storageContext: undefined, vfsNamespace: 'tests' },
    }
    mockReadContent.mockImplementation(async ({ input }: { input: { fileId: string } }) => {
      if (input.fileId === 'failed') throw new Error('unavailable')
      return {
        file: { ...imageRecord(input.fileId, 5), ...markers[input.fileId] },
        content: Buffer.from('image'),
      }
    })

    const rendered = await renderSimPageDocumentWithContributors('source', OPTIONS)

    expect(rendered.contributingFiles).toEqual([
      {
        fileId: record.id,
        key: record.key,
        context: 'workspace',
        contentUpdatedAt: record.contentUpdatedAt,
      },
    ])
    expect(rendered.html).toContain('data:image/png;base64,aW1hZ2U=')
    expect(rendered.html).toContain('/api/files/view/failed')
    expect(rendered.html).toContain('/api/files/view/chat-upload')
    expect(rendered.html).toContain('/api/files/view/test-file')
    expect(mockReadContent).toHaveBeenCalledTimes(4)
  })

  it('charges repeated image occurrences against the rendered byte budget', async () => {
    const source = documentReferencing(Array<string>(12).fill('image'))
    mockRenderSimPageDocument.mockReturnValue(source)
    serveImages(() => Buffer.alloc(8 * MB))

    const rendered = await renderSimPageDocumentWithContributors('source', OPTIONS)

    expect(mockReadContent).toHaveBeenCalledTimes(1)
    expect(rendered.html.length).toBeLessThanOrEqual(source.length + Math.ceil((32 * MB * 4) / 3))
    expect(rendered.html).toContain('/api/files/view/image')
    expect(rendered.contributingFiles).toHaveLength(1)
  })
})

describe('collectSimPageFileReferences', () => {
  it('scans an image source whose quote never closes in linear time', () => {
    expectLinearGrowth((n) => {
      const html = `<div src="${'/api/files/view/'.repeat(n)}`
      return () => collectSimPageFileReferences(html)
    }, 1000)
  })
})
