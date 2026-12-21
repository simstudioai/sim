import type { PersonalApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import { createMockRequest, hybridAuthMockFns } from '@sim/testing'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { fileParsersMock, fileParsersMockFns } from '@sim/testing/mocks/file-parsers.mock'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { publicSharesMock } from '@sim/testing/mocks/public-shares.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import {
  uploadsMetadataMock,
  uploadsMetadataMockFns,
} from '@sim/testing/mocks/uploads-metadata.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceFileManagerMock,
  workspaceFileManagerMockFns,
} from '@sim/testing/mocks/workspace-file-manager.mock'
import {
  workspaceFileSecretProvenanceMock,
  workspaceFileSecretProvenanceMockFns,
} from '@sim/testing/mocks/workspace-file-secret-provenance.mock'
import {
  workspaceFilesListMock,
  workspaceFilesListMockFns,
} from '@sim/testing/mocks/workspace-files-list.mock'
import { workspaceUploadsMock } from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isSupportedFileType, parseBuffer } from '@/lib/file-parsers'
import { CsvParser } from '@/lib/file-parsers/csv-parser'
import { FileParserError } from '@/lib/file-parsers/errors'
import { XlsxParser } from '@/lib/file-parsers/xlsx-parser'
import { extractIndexText } from '@/lib/workspace-files/search/extract'

const {
  mockDecompressArchiveBufferToWorkspaceFiles,
  mockEnsureWorkspaceFileFolderPath,
  mockListWorkspaceFileFolders,
  mockCreateWorkspaceFileFolder,
  mockUpdateWorkspaceFileFolder,
  mockDeleteWorkspaceFileFolder,
  mockRestoreWorkspaceFileFolder,
  mockMoveWorkspaceFileItems,
  mockEditWorkspaceFileContent,
} = vi.hoisted(() => ({
  mockDecompressArchiveBufferToWorkspaceFiles: vi.fn(),
  mockEnsureWorkspaceFileFolderPath: vi.fn(),
  mockListWorkspaceFileFolders: vi.fn(),
  mockCreateWorkspaceFileFolder: vi.fn(),
  mockUpdateWorkspaceFileFolder: vi.fn(),
  mockDeleteWorkspaceFileFolder: vi.fn(),
  mockRestoreWorkspaceFileFolder: vi.fn(),
  mockMoveWorkspaceFileItems: vi.fn(),
  mockEditWorkspaceFileContent: vi.fn(),
}))

vi.mock('@/lib/uploads/archive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/uploads/archive')>()
  return {
    ...actual,
    decompressArchiveBufferToWorkspaceFiles: (...args: unknown[]) =>
      mockDecompressArchiveBufferToWorkspaceFiles(...args),
  }
})

vi.mock('@/lib/file-parsers', () => fileParsersMock)

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)

vi.mock('@/lib/public-shares/manager', () => publicSharesMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/uploads/contexts/workspace/file-manager', () => workspaceFileManagerMock)

vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)

vi.mock('@/lib/workspace-files/application/folders', () => ({
  ensureWorkspaceFileFolderPathOperation: {
    execute: (...args: unknown[]) => mockEnsureWorkspaceFileFolderPath(...args),
  },
  listWorkspaceFileFoldersOperation: {
    execute: (...args: unknown[]) => mockListWorkspaceFileFolders(...args),
  },
  createWorkspaceFileFolderOperation: {
    execute: (...args: unknown[]) => mockCreateWorkspaceFileFolder(...args),
  },
  updateWorkspaceFileFolderOperation: {
    execute: (...args: unknown[]) => mockUpdateWorkspaceFileFolder(...args),
  },
  deleteWorkspaceFileFolderOperation: {
    execute: (...args: unknown[]) => mockDeleteWorkspaceFileFolder(...args),
  },
  restoreWorkspaceFileFolderOperation: {
    execute: (...args: unknown[]) => mockRestoreWorkspaceFileFolder(...args),
  },
}))

vi.mock('@/lib/workspace-files/application/edit-workspace-file-content', () => ({
  editWorkspaceFileContent: {
    execute: (...args: unknown[]) => mockEditWorkspaceFileContent(...args),
  },
}))

vi.mock('@/lib/workspace-files/application/list-workspace-files', () => workspaceFilesListMock)

vi.mock('@/lib/workspace-files/application/move-workspace-file-items', () => ({
  moveWorkspaceFileItemsOperation: {
    execute: (...args: unknown[]) => mockMoveWorkspaceFileItems(...args),
  },
}))

vi.mock(
  '@/lib/uploads/contexts/workspace/file-secret-provenance',
  () => workspaceFileSecretProvenanceMock
)

vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

const { mockAssertActiveWorkspaceAccess } = permissionsMockFns
const { mockListWorkspaceFilesInFolderScope, mockQueryWorkspaceFilePage } =
  workspaceFilesListMockFns

fileParsersMockFns.mockIsSupportedFileType.mockImplementation(() => false)
const { mockDownloadFileFromStorage, mockDownloadServableFileFromStorage } = fileUtilsServerMockFns
const {
  mockFetchWorkspaceFileBuffer,
  mockGetWorkspaceFile,
  mockGetWorkspaceFileByName,
  mockGetWorkspaceFileVersionsByKey,
  mockGetWorkspaceFileWithCurrentVersion,
  mockLoadActiveWorkspaceContext,
  mockLoadActiveWorkspaceFileContext,
  mockResolveWorkspaceFileReference,
  mockUpdateWorkspaceFileContent,
  mockUploadWorkspaceFile,
} = workspaceFileManagerMockFns
const { mockGetBoundWorkspaceFileSecretProvenance } = workspaceFileSecretProvenanceMockFns
const { mockResolveEffectiveWorkspacePermission } = workspaceAuthzMockFns
const { mockGetFileMetadataByKey } = uploadsMetadataMockFns
const { mockVerifyFileAccess } = filesAuthorizationMockFns

/** The versioned read is the same row plus the number the metadata surface reports. */
mockGetWorkspaceFileWithCurrentVersion.mockImplementation(async (...args: unknown[]) => {
  const file = await mockGetWorkspaceFile(...args)
  return file ? { ...file, currentVersion: 1 } : file
})
/** Folder rows are numbered from the same fixtures, keyed by the id the listing returned. */
mockGetWorkspaceFileVersionsByKey.mockImplementation(
  async (workspaceId: string, fileIds: string[]) => {
    const entries = await Promise.all(
      fileIds.map(async (id) => {
        const file = await mockGetWorkspaceFile(workspaceId, id)
        return file ? ([id, { key: file.key, currentVersion: 1 }] as const) : null
      })
    )
    return new Map(entries.filter((entry) => entry !== null))
  }
)

import { fileManageBodySchema } from '@/lib/api/contracts/tools/file'
import { executeFileTool } from '@/lib/internal/file/execute-tool'
import { executeFileManageOperation } from '@/lib/internal/file/operations'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'
import { FileConflictError } from '@/lib/uploads/contexts/workspace'
import { createWorkspaceFileDelegatedPrincipal } from '@/lib/workspace-files/application/delegated-principal'

async function POST(request: Request): Promise<Response> {
  const parsed = fileManageBodySchema.safeParse(await request.json())
  if (!parsed.success) {
    return Response.json(
      { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid request data' },
      { status: 400 }
    )
  }
  const workspaceId = parsed.data.workspaceId || 'workspace-1'
  return executeFileManageOperation(parsed.data, {
    principal: createWorkspaceFileDelegatedPrincipal({
      serviceId: 'executor',
      subjectUserId: 'user-1',
      workspaceId,
      delegationId: 'test-file-operation',
    }),
    workspaceId,
    attributedUserId: 'user-1',
    fileAccessUserId: 'user-1',
    workflowId: 'workflow-1',
    headers: request.headers,
    requestId: 'request-1',
    signal: request.signal,
  })
}

const PRIVATE_REQUEST_HEADER = {
  'x-sim-request-private-tool-metadata': 'resolved-secret-provenance-v1',
}
const PRIVATE_SECRET_PROVENANCE_HEADER = {
  'x-sim-private-secret-provenance': 'private-secret-provenance-bundle-v1',
}
const CONTENT_UPDATED_AT = new Date('2026-08-04T00:00:00.000Z')

function workspaceFile(id: string, ownerUserId = 'user-1') {
  return {
    id,
    workspaceId: 'workspace-1',
    name: `${id}.txt`,
    key: `workspace/workspace-1/${id}.txt`,
    path: `/api/files/serve/${id}`,
    size: id.length,
    type: 'text/plain',
    uploadedBy: ownerUserId,
    uploadedAt: CONTENT_UPDATED_AT,
    updatedAt: CONTENT_UPDATED_AT,
    contentUpdatedAt: CONTENT_UPDATED_AT,
  }
}

function actorlessDeploymentPrincipal(workspaceId = 'workspace-1') {
  return {
    kind: 'delegated' as const,
    serviceId: 'executor' as const,
    workspaceId,
    delegationId: 'delegation-1',
    audience: 'sim:workspace-files',
    issuedAt: new Date(Date.now() - 1_000),
    expiresAt: new Date(Date.now() + 60_000),
    delegationContext: {
      kind: 'workflow_execution' as const,
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      principal: {
        kind: 'system' as const,
        serviceId: 'schedule' as const,
        workspaceId,
        workflowId: 'workflow-1',
      },
      currentWorkflow: {
        workflowId: 'workflow-1',
        mode: 'deployment' as const,
        deploymentVersionId: 'deployment-1',
      },
    },
  }
}

/*
 * The folder path exists in three places — the block's params, the contract, and
 * the operation — and only the two ends were tested. A rebase dropped folder
 * expansion out of the middle, and every unit test stayed green while a
 * folder-only read failed with "File is required". These cover the middle.
 */
describe('file manage folder wiring', () => {
  const FOLDER_ROW = {
    id: 'folder-reports',
    parentId: null,
    name: 'Reports',
    path: 'Reports',
    createdAt: CONTENT_UPDATED_AT,
    updatedAt: CONTENT_UPDATED_AT,
  }

  beforeEach(() => {
    hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
      success: true,
      userId: 'user-1',
      authType: 'internal_jwt',
    })
    mockAssertActiveWorkspaceAccess.mockResolvedValue(undefined)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'user-1',
    })
    mockVerifyFileAccess.mockResolvedValue(true)
    mockGetWorkspaceFile.mockImplementation(async (_ws: string, fileId: string) =>
      fileId.includes('.') ? null : workspaceFile(fileId)
    )
    mockGetWorkspaceFileByName.mockResolvedValue(null)
    mockLoadActiveWorkspaceFileContext.mockImplementation(async (fileId: string) => ({
      fileId,
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'user-1',
    }))
    mockListWorkspaceFileFolders.mockResolvedValue({ folders: [FOLDER_ROW] })
    mockListWorkspaceFilesInFolderScope.mockResolvedValue({
      files: [
        { ...workspaceFile('file-in-folder'), folderId: 'folder-reports' },
        { ...workspaceFile('file-at-root'), folderId: null },
      ],
      truncated: false,
    })
    mockQueryWorkspaceFilePage.mockResolvedValue({
      files: [
        { ...workspaceFile('file-in-folder'), folderId: 'folder-reports' },
        { ...workspaceFile('file-at-root'), folderId: null },
      ],
      nextKeys: null,
    })
    mockEnsureWorkspaceFileFolderPath.mockImplementation(
      async ({ input }: { input: { pathSegments: string[] } }) => ({
        folderId: input.pathSegments.length === 0 ? null : 'folder-reports',
        createdFolderIds: [],
      })
    )
    mockUploadWorkspaceFile.mockResolvedValue({
      id: 'new-file',
      name: 'new.txt',
      key: 'workspace/workspace-1/new.txt',
      url: '/api/files/serve/new-file',
    })
    mockResolveWorkspaceFileReference.mockImplementation(
      async (_workspaceId: string, reference: string) => workspaceFile(reference)
    )
    mockFetchWorkspaceFileBuffer.mockResolvedValue(Buffer.from('before'))
    mockUpdateWorkspaceFileContent.mockResolvedValue({ file: workspaceFile('file-1') })
    mockEditWorkspaceFileContent.mockResolvedValue({
      file: workspaceFile('file-in-folder'),
      lineCount: 4,
    })
  })

  describe('direct callers through the File handler and existing application policies', () => {
    const caller = createPersonalApiKeyPrincipal()

    function directCall(
      toolId: string,
      input: unknown,
      callerPrincipal: PersonalApiKeyPrincipal | SessionPrincipal = caller
    ): InternalToolOperationCall {
      return {
        toolId,
        input,
        headers: new Headers(),
        requestId: 'direct-file-policy',
        context: { workflowId: '', workspaceId: 'workspace-1', callerPrincipal },
      }
    }

    it('conceals a canonical file in another workspace before loading its content', async () => {
      mockLoadActiveWorkspaceFileContext.mockResolvedValue({
        fileId: 'other-file',
        workspaceId: 'workspace-2',
        workspaceOrganizationId: null,
        allowPersonalApiKeys: true,
        billedAccountUserId: 'other-owner',
      })
      const response = await executeFileTool(
        directCall('file_read', { operation: 'read', fileId: 'other-file' })
      )
      expect(response.status).toBe(404)
      expect(mockGetWorkspaceFile).not.toHaveBeenCalled()
      expect(mockFetchWorkspaceFileBuffer).not.toHaveBeenCalled()
    })

    it('preserves the existing write-role requirement for a read-only direct caller', async () => {
      mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
      const response = await executeFileTool(
        directCall('file_write', {
          operation: 'write',
          fileName: 'new.txt',
          content: 'new content',
        })
      )
      expect(response.status).toBe(403)
      expect(mockUploadWorkspaceFile).not.toHaveBeenCalled()
      expect(mockUpdateWorkspaceFileContent).not.toHaveBeenCalled()
    })
  })

  /*
   * A per-user memory tree is exactly where a name collides: `self.md` exists
   * under every user's folder. These pin that the folder is what disambiguates
   * it, and that an ambiguous name is refused rather than resolved arbitrarily.
   */
  describe('editing a named file inside a folder', () => {
    const MEMORY_FOLDERS = [
      { ...FOLDER_ROW, id: 'memory', name: 'memory', path: 'memory' },
      { ...FOLDER_ROW, id: 'user-a', parentId: 'memory', name: 'user-a', path: 'memory/user-a' },
      {
        ...FOLDER_ROW,
        id: 'user-a-people',
        parentId: 'user-a',
        name: 'people',
        path: 'memory/user-a/people',
      },
      { ...FOLDER_ROW, id: 'user-b', parentId: 'memory', name: 'user-b', path: 'memory/user-b' },
    ]

    const MEMORY_FILES = [
      { ...workspaceFile('a-self'), name: 'self.md', folderId: 'user-a' },
      { ...workspaceFile('a-people-self'), name: 'self.md', folderId: 'user-a-people' },
      { ...workspaceFile('b-self'), name: 'self.md', folderId: 'user-b' },
    ]

    beforeEach(() => {
      mockListWorkspaceFileFolders.mockResolvedValue({ folders: MEMORY_FOLDERS })
      mockQueryWorkspaceFilePage.mockImplementation(
        async ({
          input,
        }: {
          input: {
            folderScope?: { folderIds: Set<string>; includeRootItems: boolean }
            fileId?: string
            name?: string
          }
        }) => ({
          files: MEMORY_FILES.filter(
            (file) =>
              (!input.folderScope ||
                (file.folderId
                  ? input.folderScope.folderIds.has(file.folderId)
                  : input.folderScope.includeRootItems)) &&
              (input.fileId === undefined || file.id === input.fileId) &&
              (input.name === undefined || file.name === input.name)
          ),
          nextKeys: null,
        })
      )
    })

    it('resolves a name inside its folder rather than workspace-wide', async () => {
      const response = await POST(
        createMockRequest('POST', {
          operation: 'edit',
          workspaceId: 'workspace-1',
          fileName: 'self.md',
          folderPath: '/memory/user-a',
          includeSubfolders: false,
          mode: 'search_replace',
          search: 'old',
          content: 'new',
        })
      )

      expect(response.status).toBe(200)
      expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith('workspace-1', 'a-self', {
        includeOwnedFiles: true,
      })
    })

    it('refuses an ambiguous name instead of editing an arbitrary file', async () => {
      const response = await POST(
        createMockRequest('POST', {
          operation: 'edit',
          workspaceId: 'workspace-1',
          fileName: 'self.md',
          folderPath: '/memory/user-a',
          mode: 'search_replace',
          search: 'old',
          content: 'new',
        })
      )

      const body = await response.json()
      expect(body.success).toBe(false)
      expect(String(body.error)).toContain('a-self')
      expect(String(body.error)).toContain('a-people-self')
      expect(mockEditWorkspaceFileContent).not.toHaveBeenCalled()
    })

    it("never reaches a sibling user's file of the same name", async () => {
      await POST(
        createMockRequest('POST', {
          operation: 'edit',
          workspaceId: 'workspace-1',
          fileName: 'self.md',
          folderPath: '/memory/user-a',
          includeSubfolders: false,
          mode: 'search_replace',
          search: 'old',
          content: 'new',
        })
      )

      expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith('workspace-1', 'a-self', {
        includeOwnedFiles: true,
      })
    })
  })

  it('expands a folder-only read instead of rejecting it', async () => {
    const response = await POST(
      createMockRequest('POST', {
        operation: 'read',
        workspaceId: 'workspace-1',
        folderPaths: ['/Reports'],
      })
    )

    expect(response.status).not.toBe(400)
    expect(mockListWorkspaceFilesInFolderScope).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ folderPaths: ['/Reports'], limit: 5000 }),
      })
    )
  })

  it('refuses a folder that does not exist rather than reading nothing', async () => {
    mockListWorkspaceFilesInFolderScope.mockRejectedValueOnce(
      new OrchestrationError('not_found', 'Folder not found: /Nope')
    )
    const response = await POST(
      createMockRequest('POST', {
        operation: 'read',
        workspaceId: 'workspace-1',
        folderPaths: ['/Nope'],
      })
    )
    const body = await response.json()

    expect(body.success).toBe(false)
    expect(String(body.error)).toContain('Folder not found')
  })

  it('refuses a folder expansion above the file-selection limit', async () => {
    mockListWorkspaceFilesInFolderScope.mockResolvedValueOnce({ files: [], truncated: true })

    const response = await POST(
      createMockRequest('POST', {
        operation: 'read',
        workspaceId: 'workspace-1',
        folderPaths: ['/Reports'],
      })
    )

    expect(response.status).toBe(413)
    expect(String((await response.json()).error)).toContain('more than 5000 files')
  })

  it('writes into the folder it was given, not the workspace root', async () => {
    await POST(
      createMockRequest('POST', {
        operation: 'write',
        workspaceId: 'workspace-1',
        fileName: 'notes.md',
        folderPath: '/Reports',
        content: 'hello',
      })
    )

    expect(mockEnsureWorkspaceFileFolderPath).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ pathSegments: ['Reports'] }) })
    )
  })

  /*
   * The case that motivated this: two files share a name in different folders,
   * and a typed name alone resolves to the oldest match anywhere. The folder is
   * the only thing telling them apart.
   */
  it('appends to the file in the chosen folder, not a same-named file elsewhere', async () => {
    mockQueryWorkspaceFilePage.mockResolvedValue({
      files: [
        { ...workspaceFile('notes-in-reports'), name: 'notes.md', folderId: 'folder-reports' },
      ],
      nextKeys: null,
    })
    await POST(
      createMockRequest('POST', {
        operation: 'append',
        workspaceId: 'workspace-1',
        fileName: 'notes.md',
        folderPath: '/Reports',
        content: 'more',
      })
    )

    expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith(
      'workspace-1',
      'notes-in-reports',
      { includeOwnedFiles: true }
    )
  })

  it.each([
    ['Latin-1', Buffer.from('caf\u00e9', 'latin1')],
    ['UTF-16 without a byte order mark', Buffer.from('coffee', 'utf16le')],
  ])('refuses to append to a %s file, leaving it unchanged', async (_encoding, stored) => {
    mockResolveWorkspaceFileReference.mockResolvedValue(workspaceFile('file-1'))
    mockFetchWorkspaceFileBuffer.mockResolvedValue(stored)

    const response = await POST(
      createMockRequest('POST', {
        operation: 'append',
        workspaceId: 'workspace-1',
        fileName: 'file-1.txt',
        content: 'more',
      })
    )

    expect(response.status).toBe(400)
    expect(mockUpdateWorkspaceFileContent).not.toHaveBeenCalled()
  })

  it('keeps appending text that holds a NUL character to the same file', async () => {
    let stored: Buffer = Buffer.from('started\n')
    mockResolveWorkspaceFileReference.mockResolvedValue(workspaceFile('file-1'))
    mockFetchWorkspaceFileBuffer.mockImplementation(async () => stored)
    mockUpdateWorkspaceFileContent.mockImplementation(async (...args: unknown[]) => {
      stored = args[3] as Buffer
      return { file: workspaceFile('file-1') }
    })

    for (let run = 0; run < 3; run++) {
      const response = await POST(
        createMockRequest('POST', {
          operation: 'append',
          workspaceId: 'workspace-1',
          fileName: 'file-1.txt',
          content: 'order\0paid\n',
        })
      )
      expect(response.status).toBe(200)
    }

    expect(stored.toString()).toBe(`started\n${'order\0paid\n'.repeat(3)}`)
  })

  it('resolves a named file in a folder too large to list in one selection', async () => {
    mockListWorkspaceFilesInFolderScope.mockResolvedValue({ files: [], truncated: true })
    mockQueryWorkspaceFilePage.mockResolvedValue({
      files: [
        { ...workspaceFile('notes-in-reports'), name: 'notes.md', folderId: 'folder-reports' },
      ],
      nextKeys: null,
    })

    const response = await POST(
      createMockRequest('POST', {
        operation: 'append',
        workspaceId: 'workspace-1',
        fileName: 'notes.md',
        folderPath: '/Reports',
        content: 'more',
      })
    )

    expect(response.status).not.toBe(413)
    expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith(
      'workspace-1',
      'notes-in-reports',
      { includeOwnedFiles: true }
    )
  })

  /*
   * A folder genuinely named `Q3/Q4` is one level, but the joined reference the
   * overwrite lookup used re-read it as two — so the existing file was never
   * found and the write landed as a duplicate beside it.
   */
  it('overwrites inside a folder whose name contains a slash', async () => {
    mockListWorkspaceFileFolders.mockResolvedValue({
      folders: [
        {
          id: 'folder-slashy',
          parentId: null,
          name: 'Q3/Q4',
          path: 'Q3\\/Q4',
          createdAt: CONTENT_UPDATED_AT,
          updatedAt: CONTENT_UPDATED_AT,
        },
      ],
    })
    mockGetWorkspaceFileByName.mockResolvedValue({
      ...workspaceFile('existing-in-slashy'),
      name: 'notes.md',
      folderId: 'folder-slashy',
    })
    mockEnsureWorkspaceFileFolderPath.mockResolvedValue({
      folderId: 'folder-slashy',
      createdFolderIds: [],
    })

    await POST(
      createMockRequest('POST', {
        operation: 'write',
        workspaceId: 'workspace-1',
        fileName: 'notes.md',
        folderPath: '/Q3%2FQ4',
        content: 'hello',
        overwrite: true,
      })
    )

    expect(mockGetWorkspaceFileByName).toHaveBeenCalledWith('workspace-1', 'notes.md', {
      folderId: 'folder-slashy',
    })
    expect(mockListWorkspaceFilesInFolderScope).not.toHaveBeenCalled()
  })

  it('reports a bounded directory listing as truncated when more files exist', async () => {
    mockQueryWorkspaceFilePage.mockResolvedValueOnce({ files: [], nextKeys: ['cursor'] })

    const response = await POST(
      createMockRequest('POST', { operation: 'list', workspaceId: 'workspace-1' })
    )

    expect(response.status).toBe(200)
    expect((await response.json()).data.truncated).toBe(true)
    expect(mockQueryWorkspaceFilePage).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          folderScope: {
            folderIds: new Set<string>(),
            includeRootItems: true,
          },
          limit: 200,
        }),
      })
    )
  })

  it('fills a recursive page from shallower files before deeper files', async () => {
    mockListWorkspaceFileFolders.mockResolvedValue({ folders: [FOLDER_ROW] })
    mockQueryWorkspaceFilePage.mockImplementation(
      async ({ input }: { input: { folderScope: { includeRootItems: boolean } } }) =>
        input.folderScope.includeRootItems
          ? {
              files: [{ ...workspaceFile('root-z'), name: 'z.txt', folderId: null }],
              nextKeys: null,
            }
          : {
              files: [{ ...workspaceFile('nested-a'), name: 'a.txt', folderId: 'folder-reports' }],
              nextKeys: null,
            }
    )

    const response = await POST(
      createMockRequest('POST', {
        operation: 'list',
        workspaceId: 'workspace-1',
        recursive: true,
        limit: 2,
      })
    )
    const body = await response.json()

    expect(body.data.entries.map((entry: { name: string }) => entry.name)).toEqual([
      'Reports',
      'z.txt',
    ])
    expect(body.data.truncated).toBe(true)
    expect(mockQueryWorkspaceFilePage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        input: expect.objectContaining({
          folderScope: { folderIds: new Set<string>(), includeRootItems: true },
        }),
      })
    )
    expect(mockQueryWorkspaceFilePage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        input: expect.objectContaining({
          folderScope: {
            folderIds: new Set<string>(['folder-reports']),
            includeRootItems: false,
          },
          limit: 1,
        }),
      })
    )
  })
})

describe('file manage operations', () => {
  beforeEach(() => {
    mockGetFileMetadataByKey.mockResolvedValue(null)
    hybridAuthMockFns.mockCheckInternalAuth.mockResolvedValue({
      success: true,
      userId: 'user-1',
      authType: 'internal_jwt',
    })
    mockAssertActiveWorkspaceAccess.mockResolvedValue(undefined)
    mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    mockVerifyFileAccess.mockResolvedValue(true)
    mockGetWorkspaceFile.mockImplementation(async (_workspaceId: string, fileId: string) =>
      workspaceFile(fileId)
    )
    mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'user-1',
    })
    mockLoadActiveWorkspaceFileContext.mockImplementation(async (fileId: string) => ({
      fileId,
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'user-1',
    }))
    mockEnsureWorkspaceFileFolderPath.mockImplementation(
      async ({ input }: { input: { pathSegments: string[] } }) => ({
        folderId: input.pathSegments.length === 0 ? null : 'folder-1',
        createdFolderIds: [],
      })
    )
    mockDownloadServableFileFromStorage.mockImplementation(async (file: { name: string }) => ({
      buffer: Buffer.from(`content:${file.name}`),
    }))
    mockFetchWorkspaceFileBuffer.mockResolvedValue(Buffer.from('before'))
    mockUpdateWorkspaceFileContent.mockResolvedValue({ file: workspaceFile('file-1') })
    mockMoveWorkspaceFileItems.mockResolvedValue({ moved: 1 })
    mockUploadWorkspaceFile.mockResolvedValue({
      id: 'new-file',
      name: 'new.txt',
      key: 'workspace/workspace-1/new.txt',
      url: '/api/files/serve/new-file',
    })
  })

  it.each(['csv', 'xlsx'])('reads the same late %s line that search indexed', async (extension) => {
    let buffer: Buffer
    if (extension === 'csv') {
      buffer = Buffer.from(`name,name\n${'first,second\n'.repeat(1001)}tail,needle\n`)
    } else {
      const workbook = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(
        workbook,
        {
          A1: { t: 's', v: 'header' },
          ZZ1001: { t: 's', v: 'tail needle' },
          '!ref': 'A1:ZZ1001',
        },
        'Data'
      )
      buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    }
    const parser = extension === 'csv' ? new CsvParser() : new XlsxParser()
    const parse = (
      bytes: Buffer,
      _extension: string,
      options?: import('@/lib/file-parsers/types').FileParseOptions
    ) => parser.parseBuffer(bytes, options)
    vi.mocked(isSupportedFileType).mockReturnValueOnce(true).mockReturnValueOnce(true)
    vi.mocked(parseBuffer).mockImplementationOnce(parse).mockImplementationOnce(parse)
    const indexed = await extractIndexText(
      { kind: 'stored', buffer },
      `data.${extension}`,
      new AbortController().signal
    )
    const lines = indexed!.text.split('\n')
    const lineNumber = lines.findIndex((line) => line.includes('needle')) + 1
    expect(lineNumber).toBeGreaterThan(0)
    mockGetWorkspaceFile.mockResolvedValueOnce({
      ...workspaceFile('file-1'),
      name: `data.${extension}`,
    })
    mockDownloadServableFileFromStorage.mockResolvedValueOnce({ buffer })
    const response = await POST(
      createMockRequest('POST', {
        operation: 'content',
        workspaceId: 'workspace-1',
        fileId: 'file-1',
        offset: lineNumber,
        limit: 1,
      })
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      data: {
        contents: [lines[lineNumber - 1]],
        lineRanges: [{ offset: lineNumber, lineCount: 1, totalLinesExact: true }],
      },
    })
  })
  it('reads offset 0 as the first line of each selected file', async () => {
    const response = await POST(
      createMockRequest('POST', {
        operation: 'content',
        workspaceId: 'workspace-1',
        fileId: 'file-1',
        offset: 0,
        limit: 1,
      })
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      data: { contents: ['content:file-1.txt'], lineRanges: [{ offset: 1, lineCount: 1 }] },
    })
  })
  it('does not bypass complete extraction limits with a raw-text fallback', async () => {
    vi.mocked(isSupportedFileType).mockReturnValueOnce(true)
    vi.mocked(parseBuffer).mockRejectedValueOnce(
      new FileParserError('complexity_limit', 'too large')
    )
    const response = await POST(
      createMockRequest('POST', {
        operation: 'content',
        workspaceId: 'workspace-1',
        fileId: 'file-1',
        offset: 1,
        limit: 1,
      })
    )
    expect(response.status).toBe(413)
  })

  it('returns a scoped, deduplicated union of exact canonical file provenance', async () => {
    mockGetBoundWorkspaceFileSecretProvenance.mockImplementation(
      async (_workspaceId: string, identity: { fileId: string }) =>
        identity.fileId === 'file-1'
          ? {
              status: 'exact',
              entries: [
                {
                  name: 'TOKEN',
                  encryptedValue: 'encrypted-token',
                  sourceUserId: 'user-1',
                  sourceWorkspaceId: 'workspace-1',
                },
                {
                  name: 'ALPHA',
                  encryptedValue: 'encrypted-alpha',
                  sourceUserId: 'user-1',
                  sourceWorkspaceId: 'workspace-1',
                },
              ],
            }
          : {
              status: 'exact',
              entries: [
                {
                  name: 'TOKEN',
                  encryptedValue: 'encrypted-token',
                  sourceUserId: 'user-1',
                  sourceWorkspaceId: 'workspace-1',
                },
              ],
            }
    )

    const response = await POST(
      createMockRequest(
        'POST',
        { operation: 'content', workspaceId: 'workspace-1', fileId: ['file-1', 'file-2'] },
        PRIVATE_REQUEST_HEADER
      )
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('x-sim-private-tool-metadata')).toBe(
      'resolved-secret-provenance-v1'
    )
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: { contents: ['content:file-1.txt', 'content:file-2.txt'] },
      __resolvedSecretTraceProvenance: {
        version: 1,
        complete: true,
        entries: [
          { name: 'ALPHA', encryptedValue: 'encrypted-alpha' },
          { name: 'TOKEN', encryptedValue: 'encrypted-token' },
        ],
        scope: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
    })
    expect(mockGetBoundWorkspaceFileSecretProvenance).toHaveBeenNthCalledWith(
      1,
      'workspace-1',
      expect.objectContaining({ fileId: 'file-1', contentUpdatedAt: CONTENT_UPDATED_AT })
    )
    expect(mockGetBoundWorkspaceFileSecretProvenance).toHaveBeenNthCalledWith(
      2,
      'workspace-1',
      expect.objectContaining({ fileId: 'file-2', contentUpdatedAt: CONTENT_UPDATED_AT })
    )
  })

  describe('rendered file contributors', () => {
    const contributor = {
      fileId: 'image',
      key: 'workspace/workspace-1/image.txt',
      context: 'workspace' as const,
      contentUpdatedAt: CONTENT_UPDATED_AT,
    }
    const secretEntries = [
      {
        name: 'IMAGE_TOKEN',
        encryptedValue: 'encrypted-image-token',
        sourceUserId: 'user-1',
        sourceWorkspaceId: 'workspace-1',
      },
    ]

    function mockContributorMetadata(overrides: { userId?: string; workspaceId?: string } = {}) {
      const document = {
        id: 'document',
        key: 'workspace/workspace-1/document.txt',
        context: 'workspace',
        workspaceId: 'workspace-1',
        userId: 'user-1',
        contentUpdatedAt: CONTENT_UPDATED_AT,
      }
      const image = {
        ...document,
        id: contributor.fileId,
        key: contributor.key,
        ...overrides,
      }
      const records = new Map([
        [document.key, document],
        [image.key, image],
      ])
      mockGetFileMetadataByKey.mockImplementation(async (key: string) => records.get(key) ?? null)
    }

    beforeEach(() => {
      mockResolveWorkspaceFileReference.mockResolvedValue(workspaceFile('document'))
      mockContributorMetadata()
      mockDownloadServableFileFromStorage.mockResolvedValue({
        buffer: Buffer.from('rendered image content'),
        contentType: 'text/plain',
        contributingFiles: [contributor],
      })
    })

    function renderedRequest(operation: 'write' | 'compress' | 'content') {
      return createMockRequest(
        'POST',
        {
          operation,
          workspaceId: 'workspace-1',
          ...(operation === 'write'
            ? {
                fileName: 'copy.txt',
                fileInput: {
                  id: 'document',
                  name: 'document.txt',
                  key: 'workspace/workspace-1/document.txt',
                  url: '/api/files/serve/document',
                  context: 'workspace',
                  size: 1,
                  type: 'text/plain',
                },
              }
            : { fileId: 'document' }),
        },
        PRIVATE_REQUEST_HEADER
      )
    }

    it.each(['write', 'compress', 'content'] as const)(
      '%s keeps transformed secret-bearing assets unknown even when the source is exact-empty',
      async (operation) => {
        mockGetBoundWorkspaceFileSecretProvenance.mockImplementation(
          async (_workspaceId: string, identity: { fileId: string }) => ({
            status: 'exact',
            entries: identity.fileId === contributor.fileId ? secretEntries : [],
          })
        )

        mockDownloadServableFileFromStorage.mockResolvedValueOnce({
          buffer: Buffer.from('<img src="data:image/png;base64,aGlkZGVuLXNlY3JldA==">'),
          contentType: 'text/html',
          contributingFiles: [contributor],
        })
        const response = await POST(renderedRequest(operation))

        expect(response.status, await response.clone().text()).toBe(200)
        if (operation === 'content') {
          await expect(response.json()).resolves.toMatchObject({
            __resolvedSecretTraceProvenance: {
              complete: false,
              entries: [],
            },
          })
        } else {
          expect(mockUploadWorkspaceFile.mock.calls[0]?.[5]).toMatchObject({
            secretProvenance: { status: 'unknown' },
          })
        }
        expect(mockDownloadServableFileFromStorage).toHaveBeenCalledWith(
          expect.anything(),
          'request-1',
          expect.anything(),
          expect.objectContaining({
            reader: expect.any(Function),
            signal: expect.any(AbortSignal),
          })
        )
        expect(await mockDownloadServableFileFromStorage.mock.calls[0]?.[3].reader()).toMatchObject(
          { subjectUserId: 'user-1' }
        )
        expect(mockGetBoundWorkspaceFileSecretProvenance).toHaveBeenCalledWith(
          'workspace-1',
          contributor
        )
      }
    )

    it.each(['write', 'compress'] as const)(
      '%s retains the secret owner guard for rendered contributors',
      async (operation) => {
        mockContributorMetadata({ userId: 'other-user' })
        mockGetBoundWorkspaceFileSecretProvenance.mockImplementation(
          async (_workspaceId: string, identity: { fileId: string }) => ({
            status: 'exact',
            entries: identity.fileId === contributor.fileId ? secretEntries : [],
          })
        )

        const response = await POST(renderedRequest(operation))

        expect(response.status, await response.clone().text()).toBe(200)
        expect(mockUploadWorkspaceFile.mock.calls[0]?.[5]).toMatchObject({
          secretProvenance: { status: 'unknown' },
        })
      }
    )
  })

  it('pins resolved file-input provenance to the captured content revision', async () => {
    const file = workspaceFile('file-1')
    mockGetFileMetadataByKey.mockResolvedValue({ ...file, context: 'workspace' })
    mockResolveWorkspaceFileReference.mockResolvedValue(file)
    mockGetBoundWorkspaceFileSecretProvenance.mockResolvedValue({
      status: 'exact',
      entries: [],
    })

    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'content',
          workspaceId: 'workspace-1',
          fileInput: {
            key: 'workspace/workspace-1/file-1.txt',
            name: 'file-1.txt',
            type: 'text/plain',
            size: 6,
          },
        },
        PRIVATE_REQUEST_HEADER
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetBoundWorkspaceFileSecretProvenance).toHaveBeenCalledWith(
      'workspace-1',
      expect.objectContaining({ fileId: 'file-1', contentUpdatedAt: CONTENT_UPDATED_AT })
    )
  })

  it('stores exact causal provenance from a different user in the actor workspace', async () => {
    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'write',
          workspaceId: 'workspace-1',
          fileName: 'new.txt',
          content: 'secret-value',
          __privateSecretProvenance: {
            version: 1,
            complete: true,
            selections: [
              {
                key: 'content',
                provenance: {
                  version: 1,
                  complete: true,
                  entries: [{ name: 'TOKEN', encryptedValue: 'encrypted-token' }],
                  scope: { userId: 'workflow-owner', workspaceId: 'workspace-1' },
                },
              },
            ],
          },
        },
        PRIVATE_SECRET_PROVENANCE_HEADER
      )
    )

    expect(response.status).toBe(200)
    expect(mockUploadWorkspaceFile).toHaveBeenCalledWith(
      'workspace-1',
      'user-1',
      Buffer.from('secret-value'),
      'new.txt',
      'text/plain',
      {
        exactName: false,
        folderId: null,
        folderPath: undefined,
        secretProvenance: {
          status: 'exact',
          entries: [
            {
              name: 'TOKEN',
              encryptedValue: 'encrypted-token',
              sourceUserId: 'workflow-owner',
              sourceWorkspaceId: 'workspace-1',
            },
          ],
        },
      }
    )
  })

  it('rejects file-write provenance from another workspace', async () => {
    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'write',
          workspaceId: 'workspace-1',
          fileName: 'new.txt',
          content: 'secret-value',
          __privateSecretProvenance: {
            version: 1,
            complete: true,
            selections: [
              {
                key: 'content',
                provenance: {
                  version: 1,
                  complete: true,
                  entries: [{ name: 'TOKEN', encryptedValue: 'encrypted-token' }],
                  scope: { userId: 'workflow-owner', workspaceId: 'workspace-2' },
                },
              },
            ],
          },
        },
        PRIVATE_SECRET_PROVENANCE_HEADER
      )
    )

    expect(response.status).toBe(400)
    expect(mockUploadWorkspaceFile).not.toHaveBeenCalled()
  })

  it('persists an authenticated file write with unavailable lineage as unknown', async () => {
    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'write',
          workspaceId: 'workspace-1',
          fileName: 'new.txt',
          content: 'possibly secret',
          __privateSecretProvenance: {
            version: 1,
            complete: false,
            selections: [],
          },
        },
        PRIVATE_SECRET_PROVENANCE_HEADER
      )
    )

    expect(response.status).toBe(200)
    expect(mockUploadWorkspaceFile).toHaveBeenCalledWith(
      'workspace-1',
      'user-1',
      Buffer.from('possibly secret'),
      'new.txt',
      'text/plain',
      {
        exactName: false,
        folderId: null,
        folderPath: undefined,
        secretProvenance: { status: 'unknown' },
      }
    )
  })

  it('surfaces a conflict when a concurrent write claims the overwrite path', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue(null)
    mockUploadWorkspaceFile.mockRejectedValue(new FileConflictError('report.txt'))

    const response = await POST(
      createMockRequest('POST', {
        operation: 'write',
        workspaceId: 'workspace-1',
        fileName: 'report.txt',
        content: 'fresh',
        overwrite: true,
      })
    )

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ success: false })
  })

  it('never overwrites a same-named file resolved outside the target folder', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue({
      ...workspaceFile('report'),
      folderId: 'folder-9',
    })

    const response = await POST(
      createMockRequest('POST', {
        operation: 'write',
        workspaceId: 'workspace-1',
        fileName: 'report.txt',
        content: 'fresh',
        overwrite: true,
      })
    )

    expect(response.status).toBe(200)
    expect(mockUpdateWorkspaceFileContent).not.toHaveBeenCalled()
    expect(mockUploadWorkspaceFile).toHaveBeenCalled()
  })

  it('atomically binds append provenance to the exact predecessor version', async () => {
    const existing = workspaceFile('file-1')
    mockResolveWorkspaceFileReference.mockResolvedValue(existing)
    mockGetBoundWorkspaceFileSecretProvenance.mockResolvedValue({
      status: 'exact',
      entries: [
        {
          name: 'OLD',
          encryptedValue: 'encrypted-old',
          sourceUserId: 'user-1',
          sourceWorkspaceId: 'workspace-1',
        },
      ],
    })

    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'append',
          workspaceId: 'workspace-1',
          fileName: 'file-1.txt',
          content: 'secret-value',
          __privateSecretProvenance: {
            version: 1,
            complete: true,
            selections: [
              {
                key: 'content',
                provenance: {
                  version: 1,
                  complete: true,
                  entries: [{ name: 'NEW', encryptedValue: 'encrypted-new' }],
                  scope: { userId: 'user-1', workspaceId: 'workspace-1' },
                },
              },
            ],
          },
        },
        PRIVATE_SECRET_PROVENANCE_HEADER
      )
    )

    expect(response.status).toBe(200)
    expect(mockUpdateWorkspaceFileContent).toHaveBeenCalledWith(
      'workspace-1',
      'file-1',
      'user-1',
      Buffer.from('beforesecret-value'),
      undefined,
      {
        version: { source: 'workflow', authorUserId: 'user-1' },
        expectedUpdatedAt: CONTENT_UPDATED_AT,
        secretProvenancePolicy: {
          mode: 'replace',
          provenance: {
            status: 'exact',
            entries: [
              {
                name: 'OLD',
                encryptedValue: 'encrypted-old',
                sourceUserId: 'user-1',
                sourceWorkspaceId: 'workspace-1',
              },
              {
                name: 'NEW',
                encryptedValue: 'encrypted-new',
                sourceUserId: 'user-1',
                sourceWorkspaceId: 'workspace-1',
              },
            ],
          },
        },
      }
    )
  })

  it('rejects an actorless deployment principal bound to a different workspace', async () => {
    const response = await executeFileManageOperation(
      fileManageBodySchema.parse({
        operation: 'decompress',
        workspaceId: 'workspace-1',
        fileId: 'archive',
      }),
      {
        principal: actorlessDeploymentPrincipal('workspace-2'),
        workspaceId: 'workspace-1',
        attributedUserId: 'workspace-owner',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        headers: new Headers(),
        requestId: 'request-cross-workspace',
      }
    )

    expect(response.status).toBe(403)
    expect(mockGetWorkspaceFile).not.toHaveBeenCalled()
    expect(mockDownloadFileFromStorage).not.toHaveBeenCalled()
    expect(mockDecompressArchiveBufferToWorkspaceFiles).not.toHaveBeenCalled()
  })

  it('returns incomplete provenance for an input that cannot bind to a canonical file row', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue(null)

    const response = await POST(
      createMockRequest(
        'POST',
        {
          operation: 'content',
          workspaceId: 'workspace-1',
          fileInput: {
            key: 'workspace/workspace-1/unbound.txt',
            name: 'unbound.txt',
            type: 'text/plain',
            size: 7,
          },
        },
        PRIVATE_REQUEST_HEADER
      )
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      __resolvedSecretTraceProvenance: { version: 1, complete: false, entries: [] },
    })
    expect(mockGetBoundWorkspaceFileSecretProvenance).not.toHaveBeenCalled()
  })

  it('does not add private transport fields when provenance was not requested', async () => {
    mockGetWorkspaceFile.mockResolvedValue(workspaceFile('file-1'))

    const response = await POST(
      createMockRequest('POST', {
        operation: 'content',
        workspaceId: 'workspace-1',
        fileId: 'file-1',
      })
    )

    expect(response.headers.get('x-sim-private-tool-metadata')).toBeNull()
    const body = await response.json()
    expect(body).not.toHaveProperty('__resolvedSecretTraceProvenance')
    expect(mockGetBoundWorkspaceFileSecretProvenance).not.toHaveBeenCalled()
  })

  it('never uses query.userId as the authorization identity', async () => {
    mockGetWorkspaceFile.mockResolvedValue(workspaceFile('file-1'))

    const response = await POST(
      createMockRequest(
        'POST',
        { operation: 'get', workspaceId: 'workspace-1', fileId: 'file-1' },
        {},
        'http://localhost:3000/api/tools/file/manage?userId=attacker'
      )
    )

    expect(response.status).toBe(200)
    expect(mockResolveEffectiveWorkspacePermission).toHaveBeenCalledWith(
      'user-1',
      'workspace-1',
      null,
      undefined,
      { forUpdate: undefined }
    )
  })
})
