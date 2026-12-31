import {
  filesAuthorizationMock,
  filesAuthorizationMockFns,
} from '@sim/testing/mocks/files-authorization.mock'
import {
  largeValueMetadataMock,
  largeValueMetadataMockFns,
} from '@sim/testing/mocks/large-value-metadata.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import {
  uploadsMetadataMock,
  uploadsMetadataMockFns,
} from '@sim/testing/mocks/uploads-metadata.mock'
import { uploadsMock } from '@sim/testing/mocks/uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  cacheLargeValue,
  clearLargeValueCacheForTests,
  materializeLargeValueRefSync,
} from '@/lib/execution/payloads/cache'
import {
  MAX_DURABLE_LARGE_VALUE_BYTES,
  MAX_TRACE_ARCHIVE_BYTES,
} from '@/lib/execution/payloads/limits'
import {
  readLargeValueRefFromStorage,
  readUserFileContent,
} from '@/lib/execution/payloads/materialization.server'
import {
  materializeLargeValueRef,
  storeExecutionTraceArchive,
  storeLargeValue,
} from '@/lib/execution/payloads/store'
import { EXECUTION_RESOURCE_LIMIT_CODE } from '@/lib/execution/resource-errors'

const { mockAddLargeValueReference, mockRegisterLargeValueOwner } = largeValueMetadataMockFns
const { mockDeleteFiles, mockDownloadFile, mockUploadFile } = storageServiceMockFns
const { mockDeleteFileMetadata } = uploadsMetadataMockFns
const { mockVerifyFileAccess } = filesAuthorizationMockFns

vi.mock('@/lib/uploads', () => uploadsMock)
vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)
vi.mock('@/app/api/files/authorization', () => filesAuthorizationMock)
vi.mock('@/lib/execution/payloads/large-value-metadata', () => largeValueMetadataMock)
vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)

describe('large execution payload store', () => {
  beforeEach(() => {
    clearLargeValueCacheForTests()
    mockUploadFile.mockImplementation(async ({ customKey }) => ({ key: customKey }))
    mockAddLargeValueReference.mockResolvedValue(undefined)
    mockRegisterLargeValueOwner.mockResolvedValue(true)
    mockDeleteFiles.mockResolvedValue({ deleted: 1, failed: [] })
    mockDeleteFileMetadata.mockResolvedValue(true)
    mockVerifyFileAccess.mockResolvedValue(true)
  })

  it('stores oversized JSON in execution object storage and returns a small ref', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)

    const ref = await storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
      requireDurable: true,
    })

    expect(ref).toMatchObject({
      __simLargeValueRef: true,
      version: 1,
      kind: 'object',
      size: Buffer.byteLength(json, 'utf8'),
      executionId: 'execution-1',
    })
    expect(ref.key).toBe(`execution/workspace-1/workflow-1/execution-1/large-value-${ref.id}.json`)
    expect(mockUploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        contentType: 'application/json',
        context: 'execution',
        preserveKey: true,
        customKey: ref.key,
      })
    )
    expect(mockRegisterLargeValueOwner).toHaveBeenCalledWith(
      {
        key: ref.key,
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        size: Buffer.byteLength(json, 'utf8'),
      },
      []
    )
  })

  it('cleans up uploaded storage and fails durable writes when owner metadata is not recorded', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)
    mockRegisterLargeValueOwner.mockResolvedValueOnce(false)

    await expect(
      storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        userId: 'user-1',
        requireDurable: true,
      })
    ).rejects.toThrow('Failed to persist large execution value metadata')

    const key = 'execution/workspace-1/workflow-1/execution-1/large-value-lv_'
    expect(mockDeleteFiles.mock.calls[0]?.[0][0]).toContain(key)
    expect(mockDeleteFileMetadata).toHaveBeenCalledOnce()
  })

  it('keeps file metadata when untracked storage deletion reports failure', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)
    mockRegisterLargeValueOwner.mockResolvedValueOnce(false)
    mockDeleteFiles.mockImplementationOnce(async (keys: string[]) => ({
      deleted: 0,
      failed: [{ key: keys[0] }],
    }))

    await expect(
      storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        userId: 'user-1',
        requireDurable: true,
      })
    ).rejects.toThrow('Failed to persist large execution value metadata')

    expect(mockDeleteFiles).toHaveBeenCalledOnce()
    expect(mockDeleteFileMetadata).not.toHaveBeenCalled()
  })

  it('does not delete uploaded storage when owner metadata registration throws', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)
    mockRegisterLargeValueOwner.mockRejectedValueOnce(new Error('metadata db down'))

    await expect(
      storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        userId: 'user-1',
        requireDurable: true,
      })
    ).rejects.toThrow('metadata db down')

    expect(mockDeleteFiles).not.toHaveBeenCalled()
    expect(mockDeleteFileMetadata).not.toHaveBeenCalled()
  })

  it('falls back to memory-only refs for non-durable writes when orphan cleanup fails', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)
    mockRegisterLargeValueOwner.mockResolvedValueOnce(false)
    mockDeleteFiles.mockImplementationOnce(async ([key]) => ({
      deleted: 0,
      failed: [{ key }],
    }))

    const ref = await storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
    })

    expect(ref.key).toBeUndefined()
    expect(materializeLargeValueRefSync(ref, { executionId: 'execution-1' })).toEqual(value)
    expect(mockDeleteFileMetadata).not.toHaveBeenCalled()
  })

  it('passes nested large value refs to owner metadata registration', async () => {
    const nestedKey =
      'execution/workspace-1/workflow-1/source-execution/large-value-lv_abcdefghijkl.json'
    const value = {
      nested: {
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_abcdefghijkl',
        kind: 'object',
        size: 123,
        key: nestedKey,
      },
      payload: 'x'.repeat(2048),
    }
    const json = JSON.stringify(value)

    await storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
      requireDurable: true,
    })

    expect(mockRegisterLargeValueOwner).toHaveBeenCalledWith(expect.any(Object), [nestedKey])
  })

  it('fails durable writes before producing refs when execution context is missing', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)

    await expect(
      storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), { requireDurable: true })
    ).rejects.toThrow('Cannot persist large execution value')

    expect(mockUploadFile).not.toHaveBeenCalled()
  })

  it('fails durable writes when storage upload fails', async () => {
    const value = { payload: 'x'.repeat(2048) }
    const json = JSON.stringify(value)
    mockUploadFile.mockRejectedValueOnce(new Error('storage down'))

    await expect(
      storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        requireDurable: true,
      })
    ).rejects.toThrow('Failed to persist large execution value: storage down')
  })

  it('materializes object-storage refs through the server helper', async () => {
    mockDownloadFile.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ok: true }), 'utf8'))

    await expect(
      materializeLargeValueRef(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 11,
          key: 'execution/workflow-1/workflow-2/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
        {
          workspaceId: 'workflow-1',
          workflowId: 'workflow-2',
          executionId: 'execution-1',
        }
      )
    ).resolves.toEqual({ ok: true })
    expect(mockAddLargeValueReference).toHaveBeenCalledWith(
      {
        workspaceId: 'workflow-1',
        workflowId: 'workflow-2',
        executionId: 'execution-1',
        source: 'execution_log',
      },
      'execution/workflow-1/workflow-2/execution-1/large-value-lv_ABCDEFGHIJKL.json'
    )
  })

  it('records a reference before returning a cached prior-execution value', async () => {
    cacheLargeValue(
      'lv_CACHEDREF123',
      { cached: true },
      16,
      {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'source-execution',
      },
      { recoverable: true }
    )

    await expect(
      materializeLargeValueRef(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_CACHEDREF123',
          kind: 'object',
          size: 16,
          key: 'execution/workspace-1/workflow-1/source-execution/large-value-lv_CACHEDREF123.json',
          executionId: 'source-execution',
        },
        {
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'consumer-execution',
          allowLargeValueWorkflowScope: true,
        }
      )
    ).resolves.toEqual({ cached: true })

    expect(mockAddLargeValueReference).toHaveBeenCalledWith(
      {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'consumer-execution',
        source: 'execution_log',
      },
      'execution/workspace-1/workflow-1/source-execution/large-value-lv_CACHEDREF123.json'
    )
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('bounds durable large-value writes', async () => {
    const size = MAX_DURABLE_LARGE_VALUE_BYTES + 1

    await expect(
      storeLargeValue('x', JSON.stringify('x'), size, {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        requireDurable: true,
      })
    ).rejects.toMatchObject({ code: EXECUTION_RESOURCE_LIMIT_CODE })
    expect(mockUploadFile).not.toHaveBeenCalled()
  })

  it('admits a trace archive at its separate size cap with durable ownership', async () => {
    const ref = await storeExecutionTraceArchive({}, '{}', MAX_TRACE_ARCHIVE_BYTES, {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
    })

    expect(mockUploadFile).toHaveBeenCalledOnce()
    expect(mockRegisterLargeValueOwner).toHaveBeenCalledWith(
      expect.objectContaining({ key: ref.key, size: MAX_TRACE_ARCHIVE_BYTES }),
      []
    )
    expect(materializeLargeValueRefSync(ref, { executionId: 'execution-1' })).toBeUndefined()
  })

  it('keeps a durably stored trace archive out of the in-process cache', async () => {
    const context = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
    }
    const archiveRef = await storeExecutionTraceArchive(
      { traceSpans: [] },
      '{"traceSpans":[]}',
      17,
      context
    )
    const valueRef = await storeLargeValue({ rows: [] }, '{"rows":[]}', 11, context)

    expect(materializeLargeValueRefSync(archiveRef, { executionId: 'execution-1' })).toBeUndefined()
    expect(materializeLargeValueRefSync(valueRef, { executionId: 'execution-1' })).toEqual({
      rows: [],
    })
  })

  it('rejects archives above the trace cap before upload or metadata writes', async () => {
    await expect(
      storeExecutionTraceArchive({}, '{}', MAX_TRACE_ARCHIVE_BYTES + 1, {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        userId: 'user-1',
      })
    ).rejects.toMatchObject({ code: EXECUTION_RESOURCE_LIMIT_CODE })
    expect(mockUploadFile).not.toHaveBeenCalled()
    expect(mockRegisterLargeValueOwner).not.toHaveBeenCalled()
  })

  it('requires durable storage for trace archives even if the caller disables it', async () => {
    mockUploadFile.mockRejectedValueOnce(new Error('storage unavailable'))

    await expect(
      storeExecutionTraceArchive({}, '{}', 2, {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
        userId: 'user-1',
        requireDurable: false,
      })
    ).rejects.toThrow('storage unavailable')
    expect(mockRegisterLargeValueOwner).not.toHaveBeenCalled()
  })

  it('bounds explicit server-side materialization', async () => {
    await expect(
      readLargeValueRefFromStorage(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 2048,
          key: 'execution/workflow-1/workflow-2/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
        {
          workspaceId: 'workflow-1',
          workflowId: 'workflow-2',
          executionId: 'execution-1',
          maxBytes: 1024,
        }
      )
    ).rejects.toMatchObject({ code: EXECUTION_RESOURCE_LIMIT_CODE })
  })

  it('does not materialize durable refs without caller execution context', async () => {
    await expect(
      materializeLargeValueRef({
        __simLargeValueRef: true,
        version: 1,
        id: 'lv_NOCTXVALUE12',
        kind: 'object',
        size: 11,
        key: 'execution/workflow-1/workflow-2/execution-1/large-value-lv_NOCTXVALUE12.json',
        executionId: 'execution-1',
      })
    ).resolves.toBeUndefined()

    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('checks caller execution context before returning cached large values', async () => {
    const value = { payload: 'cached' }
    const json = JSON.stringify(value)
    const ref = await storeLargeValue(value, json, Buffer.byteLength(json, 'utf8'), {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      userId: 'user-1',
      requireDurable: true,
    })

    await expect(
      materializeLargeValueRef(ref, {
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
        executionId: 'other-execution',
        userId: 'user-1',
      })
    ).rejects.toThrow('Large execution value is not available in this execution.')
  })

  it('rejects durable refs whose key does not match caller execution context', async () => {
    await expect(
      readLargeValueRefFromStorage(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 11,
          key: 'execution/workflow-1/workflow-2/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
        { workspaceId: 'workflow-1', workflowId: 'workflow-2', executionId: 'other-execution' }
      )
    ).rejects.toThrow('Large execution value is not available in this execution.')

    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('allows prior-execution durable refs only when workflow-scoped reads are explicitly enabled', async () => {
    mockDownloadFile.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ok: true }), 'utf8'))

    await expect(
      readLargeValueRefFromStorage(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 11,
          key: 'execution/workspace-1/workflow-1/source-execution/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'source-execution',
        },
        {
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'resume-execution',
          allowLargeValueWorkflowScope: true,
        }
      )
    ).resolves.toEqual({ value: { ok: true }, bytes: 11 })
  })

  const unrelatedKey =
    'execution/workspace-1/workflow-2/unrelated-execution/large-value-lv_ABCDEFGHIJKL.json'
  it.each([
    ['a workflow-scoped read', { allowLargeValueWorkflowScope: true }],
    [
      'an exact key grant',
      {
        largeValueKeys: [unrelatedKey],
      },
    ],
  ])('never lets %s reach an unrelated run of another workflow', async (_, grant) => {
    await expect(
      readLargeValueRefFromStorage(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 11,
          key: unrelatedKey,
          executionId: 'unrelated-execution',
        },
        {
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          ...grant,
        }
      )
    ).rejects.toThrow('Large execution value is not available in this execution.')
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('keeps a child workflow value a parent read out of reach of the parent workflow scope', async () => {
    const stored = JSON.stringify({ ok: true })
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_CHILDVALUE12',
      kind: 'object',
      size: Buffer.byteLength(stored, 'utf8'),
      key: 'execution/workspace-1/child-workflow/execution-1/large-value-lv_CHILDVALUE12.json',
      executionId: 'execution-1',
    } as const
    const parentScope = { workspaceId: 'workspace-1', workflowId: 'parent-workflow' }
    mockDownloadFile.mockResolvedValueOnce(Buffer.from(stored, 'utf8'))
    await expect(
      materializeLargeValueRef(ref, { ...parentScope, executionId: 'execution-1' })
    ).resolves.toEqual({ ok: true })

    const { key: _key, executionId: _executionId, ...keyless } = ref
    expect(
      materializeLargeValueRefSync(keyless, {
        ...parentScope,
        executionId: 'other-execution',
        allowLargeValueWorkflowScope: true,
      })
    ).toBeUndefined()
  })

  it('does not materialize forged keyless refs from another cached execution', () => {
    cacheLargeValue('lv_FORGEDCACHE1', { secret: true }, 16, {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'source-execution',
    })

    const forged = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_FORGEDCACHE1',
      kind: 'object',
      size: 16,
      executionId: 'other-execution',
    } as const

    expect(
      materializeLargeValueRefSync(forged, {
        workspaceId: 'workspace-2',
        workflowId: 'workflow-2',
        executionId: 'other-execution',
      })
    ).toBeUndefined()
  })

  it('does not evict unrecoverable in-memory refs for recoverable cache entries', () => {
    const scope = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    }
    const unrecoverableId = 'lv_UNRECOVER001'
    const unrecoverableRef = {
      __simLargeValueRef: true,
      version: 1,
      id: unrecoverableId,
      kind: 'object',
      size: 200 * 1024 * 1024,
      executionId: scope.executionId,
    } as const

    expect(cacheLargeValue(unrecoverableId, { retained: true }, unrecoverableRef.size, scope)).toBe(
      true
    )
    expect(
      cacheLargeValue('lv_RECOVER00001', { recoverable: true }, 70 * 1024 * 1024, scope, {
        recoverable: true,
      })
    ).toBe(false)
    expect(materializeLargeValueRefSync(unrecoverableRef, scope)).toEqual({ retained: true })
  })

  it('materializes keyless cached refs through the async helper', async () => {
    const scope = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    }
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_KEYLESSCACHE',
      kind: 'object',
      size: 32,
      executionId: scope.executionId,
    } as const
    cacheLargeValue(ref.id, { retained: true }, ref.size, scope)

    await expect(materializeLargeValueRef(ref, scope)).resolves.toEqual({ retained: true })
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('caches storage reads by measured bytes so an inflated ref cannot lock out the true ref', async () => {
    const scope = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    }
    const stored = JSON.stringify({ ok: true })
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_MEASURED1234',
      kind: 'object',
      size: Buffer.byteLength(stored, 'utf8'),
      key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_MEASURED1234.json',
      executionId: 'execution-1',
    } as const
    mockDownloadFile.mockResolvedValueOnce(Buffer.from(stored, 'utf8'))

    await expect(materializeLargeValueRef({ ...ref, size: 4096 }, scope)).resolves.toEqual({
      ok: true,
    })
    expect(materializeLargeValueRefSync(ref, scope)).toEqual({ ok: true })
  })

  it('fails loudly when reference tracking fails before returning cached durable refs', async () => {
    const scope = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    }
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_TRACKFAIL12',
      kind: 'object',
      size: 32,
      key: 'execution/workspace-1/workflow-1/execution-1/large-value-lv_TRACKFAIL12.json',
      executionId: 'execution-1',
    } as const
    cacheLargeValue(ref.id, { retained: true }, ref.size, scope, { recoverable: true })
    mockAddLargeValueReference.mockRejectedValueOnce(new Error('reference cap exceeded'))

    await expect(materializeLargeValueRef(ref, scope)).rejects.toThrow('reference cap exceeded')
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('enforces maxBytes before returning cached refs', async () => {
    const scope = {
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    }
    const ref = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_CACHEDMAXBYTE',
      kind: 'object',
      size: 2048,
      executionId: scope.executionId,
    } as const
    cacheLargeValue(ref.id, { retained: true }, ref.size, scope)

    await expect(materializeLargeValueRef(ref, { ...scope, maxBytes: 1024 })).rejects.toMatchObject(
      {
        code: EXECUTION_RESOURCE_LIMIT_CODE,
      }
    )
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('rejects durable refs when caller omits workspace and workflow context', async () => {
    await expect(
      readLargeValueRefFromStorage(
        {
          __simLargeValueRef: true,
          version: 1,
          id: 'lv_ABCDEFGHIJKL',
          kind: 'object',
          size: 11,
          key: 'execution/workflow-1/workflow-2/execution-1/large-value-lv_ABCDEFGHIJKL.json',
          executionId: 'execution-1',
        },
        { executionId: 'execution-1' }
      )
    ).rejects.toThrow('Large execution value requires workspace and workflow context.')

    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('rejects execution files with forged public contexts before storage download', async () => {
    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'secret.txt',
          url: '/api/files/serve/execution/workspace-1/workflow-1/execution-1/secret.txt',
          key: 'execution/workspace-1/workflow-1/execution-1/secret.txt',
          context: 'profile-pictures',
          size: 32,
          type: 'text/plain',
        },
        {
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          userId: 'user-1',
          encoding: 'text',
        }
      )
    ).rejects.toThrow('File context does not match its storage key.')

    expect(mockVerifyFileAccess).not.toHaveBeenCalled()
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('rejects URL-only file objects instead of reading internal URLs directly', async () => {
    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'secret.txt',
          url: '/api/files/serve/execution/workspace-1/workflow-1/execution-1/secret.txt?context=execution',
          key: '',
          size: 32,
          type: 'text/plain',
        },
        {
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          userId: 'user-1',
          encoding: 'text',
        }
      )
    ).rejects.toThrow('File content requires a storage key.')

    expect(mockVerifyFileAccess).not.toHaveBeenCalled()
    expect(mockDownloadFile).not.toHaveBeenCalled()
  })

  it('throws instead of truncating non-chunked file reads over the inline cap', async () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111'
    const workflowId = '22222222-2222-4222-8222-222222222222'
    const executionId = '33333333-3333-4333-8333-333333333333'
    mockDownloadFile.mockResolvedValueOnce(Buffer.from('hello world', 'utf8'))

    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'hello.txt',
          url: `/api/files/serve/execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          key: `execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          context: 'execution',
          size: 11,
          type: 'text/plain',
        },
        {
          workspaceId,
          workflowId,
          executionId,
          userId: 'user-1',
          encoding: 'text',
          maxBytes: 5,
        }
      )
    ).rejects.toMatchObject({ code: EXECUTION_RESOURCE_LIMIT_CODE })
  })

  it('passes source byte limits into execution file storage downloads', async () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111'
    const workflowId = '22222222-2222-4222-8222-222222222222'
    const executionId = '33333333-3333-4333-8333-333333333333'
    mockDownloadFile.mockResolvedValueOnce(Buffer.from('hello', 'utf8'))

    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'hello.txt',
          url: `/api/files/serve/execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          key: `execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          context: 'execution',
          size: 5,
          type: 'text/plain',
        },
        {
          workspaceId,
          workflowId,
          executionId,
          userId: 'user-1',
          encoding: 'text',
          maxSourceBytes: 6,
        }
      )
    ).resolves.toBe('hello')

    expect(mockDownloadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
        context: 'execution',
        maxBytes: 6,
      })
    )
  })

  it('converts storage byte-limit failures into execution resource-limit errors', async () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111'
    const workflowId = '22222222-2222-4222-8222-222222222222'
    const executionId = '33333333-3333-4333-8333-333333333333'
    mockDownloadFile.mockRejectedValueOnce(
      new PayloadSizeLimitError({
        label: 'storage file download',
        maxBytes: 6,
        observedBytes: 7,
      })
    )

    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'hello.txt',
          url: `/api/files/serve/execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          key: `execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          context: 'execution',
          size: 5,
          type: 'text/plain',
        },
        {
          workspaceId,
          workflowId,
          executionId,
          userId: 'user-1',
          encoding: 'text',
          maxSourceBytes: 6,
        }
      )
    ).rejects.toMatchObject({
      code: EXECUTION_RESOURCE_LIMIT_CODE,
      attemptedBytes: 7,
      limitBytes: 6,
    })
  })

  it('allows explicit chunked file reads to slice within the inline cap', async () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111'
    const workflowId = '22222222-2222-4222-8222-222222222222'
    const executionId = '33333333-3333-4333-8333-333333333333'
    mockDownloadFile.mockResolvedValueOnce(Buffer.from('hello world', 'utf8'))

    await expect(
      readUserFileContent(
        {
          id: 'file_1',
          name: 'hello.txt',
          url: `/api/files/serve/execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          key: `execution/${workspaceId}/${workflowId}/${executionId}/hello.txt`,
          context: 'execution',
          size: 11,
          type: 'text/plain',
        },
        {
          workspaceId,
          workflowId,
          executionId,
          userId: 'user-1',
          encoding: 'text',
          maxBytes: 5,
          chunked: true,
        }
      )
    ).resolves.toBe('hello')
  })
})
