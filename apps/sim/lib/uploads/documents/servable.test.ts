import type { Principal } from '@sim/auth/principal'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  readWorkspaceFileContentMock,
  readWorkspaceFileContentMockFns,
} from '@sim/testing/mocks/read-workspace-file-content.mock'
import {
  readWorkspaceFileMetadataMock,
  readWorkspaceFileMetadataMockFns,
} from '@sim/testing/mocks/read-workspace-file-metadata.mock'
import { remoteSandboxMock, remoteSandboxMockFns } from '@sim/testing/mocks/remote-sandbox.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockLoadCompiledDoc,
  mockLoadPublishedCompiledDoc,
  mockPublishCompiledDocArtifact,
  mockRunSandboxTask,
  mockStoreCompiledDoc,
} = vi.hoisted(() => ({
  mockLoadCompiledDoc: vi.fn(),
  mockLoadPublishedCompiledDoc: vi.fn(),
  mockPublishCompiledDocArtifact: vi.fn(),
  mockRunSandboxTask: vi.fn(),
  mockStoreCompiledDoc: vi.fn(),
}))

vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)
vi.mock('@/lib/execution/languages', () => ({
  CodeLanguage: { javascript: 'javascript', python: 'python' },
}))
vi.mock('@/lib/execution/sandbox/run-task', () => ({
  runSandboxTask: mockRunSandboxTask,
}))
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-content',
  () => readWorkspaceFileContentMock
)
vi.mock(
  '@/lib/workspace-files/application/read-workspace-file-metadata',
  () => readWorkspaceFileMetadataMock
)
vi.mock('@/lib/uploads/documents/compiled-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/uploads/documents/compiled-store')>()),
  loadCompiledDoc: mockLoadCompiledDoc,
  loadPublishedCompiledDoc: mockLoadPublishedCompiledDoc,
  publishCompiledDocArtifact: mockPublishCompiledDocArtifact,
  storeCompiledDoc: mockStoreCompiledDoc,
}))

import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  compileDoc,
  resolveServableDoc,
  resolveServableDocBytes,
} from '@/lib/uploads/documents/compile'
import { DocCompileUserError } from '@/lib/uploads/documents/compile-error'

const { mockExecuteInSandbox } = remoteSandboxMockFns
const { mockReadWorkspaceFileContent } = readWorkspaceFileContentMockFns
const { mockReadWorkspaceFileMetadata } = readWorkspaceFileMetadataMockFns

const WORKSPACE_ID = '550e8400-e29b-41d4-a716-446655440000'
const FILE_PRINCIPAL = createSessionPrincipal()
const PDF_MAGIC = Buffer.from('%PDF-1.7\n...binary...')
const LEGACY_PDF_SOURCE = Buffer.from('pdf.addPage();', 'utf-8')
const PDF_SOURCE = Buffer.from('from reportlab.pdfgen import canvas\n# generates a PDF', 'utf-8')
const XLSX_SOURCE = Buffer.from('from openpyxl import Workbook\n# generates an xlsx', 'utf-8')

function referencedFileSource(count: number): Buffer {
  return Buffer.from(
    Array.from({ length: count }, (_, index) => `getFileBase64('file-${index}')`).join('\n'),
    'utf-8'
  )
}

afterAll(resetEnvFlagsMock)

describe('resolveServableDocBytes', () => {
  beforeEach(() => {
    setEnvFlags({ isDocSandboxEnabled: true })
    mockLoadPublishedCompiledDoc.mockResolvedValue(null)
  })

  it.each(['authenticated', 'public', 'compile'] as const)(
    'serves a retained JavaScript PDF through %s resolution using its source MIME',
    async (surface) => {
      const source = "const note = `It's fine`;\n// getFileBase64('example-only')\npdf.addPage();"
      const artifact = Buffer.from('%PDF-retained-javascript')
      mockLoadCompiledDoc.mockResolvedValue(artifact)

      const resolved =
        surface === 'public'
          ? await resolveServableDoc(WORKSPACE_ID, Buffer.from(source), 'retained.pdf', {
              sourceMime: 'text/x-pdflibjs',
            })
          : surface === 'compile'
            ? await compileDoc({
                source,
                fileName: 'retained.pdf',
                workspaceId: WORKSPACE_ID,
                filePrincipal: FILE_PRINCIPAL,
                sourceMime: 'text/x-pdflibjs',
              })
            : await resolveServableDocBytes({
                rawBuffer: Buffer.from(source),
                fileName: 'retained.pdf',
                workspaceId: WORKSPACE_ID,
                reader: () => FILE_PRINCIPAL,
                sourceMime: 'text/x-pdflibjs',
              })

      expect(resolved).toMatchObject({ buffer: artifact, contentType: 'application/pdf' })
      if ('dependsOnReferencedFiles' in resolved)
        expect(resolved.dependsOnReferencedFiles).toBe(false)
    }
  )

  it('passes through a real binary PDF (carries the %PDF magic) without an artifact lookup', async () => {
    const result = await resolveServableDocBytes({
      rawBuffer: PDF_MAGIC,
      fileName: 'uploaded.pdf',
      workspaceId: WORKSPACE_ID,
      reader: () => null,
    })

    expect(result.buffer).toBe(PDF_MAGIC)
    expect(result.contentType).toBe('application/pdf')
    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
  })

  it('lazily rebuilds a legacy referenced-file document under its dependency-bound key', async () => {
    const source = Buffer.from(`image = await getFileBase64('reference-1')`, 'utf-8')
    const contentUpdatedAt = new Date('2026-08-05T01:00:00.000Z')
    const record = {
      id: 'reference-1',
      workspaceId: WORKSPACE_ID,
      name: 'reference.png',
      key: `workspace/${WORKSPACE_ID}/reference.png`,
      path: '/api/files/serve/reference.png',
      size: 10,
      type: 'image/png',
      uploadedBy: 'user-1',
      uploadedAt: contentUpdatedAt,
      updatedAt: contentUpdatedAt,
      contentUpdatedAt,
      storageContext: 'workspace' as const,
    }
    mockReadWorkspaceFileMetadata.mockResolvedValue({ file: record, share: null })
    mockLoadCompiledDoc.mockResolvedValue(null)
    mockReadWorkspaceFileContent.mockResolvedValue({
      file: record,
      content: Buffer.from('image-bytes'),
    })
    mockExecuteInSandbox.mockResolvedValue({
      exportedFileContent: Buffer.from('%PDF-rebuilt').toString('base64'),
    })

    const result = await resolveServableDocBytes({
      rawBuffer: source,
      fileName: 'report.pdf',
      workspaceId: WORKSPACE_ID,
      reader: () => FILE_PRINCIPAL,
    })

    expect(result).toMatchObject({
      buffer: Buffer.from('%PDF-rebuilt'),
      contentType: 'application/pdf',
      dependsOnReferencedFiles: true,
      contributingFiles: [
        {
          fileId: 'reference-1',
          key: `workspace/${WORKSPACE_ID}/reference.png`,
          context: 'workspace',
          contentUpdatedAt,
        },
      ],
    })
    expect(mockReadWorkspaceFileContent).toHaveBeenCalledWith({
      principal: FILE_PRINCIPAL,
      input: {
        fileId: 'reference-1',
        assertedWorkspaceId: WORKSPACE_ID,
        maxBytes: 25 * 1024 * 1024,
      },
    })
    expect(mockExecuteInSandbox).toHaveBeenCalledTimes(1)
    expect(mockStoreCompiledDoc).toHaveBeenCalledWith(
      WORKSPACE_ID,
      source.toString('utf-8'),
      'pdf',
      'application/pdf',
      Buffer.from('%PDF-rebuilt'),
      expect.stringContaining('reference-1')
    )
  })

  it('keeps an existing public referenced document available through its legacy artifact', async () => {
    const source = Buffer.from(`image = await getFileBase64('reference-1')`, 'utf-8')
    const legacyArtifact = Buffer.from('%PDF-legacy')
    mockLoadCompiledDoc.mockResolvedValue(legacyArtifact)

    await expect(resolveServableDoc(WORKSPACE_ID, source, 'report.pdf')).resolves.toEqual({
      kind: 'artifact',
      buffer: legacyArtifact,
      contentType: 'application/pdf',
    })
    expect(mockLoadCompiledDoc).toHaveBeenCalledWith(
      WORKSPACE_ID,
      source.toString('utf-8'),
      'pdf',
      undefined,
      { maxBytes: undefined, signal: undefined }
    )
    expect(mockReadWorkspaceFileMetadata).not.toHaveBeenCalled()
    expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    expect(mockStoreCompiledDoc).not.toHaveBeenCalled()
  })

  it('serves the dependency-bound artifact published by an authorized compile', async () => {
    const source = Buffer.from(`image = await getFileBase64('reference-1')`, 'utf-8')
    const publishedArtifact = Buffer.from('%PDF-published')
    mockLoadPublishedCompiledDoc.mockResolvedValue(publishedArtifact)

    await expect(resolveServableDoc(WORKSPACE_ID, source, 'report.pdf')).resolves.toEqual({
      kind: 'artifact',
      buffer: publishedArtifact,
      contentType: 'application/pdf',
    })
    expect(mockLoadPublishedCompiledDoc).toHaveBeenCalledWith(
      WORKSPACE_ID,
      source.toString('utf-8'),
      'pdf',
      { maxBytes: undefined, signal: undefined }
    )
    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
    expect(mockReadWorkspaceFileMetadata).not.toHaveBeenCalled()
  })

  it('requires a reader for a document that references other files', async () => {
    const source = Buffer.from(`image = await getFileBase64('reference-1')`, 'utf-8')
    mockLoadPublishedCompiledDoc.mockResolvedValue(Buffer.from('%PDF-published'))

    await expect(
      resolveServableDocBytes({
        rawBuffer: source,
        fileName: 'report.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => null,
      })
    ).rejects.toThrow(
      'Referenced document resolution requires an authorized workspace file principal'
    )
    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
  })

  it('serves a legacy artifact with more than 20 references without resolving files', async () => {
    const source = referencedFileSource(21)
    const legacyArtifact = Buffer.from('%PDF-legacy')
    mockLoadCompiledDoc.mockResolvedValue(legacyArtifact)

    await expect(resolveServableDoc(WORKSPACE_ID, source, 'report.pdf')).resolves.toEqual({
      kind: 'artifact',
      buffer: legacyArtifact,
      contentType: 'application/pdf',
    })
    expect(mockReadWorkspaceFileMetadata).not.toHaveBeenCalled()
    expect(mockLoadCompiledDoc).toHaveBeenCalledWith(
      WORKSPACE_ID,
      source.toString('utf-8'),
      'pdf',
      undefined,
      { maxBytes: undefined, signal: undefined }
    )
    expect(mockExecuteInSandbox).not.toHaveBeenCalled()
  })

  it('throws DocCompileUserError when a generated doc artifact is not ready (E2B regime)', async () => {
    mockLoadCompiledDoc.mockResolvedValue(null)
    setEnvFlags({ isDocSandboxEnabled: true })

    await expect(
      resolveServableDocBytes({
        rawBuffer: PDF_SOURCE,
        fileName: 'report.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => null,
      })
    ).rejects.toBeInstanceOf(DocCompileUserError)

    expect(mockRunSandboxTask).not.toHaveBeenCalled()
  })

  it('does not couple isolated-vm compile success to durable artifact storage', async () => {
    mockLoadCompiledDoc.mockResolvedValue(null)
    setEnvFlags({ isDocSandboxEnabled: false })
    const compiled = Buffer.from('%PDF-isolated-vm-binary')
    mockRunSandboxTask.mockResolvedValue(compiled)

    await expect(
      resolveServableDocBytes({
        rawBuffer: LEGACY_PDF_SOURCE,
        fileName: 'report.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => null,
      })
    ).resolves.toEqual({
      buffer: compiled,
      contentType: 'application/pdf',
      // The isolated-VM path, but this source references nothing and the compile touched
      // nothing — so it stays cacheable. The flag tracks dependency, not which backend ran.
      dependsOnReferencedFiles: false,
    })
    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
    expect(mockStoreCompiledDoc).not.toHaveBeenCalled()
  })

  it('reports a reference dependency when the isolated-VM broker reads a workspace file', async () => {
    /**
     * The file id is only known at run time, so the static reference scan finds nothing and only
     * the broker access marks the build as dependent. Missing that is what let a
     * versioned request take a one-year immutable lifetime for bytes that change when the
     * referenced file changes.
     */
    const compiled = Buffer.from('%PDF-broker-read')
    const contributor = {
      fileId: 'broker-reference-1',
      key: 'workspace/workspace-1/broker-reference-1.png',
      context: 'workspace' as const,
      contentUpdatedAt: new Date('2026-08-07T01:00:00.000Z'),
    }
    setEnvFlags({ isDocSandboxEnabled: false })
    mockRunSandboxTask.mockImplementationOnce((...args: unknown[]) => {
      const options = args[2] as {
        onWorkspaceFileAccess?: (identity: typeof contributor) => void
      }
      options.onWorkspaceFileAccess?.(contributor)
      return Promise.resolve(compiled)
    })

    const result = await resolveServableDocBytes({
      rawBuffer: Buffer.from('const logo = await getFileBase64(ids[0])'),
      fileName: 'report.pdf',
      workspaceId: WORKSPACE_ID,
      reader: () => FILE_PRINCIPAL,
    })

    expect(result.dependsOnReferencedFiles).toBe(true)
  })

  it('compiles a document that reads no other file without naming its reader', async () => {
    setEnvFlags({ isDocSandboxEnabled: false })
    const compiled = Buffer.from('%PDF-plain')
    mockRunSandboxTask.mockResolvedValueOnce(compiled)

    await expect(
      resolveServableDocBytes({
        rawBuffer: Buffer.from('const title = "Quarterly report"'),
        fileName: 'plain.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => {
          throw new Error('run origin unavailable')
        },
      })
    ).resolves.toMatchObject({ buffer: compiled, dependsOnReferencedFiles: false })
  })

  it('serves a cached build only to a reader of the files it was built from', async () => {
    const source = 'const logo = await getFileBase64(ids[0])'
    const compiled = Buffer.from('%PDF-cached-with-contributor')
    const contentUpdatedAt = new Date('2026-08-06T01:00:00.000Z')
    const contributor = {
      fileId: 'reference-cache-1',
      key: 'workspace/workspace-1/reference-cache-1.png',
      context: 'workspace' as const,
      contentUpdatedAt,
    }
    setEnvFlags({ isDocSandboxEnabled: false })
    mockRunSandboxTask.mockImplementationOnce((...args: unknown[]) => {
      const options = args[2] as {
        onWorkspaceFileAccess?: (identity: typeof contributor) => void
      }
      options.onWorkspaceFileAccess?.(contributor)
      return Promise.resolve(compiled)
    })
    mockRunSandboxTask.mockRejectedValue(new Error('requires a principal'))
    mockReadWorkspaceFileMetadata.mockImplementation(async ({ principal }) => {
      if (principal !== FILE_PRINCIPAL) throw new OrchestrationError('forbidden', 'Not a member')
      return { file: { id: contributor.fileId, ...contributor, updatedAt: contentUpdatedAt } }
    })
    const readAs = (principal: Principal | null) =>
      resolveServableDocBytes({
        rawBuffer: Buffer.from(source),
        fileName: 'report.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => principal,
      })
    const served = {
      buffer: compiled,
      contentType: 'application/pdf',
      dependsOnReferencedFiles: true,
      contributingFiles: [contributor],
    }

    await expect(readAs(FILE_PRINCIPAL)).resolves.toEqual(served)
    await expect(readAs(FILE_PRINCIPAL)).resolves.toEqual(served)
    expect(mockRunSandboxTask).toHaveBeenCalledTimes(1)
    await expect(readAs(createSessionPrincipal({ userId: 'outsider' }))).rejects.toThrow(
      'Not a member'
    )
    await expect(readAs(null)).rejects.toThrow('requires a principal')
  })

  it('keeps the isolated-vm fallback for referenced documents when E2B is disabled', async () => {
    const source = Buffer.from(`const image = getFileBase64('reference-1')`, 'utf-8')
    setEnvFlags({ isDocSandboxEnabled: false })
    mockLoadCompiledDoc.mockResolvedValue(null)
    const compiled = Buffer.from('%PDF-isolated-vm-referenced')
    mockRunSandboxTask.mockResolvedValue(compiled)

    const result = await resolveServableDocBytes({
      rawBuffer: source,
      fileName: 'report.pdf',
      workspaceId: WORKSPACE_ID,
      reader: () => null,
    })

    expect(result).toEqual({
      buffer: compiled,
      contentType: 'application/pdf',
      dependsOnReferencedFiles: true,
    })
    expect(mockExecuteInSandbox).not.toHaveBeenCalled()
    expect(mockRunSandboxTask).toHaveBeenCalledWith(
      'pdf-generate',
      { code: source.toString('utf-8'), workspaceId: WORKSPACE_ID },
      expect.objectContaining({})
    )
    expect(mockReadWorkspaceFileMetadata).not.toHaveBeenCalled()
    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
    expect(mockStoreCompiledDoc).not.toHaveBeenCalled()
  })

  it('does not apply the remote 20-reference staging limit to isolated-vm documents', async () => {
    const source = referencedFileSource(21)
    setEnvFlags({ isDocSandboxEnabled: false })
    const compiled = Buffer.from('%PDF-isolated-vm-many-references')
    mockRunSandboxTask.mockResolvedValue(compiled)

    await expect(
      resolveServableDocBytes({
        rawBuffer: source,
        fileName: 'report.pdf',
        workspaceId: WORKSPACE_ID,
        reader: () => null,
      })
    ).resolves.toEqual({
      buffer: compiled,
      contentType: 'application/pdf',
      dependsOnReferencedFiles: true,
    })
    expect(mockRunSandboxTask).toHaveBeenCalledTimes(1)
    expect(mockReadWorkspaceFileMetadata).not.toHaveBeenCalled()
    expect(mockStoreCompiledDoc).not.toHaveBeenCalled()
  })

  it('throws instead of returning XLSX source when there is no workspaceId', async () => {
    await expect(
      resolveServableDocBytes({
        rawBuffer: XLSX_SOURCE,
        fileName: 'sheet.xlsx',
        workspaceId: undefined,
        reader: () => null,
      })
    ).rejects.toBeInstanceOf(DocCompileUserError)

    expect(mockLoadCompiledDoc).not.toHaveBeenCalled()
    expect(mockRunSandboxTask).not.toHaveBeenCalled()
  })
})
