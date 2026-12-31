import { createHash } from 'node:crypto'
import { db } from '@sim/db'
import { document, embedding, knowledgeConnector, knowledgeConnectorSyncLog } from '@sim/db/schema'
import { toNumberOrNull } from '@sim/utils/coerce'
import { generateId } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  storageRoot: '',
  list: vi.fn(),
  get: vi.fn(),
  directory: vi.fn(),
}))
vi.mock('@/connectors/google-workspace/users', async (original) => ({
  ...(await original<typeof import('@/connectors/google-workspace/users')>()),
  listGoogleWorkspaceUsers: fixture.directory,
}))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixture.storageRoot
  },
}))
vi.mock('@/lib/embeddings', async () => ({
  ...(await import('@/lib/embeddings/client')),
  assertKnowledgeEmbeddingCapacity: async () => {},
  embedKnowledge: async (texts: string[]) => ({
    embeddings: texts.map(() => [1, ...Array<number>(1535).fill(0)]),
    totalTokens: texts.length,
    billableTokens: 0,
    isBYOK: true,
    modelName: 'text-embedding-3-small',
    pricingId: 'text-embedding-3-small',
  }),
}))
vi.mock('@/connectors/registry.server', () => ({
  CONNECTOR_REGISTRY: {
    google_drive: {
      id: 'google_drive',
      name: 'Fixture Drive',
      auth: { mode: 'oauth', provider: 'google-drive' },
      permissionScopedListing: { capFieldIds: [] },
      listDocuments: fixture.list,
      getDocument: fixture.get,
    },
  },
}))

import type { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import {
  body,
  pagedSource,
  result,
  sourceDoc,
  useListingContinuationFixture,
} from '@/lib/knowledge/__integration__/listing-continuation.test-helpers'
import { createKnowledgeAclFixtureIds } from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { listKnowledgeChunks } from '@/lib/knowledge/application/chunks'
import {
  readKnowledgeDocument,
  updateKnowledgeDocument,
} from '@/lib/knowledge/application/documents'
import { searchKnowledge } from '@/lib/knowledge/application/search'
import * as connectorTokens from '@/lib/knowledge/connectors/access-token'
import {
  beginListingCheckpoint,
  listingFingerprint,
} from '@/lib/knowledge/connectors/listing-checkpoint'
import { RECONCILIATION_WINDOW_SIZE } from '@/lib/knowledge/connectors/reconciliation-window'
import { runConnectorContentPass } from '@/lib/knowledge/connectors/sync-content-pass'
import { executeSync } from '@/lib/knowledge/connectors/sync-engine'
import { createContentSyncLease } from '@/lib/knowledge/connectors/sync-lock'
import { addDocument } from '@/lib/knowledge/connectors/sync-persistence'
import * as documentService from '@/lib/knowledge/documents/service'
import { downloadFileFromUrl } from '@/lib/uploads/utils/file.server'
import { CONNECTOR_REGISTRY } from '@/connectors/registry.server'

describe('durable source and member cycles in PostgreSQL', () => {
  const ids = createKnowledgeAclFixtureIds()
  let billing: Awaited<ReturnType<typeof resolveBillingAttribution>>
  useListingContinuationFixture(fixture, ids, (resolved) => {
    billing = resolved
  })

  describe('reconciliation windows', () => {
    const UNRELATED_FILENAME = 'reconciliation-window-unrelated'
    const acl = [`u:${ids.aliceId}@fixture.test`]
    let connectorId = ''
    let runId = ''
    let startedAt = new Date()
    beforeEach(() => {
      connectorId = generateId()
      runId = generateId()
      startedAt = new Date()
    })
    afterEach(async () => {
      await db.delete(document).where(eq(document.filename, UNRELATED_FILENAME))
      await db.delete(document).where(eq(document.connectorId, connectorId))
      await db.delete(knowledgeConnector).where(eq(knowledgeConnector.id, connectorId))
    })
    /**
     * Places the connector's documents in the middle of the other documents' ids (`-` sorts below
     * every hex digit) whatever its random id is, so a walk through the primary key that reads the
     * documents before them fails the bound on every run rather than only when the id sorts high.
     */
    const MID_ID_SPACE = '8-'
    const row = (key: string) => {
      const id = `${MID_ID_SPACE}${key}`
      return {
        id,
        knowledgeBaseId: ids.knowledgeBaseId,
        connectorId,
        externalId: id,
        filename: id,
        fileUrl: '',
        fileSize: 0,
        mimeType: 'text/plain',
        processingStatus: 'completed',
        contentHash: `hash-${id}`,
        acl,
        aclVerifiedAt: startedAt,
      }
    }
    /**
     * Seeds a connector whose listing already completed, so the pass goes straight to
     * reconciliation. As many other documents, with ids spread across the id space, keep the
     * connector the minority it is at scale. Its documents go in hash order, as ids arrive in
     * production: inserted in id order, their table order matches the primary key's, and the
     * planner can take a walk through the primary key as cheap.
     */
    const seed = async (rows: ReturnType<typeof row>[], listedCount: number) => {
      await db.execute(sql`
        INSERT INTO ${document} (id, knowledge_base_id, filename, file_url, file_size, mime_type, processing_status)
        SELECT md5(${connectorId} || g), ${ids.knowledgeBaseId}, ${UNRELATED_FILENAME}, '', 0, 'text/plain', 'completed'
        FROM generate_series(1, ${rows.length}) g`)
      const checkpoint = beginListingCheckpoint({
        fingerprint: listingFingerprint({ connectorId }),
        generationId: runId,
        startedAt,
      })
      checkpoint.complete = true
      checkpoint.listedCount = listedCount
      await db.insert(knowledgeConnector).values({
        id: connectorId,
        knowledgeBaseId: ids.knowledgeBaseId,
        connectorType: 'google_drive',
        sourceConfig: {},
        accessMode: 'admin',
        status: 'syncing',
        syncLockToken: runId,
        listingCheckpoint: checkpoint,
      })
      const hashOrder = rows
        .map((item) => ({ item, hash: createHash('md5').update(item.id).digest('hex') }))
        .sort((a, b) => compareStrings(a.hash, b.hash))
        .map(({ item }) => item)
      for (let offset = 0; offset < hashOrder.length; offset += 1_000)
        await db.insert(document).values(hashOrder.slice(offset, offset + 1_000))
      await db.execute(sql`ANALYZE document`)
    }
    const isWindowStatement = (query: string) => /^\s*with "document" as materialized/i.test(query)
    const isWindowTally = (query: string) => query.includes('json_build_array')
    /** Runs the pass, returning the window walks and tallies it issued outside transactions. */
    const reconcile = async () => {
      const hardDelete = vi.spyOn(documentService, 'hardDeleteDocuments')
      const statements = vi.spyOn(db.$client, 'unsafe')
      try {
        const [connector] = await db
          .select()
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, connectorId))
        const stats = result()
        const pass = await runConnectorContentPass({
          connectorId,
          connector,
          connectorConfig: CONNECTOR_REGISTRY.google_drive,
          sourceConfig: {},
          syncContext: {},
          kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
          billingAttribution: billing,
          result: stats,
          lease: createContentSyncLease(connectorId, runId),
          leaseKind: 'content',
          runId,
          fingerprint: listingFingerprint({ connectorId }),
          documentAccess: 'admin',
          getAccessToken: async () => 'fixture',
          hydration: { getDocument: fixture.get },
          forceRehydrate: false,
          deadlineAt: Date.now() + 60_000,
        })
        return {
          pass,
          stats,
          hardDeleted: hardDelete.mock.calls.flatMap(([batch]) => batch),
          walked: statements.mock.calls
            .map(([query, params]) => ({ query, params }))
            .filter(({ query }) => isWindowStatement(query) && !isWindowTally(query)),
          tallied: statements.mock.calls
            .map(([query, params]) => ({ query, params }))
            .filter(({ query }) => isWindowStatement(query) && isWindowTally(query)),
        }
      } finally {
        statements.mockRestore()
        hardDelete.mockRestore()
      }
    }
    /**
     * Plans a window statement from freshly analyzed statistics, returning the document rows it
     * read and the scans that read them, so a statement over the bound names the plan behind it.
     */
    const explainWalk = async (query: string, params: Parameters<typeof db.$client.unsafe>[1]) => {
      const [explained] = await db.$client.begin(async (tx) => {
        await tx.unsafe('ANALYZE document')
        return tx.unsafe(`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`, params)
      })
      const nodes = (node: unknown): Record<string, unknown>[] => {
        const plan = toRecord(node)
        return [plan, ...toArray(plan.Plans).flatMap(nodes)]
      }
      const scans = nodes(toRecord(toArray(explained['QUERY PLAN'])[0]).Plan)
        .filter((node) => node['Relation Name'] === 'document')
        .map((node) => ({
          scan: `${node['Node Type']}${node['Index Name'] ? ` on ${node['Index Name']}` : ''}`,
          read:
            ((toNumberOrNull(node['Actual Rows']) ?? 0) +
              (toNumberOrNull(node['Rows Removed by Filter']) ?? 0)) *
            (toNumberOrNull(node['Actual Loops']) ?? 1),
          /** What a statement over the bound needs to explain which rows the walk passed over. */
          indexCond: node['Index Cond'] ?? null,
          filter: node.Filter ?? null,
          rowsPerLoop: toNumberOrNull(node['Actual Rows']),
          removedPerLoop: toNumberOrNull(node['Rows Removed by Filter']),
          loops: toNumberOrNull(node['Actual Loops']),
        }))
      return { read: scans.reduce((total, { read }) => total + read, 0), scans }
    }
    /**
     * Every window statement reads at most one window of documents, whichever connector index
     * the planner walks: a read of the whole connector, or of every tombstone it has, is what
     * must never happen.
     */
    const expectBounded = async (
      statements: { query: string; params: Parameters<typeof db.$client.unsafe>[1] }[]
    ) => {
      expect(statements.length).toBeGreaterThan(0)
      for (const { query, params } of statements) {
        const { read, scans } = await explainWalk(query, params)
        expect(read, `${query}\n${JSON.stringify(scans, null, 2)}`).toBeLessThanOrEqual(
          RECONCILIATION_WINDOW_SIZE
        )
      }
    }

    it('bounds every page by the ids it scans when absence is rare and late in id order', async () => {
      /** Ids sort present rows first, so each absent row is found only after three full windows. */
      const present = Array.from({ length: 3 * RECONCILIATION_WINDOW_SIZE }, (_, index) => ({
        ...row(`${connectorId}-a-${String(index).padStart(6, '0')}`),
        sourceSeenAt: startedAt,
      }))
      const absent = Array.from({ length: 3 }, (_, index) => ({
        ...row(`${connectorId}-z-live-${index}`),
        sourceSeenAt: null,
      }))
      const tombstoned = Array.from({ length: 2 }, (_, index) => ({
        ...row(`${connectorId}-z-tombstone-${index}`),
        sourceSeenAt: null,
        deletedAt: new Date(startedAt.getTime() - 60_000),
      }))
      await seed([...present, ...absent, ...tombstoned], present.length)
      const { pass, stats, hardDeleted, walked, tallied } = await reconcile()
      expect(pass).toMatchObject({ complete: true, holdNotice: null })
      expect(stats.docsDeleted).toBe(absent.length)
      expect(hardDeleted.sort()).toEqual(tombstoned.map((item) => item.id).sort())
      const stored = await db
        .select({ id: document.id, acl: document.acl, deletedAt: document.deletedAt })
        .from(document)
        .where(eq(document.connectorId, connectorId))
      expect(stored).toHaveLength(present.length + absent.length)
      for (const item of stored) expect(item.deletedAt !== null).toBe(item.id.includes('-z-'))
      expect(
        stored.filter((item) => item.id.includes('-z-')).every((item) => item.acl.length === 0)
      ).toBe(true)
      /**
       * The tally reads the connector window by window, never in one statement, and keeps the
       * rows every removal acts on, so no removal reads the connector again.
       */
      expect(walked).toEqual([])
      expect(tallied).toHaveLength(
        Math.floor(
          (present.length + absent.length + tombstoned.length) / RECONCILIATION_WINDOW_SIZE
        ) + 1
      )
      await expectBounded(tallied)
    }, 120_000)

    it('scans a dense window once and never reads every tombstone of the connector', async () => {
      /**
       * Three hard-delete pages of absent tombstones open the first window; the rest of the
       * connector is tombstones the listing still sees, which the hard walk must pass over.
       */
      const dense = Array.from({ length: 75 }, (_, index) => ({
        ...row(`${connectorId}-a-${String(index).padStart(3, '0')}`),
        acl: [],
        sourceSeenAt: null,
        deletedAt: new Date(startedAt.getTime() - 60_000),
      }))
      const seenTombstones = Array.from({ length: 3 * RECONCILIATION_WINDOW_SIZE }, (_, index) => ({
        ...row(`${connectorId}-b-${String(index).padStart(6, '0')}`),
        sourceSeenAt: startedAt,
        deletedAt: new Date(startedAt.getTime() - 60_000),
      }))
      await seed([...dense, ...seenTombstones], seenTombstones.length)
      const { pass, hardDeleted, walked, tallied } = await reconcile()
      expect(pass).toMatchObject({ complete: true, holdNotice: null })
      expect(hardDeleted.sort()).toEqual(dense.map((item) => item.id).sort())
      expect(
        await db
          .select({ id: document.id })
          .from(document)
          .where(eq(document.connectorId, connectorId))
      ).toHaveLength(seenTombstones.length)
      /**
       * One tally statement per window, the dense first one included, then the tail, however
       * many pages of matches a window holds; the purge pages the rows it kept.
       */
      expect(walked).toEqual([])
      expect(tallied).toHaveLength(
        Math.floor((dense.length + seenTombstones.length) / RECONCILIATION_WINDOW_SIZE) + 1
      )
      /** `deleted_at < $1` implies the tombstone index, which would read every connector tombstone. */
      await expectBounded(tallied)
    }, 120_000)
  })

  it('indexes a page, resumes under a new lease, and reconciles absence only after EOF', async () => {
    await db
      .update(knowledgeConnector)
      .set({ accessMode: 'workspace', connectorType: 'google_drive' })
      .where(eq(knowledgeConnector.id, ids.connectorId))
    await addDocument(
      ids.knowledgeBaseId,
      ids.connectorId,
      'google_drive',
      sourceDoc('removed'),
      { userId: ids.aliceId, workspaceId: ids.workspaceId },
      {},
      'workspace',
      createContentSyncLease(ids.connectorId, ids.lockId)
    )
    pagedSource()
    const run = async (runId: string, scope = 'fixture') => {
      const [connector] = await db
        .select()
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, ids.connectorId))
      return runConnectorContentPass({
        connectorId: ids.connectorId,
        connector,
        connectorConfig: CONNECTOR_REGISTRY.google_drive,
        sourceConfig: {},
        syncContext: {},
        kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
        billingAttribution: billing,
        result: result(),
        lease: createContentSyncLease(ids.connectorId, runId),
        leaseKind: 'content',
        runId,
        fingerprint: listingFingerprint({ source: scope }),
        documentAccess: 'workspace',
        getAccessToken: async () => 'fixture',
        hydration: { getDocument: fixture.get },
        forceRehydrate: false,
        deadlineAt: Date.now() + 60_000,
      })
    }
    const first = await run(ids.lockId)
    expect(first.complete).toBe(false)
    expect(first.checkpoint).toMatchObject({ cursor: '25', listedCount: 1 })
    const [removedBefore] = await db
      .select()
      .from(document)
      .where(and(eq(document.connectorId, ids.connectorId), eq(document.externalId, 'removed')))
    expect(removedBefore.deletedAt).toBeNull()
    const [indexed] = await db
      .select()
      .from(document)
      .where(and(eq(document.connectorId, ids.connectorId), eq(document.externalId, 'first')))
    expect(indexed.processingStatus).toBe('completed')
    expect(
      (await db.select().from(embedding).where(eq(embedding.documentId, indexed.id))).length
    ).toBeGreaterThan(0)
    const nextLease = generateId()
    await db
      .update(knowledgeConnector)
      .set({ syncLockToken: nextLease })
      .where(eq(knowledgeConnector.id, ids.connectorId))
    await expect(run(ids.lockId)).rejects.toThrow('reclaimed')
    const second = await run(nextLease)
    expect(second.complete).toBe(true)
    expect(second.checkpoint.generationId).toBe(first.checkpoint.generationId)
    expect(fixture.list.mock.calls.at(-1)?.[2]).toBe('25')
    const [removedAfter] = await db.select().from(document).where(eq(document.id, removedBefore.id))
    expect(removedAfter.deletedAt).toBeInstanceOf(Date)
    const [firstAfter] = await db.select().from(document).where(eq(document.id, indexed.id))
    expect(firstAfter.sourceSeenAt).toEqual(new Date(first.checkpoint.startedAt))
    fixture.list.mockImplementation(async (_token, _source, cursor) => ({
      documents: cursor
        ? [sourceDoc('beyond-failure')]
        : [
            { ...sourceDoc('first'), content: '' },
            { ...sourceDoc('new-failed'), content: '', contentDeferred: true },
          ],
      hasMore: !cursor,
      nextCursor: cursor ? undefined : 'after-failure',
    }))
    fixture.get.mockRejectedValueOnce(new Error('Source file temporarily unavailable'))
    const failedCycle = await run(nextLease, 'changed-scope')
    expect(failedCycle.complete).toBe(true)
    expect(failedCycle.checkpoint.contentFailures).toBe(true)
    const [failedRefresh] = await db.select().from(document).where(eq(document.id, indexed.id))
    expect(failedRefresh.sourceSeenAt).toEqual(new Date(failedCycle.checkpoint.startedAt))
    expect(failedRefresh.processingStatus).toBe('failed')
    expect(failedRefresh.contentHash).toBeNull()
    expect(failedRefresh.storageKey).toBe(firstAfter.storageKey)
    const [afterFailure] = await db
      .select()
      .from(document)
      .where(
        and(eq(document.connectorId, ids.connectorId), eq(document.externalId, 'beyond-failure'))
      )
    expect(afterFailure.processingStatus).toBe('completed')
    const [placeholder] = await db
      .select()
      .from(document)
      .where(and(eq(document.connectorId, ids.connectorId), eq(document.externalId, 'new-failed')))
    expect(placeholder).toMatchObject({
      storageKey: null,
      fileUrl: '',
      contentHash: null,
      processingStatus: 'failed',
    })
    const accessible = await searchKnowledge.execute({
      principal: { kind: 'session', userId: ids.aliceId, sessionId: 'fixture-alice' },
      input: {
        workspaceId: ids.workspaceId,
        knowledgeBaseIds: [ids.knowledgeBaseId],
        query: 'Durable',
        topK: 10,
      },
    })
    expect(
      accessible.results.some(
        (row) => row.documentId === indexed.id || row.documentId === placeholder.id
      )
    ).toBe(false)
    expect(accessible.results.some((row) => row.documentId === afterFailure.id)).toBe(true)
    await db
      .update(document)
      .set({ processingError: 'A changed UI error message' })
      .where(eq(document.id, indexed.id))
    const principal = { kind: 'session' as const, userId: ids.aliceId, sessionId: 'fixture-alice' }
    const failedMetadata = await readKnowledgeDocument.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: indexed.id },
    })
    expect(failedMetadata.document.processingStatus).toBe('failed')
    await expect(
      updateKnowledgeDocument.execute({
        principal,
        input: {
          knowledgeBaseId: ids.knowledgeBaseId,
          documentId: indexed.id,
          retryProcessing: true,
        },
      })
    ).rejects.toThrow('Sync the connector')
    await expect(
      listKnowledgeChunks.execute({
        principal,
        input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: indexed.id },
      })
    ).rejects.toThrow('not ready')
    await expect(
      downloadFileFromUrl(failedRefresh.fileUrl, {
        userId: ids.aliceId,
        knowledgeAccess: 'user',
      })
    ).rejects.toThrow('Access denied')
    fixture.list.mockImplementation(async (_token, _source, cursor) => ({
      documents: cursor
        ? [sourceDoc('new-failed'), sourceDoc('beyond-failure')]
        : [sourceDoc('first')],
      hasMore: !cursor,
      nextCursor: cursor ? undefined : 'recover-next',
    }))
    const recovered = await run(nextLease, 'retry-after-failure')
    expect(recovered.checkpoint.contentFailures).toBe(false)
    const [restored] = await db.select().from(document).where(eq(document.id, indexed.id))
    expect(restored.processingStatus).toBe('completed')
    expect(restored.processingError).toBeNull()
    expect(restored.contentHash).toBe('hash-first')
    expect(
      (
        await downloadFileFromUrl(restored.fileUrl, {
          userId: ids.aliceId,
          knowledgeAccess: 'user',
        })
      ).toString()
    ).toBe(body)
    const [restoredPlaceholder] = await db
      .select()
      .from(document)
      .where(eq(document.id, placeholder.id))
    expect(restoredPlaceholder.processingStatus).toBe('completed')
    expect(restoredPlaceholder.storageKey).toEqual(expect.any(String))
    await db
      .update(document)
      .set({ connectorId: null, contentHash: null })
      .where(eq(document.id, restoredPlaceholder.id))
    expect(
      (
        await downloadFileFromUrl(restoredPlaceholder.fileUrl, {
          userId: ids.aliceId,
          knowledgeAccess: 'user',
        })
      ).toString()
    ).toBe(body)
  })

  it('resumes within a slow page without repeating hydrated or failed documents', async () => {
    const runId = generateId()
    await db
      .update(knowledgeConnector)
      .set({ syncLockToken: runId, listingCheckpoint: null })
      .where(eq(knowledgeConnector.id, ids.connectorId))
    const documents = Array.from({ length: 6 }, (_, i) => ({
      ...sourceDoc(`slow-${i}`),
      content: '',
      contentDeferred: true,
    }))
    fixture.list.mockResolvedValue({ documents, hasMore: false })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now')
    const getDocument = vi.fn(async (externalId: string) => {
      clock.mockReturnValue(now + 120_000)
      if (externalId === 'slow-0') throw new Error('Permanent provider failure')
      return sourceDoc(externalId)
    })
    const run = async (leaseId: string, deadlineAt: number) => {
      const [connector] = await db
        .select()
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, ids.connectorId))
      return runConnectorContentPass({
        connectorId: ids.connectorId,
        connector,
        connectorConfig: CONNECTOR_REGISTRY.google_drive,
        sourceConfig: {},
        syncContext: {},
        kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
        billingAttribution: billing,
        result: result(),
        lease: createContentSyncLease(ids.connectorId, leaseId),
        leaseKind: 'content',
        runId: leaseId,
        fingerprint: listingFingerprint({ source: 'slow-page' }),
        documentAccess: 'workspace',
        getAccessToken: async () => 'fixture',
        hydration: { getDocument },
        forceRehydrate: true,
        deadlineAt,
      })
    }
    try {
      const first = await run(runId, now + 60_000)
      expect(first.complete).toBe(false)
      expect(first.checkpoint).toMatchObject({
        cursor: null,
        listedCount: 0,
        contentFailures: true,
      })
      expect(getDocument).toHaveBeenCalledTimes(1)
      const firstRows = await db
        .select()
        .from(document)
        .where(
          and(
            eq(document.connectorId, ids.connectorId),
            inArray(
              document.externalId,
              documents.map((item) => item.externalId)
            )
          )
        )
      expect(firstRows).toHaveLength(1)
      expect(
        firstRows.every((row) => row.sourceSeenAt?.toISOString() === first.checkpoint.startedAt)
      ).toBe(true)
      const nextLease = generateId()
      /** Simulate a crash before the page checkpoint saved its failure bit: durable document state must retain it. */
      await db
        .update(knowledgeConnector)
        .set({
          syncLockToken: nextLease,
          listingCheckpoint: { ...first.checkpoint, contentFailures: false },
        })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      await expect(run(runId, now + 240_000)).rejects.toThrow('reclaimed')
      getDocument.mockClear()
      getDocument.mockImplementation(async (externalId: string) => {
        clock.mockReturnValue(now + 300_000)
        return sourceDoc(externalId)
      })
      const middle = await run(nextLease, now + 180_000)
      expect(middle.complete).toBe(false)
      expect(getDocument).toHaveBeenCalledExactlyOnceWith('slow-1')
      getDocument.mockClear()
      const resumed = await run(nextLease, now + 600_000)
      expect(resumed.checkpoint).toMatchObject({
        complete: true,
        listedCount: 6,
        contentFailures: true,
      })
      expect(getDocument.mock.calls.map(([externalId]) => externalId)).toEqual([
        'slow-2',
        'slow-3',
        'slow-4',
        'slow-5',
      ])
      const [healthy] = await db
        .select()
        .from(document)
        .where(and(eq(document.connectorId, ids.connectorId), eq(document.externalId, 'slow-5')))
      expect(healthy.processingStatus).toBe('completed')
    } finally {
      clock.mockRestore()
    }
  })

  it('resumes a throttled hydration batch from durable siblings without advancing past deferred sources', async () => {
    let runId = generateId()
    const connectorId = generateId()
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      status: 'syncing',
      syncLockToken: runId,
      accessMode: 'workspace',
      sourceConfig: {},
    })
    const documents = ['healthy', 'deferred', 'failed'].map((id) => ({
      ...sourceDoc(`paced-${id}`),
      content: '',
      contentDeferred: true,
      estimatedBytes: 100,
    }))
    fixture.list.mockResolvedValue({ documents, hasMore: false })
    const throttle = Object.assign(new Error('Synthetic provider throttle'), {
      status: 429,
      retryAfterMs: 60_000,
    })
    const getDocument = vi.fn(async (externalId: string) => {
      if (externalId === 'paced-deferred') throw throttle
      if (externalId === 'paced-failed') throw new Error('Temporary source failure')
      return sourceDoc(externalId)
    })
    const run = async () => {
      const [connector] = await db
        .select()
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, connectorId))
      return runConnectorContentPass({
        connectorId,
        connector,
        connectorConfig: CONNECTOR_REGISTRY.google_drive,
        sourceConfig: {},
        syncContext: {},
        kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
        billingAttribution: billing,
        result: result(),
        lease: createContentSyncLease(connectorId, runId),
        leaseKind: 'content',
        runId,
        fingerprint: listingFingerprint({ source: 'paced-page' }),
        documentAccess: 'workspace',
        getAccessToken: async () => 'fixture',
        hydration: { getDocument },
        forceRehydrate: true,
        deadlineAt: Date.now() + 60_000,
      })
    }
    await expect(run()).rejects.toBe(throttle)
    const firstRows = await db.select().from(document).where(eq(document.connectorId, connectorId))
    expect(firstRows.map((row) => row.externalId).sort()).toEqual(['paced-failed', 'paced-healthy'])
    expect(firstRows.find((row) => row.externalId === 'paced-healthy')).toMatchObject({
      processingStatus: 'completed',
      deletedAt: null,
    })
    expect(firstRows.find((row) => row.externalId === 'paced-failed')).toMatchObject({
      processingStatus: 'failed',
      contentHash: null,
      processingAttempts: 0,
      deletedAt: null,
    })
    expect(firstRows.every((row) => row.sourceSeenAt !== null)).toBe(true)
    const [interrupted] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, connectorId))
    expect(interrupted.listingCheckpoint).toMatchObject({
      cursor: null,
      complete: false,
      listedCount: 0,
    })
    runId = generateId()
    await db
      .update(knowledgeConnector)
      .set({ syncLockToken: runId })
      .where(eq(knowledgeConnector.id, connectorId))
    getDocument.mockClear()
    getDocument.mockImplementation(async (externalId: string) => sourceDoc(externalId))
    const resumed = await run()
    expect(getDocument).toHaveBeenCalledExactlyOnceWith('paced-deferred')
    expect(resumed.checkpoint).toMatchObject({
      complete: true,
      listedCount: 3,
      contentFailures: true,
    })
    const completed = await db.select().from(document).where(eq(document.connectorId, connectorId))
    expect(completed.filter((row) => row.processingStatus === 'completed')).toHaveLength(2)
    expect(completed.every((row) => row.deletedAt === null)).toBe(true)
  })

  it.each(['checkpoint', 'page', 'replacement'] as const)(
    'handles an archive at %s without leaving or stealing a lease',
    async (stage) => {
      await db
        .update(knowledgeConnector)
        .set({
          archivedAt: null,
          deletedAt: null,
          status: 'active',
          syncLockToken: null,
          listingCheckpoint: null,
          connectorType: 'google_drive',
          accessMode: 'workspace',
        })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      const replacementToken = generateId()
      let originalToken: string | null = null
      const archive = async () => {
        const [before] = await db
          .select()
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, ids.connectorId))
        originalToken = before.syncLockToken
        await db
          .update(knowledgeConnector)
          .set({
            archivedAt: new Date(),
            ...(stage === 'replacement' ? { syncLockToken: replacementToken } : {}),
          })
          .where(eq(knowledgeConnector.id, ids.connectorId))
      }
      const token = vi
        .spyOn(connectorTokens, 'resolveConnectorAccessToken')
        .mockImplementation(async () => {
          if (stage !== 'page') await archive()
          return { accessToken: 'fixture-token' }
        })
      fixture.list.mockImplementation(async () => {
        await archive()
        return { documents: [], hasMore: false }
      })
      try {
        const outcome = await executeSync(ids.connectorId, { billingAttribution: billing })
        const [after] = await db
          .select()
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, ids.connectorId))
        expect(originalToken).toEqual(expect.any(String))
        if (stage === 'replacement') {
          expect(outcome.skipReason).toBe('sync_superseded')
          expect(after.syncLockToken).toBe(replacementToken)
          expect(after.status).toBe('syncing')
        } else {
          expect(outcome.skipReason).toBe('connector_deleted_during_sync')
          expect(after.syncLockToken).toBeNull()
          expect(after.syncLockLeaseAt).toBeNull()
          expect(after.nextSyncAt).toBeNull()
          expect(after.status).toBe('error')
          const [log] = await db
            .select()
            .from(knowledgeConnectorSyncLog)
            .where(eq(knowledgeConnectorSyncLog.id, originalToken!))
          expect(log.status).toBe('failed')
          expect(log.completedAt).toBeInstanceOf(Date)
        }
      } finally {
        token.mockRestore()
      }
    }
  )
})
