import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { realtimeNotifyMock, realtimeNotifyMockFns } from '@sim/testing/mocks/realtime-notify.mock'
import { storageServiceMock, storageServiceMockFns } from '@sim/testing/mocks/storage-service.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSPACE_FILE_LIVE_DOC_OUTBOX_EVENT } from '@/lib/uploads/contexts/workspace/file-outbox-events'

vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

import type { OutboxEventContext } from '@/lib/core/outbox/service'
import { fileLiveDocOutboxHandlers } from '@/lib/uploads/server/live-doc-outbox'

const mockDownloadFile = storageServiceMockFns.mockDownloadFile

const mockApplyEditToLiveFileDoc = realtimeNotifyMockFns.mockApplyEditToLiveFileDoc
const mockInvalidateLiveFileDoc = realtimeNotifyMockFns.mockInvalidateLiveFileDoc

const VERSION = new Date('2026-09-04T12:00:00.000Z')
const PAYLOAD = {
  workspaceId: 'workspace-1',
  fileId: 'file-1',
  version: VERSION.getTime(),
}

function context(): OutboxEventContext {
  return {
    eventId: 'event-1',
    eventType: WORKSPACE_FILE_LIVE_DOC_OUTBOX_EVENT,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: vi.fn(),
  }
}

function handler() {
  const registered = fileLiveDocOutboxHandlers[WORKSPACE_FILE_LIVE_DOC_OUTBOX_EVENT]
  if (!registered) throw new Error('Workspace file live-document handler is not registered')
  return registered
}

describe('workspace file live-document outbox', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockDownloadFile.mockResolvedValue(Buffer.from('# Durable content'))
    mockApplyEditToLiveFileDoc.mockResolvedValue({ applied: true, status: 'applied' })
  })

  it('loads the committed version and reconciles it into the live document', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.md',
        name: 'file.md',
        type: 'text/markdown',
        sizeBytes: 100,
        contentUpdatedAt: VERSION,
      },
    ])

    await handler()(PAYLOAD, context())

    expect(mockDownloadFile).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'workspace/workspace-1/file.md', context: 'workspace' })
    )
    expect(mockApplyEditToLiveFileDoc).toHaveBeenCalledWith(
      {
        fileId: 'file-1',
        version: VERSION.getTime(),
        owner: { entityType: 'workspace', entityId: 'workspace-1' },
      },
      '# Durable content',
      { version: VERSION.getTime() },
      expect.any(AbortSignal)
    )
  })

  it('completes a stale event without reading or regressing newer content', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.md',
        name: 'file.md',
        type: 'text/markdown',
        sizeBytes: 100,
        contentUpdatedAt: new Date(VERSION.getTime() + 1),
      },
    ])

    await handler()(PAYLOAD, context())

    expect(mockDownloadFile).not.toHaveBeenCalled()
    expect(mockApplyEditToLiveFileDoc).not.toHaveBeenCalled()
    expect(mockInvalidateLiveFileDoc).not.toHaveBeenCalled()
  })

  it('defers transient merge-lock contention for an outbox retry', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.md',
        name: 'file.md',
        type: 'text/markdown',
        sizeBytes: 100,
        contentUpdatedAt: VERSION,
      },
    ])
    mockApplyEditToLiveFileDoc.mockResolvedValueOnce({
      applied: false,
      status: 'merge-unavailable',
    })

    await expect(handler()(PAYLOAD, context())).resolves.toEqual(
      expect.objectContaining({ outcome: 'deferred' })
    )
  })

  it('does not materialize files beyond the collaborative editor boundary', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.md',
        name: 'file.md',
        type: 'text/markdown',
        sizeBytes: 6 * 1024 * 1024,
        contentUpdatedAt: VERSION,
      },
    ])

    await handler()(PAYLOAD, context())

    expect(mockDownloadFile).not.toHaveBeenCalled()
    expect(mockApplyEditToLiveFileDoc).not.toHaveBeenCalled()
    expect(mockInvalidateLiveFileDoc).toHaveBeenCalledWith(
      {
        fileId: 'file-1',
        version: VERSION.getTime(),
        owner: { entityType: 'workspace', entityId: 'workspace-1' },
      },
      VERSION.getTime(),
      expect.any(AbortSignal)
    )
  })

  it('invalidates a live markdown generation when the durable file changes type', async () => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.bin',
        name: 'file.bin',
        type: 'application/octet-stream',
        sizeBytes: 100,
        contentUpdatedAt: VERSION,
      },
    ])

    await handler()(PAYLOAD, context())

    expect(mockDownloadFile).not.toHaveBeenCalled()
    expect(mockApplyEditToLiveFileDoc).not.toHaveBeenCalled()
    expect(mockInvalidateLiveFileDoc).toHaveBeenCalledWith(
      {
        fileId: 'file-1',
        version: VERSION.getTime(),
        owner: { entityType: 'workspace', entityId: 'workspace-1' },
      },
      VERSION.getTime(),
      expect.any(AbortSignal)
    )
  })

  it.each([
    ['Latin-1', Buffer.from('caf\u00e9', 'latin1')],
    ['UTF-16 without a byte order mark', Buffer.from('coffee', 'utf16le')],
  ])('invalidates a live document when its file becomes %s', async (_encoding, stored) => {
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.md',
        name: 'file.md',
        type: 'text/markdown',
        sizeBytes: 100,
        contentUpdatedAt: VERSION,
      },
    ])
    mockDownloadFile.mockResolvedValue(stored)

    await handler()(PAYLOAD, context())

    expect(mockApplyEditToLiveFileDoc).not.toHaveBeenCalled()
    expect(mockInvalidateLiveFileDoc).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file-1' }),
      VERSION.getTime(),
      expect.any(AbortSignal)
    )
  })

  it('still invalidates after a later binary write supersedes the type-changing event', async () => {
    const latestVersion = VERSION.getTime() + 1
    dbChainMockFns.limit.mockResolvedValueOnce([
      {
        key: 'workspace/workspace-1/file.bin',
        name: 'file.bin',
        type: 'application/octet-stream',
        sizeBytes: 100,
        contentUpdatedAt: new Date(latestVersion),
      },
    ])

    await handler()(PAYLOAD, context())

    expect(mockDownloadFile).not.toHaveBeenCalled()
    expect(mockApplyEditToLiveFileDoc).not.toHaveBeenCalled()
    expect(mockInvalidateLiveFileDoc).toHaveBeenCalledWith(
      {
        fileId: 'file-1',
        version: VERSION.getTime(),
        owner: { entityType: 'workspace', entityId: 'workspace-1' },
      },
      latestVersion,
      expect.any(AbortSignal)
    )
  })
})
