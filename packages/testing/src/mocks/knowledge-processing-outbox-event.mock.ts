import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/knowledge/documents/processing-outbox-event`.
 *
 * Defaults: the enqueue functions resolve an event id; `mockRelayKnowledgeDocumentProcessing`
 * resolves without loading the processing handler, which the real relay imports in the
 * background after the caller has returned.
 *
 * @example
 * ```ts
 * import { knowledgeProcessingOutboxEventMockFns } from '@sim/testing/mocks/knowledge-processing-outbox-event.mock'
 *
 * expect(knowledgeProcessingOutboxEventMockFns.mockRelayKnowledgeDocumentProcessing).toHaveBeenCalled()
 * ```
 */
export const knowledgeProcessingOutboxEventMockFns = {
  mockEnqueueKnowledgeDocumentProcessing: vi.fn<
    (executor: unknown, payload: unknown, eventId?: string) => Promise<string>
  >(async () => 'outbox-event-id'),
  mockRelayKnowledgeDocumentProcessing: vi.fn<(eventId: string) => Promise<void>>(async () => {}),
  mockEnqueueDeferredRetryCheck: vi.fn<(executor: unknown, deferred: unknown) => Promise<string>>(
    async () => 'outbox-event-id'
  ),
}

/**
 * Static mock module for `@/lib/knowledge/documents/processing-outbox-event`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/knowledge/documents/processing-outbox-event', () => knowledgeProcessingOutboxEventMock)
 * ```
 */
export const knowledgeProcessingOutboxEventMock = {
  enqueueKnowledgeDocumentProcessing:
    knowledgeProcessingOutboxEventMockFns.mockEnqueueKnowledgeDocumentProcessing,
  relayKnowledgeDocumentProcessing:
    knowledgeProcessingOutboxEventMockFns.mockRelayKnowledgeDocumentProcessing,
  enqueueDeferredRetryCheck: knowledgeProcessingOutboxEventMockFns.mockEnqueueDeferredRetryCheck,
}
