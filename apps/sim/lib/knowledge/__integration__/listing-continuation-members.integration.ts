/** Real PostgreSQL, document storage, parsing, embedding persistence, leases, and ACL observations; only provider APIs are fixtures. */
import { createHash } from 'node:crypto'
import { db } from '@sim/db'
import {
  credential,
  credentialGroupEnrollment,
  document,
  knowledgeConnector,
  knowledgeConnectorMember,
  knowledgeDocumentObservation,
  resourcePolicy,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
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
import { ProviderCapacityDeferredError } from '@/lib/core/rate-limiter/provider-capacity-error'
import { compileCredentialGroupWorkflowAccessPolicy } from '@/lib/credential-groups/application/workflow-access-policy'
import {
  pagedSource,
  sourceDoc,
  useListingContinuationFixture,
} from '@/lib/knowledge/__integration__/listing-continuation.test-helpers'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeMemberFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { getConnectorFailureDiagnostic } from '@/lib/knowledge/connectors/error'
import * as memberAccess from '@/lib/knowledge/connectors/member-access'
import {
  materializeDocumentAcls,
  recordMemberObservations,
} from '@/lib/knowledge/connectors/member-observations'
import {
  executeMemberSync,
  resumeMembershipRewrites,
} from '@/lib/knowledge/connectors/member-sync-engine'
import { SOURCE_CONTENT_ERROR } from '@/lib/knowledge/connectors/sync-limits'
import { createMemberSyncLease } from '@/lib/knowledge/connectors/sync-lock'
import { addDocument } from '@/lib/knowledge/connectors/sync-persistence'

describe('durable source and member cycles in PostgreSQL', () => {
  const ids = createKnowledgeAclFixtureIds()
  let billing: Awaited<ReturnType<typeof resolveBillingAttribution>>
  useListingContinuationFixture(fixture, ids, (resolved) => {
    billing = resolved
  })

  it('keeps old observations through partial runs and revokes them only when the stable member generation completes', async () => {
    const memberFixture = await seedKnowledgeMemberFixture(ids)
    const [alice, bob] = memberFixture.members
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked' })
      .where(eq(credentialGroupEnrollment.id, bob.enrollmentId))
    await db
      .insert(resourcePolicy)
      .values({
        id: generateId(),
        workspaceId: ids.workspaceId,
        resourceType: 'credential_group',
        resourceId: memberFixture.groupId,
        document: compileCredentialGroupWorkflowAccessPolicy({
          credentialGroupId: memberFixture.groupId,
          allowedWorkflowIds: [],
        }),
        createdBy: ids.aliceId,
        updatedBy: ids.aliceId,
      })
      .onConflictDoNothing()
    await memberAccess.grantKnowledgeConnectorCredentialAccess(
      {
        workspaceId: ids.workspaceId,
        credentialGroupId: memberFixture.groupId,
        credentialGroupOptionId: memberFixture.optionId,
        connectorId: memberFixture.connectorId,
      },
      ids.aliceId
    )
    const old = await addDocument(
      ids.knowledgeBaseId,
      memberFixture.connectorId,
      'google_drive',
      sourceDoc('old-member'),
      { userId: ids.aliceId, workspaceId: ids.workspaceId },
      {},
      'members',
      createMemberSyncLease(memberFixture.connectorId, memberFixture.runId)
    )
    await recordMemberObservations(db, alice.id, [old.documentId], 'old-generation')
    await materializeDocumentAcls(memberFixture.connectorId, [old.documentId])
    await db
      .update(knowledgeConnector)
      .set({ memberSyncStatus: 'idle', memberSyncLockToken: null })
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    pagedSource()
    const first = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(first.error).toBeUndefined()
    expect(first.membersIncomplete).toBe(1)
    const [partial] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(partial.listingCheckpoint).toMatchObject({ cursor: '25', complete: false })
    expect(partial.memberSyncedThrough).toBeNull()
    const [partialConnector] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    expect(partialConnector.directoryCheckpoint).toMatchObject({ phase: 'complete' })
    expect(
      await db
        .select()
        .from(knowledgeDocumentObservation)
        .where(eq(knowledgeDocumentObservation.documentId, old.documentId))
    ).toHaveLength(1)
    const second = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(second.error).toBeUndefined()
    expect(second.membersCompleted).toBe(1)
    const [complete] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(complete.listingCheckpoint).toBeNull()
    const [completeConnector] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    expect(completeConnector.directoryCheckpoint).toBeNull()
    expect(complete.memberSyncedThrough).toEqual(
      new Date(String(partial.listingCheckpoint!.startedAt))
    )
    expect(
      await db
        .select()
        .from(knowledgeDocumentObservation)
        .where(eq(knowledgeDocumentObservation.documentId, old.documentId))
    ).toHaveLength(0)
    const observed = await db
      .select()
      .from(knowledgeDocumentObservation)
      .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    expect(observed).toHaveLength(2)
    expect(new Set(observed.map((item) => item.runId)).size).toBe(1)
    const extra = Array.from({ length: 1_001 }, (_, index) => ({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId: memberFixture.connectorId,
      externalId: `disconnect-${index}`,
      filename: `Document ${index}`,
      fileUrl: '',
      fileSize: 0,
      mimeType: 'text/plain',
      processingStatus: 'failed',
      acl: [complete.subjectToken],
    }))
    for (let offset = 0; offset < extra.length; offset += 500)
      await db.insert(document).values(extra.slice(offset, offset + 500))
    await recordMemberObservations(
      db,
      alice.id,
      extra.map((row) => row.id),
      'disconnect-fixture'
    )
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked' })
      .where(eq(credentialGroupEnrollment.id, alice.enrollmentId))
    const disconnected = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(disconnected.error).toBeUndefined()
    const remaining = await db
      .select({ acl: document.acl })
      .from(document)
      .where(eq(document.connectorId, memberFixture.connectorId))
    expect(remaining.every((row) => row.acl.length === 0)).toBe(true)
    const [suspended] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(suspended.status).toBe('suspended')
    expect(suspended.listingCheckpoint).toBeNull()
    const retained = await db
      .select({ id: knowledgeDocumentObservation.documentId })
      .from(knowledgeDocumentObservation)
      .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    expect(retained).toHaveLength(1_003)
    const rewriteRun = generateId()
    await db
      .update(knowledgeConnector)
      .set({ memberSyncStatus: 'running', memberSyncLockToken: rewriteRun })
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    await db
      .update(knowledgeConnectorMember)
      .set({ listingCheckpoint: { kind: 'membership', cursor: null, removeMember: true } })
      .where(eq(knowledgeConnectorMember.id, alice.id))
    await db
      .update(document)
      .set({ acl: [complete.subjectToken] })
      .where(
        inArray(
          document.id,
          retained.map((row) => row.id)
        )
      )
    const originalLease = createMemberSyncLease(memberFixture.connectorId, rewriteRun)
    const replay: Parameters<typeof resumeMembershipRewrites>[0] = {
      connectorId: memberFixture.connectorId,
      runId: rewriteRun,
      deadlineAt: Date.now() + 60_000,
      lease: {
        ...originalLease,
        beatIfDue: async () => {
          await originalLease.beatIfDue()
          replay.deadlineAt = Date.now() - 1
        },
      },
    }
    expect(await resumeMembershipRewrites(replay)).toBe(false)
    const [paused] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(paused.listingCheckpoint).toMatchObject({
      kind: 'membership',
      cursor: expect.any(String),
      removeMember: true,
    })
    expect(
      await db
        .select()
        .from(knowledgeDocumentObservation)
        .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    ).toHaveLength(1_003)
    const replacementRun = generateId()
    await db
      .update(knowledgeConnector)
      .set({ memberSyncLockToken: replacementRun })
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    replay.deadlineAt = Date.now() + 60_000
    await expect(resumeMembershipRewrites(replay)).rejects.toThrow('reclaimed')
    expect(
      await resumeMembershipRewrites({
        connectorId: memberFixture.connectorId,
        runId: replacementRun,
        deadlineAt: Date.now() + 60_000,
        lease: createMemberSyncLease(memberFixture.connectorId, replacementRun),
      })
    ).toBe(true)
    expect(
      await db
        .select()
        .from(knowledgeConnectorMember)
        .where(eq(knowledgeConnectorMember.id, alice.id))
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(knowledgeDocumentObservation)
        .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    ).toHaveLength(0)
    const rewritten = await db
      .select({ acl: document.acl })
      .from(document)
      .where(eq(document.connectorId, memberFixture.connectorId))
    expect(rewritten.every((row) => row.acl.length === 0)).toBe(true)
  })

  it('preserves per-user failures and observations through a later capacity deferral and recovers after access is restored', async () => {
    const memberFixture = await seedKnowledgeMemberFixture(ids)
    const [alice, bob] = memberFixture.members
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked' })
      .where(eq(credentialGroupEnrollment.id, bob.enrollmentId))
    await db
      .insert(resourcePolicy)
      .values({
        id: generateId(),
        workspaceId: ids.workspaceId,
        resourceType: 'credential_group',
        resourceId: memberFixture.groupId,
        document: compileCredentialGroupWorkflowAccessPolicy({
          credentialGroupId: memberFixture.groupId,
          allowedWorkflowIds: [],
        }),
        createdBy: ids.aliceId,
        updatedBy: ids.aliceId,
      })
      .onConflictDoNothing()
    await memberAccess.grantKnowledgeConnectorCredentialAccess(
      {
        workspaceId: ids.workspaceId,
        credentialGroupId: memberFixture.groupId,
        credentialGroupOptionId: memberFixture.optionId,
        connectorId: memberFixture.connectorId,
      },
      ids.aliceId
    )
    await db
      .update(knowledgeConnector)
      .set({ memberSyncStatus: 'idle', memberSyncLockToken: null })
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    fixture.list.mockImplementation(async (_token, _source, cursor) => ({
      documents: cursor
        ? [sourceDoc('member-next-page')]
        : ['member-healthy', 'member-failed', 'member-paced'].map((externalId) => ({
            ...sourceDoc(externalId),
            content: '',
            contentDeferred: true,
          })),
      hasMore: !cursor,
      nextCursor: cursor ? undefined : 'healthy-page',
    }))
    const denial = Object.assign(new Error('private provider response fixture'), { status: 403 })
    let capacityAvailable = false
    let contentAccessible = false
    fixture.get.mockImplementation(async (_token, _source, externalId: string) => {
      if (externalId === 'member-failed' && !contentAccessible) throw denial
      if (externalId === 'member-paced' && !capacityAvailable) {
        throw new ProviderCapacityDeferredError('admission_timeout', { retryAfterMs: 60_000 })
      }
      return sourceDoc(externalId)
    })
    const deferred = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(deferred.error).toBeUndefined()
    expect(deferred.deferred).toMatchObject({ reason: 'admission_timeout' })
    expect(deferred.docsFailed).toBe(1)
    expect(deferred.membersCompleted).toBe(0)
    expect(deferred.listingIncomplete).toBe(true)
    const rows = await db
      .select()
      .from(document)
      .where(eq(document.connectorId, memberFixture.connectorId))
    const placeholder = rows.find((row) => row.externalId === 'member-failed')!
    expect(placeholder).toMatchObject({
      processingStatus: 'failed',
      fileUrl: '',
      storageKey: null,
      contentHash: null,
      processingError: getConnectorFailureDiagnostic(denial)?.message,
    })
    expect(placeholder.processingError).not.toContain('private provider response fixture')
    expect(rows.find((row) => row.externalId === 'member-healthy')?.processingStatus).toBe(
      'completed'
    )
    expect(rows).toHaveLength(2)
    const [pausedMember] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(pausedMember.listingCheckpoint).toMatchObject({
      cursor: null,
      complete: false,
      listedCount: 0,
      contentFailures: true,
    })
    expect(pausedMember.memberSyncedThrough).toBeNull()
    const partialObservations = await db
      .select()
      .from(knowledgeDocumentObservation)
      .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    expect(partialObservations.map((observation) => observation.documentId).sort()).toEqual(
      rows.map((row) => row.id).sort()
    )
    expect(new Set(partialObservations.map((observation) => observation.runId))).toEqual(
      new Set([pausedMember.listingCheckpoint!.generationId])
    )

    capacityAvailable = true
    await db
      .update(knowledgeConnectorMember)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(knowledgeConnectorMember.id, alice.id))
    fixture.get.mockClear()
    fixture.list.mockClear()
    const failed = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(failed.error).toBeUndefined()
    expect(failed.deferred).toBeUndefined()
    expect(failed.docsFailed).toBe(1)
    expect(failed.membersCompleted).toBe(1)
    expect(failed.listingIncomplete).toBe(true)
    expect(fixture.list.mock.calls[0]?.[2]).toBeUndefined()
    expect(fixture.get.mock.calls.map((call) => call[2])).toEqual(['member-failed', 'member-paced'])
    const [memberAfterFailure] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(memberAfterFailure.lastError).toBe(SOURCE_CONTENT_ERROR)
    expect(memberAfterFailure.memberSyncedThrough).toBeInstanceOf(Date)
    expect(memberAfterFailure.listingCheckpoint).toBeNull()
    expect(
      await db
        .select()
        .from(knowledgeDocumentObservation)
        .where(eq(knowledgeDocumentObservation.memberId, alice.id))
    ).toHaveLength(4)

    await db
      .update(knowledgeConnectorMember)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(knowledgeConnectorMember.id, alice.id))
    contentAccessible = true
    fixture.list.mockClear()
    const recovered = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(recovered.error).toBeUndefined()
    expect(recovered.docsFailed).toBe(0)
    expect(fixture.list.mock.calls[0]?.[4]).toBeUndefined()
    const [restored] = await db.select().from(document).where(eq(document.id, placeholder.id))
    expect(restored.processingStatus).toBe('completed')
    expect(restored.processingError).toBeNull()
    expect(restored.contentHash).toBe('hash-member-failed')
    const [memberAfterRecovery] = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.id, alice.id))
    expect(memberAfterRecovery.lastError).toBeNull()
  })
  it('reconciles a multi-page credential directory without removing members after a failed middle page', async () => {
    const memberFixture = await seedKnowledgeMemberFixture(ids)
    await db
      .insert(resourcePolicy)
      .values({
        id: generateId(),
        workspaceId: ids.workspaceId,
        resourceType: 'credential_group',
        resourceId: memberFixture.groupId,
        document: compileCredentialGroupWorkflowAccessPolicy({
          credentialGroupId: memberFixture.groupId,
          allowedWorkflowIds: [],
        }),
        createdBy: ids.aliceId,
        updatedBy: ids.aliceId,
      })
      .onConflictDoNothing()
    await memberAccess.grantKnowledgeConnectorCredentialAccess(
      {
        workspaceId: ids.workspaceId,
        credentialGroupId: memberFixture.groupId,
        credentialGroupOptionId: memberFixture.optionId,
        connectorId: memberFixture.connectorId,
      },
      ids.aliceId
    )
    const additional = Array.from({ length: 101 }, () => ({
      credentialId: generateId(),
      enrollmentId: generateId(),
      subjectId: generateId(),
    }))
    await db.insert(credentialGroupEnrollment).values(
      additional.map((row): typeof credentialGroupEnrollment.$inferInsert => ({
        id: row.enrollmentId,
        credentialGroupId: memberFixture.groupId,
        email: `${row.subjectId}@fixture.test`,
        status: 'completed',
        invitationTokenHash: createHash('sha256').update(generateId()).digest('hex'),
        invitationExpiresAt: new Date(Date.now() + 60_000),
        invitedAt: new Date(),
      }))
    )
    await db.insert(credential).values(
      additional.map((row): typeof credential.$inferInsert => ({
        id: row.credentialId,
        workspaceId: ids.workspaceId,
        type: 'managed_oauth',
        displayName: 'Directory fixture',
        providerId: 'google-drive',
        authorizationAppId: 'fixture-app',
        credentialGroupEnrollmentId: row.enrollmentId,
        credentialGroupOptionId: memberFixture.optionId,
        managedOauthScopeVersion: 1,
        providerSubjectId: row.subjectId,
        providerTenantId: 'fixture-domain',
        managedOauthStatus: 'active',
        grantedScopes: ['drive.readonly'],
        encryptedOauthTokenSet: 'fixture-not-an-oauth-token',
        grantedAt: new Date(),
        createdBy: ids.aliceId,
      }))
    )
    await db
      .update(knowledgeConnector)
      .set({ memberSyncStatus: 'idle', memberSyncLockToken: null })
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    const actualList = memberAccess.listKnowledgeConnectorMemberCredentials
    const directory = vi
      .spyOn(memberAccess, 'listKnowledgeConnectorMemberCredentials')
      .mockImplementation(async (input) => {
        if (input.cursor) throw new Error('Directory page temporarily unavailable')
        return actualList(input)
      })
    const failed = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(failed.error).toContain('Directory page temporarily unavailable')
    expect(directory).toHaveBeenCalledTimes(2)
    const [directoryInterrupted] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    expect(directoryInterrupted.directoryCheckpoint).toMatchObject({
      phase: 'listing',
      cursor: expect.any(String),
    })
    const beforeResume = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.connectorId, memberFixture.connectorId))
    expect(beforeResume).toHaveLength(100)
    expect(
      beforeResume.every((row) => row.status === 'active' && row.listingCheckpoint === null)
    ).toBe(true)
    expect(
      memberFixture.members.every((member) => beforeResume.some((row) => row.id === member.id))
    ).toBe(true)
    directory.mockImplementation(actualList)
    directory.mockClear()
    fixture.list.mockResolvedValue({ documents: [], hasMore: false })
    const recovered = await executeMemberSync(memberFixture.connectorId, {
      billingAttribution: billing,
    })
    expect(recovered.error).toBeUndefined()
    expect(directory.mock.calls[0]?.[0].cursor).toBe(
      directoryInterrupted.directoryCheckpoint!.cursor
    )
    const complete = await db
      .select()
      .from(knowledgeConnectorMember)
      .where(eq(knowledgeConnectorMember.connectorId, memberFixture.connectorId))
    expect(complete).toHaveLength(103)
    expect(complete.every((row) => row.status === 'active')).toBe(true)
    expect(recovered.membersCompleted).toBe(103)
    const [directoryComplete] = await db
      .select()
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, memberFixture.connectorId))
    expect(directoryComplete.directoryCheckpoint).toBeNull()
    directory.mockRestore()
  }, 60_000)
})
