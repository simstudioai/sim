import { outboxServiceMock, outboxServiceMockFns } from '@sim/testing/mocks/outbox-service.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  recover: vi.fn(),
  reap: vi.fn(),
  prune: vi.fn(),
  pruneWebhooks: vi.fn(),
  sweepGleanImports: vi.fn(),
}))
vi.mock('@/lib/core/outbox/service', () => outboxServiceMock)
vi.mock('@/lib/core/outbox/retention', () => ({ pruneCompletedOutboxEvents: mocks.prune }))
vi.mock('@/lib/organization-webhooks', () => ({
  pruneOrganizationWebhookHistory: mocks.pruneWebhooks,
}))
vi.mock('@/lib/glean/import/sweep', () => ({ sweepGleanImports: mocks.sweepGleanImports }))
vi.mock('@/lib/knowledge/documents/processing-recovery', () => ({
  recoverKnowledgeDocumentProcessing: mocks.recover,
}))
vi.mock('@/ee/workspace-forking/lib/background-work/store', () => ({
  reapStaleBackgroundWork: mocks.reap,
}))
vi.mock('@/lib/knowledge/connectors/error', () => ({
  getConnectorFailureDiagnostic: () => undefined,
}))
vi.mock('@/lib/core/outbox/handlers', () => ({ OUTBOX_HANDLER_GROUPS: [] }))

import { runOutboxProcessor } from '@/lib/core/outbox/processor'

const mockProcessOutboxEvents = outboxServiceMockFns.mockProcessOutboxEvents

describe('outbox processor recovery', () => {
  const result = {
    processed: 5,
    retried: 1,
    deadLettered: 0,
    leaseLost: 0,
    reaped: 0,
    unloadedEventTypes: [],
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    mockProcessOutboxEvents.mockResolvedValue(result)
    mocks.recover.mockResolvedValue(2)
    mocks.reap.mockResolvedValue(3)
    mocks.prune.mockResolvedValue(4)
    mocks.pruneWebhooks.mockResolvedValue(0)
  })
  afterEach(() => vi.useRealTimers())

  it('still reaps expired background work when document recovery fails', async () => {
    mocks.recover.mockRejectedValueOnce(new Error('document recovery unavailable'))
    await expect(runOutboxProcessor()).resolves.toEqual({
      result,
      recoveredDocuments: 0,
      reapedBackgroundWork: 3,
      prunedEvents: 4,
      prunedWebhookEvents: 0,
    })
  })

  it('retains successful delivery results when the background-work reaper fails', async () => {
    mocks.reap.mockRejectedValueOnce(new Error('reaper unavailable'))
    await expect(runOutboxProcessor()).resolves.toEqual({
      result,
      recoveredDocuments: 2,
      reapedBackgroundWork: 0,
      prunedEvents: 4,
      prunedWebhookEvents: 0,
    })
  })

  it('retains delivery, recovery and reap results when completed-event pruning fails', async () => {
    mocks.prune.mockRejectedValueOnce(new Error('statement timeout'))
    await expect(runOutboxProcessor()).resolves.toEqual({
      result,
      recoveredDocuments: 2,
      reapedBackgroundWork: 3,
      prunedEvents: 0,
      prunedWebhookEvents: 0,
    })
  })

  it('retains delivery, recovery and reap results when the Glean import sweep fails', async () => {
    mocks.sweepGleanImports.mockRejectedValueOnce(new Error('sweep unavailable'))
    await expect(runOutboxProcessor()).resolves.toEqual({
      result,
      recoveredDocuments: 2,
      reapedBackgroundWork: 3,
      prunedEvents: 4,
      prunedWebhookEvents: 0,
    })
  })

  it('skips document recovery after the processing budget is exhausted', async () => {
    mockProcessOutboxEvents.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(770_000)
      return result
    })
    await expect(runOutboxProcessor()).resolves.toEqual({
      result,
      recoveredDocuments: 0,
      reapedBackgroundWork: 3,
      prunedEvents: 4,
      prunedWebhookEvents: 0,
    })
    expect(mocks.recover).not.toHaveBeenCalled()
  })

  it('propagates delivery failures to the worker instead of reporting success', async () => {
    mockProcessOutboxEvents.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(runOutboxProcessor()).rejects.toThrow('database unavailable')
    expect(mocks.recover).not.toHaveBeenCalled()
    expect(mocks.reap).not.toHaveBeenCalled()
  })

  it('finishes maintenance, then fails the run naming event types whose handler module failed to load', async () => {
    mockProcessOutboxEvents.mockResolvedValueOnce({
      ...result,
      unloadedEventTypes: ['test.broken', 'test.broken-too'],
    })

    await expect(runOutboxProcessor()).rejects.toThrow(
      'Outbox handler modules failed to load; left pending: test.broken, test.broken-too'
    )
    expect(mocks.recover).toHaveBeenCalledOnce()
    expect(mocks.reap).toHaveBeenCalledOnce()
    expect(mocks.prune).toHaveBeenCalledOnce()
  })
})
