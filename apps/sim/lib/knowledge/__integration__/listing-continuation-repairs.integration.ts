import { db } from '@sim/db'
import { document, knowledgeConnector, knowledgeConnectorPartition } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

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
  result,
  sourceDoc,
  useListingContinuationFixture,
} from '@/lib/knowledge/__integration__/listing-continuation.test-helpers'
import { createKnowledgeAclFixtureIds } from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import {
  beginListingCheckpoint,
  listingFingerprint,
} from '@/lib/knowledge/connectors/listing-checkpoint'
import { runConnectorContentPass } from '@/lib/knowledge/connectors/sync-content-pass'
import { SOURCE_PERMISSION_ERROR } from '@/lib/knowledge/connectors/sync-limits'
import { createContentSyncLease } from '@/lib/knowledge/connectors/sync-lock'
import { persistDocumentAcls } from '@/lib/knowledge/connectors/sync-persistence'
import * as documentService from '@/lib/knowledge/documents/service'
import { CONNECTOR_REGISTRY } from '@/connectors/registry.server'
import type { ConnectorConfig } from '@/connectors/types'

describe('durable source and member cycles in PostgreSQL', () => {
  const ids = createKnowledgeAclFixtureIds()
  let billing: Awaited<ReturnType<typeof resolveBillingAttribution>>
  useListingContinuationFixture(fixture, ids, (resolved) => {
    billing = resolved
  })

  it('restores rediscovered tombstones without rewriting already-live documents during resurrection', async () => {
    const connectorId = generateId()
    const runId = generateId()
    const [connector] = await db
      .insert(knowledgeConnector)
      .values({
        id: connectorId,
        knowledgeBaseId: ids.knowledgeBaseId,
        connectorType: 'google_drive',
        status: 'syncing',
        syncLockToken: runId,
        accessMode: 'admin',
        sourceConfig: {},
      })
      .returning()
    const deletedAt = new Date(Date.now() - 60_000)
    const documents = ['live', 'tombstoned'].map(sourceDoc)
    await db.insert(document).values(
      documents.map((item) => ({
        id: generateId(),
        knowledgeBaseId: ids.knowledgeBaseId,
        connectorId,
        externalId: item.externalId,
        filename: item.title,
        fileUrl: '',
        storageKey: `kb/${item.externalId}.txt`,
        fileSize: 10,
        mimeType: item.mimeType,
        contentHash: item.contentHash,
        processingStatus: 'completed',
        deletedAt: item.externalId === 'tombstoned' ? deletedAt : null,
      }))
    )
    let liveVersionBeforeResurrection: string | undefined
    const syncResult = result()
    const pass = await runConnectorContentPass({
      connectorId,
      connector,
      connectorConfig: {
        ...CONNECTOR_REGISTRY.google_drive,
        listDocuments: async () => ({ documents, hasMore: false }),
      },
      sourceConfig: {},
      syncContext: {},
      kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
      billingAttribution: billing,
      result: syncResult,
      lease: createContentSyncLease(connectorId, runId),
      leaseKind: 'content',
      runId,
      fingerprint: listingFingerprint({ source: 'resurrection' }),
      documentAccess: 'admin',
      getAccessToken: async () => 'fixture',
      hydration: { getDocument: async () => null },
      forceRehydrate: false,
      deadlineAt: Date.now() + 60_000,
      onPage: async () => {
        const rows = await db
          .select({
            externalId: document.externalId,
            deletedAt: document.deletedAt,
            version: sql<string>`xmin::text`,
          })
          .from(document)
          .where(eq(document.connectorId, connectorId))
        liveVersionBeforeResurrection = rows.find((row) => row.externalId === 'live')!.version
        expect(rows.find((row) => row.externalId === 'tombstoned')!.deletedAt).toEqual(deletedAt)
        return undefined
      },
    })
    const rows = await db
      .select({
        externalId: document.externalId,
        deletedAt: document.deletedAt,
        version: sql<string>`xmin::text`,
      })
      .from(document)
      .where(eq(document.connectorId, connectorId))
    expect(pass.complete).toBe(true)
    expect(syncResult).toEqual({ ...result(), docsUnchanged: 2 })
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.deletedAt === null)).toBe(true)
    expect(liveVersionBeforeResurrection).toBeDefined()
    expect(rows.find((row) => row.externalId === 'live')!.version).toBe(
      liveVersionBeforeResurrection
    )
  })

  it('refreshes verified existing permissions while repairing changed bodies, without indexing discoveries or reconciling absence', async () => {
    const connectorId = generateId()
    const runId = generateId()
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      status: 'syncing',
      syncLockToken: runId,
      accessMode: 'admin',
      sourceConfig: {},
    })
    const oldVerifiedAt = new Date(Date.now() - 25 * 60 * 60 * 1000)
    const ownerAcl = [`u:${ids.aliceId}@fixture.test`]
    const stored = ['unchanged', 'changed', 'failed', 'absent'].map((id) => ({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId,
      externalId: `refresh-${id}`,
      filename: id,
      fileUrl: '',
      storageKey: `kb/refresh-old-${id}.txt`,
      fileSize: 10,
      mimeType: 'text/plain',
      contentHash: id === 'unchanged' ? 'hash-refresh-unchanged' : 'old-body',
      processingStatus: 'completed',
      acl: ownerAcl,
      aclVerifiedAt: oldVerifiedAt,
      sourceSeenAt: oldVerifiedAt,
    }))
    await db.insert(document).values(stored)
    const documents = ['unchanged', 'changed', 'failed', 'new'].map((id) => ({
      ...sourceDoc(`refresh-${id}`),
      content: '',
      contentDeferred: true,
      acl: ownerAcl,
    }))
    const listDocuments = vi.fn(async () => ({
      documents,
      hasMore: false,
      permissionsOnly: true,
      reconciliationSafe: false,
    }))
    const getDocument = vi.fn(async (externalId: string) => {
      if (externalId === 'refresh-failed') throw new Error('User document unavailable')
      const [duringHydration] = await db
        .select({ acl: document.acl })
        .from(document)
        .where(and(eq(document.connectorId, connectorId), eq(document.externalId, externalId)))
      expect(duringHydration.acl).toEqual([])
      return sourceDoc(externalId)
    })
    const [connector] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, connectorId))
    const syncResult = result()
    const lease = createContentSyncLease(connectorId, runId)
    const pass = await runConnectorContentPass({
      connectorId,
      connector,
      connectorConfig: { ...CONNECTOR_REGISTRY.google_drive, listDocuments },
      sourceConfig: {},
      syncContext: {},
      kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
      billingAttribution: billing,
      result: syncResult,
      lease,
      leaseKind: 'content',
      runId,
      fingerprint: listingFingerprint({ source: 'permission-refresh' }),
      documentAccess: 'admin',
      getAccessToken: async () => 'fixture',
      hydration: { getDocument },
      forceRehydrate: false,
      deadlineAt: Date.now() + 60_000,
      onPage: async (verified) => {
        const write = await persistDocumentAcls(
          connectorId,
          new Map(verified.map((item) => [item.externalId, item.acl!]))
        )
        return { permissionsIncomplete: write.rejected > 0 }
      },
    })
    expect(getDocument.mock.calls.map(([id]) => id).sort()).toEqual([
      'refresh-changed',
      'refresh-failed',
    ])
    const rows = await db.select().from(document).where(eq(document.connectorId, connectorId))
    expect(rows).toHaveLength(4)
    expect(rows.every((row) => row.deletedAt === null)).toBe(true)
    const unchanged = rows.find((row) => row.externalId === 'refresh-unchanged')!
    expect(unchanged.aclVerifiedAt!.getTime()).toBeGreaterThan(oldVerifiedAt.getTime())
    expect(unchanged.sourceSeenAt).toEqual(oldVerifiedAt)
    const changed = rows.find((row) => row.externalId === 'refresh-changed')!
    expect(changed.contentHash).toBe('hash-refresh-changed')
    expect(changed.acl).toEqual(ownerAcl)
    expect(changed.aclVerifiedAt!.getTime()).toBeGreaterThan(oldVerifiedAt.getTime())
    expect(changed.sourceSeenAt).toEqual(oldVerifiedAt)
    const failed = rows.find((row) => row.externalId === 'refresh-failed')!
    expect(failed.acl).toEqual([])
    expect(failed.aclVerifiedAt).toBeNull()
    expect(failed.processingStatus).toBe('failed')
    expect(failed.sourceSeenAt).toEqual(oldVerifiedAt)
    expect(rows.find((row) => row.externalId === 'refresh-absent')!.aclVerifiedAt).toEqual(
      oldVerifiedAt
    )
    expect(pass.checkpoint.listedCount).toBe(0)
    expect(syncResult).toMatchObject({
      docsAdded: 0,
      docsUpdated: 1,
      docsFailed: 1,
      docsDeleted: 0,
    })
  })

  it.each([
    { description: 'a matching-hash body placeholder', storageKey: null, rejectAcl: false },
    { description: 'an unusable source ACL', storageKey: 'kb/verified-body.txt', rejectAcl: true },
  ])('clears stale permission evidence for $description', async ({ storageKey, rejectAcl }) => {
    const connectorId = generateId()
    const runId = generateId()
    const externalId = 'permission-evidence'
    const oldVerifiedAt = new Date(Date.now() - 25 * 60 * 60 * 1000)
    const ownerAcl = [`u:${ids.aliceId}@fixture.test`]
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      status: 'syncing',
      syncLockToken: runId,
      accessMode: 'admin',
      sourceConfig: {},
    })
    await db.insert(document).values({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId,
      externalId,
      filename: externalId,
      fileUrl: '',
      storageKey,
      fileSize: storageKey === null ? 0 : 10,
      mimeType: 'text/plain',
      contentHash: `hash-${externalId}`,
      processingStatus: storageKey === null ? 'failed' : 'completed',
      processingError: storageKey === null ? 'Unsupported source file type' : null,
      acl: ownerAcl,
      aclRequirements: [ownerAcl, ['d:fixture.test']],
      aclVerifiedAt: oldVerifiedAt,
      sourceSeenAt: oldVerifiedAt,
    })
    const listDocuments = vi.fn<ConnectorConfig['listDocuments']>(async () => ({
      documents: [
        {
          ...sourceDoc(externalId),
          content: '',
          contentDeferred: true,
          acl: rejectAcl ? ['invalid-principal'] : ownerAcl,
        },
      ],
      hasMore: false,
      permissionsOnly: true,
      reconciliationSafe: false,
    }))
    const getDocument = vi.fn(async () => sourceDoc(externalId))
    const [connector] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, connectorId))
    const pass = await runConnectorContentPass({
      connectorId,
      connector,
      connectorConfig: { ...CONNECTOR_REGISTRY.google_drive, listDocuments },
      sourceConfig: {},
      syncContext: {},
      kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
      billingAttribution: billing,
      result: result(),
      lease: createContentSyncLease(connectorId, runId),
      leaseKind: 'content',
      runId,
      fingerprint: listingFingerprint({ source: 'permission-evidence' }),
      documentAccess: 'admin',
      getAccessToken: async () => 'fixture',
      hydration: { getDocument },
      forceRehydrate: false,
      deadlineAt: Date.now() + 60_000,
      onPage: async (verified) => {
        const write = await persistDocumentAcls(
          connectorId,
          new Map(verified.map((item) => [item.externalId, item.acl!]))
        )
        return { permissionsIncomplete: write.rejected > 0 }
      },
    })
    const [stored] = await db.select().from(document).where(eq(document.connectorId, connectorId))
    expect(stored).toMatchObject({
      acl: [],
      aclRequirements: [],
      aclVerifiedAt: null,
      sourceSeenAt: oldVerifiedAt,
      contentHash: `hash-${externalId}`,
      storageKey,
      deletedAt: null,
    })
    expect(getDocument).not.toHaveBeenCalled()
    expect(pass.checkpoint.permissionFailures).toBe(rejectAcl)
    if (rejectAcl) expect(pass.holdNotice?.split('\n')).toContain(SOURCE_PERMISSION_ERROR)
  })

  it('preserves a permission-repaired document through the remaining content crawl and EOF reconciliation', async () => {
    const connectorId = generateId()
    const runId = generateId()
    const fingerprint = listingFingerprint({ source: 'permission-refresh-before-eof' })
    const checkpoint = {
      ...beginListingCheckpoint({
        fingerprint,
        generationId: generateId(),
        startedAt: new Date(Date.now() - 13 * 60 * 60 * 1000),
      }),
      cursor: 'permissions',
      listedCount: 1,
    }
    const seenAt = new Date(checkpoint.startedAt)
    const oldVerifiedAt = new Date(seenAt.getTime() - 60 * 60 * 1000)
    const ownerAcl = [`u:${ids.aliceId}@fixture.test`]
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      status: 'syncing',
      syncLockToken: runId,
      accessMode: 'admin',
      sourceConfig: {},
      listingCheckpoint: checkpoint,
    })
    await db.insert(document).values(
      ['repaired', 'remaining', 'absent'].map((name) => ({
        id: generateId(),
        knowledgeBaseId: ids.knowledgeBaseId,
        connectorId,
        externalId: `permission-eof-${name}`,
        filename: name,
        fileUrl: '',
        storageKey: `kb/permission-eof-${name}.txt`,
        fileSize: 10,
        mimeType: 'text/plain',
        contentHash: name === 'repaired' ? 'old-body' : `hash-permission-eof-${name}`,
        processingStatus: 'completed',
        acl: ownerAcl,
        aclVerifiedAt: oldVerifiedAt,
        sourceSeenAt: name === 'repaired' ? seenAt : oldVerifiedAt,
      }))
    )
    const listDocuments = vi.fn<ConnectorConfig['listDocuments']>(
      async (_token, _source, cursor) =>
        cursor === 'permissions'
          ? {
              documents: [
                {
                  ...sourceDoc('permission-eof-repaired'),
                  content: '',
                  contentDeferred: true,
                  acl: ownerAcl,
                },
              ],
              hasMore: true,
              nextCursor: 'remaining',
              permissionsOnly: true,
              resumeAt: new Date(Date.now() + 60_000).toISOString(),
            }
          : {
              documents: [{ ...sourceDoc('permission-eof-remaining'), acl: ownerAcl }],
              hasMore: false,
            }
    )
    const getDocument = vi.fn(async (externalId: string) => {
      const [duringHydration] = await db
        .select({ acl: document.acl, aclVerifiedAt: document.aclVerifiedAt })
        .from(document)
        .where(and(eq(document.connectorId, connectorId), eq(document.externalId, externalId)))
      expect(duringHydration).toEqual({ acl: [], aclVerifiedAt: null })
      return sourceDoc(externalId)
    })
    const run = async (leaseId: string) => {
      const [connector] = await db
        .select()
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, connectorId))
      const stats = result()
      const pass = await runConnectorContentPass({
        connectorId,
        connector,
        connectorConfig: { ...CONNECTOR_REGISTRY.google_drive, listDocuments },
        sourceConfig: {},
        syncContext: {},
        kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
        billingAttribution: billing,
        result: stats,
        lease: createContentSyncLease(connectorId, leaseId),
        leaseKind: 'content',
        runId: leaseId,
        fingerprint,
        documentAccess: 'admin',
        getAccessToken: async () => 'fixture',
        hydration: { getDocument },
        forceRehydrate: false,
        deadlineAt: Date.now() + 60_000,
        onPage: async (verified) => {
          const write = await persistDocumentAcls(
            connectorId,
            new Map(verified.map((item) => [item.externalId, item.acl!]))
          )
          return { permissionsIncomplete: write.rejected > 0 }
        },
      })
      return { pass, stats }
    }
    const first = await run(runId)
    expect(first.pass).toMatchObject({
      complete: false,
      checkpoint: { cursor: 'remaining', listedCount: 1, unsafe: false },
    })
    expect(first.stats).toMatchObject({ docsUpdated: 1, docsDeleted: 0 })
    const nextLease = generateId()
    await db
      .update(knowledgeConnector)
      .set({ syncLockToken: nextLease })
      .where(eq(knowledgeConnector.id, connectorId))
    const final = await run(nextLease)
    expect(final.pass).toMatchObject({
      complete: true,
      holdNotice: null,
      checkpoint: { generationId: checkpoint.generationId, listedCount: 2, unsafe: false },
    })
    expect(getDocument).toHaveBeenCalledOnce()
    expect(listDocuments.mock.calls.map((call) => call[2])).toEqual(['permissions', 'remaining'])
    const rows = await db.select().from(document).where(eq(document.connectorId, connectorId))
    const repaired = rows.find((row) => row.externalId === 'permission-eof-repaired')!
    expect(repaired).toMatchObject({
      contentHash: 'hash-permission-eof-repaired',
      processingStatus: 'completed',
      acl: ownerAcl,
      sourceSeenAt: seenAt,
      deletedAt: null,
    })
    expect(repaired.aclVerifiedAt!.getTime()).toBeGreaterThan(oldVerifiedAt.getTime())
    expect(rows.find((row) => row.externalId === 'permission-eof-absent')).toMatchObject({
      acl: [],
      deletedAt: expect.any(Date),
    })
    expect(final.stats).toMatchObject({ docsUnchanged: 1, docsDeleted: 1 })
  })

  it('repairs a changed Google document already seen in an unfinished company generation', async () => {
    const connectorId = generateId()
    const runId = generateId()
    const fingerprint = listingFingerprint({ source: 'google-content-rescan' })
    const checkpoint = {
      ...beginListingCheckpoint({
        fingerprint,
        generationId: 'rescan-generation',
        startedAt: new Date(Date.now() - 13 * 60 * 60 * 1000),
      }),
      cursor: `google-company-work:v2:${Buffer.from(
        JSON.stringify({
          directoryComplete: true,
          directoryRefreshAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          phase: 'users',
          revision: 5,
          permissionTurn: false,
          active: { userId: 'google-user', kind: 'content' },
        })
      ).toString('base64url')}`,
      listedCount: 1,
    }
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      status: 'syncing',
      syncLockToken: runId,
      accessMode: 'admin',
      sourceConfig: {},
      listingCheckpoint: checkpoint,
    })
    await db.insert(document).values({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId,
      externalId: 'rescan-changed',
      filename: 'Rescan',
      fileUrl: '',
      storageKey: 'kb/rescan-old.txt',
      fileSize: 10,
      mimeType: 'text/plain',
      contentHash: 'old-body',
      sourceSeenAt: new Date(checkpoint.startedAt),
      processingStatus: 'completed',
      acl: [],
    })
    await db.insert(knowledgeConnectorPartition).values({
      connectorId,
      generationId: checkpoint.generationId,
      partitionKey: 'google-user',
      context: { id: 'google-user', email: 'google-user@fixture.test', customerId: 'customer' },
      cursor: 'saved-content-page-91',
      lastServedAt: new Date(checkpoint.startedAt),
      permissionRetryAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
    })
    fixture.directory.mockClear()
    const listed = {
      ...sourceDoc('rescan-changed'),
      content: '',
      contentDeferred: true,
      acl: ['u:google-user@fixture.test'],
    }
    const listDocuments = vi.fn<ConnectorConfig['listDocuments']>(
      async (_token, _source, cursor) => {
        expect(cursor).toBe('saved-content-page-91')
        return { documents: [listed], hasMore: false }
      }
    )
    const getDocument = vi.fn(async () => sourceDoc('rescan-changed'))
    const [connector] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, connectorId))
    const syncResult = result()
    const pass = await runConnectorContentPass({
      connectorId,
      connector,
      connectorConfig: { ...CONNECTOR_REGISTRY.google_drive, listDocuments },
      sourceConfig: {},
      syncContext: {
        mirrorsSourceAcls: true,
        getDelegatedAccessToken: async () => 'fixture-user-token',
      },
      kbOwner: { userId: ids.aliceId, workspaceId: ids.workspaceId },
      billingAttribution: billing,
      result: syncResult,
      lease: createContentSyncLease(connectorId, runId),
      leaseKind: 'content',
      runId,
      fingerprint,
      documentAccess: 'admin',
      getAccessToken: async () => 'fixture-directory-token',
      hydration: { getDocument },
      forceRehydrate: false,
      deadlineAt: Date.now() + 60_000,
      onPage: async (verified) => {
        const write = await persistDocumentAcls(
          connectorId,
          new Map(verified.map((item) => [item.externalId, item.acl!]))
        )
        return { permissionsIncomplete: write.rejected > 0 }
      },
    })
    expect(pass.complete).toBe(true)
    expect(pass.checkpoint.generationId).toBe(checkpoint.generationId)
    expect(fixture.directory).not.toHaveBeenCalled()
    expect(listDocuments).toHaveBeenCalledOnce()
    expect(getDocument).toHaveBeenCalledOnce()
    expect(syncResult.docsUpdated).toBe(1)
    const [userProgress] = await db
      .select()
      .from(knowledgeConnectorPartition)
      .where(eq(knowledgeConnectorPartition.connectorId, connectorId))
    expect(userProgress).toMatchObject({
      generationId: checkpoint.generationId,
      cursor: null,
      status: 'complete',
    })
    const [stored] = await db.select().from(document).where(eq(document.connectorId, connectorId))
    expect(stored.contentHash).toBe('hash-rescan-changed')
    expect(stored.aclVerifiedAt!.getTime()).toBeGreaterThan(
      new Date(checkpoint.startedAt).getTime()
    )
  })

  it('reconciles NULL and microsecond timestamp ties across ACL, soft-delete, and hard-delete pages', async () => {
    const connectorId = generateId()
    let runId = generateId()
    const acl = [`u:${ids.aliceId}@fixture.test`]
    const aclRequirements = [[`g:confluence:fixture-tenant:space`]]
    const verifiedAt = new Date()
    const oldTimestamp = sql`'2020-01-01 00:00:00.000123'::timestamp`
    const row = (externalId: string) => ({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId,
      externalId,
      filename: externalId,
      fileUrl: '',
      fileSize: 0,
      mimeType: 'text/plain',
      processingStatus: 'completed',
      contentHash: `hash-${externalId}`,
      acl,
      aclRequirements,
      aclVerifiedAt: verifiedAt,
    })
    const oldRows = Array.from({ length: 1_100 }, (_, index) => ({
      ...row(`old-${index}`),
      sourceSeenAt: index < 550 ? null : oldTimestamp,
    }))
    const freshRows = Array.from({ length: 3_300 }, (_, index) => row(`fresh-${index}`))
    const protectedRows = [
      { ...row('excluded-null'), userExcluded: true, sourceSeenAt: null },
      { ...row('excluded-timestamp'), userExcluded: true, sourceSeenAt: oldTimestamp },
      { ...row('archived-null'), archivedAt: verifiedAt, sourceSeenAt: null },
      { ...row('archived-timestamp'), archivedAt: verifiedAt, sourceSeenAt: oldTimestamp },
    ]
    const protectedIds = protectedRows.map((item) => item.id)
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorType: 'google_drive',
      sourceConfig: {},
      accessMode: 'admin',
      status: 'syncing',
      syncLockToken: runId,
    })
    const rows = [...oldRows, ...freshRows, ...protectedRows]
    for (let offset = 0; offset < rows.length; offset += 500)
      await db.insert(document).values(rows.slice(offset, offset + 500))
    const protectedBefore = await db
      .select()
      .from(document)
      .where(inArray(document.id, protectedIds))
      .orderBy(document.id)
    const [precision] = await db
      .select({ timestamp: sql<string>`${document.sourceSeenAt}::text` })
      .from(document)
      .where(eq(document.id, oldRows[550]!.id))
    expect(precision.timestamp).toBe('2020-01-01 00:00:00.000123')
    fixture.list.mockImplementation(async (_token, _source, cursor) => {
      const offset = Number(cursor ?? 0)
      const nextOffset = offset + 500
      return {
        documents: freshRows.slice(offset, nextOffset).map((item) => sourceDoc(item.externalId)),
        hasMore: nextOffset < freshRows.length,
        nextCursor: nextOffset < freshRows.length ? String(nextOffset) : undefined,
      }
    })
    const hardDelete = vi.spyOn(documentService, 'hardDeleteDocuments')
    const run = async () => {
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
        deadlineAt: Date.now() + 30_000,
      })
      return { pass, stats }
    }
    try {
      const soft = await run()
      expect(soft.pass).toMatchObject({ complete: true, holdNotice: null })
      expect(soft.pass.checkpoint.listedCount).toBe(3_300)
      expect(soft.stats).toMatchObject({ docsUnchanged: 3_300, docsDeleted: 1_100, docsFailed: 0 })
      expect(hardDelete).not.toHaveBeenCalled()
      const missing = await db
        .select({
          id: document.id,
          acl: document.acl,
          requirements: document.aclRequirements,
          verifiedAt: document.aclVerifiedAt,
          deletedAt: document.deletedAt,
        })
        .from(document)
        .where(
          inArray(
            document.id,
            oldRows.map((item) => item.id)
          )
        )
      expect(missing).toHaveLength(1_100)
      expect(
        missing.every(
          (item) =>
            item.acl.length === 0 &&
            item.requirements.length === 0 &&
            item.verifiedAt === null &&
            item.deletedAt instanceof Date
        )
      ).toBe(true)
      runId = generateId()
      await db
        .update(knowledgeConnector)
        .set({ syncLockToken: runId, listingCheckpoint: null })
        .where(eq(knowledgeConnector.id, connectorId))
      const hard = await run()
      expect(hard.pass).toMatchObject({ complete: true, holdNotice: null })
      expect(hard.stats).toMatchObject({ docsUnchanged: 3_300, docsDeleted: 0, docsFailed: 0 })
      expect(hardDelete.mock.calls.map(([batch]) => batch.length)).toEqual(Array(44).fill(25))
      const remaining = await db
        .select()
        .from(document)
        .where(eq(document.connectorId, connectorId))
      expect(new Set(remaining.map((item) => item.id))).toEqual(
        new Set([...freshRows, ...protectedRows].map((item) => item.id))
      )
      for (const item of remaining.filter((item) => item.externalId?.startsWith('fresh-')))
        expect(item).toMatchObject({
          acl,
          aclRequirements,
          aclVerifiedAt: verifiedAt,
          deletedAt: null,
          archivedAt: null,
          sourceSeenAt: new Date(hard.pass.checkpoint.startedAt),
        })
      expect(
        await db
          .select()
          .from(document)
          .where(inArray(document.id, protectedIds))
          .orderBy(document.id)
      ).toEqual(protectedBefore)
    } finally {
      hardDelete.mockRestore()
      await db.delete(document).where(eq(document.connectorId, connectorId))
      await db.delete(knowledgeConnector).where(eq(knowledgeConnector.id, connectorId))
    }
  })
})
