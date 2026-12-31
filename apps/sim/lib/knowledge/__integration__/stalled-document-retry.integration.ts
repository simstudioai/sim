/**
 * A document left `pending` or `processing` past its indexing windows is reported stalled by the
 * document list, and Retry requeues it from either state; a run still inside its window, a run
 * Trigger.dev accepted, or a dispatch still in the outbox is neither reported nor reopened.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import { document, knowledgeBase, organization, outboxEvent, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  root: '',
  listRuns: vi.fn(),
  batchTrigger: vi.fn(),
}))
vi.mock('@/lib/core/config/trigger-runtime', () => ({ isInsideTriggerRun: () => true }))
vi.mock('@trigger.dev/core/v3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trigger.dev/core/v3')>()),
  apiClientManager: {
    clientOrThrow: () => ({ baseUrl: 'https://api.trigger.dev', getHeaders: () => ({}) }),
  },
}))
vi.mock('@trigger.dev/core/v3/zodfetch', () => ({
  zodfetchCursorPage: (_schema: unknown, _url: string, params: { query: URLSearchParams }) =>
    fixture.listRuns({ tag: params.query.get('filter[tag]') }),
}))
vi.mock('@trigger.dev/sdk', async (importOriginal) => {
  const original = await importOriginal<typeof import('@trigger.dev/sdk')>()
  return {
    ...original,
    tasks: { ...original.tasks, batchTrigger: fixture.batchTrigger },
  }
})
vi.mock('@/lib/core/async-jobs/region', () => ({
  resolveTriggerRegion: async () => 'us-east-1',
}))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixture.root
  },
}))

import { resolveSystemBillingAttribution } from '@/lib/billing/core/attribution'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { SYSTEM_ACCESS_SCOPE } from '@/lib/knowledge/access/types'
import { createContentSyncLease } from '@/lib/knowledge/connectors/sync-lock'
import { addDocument } from '@/lib/knowledge/connectors/sync-persistence'
import { KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-events'
import { DOCUMENT_PROCESSING_STALE_THRESHOLD_MS } from '@/lib/knowledge/documents/processing-timeouts.server'
import { getDocuments } from '@/lib/knowledge/documents/service'
import { QUEUED_DISPATCH_GRACE_MS } from '@/lib/knowledge/documents/types'
import { performRetryKnowledgeDocumentProcessing } from '@/lib/knowledge/orchestration/documents'

type FixtureIds = ReturnType<typeof createKnowledgeAclFixtureIds>

const ids: FixtureIds = createKnowledgeAclFixtureIds()
const longAgo = () =>
  new Date(
    Date.now() - Math.max(QUEUED_DISPATCH_GRACE_MS, DOCUMENT_PROCESSING_STALE_THRESHOLD_MS) - 60_000
  )

/** A connector document with stored content, then set to the given processing state. */
async function documentIn(state: Partial<typeof document.$inferInsert>) {
  const { documentId } = await addDocument(
    ids.knowledgeBaseId,
    ids.connectorId,
    'google_drive',
    {
      externalId: generateId(),
      title: `${generateId()}.txt`,
      content: 'Stalled retry fixture content retained from the source.',
      mimeType: 'text/plain',
      contentHash: 'fixture-stalled-v1',
    },
    { userId: ids.aliceId, workspaceId: ids.workspaceId },
    undefined,
    'admin',
    createContentSyncLease(ids.connectorId, ids.lockId)
  )
  await db
    .update(document)
    .set({
      uploadedAt: longAgo(),
      processingAttempts: 1,
      processingQueueToken: 'old-fixture-generation',
      processingQueuedAt: longAgo(),
      processingDeferredUntil: null,
      processingCompletedAt: null,
      processingError: null,
      ...state,
    })
    .where(eq(document.id, documentId))
  return documentId
}

async function retry(documentId: string) {
  const [row] = await db.select().from(document).where(eq(document.id, documentId))
  return performRetryKnowledgeDocumentProcessing({
    knowledgeBaseId: ids.knowledgeBaseId,
    document: { ...row, processingOutcome: null },
    billingAttribution: await resolveSystemBillingAttribution(ids.workspaceId),
  })
}

beforeAll(async () => {
  fixture.root = mkdtempSync(path.join(tmpdir(), 'sim-stalled-retry-'))
  await seedKnowledgeAclFixture(ids, { connectorType: 'google_drive' })
  fixture.listRuns.mockResolvedValue({ data: [], hasNextPage: () => false })
  fixture.batchTrigger.mockResolvedValue({ batchId: 'fixture-batch' })
})

afterAll(async () => {
  await db
    .delete(outboxEvent)
    .where(sql`${outboxEvent.payload}->>'knowledgeBaseId' = ${ids.knowledgeBaseId}`)
  await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  await rm(fixture.root, { recursive: true, force: true })
  await db.$client.end()
})

describe('stalled document processing', () => {
  it('flags only work nothing can still finish, and Retry requeues each stalled row', async () => {
    const staleProcessing = await documentIn({
      processingStatus: 'processing',
      processingStartedAt: longAgo(),
    })
    const startlessProcessing = await documentIn({
      processingStatus: 'processing',
      processingStartedAt: null,
    })
    const stalePending = await documentIn({
      processingStatus: 'pending',
      processingStartedAt: null,
      processingQueueToken: null,
    })
    const liveProcessing = await documentIn({
      processingStatus: 'processing',
      processingStartedAt: new Date(),
    })
    const acceptedRun = await documentIn({
      processingStatus: 'pending',
      processingStartedAt: null,
      processingQueueToken: 'accepted-generation',
    })
    const awaitingOutbox = await documentIn({
      processingStatus: 'pending',
      processingStartedAt: null,
      processingQueueToken: null,
      processingQueuedAt: null,
    })
    await db.insert(outboxEvent).values({
      id: generateId(),
      eventType: KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT,
      payload: { knowledgeBaseId: ids.knowledgeBaseId, documentId: awaitingOutbox },
      status: 'pending',
      availableAt: longAgo(),
    })

    const { documents } = await getDocuments(
      ids.knowledgeBaseId,
      {},
      'fixture-stalled',
      SYSTEM_ACCESS_SCOPE
    )
    const stalled = Object.fromEntries(documents.map((row) => [row.id, row.processingStalled]))
    expect(stalled).toEqual({
      [staleProcessing]: true,
      [startlessProcessing]: true,
      [stalePending]: true,
      [liveProcessing]: false,
      [acceptedRun]: false,
      [awaitingOutbox]: false,
    })

    fixture.batchTrigger.mockClear()
    for (const documentId of [staleProcessing, startlessProcessing, stalePending]) {
      expect(await retry(documentId)).toMatchObject({
        success: true,
        message: 'Document retry processing started',
      })
      const [row] = await db.select().from(document).where(eq(document.id, documentId))
      expect(row.processingQueueToken).not.toBe('old-fixture-generation')
      expect(['pending', 'processing']).toContain(row.processingStatus)
    }
    expect(fixture.batchTrigger).toHaveBeenCalledTimes(3)
  })

  it('requeues a startless processing run uploaded inside the queue grace window', async () => {
    const recent = await documentIn({
      processingStatus: 'processing',
      processingStartedAt: null,
      uploadedAt: new Date(),
      processingQueuedAt: new Date(),
    })
    fixture.batchTrigger.mockClear()

    expect(await retry(recent)).toMatchObject({
      success: true,
      message: 'Document retry processing started',
    })
    expect(fixture.batchTrigger).toHaveBeenCalledOnce()
    const [row] = await db.select().from(document).where(eq(document.id, recent))
    expect(row.processingQueueToken).not.toBe('old-fixture-generation')
  })

  it('refuses to retry a run still inside its processing window', async () => {
    const startedAt = new Date()
    const live = await documentIn({
      processingStatus: 'processing',
      processingStartedAt: startedAt,
    })

    expect(await retry(live)).toMatchObject({ success: false, errorCode: 'validation' })
    const [row] = await db.select().from(document).where(eq(document.id, live))
    expect(row).toMatchObject({ processingStatus: 'processing', processingStartedAt: startedAt })
  })
})
