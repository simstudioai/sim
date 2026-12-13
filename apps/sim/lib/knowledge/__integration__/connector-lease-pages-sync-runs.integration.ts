import { db } from '@sim/db'
import {
  document,
  knowledgeConnector,
  knowledgeConnectorMember,
  knowledgeConnectorMemberSyncLog,
  resourcePolicy,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const provider = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), changes: vi.fn() }))
vi.mock('@/connectors/registry.server', () => ({
  CONNECTOR_REGISTRY: {
    google_drive: {
      id: 'google_drive',
      name: 'Fixture Drive',
      auth: { mode: 'oauth', provider: 'google-drive' },
      permissionScopedListing: { capFieldIds: [] },
      listDocuments: provider.list,
      getDocument: provider.get,
      getChangeCursor: async () => 'fixture-start',
      listChanges: provider.changes,
    },
  },
}))

import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { compileCredentialGroupWorkflowAccessPolicy } from '@/lib/credential-groups/application/workflow-access-policy'
import {
  adminLease,
  DOCUMENTS,
  expectBounded,
  ids,
  losingAfter,
  members,
  PAGE,
  reclaimAdmin,
  seedDocuments,
  storedAcls,
  useLeasePageFixture,
  writesPerTransaction,
} from '@/lib/knowledge/__integration__/connector-lease-pages.test-helpers'
import * as connectorTokens from '@/lib/knowledge/connectors/access-token'
import * as memberAccess from '@/lib/knowledge/connectors/member-access'
import * as memberObservations from '@/lib/knowledge/connectors/member-observations'
import {
  materializeDocumentAcls,
  recordMemberObservations,
} from '@/lib/knowledge/connectors/member-observations'
import {
  executeMemberSync,
  resumeMembershipRewrites,
} from '@/lib/knowledge/connectors/member-sync-engine'
import { executeSync } from '@/lib/knowledge/connectors/sync-engine'
import {
  createMemberSyncLease,
  leaseTransaction,
  SyncLockLostException,
} from '@/lib/knowledge/connectors/sync-lock'
import * as syncPersistence from '@/lib/knowledge/connectors/sync-persistence'
import { restoreWorkspaceDocumentAcls } from '@/lib/knowledge/connectors/sync-persistence'

describe('connector lease ACL pages in PostgreSQL', () => {
  useLeasePageFixture()

  describe('restoreWorkspaceDocumentAcls', () => {
    beforeEach(async () => {
      await db
        .update(knowledgeConnector)
        .set({ accessMode: 'workspace' })
        .where(eq(knowledgeConnector.id, ids.connectorId))
    })

    it('restores a hidden connector one page per transaction and reports every document', async () => {
      await seedDocuments(ids.connectorId, [])

      await expect(
        restoreWorkspaceDocumentAcls(
          ids.connectorId,
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ restored: DOCUMENTS, finished: true })

      expect(await writesPerTransaction(ids.connectorId)).toEqual([
        PAGE,
        PAGE,
        DOCUMENTS - 2 * PAGE,
      ])
      await expectBounded(ids.connectorId)
      expect((await storedAcls(ids.connectorId)).every((acl) => acl.join() === 'ws')).toBe(true)
      await expect(
        restoreWorkspaceDocumentAcls(
          ids.connectorId,
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ restored: 0, finished: true })
    })

    it('finishes a pending rewrite before a sync completes, outside the completion transaction', async () => {
      await db
        .update(knowledgeConnector)
        .set({ status: 'active', syncLockToken: null, accessRewritePending: true })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      const seeded = await seedDocuments(ids.connectorId, [])
      await db
        .update(document)
        .set({ sourceSeenAt: sql`now() + interval '1 day'`, storageKey: sql`'kb/fixture/' || id` })
        .where(eq(document.connectorId, ids.connectorId))
      provider.list.mockResolvedValue({
        documents: seeded.map((row) => ({
          externalId: row.externalId,
          title: row.filename,
          content: '',
          contentDeferred: true,
          contentHash: 'fixture-content',
          mimeType: 'text/plain',
        })),
        hasMore: false,
      })
      const token = vi
        .spyOn(connectorTokens, 'resolveConnectorAccessToken')
        .mockResolvedValue({ accessToken: 'fixture-token' } as never)
      try {
        const result = await executeSync(ids.connectorId, {
          billingAttribution: await resolveBillingAttribution({
            actorUserId: ids.aliceId,
            workspaceId: ids.workspaceId,
          }),
        })
        expect(result.error).toBeUndefined()
      } finally {
        token.mockRestore()
      }

      expect((await storedAcls(ids.connectorId)).every((acl) => acl.join() === 'ws')).toBe(true)
      expect(await writesPerTransaction(ids.connectorId)).toEqual([
        PAGE,
        PAGE,
        DOCUMENTS - 2 * PAGE,
      ])
      await expectBounded(ids.connectorId)
      const [connector] = await db
        .select({
          status: knowledgeConnector.status,
          syncLockToken: knowledgeConnector.syncLockToken,
          accessRewritePending: knowledgeConnector.accessRewritePending,
        })
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, ids.connectorId))
      expect(connector).toEqual({
        status: 'active',
        syncLockToken: null,
        accessRewritePending: false,
      })
    })

    /** A restore stops between pages at its deadline; a later walk resumes from what is still off. */
    it('stops a restore between pages at its deadline and resumes it on the next walk', async () => {
      await seedDocuments(ids.connectorId, [])
      let clock = Date.now()
      const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
      let pages = 0
      try {
        const partial = await restoreWorkspaceDocumentAcls(
          ids.connectorId,
          leaseTransaction(ids.connectorId, adminLease()),
          {
            deadlineAt: clock + 1_000,
            beforePage: async () => {
              pages += 1
              /** The window read and the first page run; the budget passes before the next window. */
              if (pages === 3) clock += 2_000
            },
          }
        )
        expect(partial).toEqual({ restored: PAGE, finished: false })
      } finally {
        now.mockRestore()
      }
      await expect(
        restoreWorkspaceDocumentAcls(
          ids.connectorId,
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ restored: DOCUMENTS - PAGE, finished: true })
      expect((await storedAcls(ids.connectorId)).every((acl) => acl.join() === 'ws')).toBe(true)
    })

    /** A sync whose restore ran out of budget keeps the flag and comes back at once to finish it. */
    it('keeps the pending rewrite of a sync whose restore did not finish', async () => {
      await db
        .update(knowledgeConnector)
        .set({ status: 'active', syncLockToken: null, accessRewritePending: true })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      const seeded = await seedDocuments(ids.connectorId, [])
      await db
        .update(document)
        .set({ sourceSeenAt: sql`now() + interval '1 day'`, storageKey: sql`'kb/fixture/' || id` })
        .where(eq(document.connectorId, ids.connectorId))
      provider.list.mockResolvedValue({
        documents: seeded.map((row) => ({
          externalId: row.externalId,
          title: row.filename,
          content: '',
          contentDeferred: true,
          contentHash: 'fixture-content',
          mimeType: 'text/plain',
        })),
        hasMore: false,
      })
      const token = vi
        .spyOn(connectorTokens, 'resolveConnectorAccessToken')
        .mockResolvedValue({ accessToken: 'fixture-token' } as never)
      const original = syncPersistence.restoreWorkspaceDocumentAcls
      const restore = vi
        .spyOn(syncPersistence, 'restoreWorkspaceDocumentAcls')
        .mockImplementationOnce((connectorId, transaction, options) =>
          original(connectorId, transaction, { ...options, deadlineAt: Date.now() - 1 })
        )
      const billing = await resolveBillingAttribution({
        actorUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
      })
      const state = async () => {
        const [row] = await db
          .select({
            accessRewritePending: knowledgeConnector.accessRewritePending,
            nextSyncAt: knowledgeConnector.nextSyncAt,
          })
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, ids.connectorId))
        return row
      }
      try {
        expect((await executeSync(ids.connectorId, { billingAttribution: billing })).error).toBe(
          undefined
        )
        /** The sync hands its own run budget to the restore. */
        expect(restore).toHaveBeenCalledWith(
          ids.connectorId,
          expect.any(Function),
          expect.objectContaining({ deadlineAt: expect.any(Number) })
        )
        const unfinished = await state()
        expect(unfinished?.accessRewritePending).toBe(true)
        expect(unfinished?.nextSyncAt?.getTime()).toBeLessThanOrEqual(Date.now())
        expect((await storedAcls(ids.connectorId)).every((acl) => acl.length === 0)).toBe(true)

        expect((await executeSync(ids.connectorId, { billingAttribution: billing })).error).toBe(
          undefined
        )
        expect((await state())?.accessRewritePending).toBe(false)
        expect((await storedAcls(ids.connectorId)).every((acl) => acl.join() === 'ws')).toBe(true)
      } finally {
        token.mockRestore()
        restore.mockRestore()
      }
    })

    /** An admin connector still hiding its documents lists nothing until the walk is done. */
    it('lists nothing and keeps the pending rewrite while an admin hide is unfinished', async () => {
      provider.list.mockClear()
      await db
        .update(knowledgeConnector)
        .set({
          accessMode: 'admin',
          status: 'active',
          syncLockToken: null,
          accessRewritePending: true,
        })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      await seedDocuments(ids.connectorId, ['ws'])
      const token = vi
        .spyOn(connectorTokens, 'resolveConnectorAccessToken')
        .mockResolvedValue({ accessToken: 'fixture-token' } as never)
      const hide = vi
        .spyOn(memberObservations, 'rewriteConnectorAcls')
        .mockImplementationOnce(async (_connectorId, _target, options) => {
          expect(options?.deadlineAt).toEqual(expect.any(Number))
          return false
        })
      try {
        const result = await executeSync(ids.connectorId, {
          billingAttribution: await resolveBillingAttribution({
            actorUserId: ids.aliceId,
            workspaceId: ids.workspaceId,
          }),
        })
        expect(result.error).toBeUndefined()
        expect(hide).toHaveBeenCalledOnce()
        expect(provider.list).not.toHaveBeenCalled()
        const [row] = await db
          .select({
            accessRewritePending: knowledgeConnector.accessRewritePending,
            syncLockToken: knowledgeConnector.syncLockToken,
          })
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, ids.connectorId))
        expect(row).toEqual({ accessRewritePending: true, syncLockToken: null })
      } finally {
        token.mockRestore()
        hide.mockRestore()
      }
    })

    /** Only a pending switch leaves workspace documents off the workspace ACL; a healthy sync never walks them. */
    it('does not walk a workspace connector without a pending rewrite', async () => {
      await db
        .update(knowledgeConnector)
        .set({ status: 'active', syncLockToken: null, accessRewritePending: false })
        .where(eq(knowledgeConnector.id, ids.connectorId))
      const seeded = await seedDocuments(ids.connectorId, ['ws'])
      await db
        .update(document)
        .set({ sourceSeenAt: sql`now() + interval '1 day'`, storageKey: sql`'kb/fixture/' || id` })
        .where(eq(document.connectorId, ids.connectorId))
      provider.list.mockResolvedValue({
        documents: seeded.map((row) => ({
          externalId: row.externalId,
          title: row.filename,
          content: '',
          contentDeferred: true,
          contentHash: 'fixture-content',
          mimeType: 'text/plain',
        })),
        hasMore: false,
      })
      const token = vi
        .spyOn(connectorTokens, 'resolveConnectorAccessToken')
        .mockResolvedValue({ accessToken: 'fixture-token' } as never)
      const restore = vi.spyOn(syncPersistence, 'restoreWorkspaceDocumentAcls')
      try {
        const result = await executeSync(ids.connectorId, {
          billingAttribution: await resolveBillingAttribution({
            actorUserId: ids.aliceId,
            workspaceId: ids.workspaceId,
          }),
        })
        expect(result.error).toBeUndefined()
        expect(restore).not.toHaveBeenCalled()
      } finally {
        token.mockRestore()
        restore.mockRestore()
      }
    })

    it('restores nothing once the connector has left workspace mode', async () => {
      await seedDocuments(ids.connectorId, [])
      await db
        .update(knowledgeConnector)
        .set({ accessMode: 'admin' })
        .where(eq(knowledgeConnector.id, ids.connectorId))

      await expect(
        restoreWorkspaceDocumentAcls(
          ids.connectorId,
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ restored: 0, finished: true })
      expect((await storedAcls(ids.connectorId)).every((acl) => acl.length === 0)).toBe(true)
    })

    it('stops at the first page after the lease is lost', async () => {
      await seedDocuments(ids.connectorId, [])

      await expect(
        restoreWorkspaceDocumentAcls(
          ids.connectorId,
          losingAfter(1, leaseTransaction(ids.connectorId, adminLease()), reclaimAdmin)
        )
      ).rejects.toBeInstanceOf(SyncLockLostException)

      expect((await storedAcls(ids.connectorId)).filter((acl) => acl.length > 0)).toHaveLength(PAGE)
    })
  })

  describe('resumeMembershipRewrites', () => {
    it('rematerialises a changed member one page per lease transaction', async () => {
      const seeded = await seedDocuments(members.connectorId, [])
      const [member] = members.members
      await recordMemberObservations(
        db,
        member.id,
        seeded.map((row) => row.id),
        members.runId
      )
      await db
        .update(knowledgeConnectorMember)
        .set({ listingCheckpoint: { kind: 'membership', cursor: null, removeMember: false } })
        .where(eq(knowledgeConnectorMember.id, member.id))

      await expect(
        resumeMembershipRewrites({
          connectorId: members.connectorId,
          runId: members.runId,
          deadlineAt: Date.now() + 60_000,
          lease: createMemberSyncLease(members.connectorId, members.runId),
        })
      ).resolves.toBe(true)

      expect(
        (await storedAcls(members.connectorId)).every((acl) => acl.join() === member.subjectToken)
      ).toBe(true)
      expect(await writesPerTransaction(members.connectorId)).toEqual([
        PAGE,
        PAGE,
        DOCUMENTS - 2 * PAGE,
      ])
      await expectBounded(members.connectorId)
    })
  })

  describe('member listing materialisation', () => {
    beforeEach(async () => {
      provider.list.mockReset()
      provider.get.mockReset()
      provider.changes.mockReset()
      await db
        .insert(resourcePolicy)
        .values({
          id: generateId(),
          workspaceId: ids.workspaceId,
          resourceType: 'credential_group',
          resourceId: members.groupId,
          document: compileCredentialGroupWorkflowAccessPolicy({
            credentialGroupId: members.groupId,
            allowedWorkflowIds: [],
          }),
          createdBy: ids.aliceId,
          updatedBy: ids.aliceId,
        })
        .onConflictDoNothing()
      await memberAccess.grantKnowledgeConnectorCredentialAccess(
        {
          workspaceId: ids.workspaceId,
          credentialGroupId: members.groupId,
          credentialGroupOptionId: members.optionId,
          connectorId: members.connectorId,
        },
        ids.aliceId
      )
      await db
        .update(knowledgeConnector)
        .set({ status: 'active', memberSyncStatus: 'idle', memberSyncLockToken: null })
        .where(eq(knowledgeConnector.id, members.connectorId))
    })

    it('observes and materialises a large listing one page per lease transaction', async () => {
      const seeded = await seedDocuments(members.connectorId, [])
      /** Content this run already read stays unchanged, so only visibility is written. */
      await db
        .update(document)
        .set({ sourceSeenAt: sql`now() + interval '1 day'` })
        .where(eq(document.connectorId, members.connectorId))
      const seenStamps = () =>
        db
          .select({ id: document.id, sourceSeenAt: document.sourceSeenAt })
          .from(document)
          .where(eq(document.connectorId, members.connectorId))
          .orderBy(document.id)
      const seenBefore = await seenStamps()
      provider.list.mockResolvedValue({
        documents: seeded.map((row) => ({
          externalId: row.externalId,
          title: row.filename,
          content: '',
          contentDeferred: true,
          contentHash: 'fixture-content',
          mimeType: 'text/plain',
        })),
        hasMore: false,
      })

      const result = await executeMemberSync(members.connectorId, {
        billingAttribution: await resolveBillingAttribution({
          actorUserId: ids.aliceId,
          workspaceId: ids.workspaceId,
        }),
      })

      expect(result.error).toBeUndefined()
      expect(result.membersCompleted).toBe(2)
      expect(provider.get).not.toHaveBeenCalled()
      const tokens = members.members.map((member) => member.subjectToken).sort()
      expect(
        (await storedAcls(members.connectorId)).every((acl) => acl.join() === tokens.join())
      ).toBe(true)
      const perTransaction = await writesPerTransaction(members.connectorId)
      expect(perTransaction.reduce((total, writes) => total + writes, 0)).toBe(2 * DOCUMENTS)
      expect(Math.max(...perTransaction)).toBeLessThanOrEqual(PAGE)
      await expectBounded(members.connectorId)
      /** A row already stamped at or after this run's start is not rewritten by the seen stamp. */
      expect(await seenStamps()).toEqual(seenBefore)
    })

    it('rematerialises what a change feed withdrew one page per lease transaction', async () => {
      const tokens = members.members.map((member) => member.subjectToken).sort()
      const seeded = await seedDocuments(members.connectorId, tokens)
      for (const member of members.members)
        await recordMemberObservations(
          db,
          member.id,
          seeded.map((row) => row.id),
          members.runId
        )
      await db
        .update(knowledgeConnectorMember)
        .set({
          changeCursor: 'fixture-start',
          lastCompleteListingAt: new Date(),
          memberSyncedThrough: new Date(),
        })
        .where(eq(knowledgeConnectorMember.connectorId, members.connectorId))
      provider.changes.mockResolvedValue({
        changes: seeded.map((row) => ({ kind: 'removed', externalId: row.externalId })),
        hasMore: false,
        nextCursor: 'fixture-drained',
      })

      const result = await executeMemberSync(members.connectorId, {
        billingAttribution: await resolveBillingAttribution({
          actorUserId: ids.aliceId,
          workspaceId: ids.workspaceId,
        }),
      })

      expect(result.error).toBeUndefined()
      expect(result.observationsRemoved).toBe(2 * DOCUMENTS)
      expect((await storedAcls(members.connectorId)).every((acl) => acl.length === 0)).toBe(true)
      const perTransaction = await writesPerTransaction(members.connectorId)
      expect(perTransaction.reduce((total, writes) => total + writes, 0)).toBe(2 * DOCUMENTS)
      expect(Math.max(...perTransaction)).toBeLessThanOrEqual(PAGE)
      await expectBounded(members.connectorId)
    })
  })

  describe('member sync disable', () => {
    const billing = () =>
      resolveBillingAttribution({ actorUserId: ids.aliceId, workspaceId: ids.workspaceId })
    const connectorState = async () => {
      const [row] = await db
        .select({
          memberSyncStatus: knowledgeConnector.memberSyncStatus,
          memberSyncLockToken: knowledgeConnector.memberSyncLockToken,
        })
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, members.connectorId))
      return row
    }

    beforeEach(async () => {
      /** The option the connector synced through is gone, and no run holds the lease. */
      await db
        .update(knowledgeConnector)
        .set({
          credentialGroupOptionId: null,
          memberSyncStatus: 'idle',
          memberSyncLockToken: null,
        })
        .where(eq(knowledgeConnector.id, members.connectorId))
    })

    it('resumes an interrupted disable and ends disabled with every ACL revoked', async () => {
      const tokens = members.members.map((member) => member.subjectToken).sort()
      const seeded = await seedDocuments(members.connectorId, tokens)
      await recordMemberObservations(
        db,
        members.members[0].id,
        seeded.map((row) => row.id),
        members.runId
      )
      /** The third page fails, as a statement timeout would: two pages have committed. */
      await db.execute(
        sql.raw(`CREATE OR REPLACE FUNCTION fail_after_acl_writes() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF (SELECT count(*) FROM lease_page_acl_writes WHERE connector_id = NEW.connector_id) >= 30
          THEN RAISE EXCEPTION 'fixture statement failure'; END IF;
          RETURN NEW;
        END $$`)
      )
      await db.execute(
        sql`CREATE TRIGGER fail_after_acl_writes BEFORE UPDATE OF acl ON document FOR EACH ROW
          WHEN (NEW.connector_id = ${sql.raw(`'${members.connectorId}'`)})
          EXECUTE FUNCTION fail_after_acl_writes()`
      )

      const interrupted = await executeMemberSync(members.connectorId, {
        billingAttribution: await billing(),
      })

      expect(interrupted.error).toBeTruthy()
      expect((await connectorState())?.memberSyncStatus).not.toBe('disabled')
      const midway = await storedAcls(members.connectorId)
      expect(midway.filter((acl) => acl.length === 0)).toHaveLength(2 * PAGE)
      /** A document not yet revoked keeps only the grant it had; nothing is broadened. */
      expect(
        midway.filter((acl) => acl.length > 0).every((acl) => acl.join() === tokens.join())
      ).toBe(true)
      /** Members are suspended first, so a rematerialisation in the meantime grants nobody. */
      const suspended = await db
        .select({ status: knowledgeConnectorMember.status })
        .from(knowledgeConnectorMember)
        .where(eq(knowledgeConnectorMember.connectorId, members.connectorId))
      expect(suspended.every((row) => row.status === 'suspended')).toBe(true)

      await db.execute(sql`DROP TRIGGER fail_after_acl_writes ON document`)
      const unrevoked = seeded.at(-1)!.id
      expect(
        await leaseTransaction(members.connectorId)((tx) =>
          materializeDocumentAcls(members.connectorId, [unrevoked], tx)
        )
      ).toBe(1)
      const [rematerialized] = await db
        .select({ acl: document.acl })
        .from(document)
        .where(eq(document.id, unrevoked))
      expect(rematerialized.acl).toEqual([])
      const resumed = await executeMemberSync(members.connectorId, {
        billingAttribution: await billing(),
      })

      expect(resumed.skipReason).toBe('connector_not_syncable')
      expect(await connectorState()).toEqual({
        memberSyncStatus: 'disabled',
        memberSyncLockToken: null,
      })
      expect((await storedAcls(members.connectorId)).every((acl) => acl.length === 0)).toBe(true)
      expect(Math.max(...(await writesPerTransaction(members.connectorId)))).toBeLessThanOrEqual(
        PAGE
      )
      await expectBounded(members.connectorId)
      const [{ granted }] = await db
        .select({ granted: sql<number>`count(*)::int` })
        .from(document)
        .where(
          and(eq(document.connectorId, members.connectorId), sql`cardinality(${document.acl}) > 0`)
        )
      expect(granted).toBe(0)
    })

    it('closes a run whose disable of a removed option fails as an ordinary failure', async () => {
      /** The option id is set but no longer exists, which membership reconciliation reports. */
      await db
        .update(knowledgeConnector)
        .set({ credentialGroupOptionId: generateId() })
        .where(eq(knowledgeConnector.id, members.connectorId))
      await seedDocuments(
        members.connectorId,
        members.members.map((member) => member.subjectToken).sort()
      )
      await db.execute(
        sql.raw(`CREATE OR REPLACE FUNCTION fail_after_acl_writes() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture statement failure'; END $$`)
      )
      await db.execute(
        sql`CREATE TRIGGER fail_after_acl_writes BEFORE UPDATE OF acl ON document FOR EACH ROW
          WHEN (NEW.connector_id = ${sql.raw(`'${members.connectorId}'`)})
          EXECUTE FUNCTION fail_after_acl_writes()`
      )

      const failed = await executeMemberSync(members.connectorId, {
        billingAttribution: await billing(),
      })

      expect(failed.error).toBeTruthy()
      const state = await connectorState()
      expect(state?.memberSyncStatus).toBe('error')
      expect(state?.memberSyncLockToken).toBeNull()
      const [log] = await db
        .select({ status: knowledgeConnectorMemberSyncLog.status })
        .from(knowledgeConnectorMemberSyncLog)
        .where(eq(knowledgeConnectorMemberSyncLog.connectorId, members.connectorId))
      expect(log?.status).toBe('failed')

      await db.execute(sql`DROP TRIGGER fail_after_acl_writes ON document`)
      await executeMemberSync(members.connectorId, { billingAttribution: await billing() })
      expect((await connectorState())?.memberSyncStatus).toBe('disabled')
      expect((await storedAcls(members.connectorId)).every((acl) => acl.length === 0)).toBe(true)
    })
  })
})
