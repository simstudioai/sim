import { createMockRedis, redisConfigMockFns, resetRedisConfigMock } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import {
  fileUtilsServerMock,
  fileUtilsServerMockFns,
} from '@sim/testing/mocks/file-utils-server.mock'
import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import {
  knowledgeAccessScopeMock,
  knowledgeAccessScopeMockFns,
} from '@sim/testing/mocks/knowledge-access-scope.mock'
import { storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { uploadsMock } from '@sim/testing/mocks/uploads.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeAccessProvider } from '@/lib/knowledge/access/types'
import {
  cleanupExecutionBase64Cache,
  hydrateUserFilesWithBase64,
} from '@/lib/uploads/utils/user-file-base64.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import type { UserFile } from '@/executor/types'

const mockCreateKnowledgeAccessProvider =
  knowledgeAccessScopeMockFns.mockCreateKnowledgeAccessProvider

const mockRedis = createMockRedis()

const mockGetRedisClient = redisConfigMockFns.mockGetRedisClient
const mockDownloadFile = storageServiceMockFns.mockDownloadFile
const { mockDownloadServableFileFromStorage } = fileUtilsServerMockFns
const mockVerifyFileAccess = filesAuthorizationMockFns.mockVerifyFileAccess
fileUtilsServerMockFns.mockDownloadFileFromStorage.mockImplementation((...args: unknown[]) =>
  mockDownloadFile(...args)
)

afterAll(resetRedisConfigMock)

vi.mock('@/lib/uploads', () => uploadsMock)

vi.mock('@/lib/uploads/contexts/execution/file-manager', () => ({
  downloadExecutionFile: storageServiceMockFns.mockDownloadFile,
}))

vi.mock('@/lib/uploads/utils/file.server', () => fileUtilsServerMock)

vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)

vi.mock('@/lib/knowledge/access/scope', () => knowledgeAccessScopeMock)

describe('hydrateUserFilesWithBase64', () => {
  beforeEach(() => {
    mockDownloadFile.mockReset()
    mockDownloadServableFileFromStorage.mockReset()
    mockGetRedisClient.mockReturnValue(mockRedis)
    mockRedis.get.mockResolvedValue(null)
    mockRedis.set.mockResolvedValue('OK')
    mockRedis.hget.mockResolvedValue(null)
    mockRedis.hset.mockResolvedValue(1)
    mockRedis.hgetall.mockResolvedValue({})
    mockRedis.expire.mockResolvedValue(1)
    mockRedis.del.mockResolvedValue(1)
    mockRedis.eval.mockResolvedValue([1, 'ok', 0, 0])
    mockVerifyFileAccess.mockResolvedValue(true)
    mockDownloadServableFileFromStorage.mockImplementation(async (file: unknown) => ({
      buffer: await mockDownloadFile(file),
      contentType: 'application/octet-stream',
    }))
  })

  it('strips existing base64 when it exceeds maxBytes', async () => {
    const file: UserFile = {
      id: 'file-1',
      name: 'large.txt',
      key: 'execution/workspace/workflow/execution/large.txt',
      url: 'https://example.com/large.txt',
      size: 5,
      type: 'text/plain',
      context: 'execution',
      base64: Buffer.from('hello').toString('base64'),
    }

    const hydrated = await hydrateUserFilesWithBase64({ file }, { maxBytes: 1 })

    expect(hydrated.file).not.toHaveProperty('base64')
  })

  it('keeps inline bytes unchanged', async () => {
    mockRedis.get.mockResolvedValue(Buffer.from('stored').toString('base64'))
    const file: UserFile = {
      id: 'file-1',
      name: 'notes.txt',
      key: 'workspace/workspace-1/notes.txt',
      url: '',
      size: 1,
      type: 'text/plain',
      base64: Buffer.from('x').toString('base64'),
    }

    const hydrated = await hydrateUserFilesWithBase64({ file }, { executionId: 'execution-1' })

    expect(hydrated.file.base64).toBe(file.base64)
    expect(mockRedis.eval).not.toHaveBeenCalled()
  })

  it('renders a page again for a reader who may open an image the last one could not', async () => {
    const entitled = createSessionPrincipal({ userId: 'user-2' })
    const cache = new Map<string, string>()
    mockRedis.get.mockImplementation(async (key: string) => cache.get(key) ?? null)
    mockRedis.set.mockImplementation(async (key: string, value: string) => {
      cache.set(key, value)
      return 'OK'
    })
    mockDownloadServableFileFromStorage.mockImplementation(
      async (
        _file: unknown,
        _requestId: string,
        _logger: unknown,
        options: { reader: FileReader }
      ) => ({
        buffer: Buffer.from((await options.reader()) === entitled ? 'with image' : 'URL only'),
        contentType: 'text/html',
        contributingFiles: [],
        dependsOnReferencedFiles: true,
      })
    )
    const file: UserFile = {
      id: 'file-1',
      name: 'report.html',
      key: 'workspace/workspace-1/report.html',
      url: '',
      size: 1,
      type: 'text/html',
    }
    const hydrateFor = async (reader: FileReader) => {
      const hydrated = await hydrateUserFilesWithBase64(
        { file },
        { maxBytes: 100, userId: 'user-1', reader }
      )
      return Buffer.from(hydrated.file.base64 ?? '', 'base64').toString()
    }

    expect(await hydrateFor(() => null)).toBe('URL only')
    expect(await hydrateFor(() => entitled)).toBe('with image')
  })

  it('uses rendered size when generated source metadata exceeds the inline limit', async () => {
    const rendered = Buffer.from('%PDF')
    mockDownloadServableFileFromStorage.mockResolvedValueOnce({
      buffer: rendered,
      contentType: 'application/pdf',
    })
    const file: UserFile = {
      id: 'file-1',
      name: 'report.pdf',
      key: 'workspace/2f1d8c3e-5b6a-4c7d-8e9f-0a1b2c3d4e5f/report.pdf',
      url: '',
      size: 11,
      type: 'text/x-python-pdf',
    }

    const hydrated = await hydrateUserFilesWithBase64({ file }, { maxBytes: 10, userId: 'user-1' })

    expect(hydrated.file.base64).toBe(rendered.toString('base64'))
    expect(hydrated.file.size).toBe(rendered.length)
  })

  it('records rendered size when a generated document must use a provider upload path', async () => {
    mockDownloadServableFileFromStorage.mockResolvedValueOnce({
      buffer: Buffer.alloc(11),
      contentType: 'application/pdf',
    })
    const file: UserFile = {
      id: 'file-1',
      name: 'report.pdf',
      key: 'workspace/2f1d8c3e-5b6a-4c7d-8e9f-0a1b2c3d4e5f/report.pdf',
      url: '',
      size: 1,
      type: 'text/x-python-pdf',
    }

    const hydrated = await hydrateUserFilesWithBase64({ file }, { maxBytes: 10, userId: 'user-1' })

    expect(hydrated.file).not.toHaveProperty('base64')
    expect(hydrated.file.size).toBe(11)
  })

  it('stops the storage download at maxSourceBytes when a file understates its size', async () => {
    mockDownloadServableFileFromStorage.mockResolvedValueOnce({
      buffer: Buffer.from('tiny'),
      contentType: 'image/png',
    })
    const file: UserFile = {
      id: 'file-1',
      name: 'photo.png',
      key: 'workspace/2f1d8c3e-5b6a-4c7d-8e9f-0a1b2c3d4e5f/photo.png',
      url: '',
      size: 1,
      type: 'image/png',
    }

    await hydrateUserFilesWithBase64(
      { file },
      { maxBytes: 10, maxSourceBytes: 10, userId: 'user-1' }
    )

    expect(mockDownloadServableFileFromStorage).toHaveBeenCalledWith(
      file,
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ maxBytes: 10 })
    )
  })

  it('bypasses a byte-only cache when model hydration must verify document contributors', async () => {
    mockRedis.get.mockResolvedValue(Buffer.from('%PDF-cached').toString('base64'))
    const contentUpdatedAt = new Date('2026-08-06T00:00:00.000Z')
    const contributor = {
      fileId: 'image-1',
      key: 'workspace/workspace-1/image-1.png',
      context: 'workspace' as const,
      contentUpdatedAt,
    }
    mockDownloadServableFileFromStorage.mockResolvedValueOnce({
      buffer: Buffer.from('%PDF-current'),
      contentType: 'application/pdf',
      contributingFiles: [contributor],
    })
    const onServableFileContributors = vi.fn().mockResolvedValue(undefined)
    const file: UserFile = {
      id: 'file-1',
      name: 'report.pdf',
      key: 'workspace/workspace-1/report.pdf',
      url: '',
      size: 1,
      type: 'text/x-python-pdf',
    }

    const hydrated = await hydrateUserFilesWithBase64(
      { file },
      {
        maxBytes: 100,
        userId: 'user-1',
        onServableFileContributors,
      }
    )

    expect(mockRedis.get).not.toHaveBeenCalled()
    expect(hydrated.file.base64).toBe(Buffer.from('%PDF-current').toString('base64'))
    expect(onServableFileContributors).toHaveBeenCalledWith(file, [contributor])
  })

  it('does not hydrate URL-only internal file objects', async () => {
    const file: UserFile = {
      id: 'file-1',
      name: 'private.txt',
      key: '',
      url: '/api/files/serve/execution/workspace/workflow/execution/private.txt?context=execution',
      size: 5,
      type: 'text/plain',
    }

    const hydrated = await hydrateUserFilesWithBase64({ file }, { maxBytes: 10, userId: 'user-1' })

    expect(hydrated.file).not.toHaveProperty('base64')
  })

  it.each([true, false])(
    'retains the run principal and knowledge reader when file access is %s',
    async (allowed) => {
      mockDownloadFile.mockResolvedValueOnce(Buffer.from('hello', 'utf8'))
      const principal = createSessionPrincipal()
      const scope = { kind: 'user' as const, userId: 'user-1', tokens: ['user:user-1'] }
      const access: KnowledgeAccessProvider = {
        get: vi.fn().mockResolvedValue(scope),
        getForConnectors: vi.fn().mockResolvedValue(scope),
        getForDocuments: vi.fn().mockResolvedValue(scope),
      }
      mockCreateKnowledgeAccessProvider.mockReturnValue(access)
      mockVerifyFileAccess.mockResolvedValue(allowed)
      const file: UserFile = {
        id: 'file-1',
        name: 'shared.txt',
        key: 'kb/workspace/shared.txt',
        url: '/api/files/serve/kb/workspace/shared.txt?context=knowledge-base',
        size: 5,
        type: 'text/plain',
        context: 'knowledge-base',
      }

      const hydrated = await hydrateUserFilesWithBase64(
        { file },
        {
          workspaceId: 'workspace',
          workflowId: 'workflow',
          userId: 'user-1',
          principal,
          maxBytes: 10,
        }
      )

      if (allowed) {
        expect(hydrated.file.base64).toBe(Buffer.from('hello').toString('base64'))
      } else {
        expect(hydrated.file).not.toHaveProperty('base64')
        expect(mockDownloadFile).not.toHaveBeenCalled()
      }
      expect(mockCreateKnowledgeAccessProvider).toHaveBeenCalledWith(principal, {
        workspaceId: 'workspace',
      })
      expect(mockVerifyFileAccess).toHaveBeenCalledWith(
        file.key,
        'user-1',
        undefined,
        'knowledge-base',
        { knowledgeAccess: access, workspaceId: 'workspace', personalFiles: true }
      )
    }
  )

  it('hydrates prior-execution files when workflow-scoped reads are enabled', async () => {
    mockDownloadFile.mockResolvedValueOnce(Buffer.from('hello', 'utf8'))
    const file: UserFile = {
      id: 'file-1',
      name: 'prior.txt',
      key: 'execution/workspace/workflow/source-execution/prior.txt',
      url: '/api/files/serve/execution/workspace/workflow/source-execution/prior.txt?context=execution',
      size: 5,
      type: 'text/plain',
      context: 'execution',
    }

    const hydrated = await hydrateUserFilesWithBase64(
      { file },
      {
        workspaceId: 'workspace',
        workflowId: 'workflow',
        executionId: 'resume-execution',
        allowLargeValueWorkflowScope: true,
        userId: 'user-1',
        maxBytes: 10,
      }
    )

    expect(hydrated.file.base64).toBe(Buffer.from('hello').toString('base64'))
  })

  it('materializes large refs before hydrating nested files', async () => {
    const file: UserFile = {
      id: 'file-1',
      name: 'nested.txt',
      key: 'execution/workspace/workflow/source-execution/nested.txt',
      url: '/api/files/serve/execution/workspace/workflow/source-execution/nested.txt?context=execution',
      size: 5,
      type: 'text/plain',
      context: 'execution',
    }
    const storedValue = Buffer.from(JSON.stringify({ file }), 'utf8')
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_ABCDEFGHIJKL',
      kind: 'object',
      size: storedValue.length,
      key: 'execution/workspace/workflow/source-execution/large-value-lv_ABCDEFGHIJKL.json',
      executionId: 'source-execution',
    }

    mockDownloadFile.mockImplementation(async ({ key }) => {
      if (key.includes('large-value')) {
        return storedValue
      }
      return Buffer.from('hello', 'utf8')
    })

    const hydrated = await hydrateUserFilesWithBase64(
      { ref },
      {
        workspaceId: 'workspace',
        workflowId: 'workflow',
        executionId: 'resume-execution',
        largeValueExecutionIds: ['source-execution'],
        userId: 'user-1',
        maxBytes: 1024,
      }
    )

    expect((hydrated.ref as unknown as { file: UserFile }).file.base64).toBe(
      Buffer.from('hello').toString('base64')
    )
  })

  it('releases reserved Redis budget when cleaning up execution cache entries', async () => {
    const rawEntry = JSON.stringify({ bytes: 12, userId: 'user-1' })
    mockRedis.hgetall.mockResolvedValueOnce({
      'key:file-1': rawEntry,
    })
    mockRedis.eval.mockImplementation(async (script: string, ...args: unknown[]) => {
      if (script.includes('HGET') && script.includes('HDEL') && script.includes('DECRBY')) {
        expect(args).toEqual([
          4,
          'user-file:base64-budget:exec:exec-1',
          'user-file:base64:exec:exec-1:key:file-1',
          'execution:redis-budget:execution:exec-1',
          'execution:redis-budget:user:user-1',
          'key:file-1',
          rawEntry,
          12,
          60 * 60,
        ])
        return [1, 1]
      }
      return 1
    })

    await cleanupExecutionBase64Cache('exec-1')

    expect(mockRedis.eval).toHaveBeenCalledOnce()
  })
})
