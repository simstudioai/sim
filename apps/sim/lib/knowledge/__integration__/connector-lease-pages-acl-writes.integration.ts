import { db } from '@sim/db'
import {
  document,
  embedding,
  knowledgeConnector,
  knowledgeConnectorMember,
  knowledgeDocumentObservation,
} from '@sim/db/schema'
import { installProjectionSourceAcl } from '@sim/db/script-migrations/0021_embedding_search_connector'
import { installKnowledgeProjectionAsync } from '@sim/db/script-migrations/0024_knowledge_projection_async'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { beforeAll, describe, expect, it, vi } from 'vitest'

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

import { PROJECTION_ROW_BATCH_SIZE } from '@sim/db/knowledge-projection'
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
import { seedKnowledgeMemberFixture } from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import * as memberObservations from '@/lib/knowledge/connectors/member-observations'
import {
  recordMemberObservations,
  rewriteConnectorAcls,
  sweepStaleMemberObservations,
} from '@/lib/knowledge/connectors/member-observations'
import { resumeMembershipRewrites } from '@/lib/knowledge/connectors/member-sync-engine'
import {
  createMemberSyncLease,
  leaseTransaction,
  SyncLockLostException,
  stillHoldsMemberSyncLock,
} from '@/lib/knowledge/connectors/sync-lock'
import { persistDocumentAcls } from '@/lib/knowledge/connectors/sync-persistence'

describe('connector lease ACL pages in PostgreSQL', () => {
  useLeasePageFixture()
  const alice = () => `u:${ids.aliceId}@fixture.test`
  const bob = () => `u:${ids.bobId}@fixture.test`

  describe('persistDocumentAcls', () => {
    const changed = () =>
      new Map(
        Array.from({ length: DOCUMENTS }, (_u, i) => [
          `file-${String(i).padStart(3, '0')}`,
          [bob()],
        ])
      )

    it('assigns at most one page of ACLs per lease transaction, with unchanged results', async () => {
      await seedDocuments(ids.connectorId, [alice()])

      await expect(
        persistDocumentAcls(
          ids.connectorId,
          changed(),
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ updated: DOCUMENTS, rejected: 0 })

      expect(await writesPerTransaction(ids.connectorId)).toEqual([
        PAGE,
        PAGE,
        DOCUMENTS - 2 * PAGE,
      ])
      await expectBounded(ids.connectorId)
      expect((await storedAcls(ids.connectorId)).every((acl) => acl.join() === bob())).toBe(true)
    })

    it('writes nothing further once the lease is lost between pages, keeping the pages that landed', async () => {
      await seedDocuments(ids.connectorId, [alice()])
      /** Page one is the evidence refresh (nothing unchanged), page two the first ACL batch. */
      const transaction = losingAfter(
        2,
        leaseTransaction(ids.connectorId, adminLease()),
        reclaimAdmin
      )

      await expect(
        persistDocumentAcls(ids.connectorId, changed(), transaction)
      ).rejects.toBeInstanceOf(SyncLockLostException)

      const acls = await storedAcls(ids.connectorId)
      expect(acls.filter((acl) => acl.join() === bob())).toHaveLength(PAGE)
      expect(acls.filter((acl) => acl.join() === alice())).toHaveLength(DOCUMENTS - PAGE)
    })
  })

  describe('search projection fan-out', () => {
    const CHUNKS = 20

    /** The production document trigger under test, whatever an earlier suite left installed. */
    beforeAll(async () => {
      await installProjectionSourceAcl(db.$client)
      await installKnowledgeProjectionAsync(db.$client)
    })

    /** Real chunks: the installed triggers create each chunk's search and keyword projection rows. */
    const seedChunks = async (documents: { id: string }[]) => {
      const rows = documents.flatMap((entry) =>
        Array.from({ length: CHUNKS }, (_unused, chunkIndex) => ({
          id: generateId(),
          knowledgeBaseId: ids.knowledgeBaseId,
          documentId: entry.id,
          chunkIndex,
          chunkHash: `${entry.id}-${chunkIndex}`,
          content: `lease page chunk ${chunkIndex}`,
          contentLength: 20,
          tokenCount: 4,
          embedding: [1, ...Array<number>(1535).fill(0)],
          startOffset: 0,
          endOffset: 20,
        }))
      )
      for (let offset = 0; offset < rows.length; offset += 200)
        await db.insert(embedding).values(rows.slice(offset, offset + 200))
      /** Seeds the filled vector state whose ACL updates must stay bounded. */
      const chunkIds = sql.join(
        documents.map((entry) => sql`${entry.id}`),
        sql`, `
      )
      await db.execute(sql`
        UPDATE embedding_search p SET enabled = true, connector_id = d.connector_id, acl = d.acl
        FROM document d WHERE d.id = p.document_id AND d.id IN (${chunkIds})`)
      /** Only writes made by the code under test are counted. */
      await db.execute(sql`DELETE FROM lease_page_projection_writes`)
      await db
        .update(document)
        .set({ chunkCount: CHUNKS })
        .where(
          inArray(
            document.id,
            documents.map((entry) => entry.id)
          )
        )
    }

    /** Every projection row of the connector's documents, with its ACL and the document's, as text. */
    const projectionAcls = async (connectorId: string) =>
      db.execute<{ projection: string; acl: string | null; expected: string }>(sql`
        SELECT 'embedding_search' AS projection, array_to_string(p.acl, ',') AS acl,
          array_to_string(d.acl, ',') AS expected
        FROM embedding_search p JOIN document d ON d.id = p.document_id WHERE d.connector_id = ${connectorId}`)

    /** Projection rows each transaction rewrote, per table. */
    const projectionRowsPerTransaction = async () =>
      (
        await db.execute<{ rows: number }>(sql`
          SELECT count(*)::int AS rows FROM lease_page_projection_writes
          GROUP BY projection, xact ORDER BY rows DESC`)
      ).map((row) => row.rows)

    it('mirrors a paged ACL write onto every projection row, one page of rows per transaction', async () => {
      const seeded = await seedDocuments(ids.connectorId, [alice()], 30)
      await seedChunks(seeded)
      const before = [...(await projectionAcls(ids.connectorId))]
      expect(before).toHaveLength(30 * CHUNKS)

      await expect(
        persistDocumentAcls(
          ids.connectorId,
          new Map(seeded.map((row) => [row.externalId, [bob()]])),
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ updated: 30, rejected: 0 })

      const after = [...(await projectionAcls(ids.connectorId))]
      expect(after.filter((row) => row.acl !== bob() || row.expected !== bob())).toEqual([])
      const perTransaction = await projectionRowsPerTransaction()
      expect(perTransaction.reduce((total, rows) => total + rows, 0)).toBe(30 * CHUNKS)
      expect(Math.max(...perTransaction)).toBeLessThanOrEqual(PROJECTION_ROW_BATCH_SIZE)
    })

    it('hides a members connector across its projection rows, one page of rows per transaction', async () => {
      const seeded = await seedDocuments(members.connectorId, [alice()], 30)
      await seedChunks(seeded)

      await expect(
        rewriteConnectorAcls(members.connectorId, [], {
          lease: {
            stillHeld: () => stillHoldsMemberSyncLock(members.connectorId, members.runId),
          },
        })
      ).resolves.toBe(true)

      const after = [...(await projectionAcls(members.connectorId))]
      expect(after).toHaveLength(30 * CHUNKS)
      expect(after.filter((row) => row.acl !== '' || row.expected !== '')).toEqual([])
      expect(Math.max(...(await projectionRowsPerTransaction()))).toBeLessThanOrEqual(
        PROJECTION_ROW_BATCH_SIZE
      )
    })
  })

  async function waitForDocumentLock(): Promise<number> {
    return vi.waitFor(
      async () => {
        const [row] = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()
          AND (query ILIKE 'update "document" set "acl"%'
            OR query ILIKE 'select "id", "chunk_count" from "document"%for update')`)
        if (!row) throw new Error('Document ACL writer has not reached the held row')
        return row.pid
      },
      { timeout: 5_000, interval: 10 }
    )
  }

  describe('fence-last pages', () => {
    /**
     * A processing commit holds a document row for its whole write. A page waiting on it must not
     * hold the connector row meanwhile, or every heartbeat, edit and reclaim queues behind it.
     */
    it('waits on a locked document row without holding any lock on the connector table', async () => {
      const [locked] = await seedDocuments(ids.connectorId, [alice()], 1)
      let release!: () => void
      let held!: () => void
      const holding = new Promise<void>((resolve) => {
        held = resolve
      })
      const holder = db.transaction(async (tx) => {
        await tx
          .select({ id: document.id })
          .from(document)
          .where(eq(document.id, locked.id))
          .for('update')
        held()
        await new Promise<void>((resolve) => {
          release = resolve
        })
      })
      await holding
      const write = persistDocumentAcls(
        ids.connectorId,
        new Map([[locked.externalId, [bob()]]]),
        leaseTransaction(ids.connectorId, adminLease())
      )
      try {
        const waiter = await waitForDocumentLock()
        const connectorLocks = await db.execute<{ mode: string }>(sql`
          SELECT mode FROM pg_locks
          WHERE pid = ${waiter} AND relation = 'knowledge_connector'::regclass`)
        expect([...connectorLocks]).toEqual([])
      } finally {
        release()
        await holder
      }
      await expect(write).resolves.toEqual({ updated: 1, rejected: 0 })
      expect((await storedAcls(ids.connectorId)).map((acl) => acl.join())).toEqual([bob()])
    }, 30_000)

    /**
     * Pages are sized from a read taken without a lock; a reprocess can change a document's chunks
     * before the page writes. The page locks its documents and rereads their counts, so what it
     * writes still fits one page of projection rows.
     */
    it('resizes a page whose documents gained chunks after it was planned', async () => {
      const seeded = await seedDocuments(ids.connectorId, [alice()], 3)
      const reprocess = losingAfter(1, leaseTransaction(ids.connectorId, adminLease()), () =>
        db
          .update(document)
          .set({ chunkCount: 1_000 })
          .where(eq(document.connectorId, ids.connectorId))
      )

      await expect(
        persistDocumentAcls(
          ids.connectorId,
          new Map(seeded.map((row) => [row.externalId, [bob()]])),
          reprocess
        )
      ).resolves.toEqual({ updated: 3, rejected: 0 })

      expect(await writesPerTransaction(ids.connectorId)).toEqual([1, 1, 1])
    })

    /** Observation changes that must commit with their ACLs are paged by projection rows too. */
    it('rewrites a membership page by projection rows, a large document alone', async () => {
      const seeded = await seedDocuments(members.connectorId, [], 3)
      const [member] = members.members
      await recordMemberObservations(
        db,
        member.id,
        seeded.map((row) => row.id),
        members.runId
      )
      const huge = [...seeded].sort((a, b) => (a.id < b.id ? -1 : 1))[1]
      await db.update(document).set({ chunkCount: 1_000 }).where(eq(document.id, huge.id))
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

      expect(await writesPerTransaction(members.connectorId)).toEqual([1, 1, 1])
      expect(
        (await storedAcls(members.connectorId)).every((acl) => acl.join() === member.subjectToken)
      ).toBe(true)
    })

    /** The member engine's ACL pages prove the lease last as well. */
    it('holds no connector lock while a member ACL page waits on a locked document row', async () => {
      const seeded = await seedDocuments(members.connectorId, [], 1)
      const [member] = members.members
      await recordMemberObservations(db, member.id, [seeded[0].id], members.runId)
      await db
        .update(knowledgeConnectorMember)
        .set({ listingCheckpoint: { kind: 'membership', cursor: null, removeMember: false } })
        .where(eq(knowledgeConnectorMember.id, member.id))
      let release!: () => void
      let held!: () => void
      const holding = new Promise<void>((resolve) => {
        held = resolve
      })
      const holder = db.transaction(async (tx) => {
        await tx
          .select({ id: document.id })
          .from(document)
          .where(eq(document.id, seeded[0].id))
          .for('update')
        held()
        await new Promise<void>((resolve) => {
          release = resolve
        })
      })
      await holding
      const rewrite = resumeMembershipRewrites({
        connectorId: members.connectorId,
        runId: members.runId,
        deadlineAt: Date.now() + 60_000,
        lease: createMemberSyncLease(members.connectorId, members.runId),
      })
      try {
        const waiter = await waitForDocumentLock()
        const connectorLocks = await db.execute<{ mode: string }>(sql`
          SELECT mode FROM pg_locks
          WHERE pid = ${waiter} AND relation = 'knowledge_connector'::regclass`)
        expect([...connectorLocks]).toEqual([])
      } finally {
        release()
        await holder
      }
      await expect(rewrite).resolves.toBe(true)
      expect((await storedAcls(members.connectorId)).map((acl) => acl.join())).toEqual([
        member.subjectToken,
      ])
    }, 30_000)

    /** One page is bounded by projection rows; a document larger than the cap still lands, alone. */
    it('gives a document larger than one page of projection rows a page alone', async () => {
      const seeded = await seedDocuments(ids.connectorId, [alice()], 3)
      await db.update(document).set({ chunkCount: 1_000 }).where(eq(document.id, seeded[1].id))
      await db
        .update(document)
        .set({ chunkCount: 200 })
        .where(inArray(document.id, [seeded[0].id, seeded[2].id]))

      await expect(
        persistDocumentAcls(
          ids.connectorId,
          new Map(seeded.map((row) => [row.externalId, [bob()]])),
          leaseTransaction(ids.connectorId, adminLease())
        )
      ).resolves.toEqual({ updated: 3, rejected: 0 })

      expect(await writesPerTransaction(ids.connectorId)).toEqual([1, 1, 1])
    })
  })

  describe('rewriteConnectorAcls', () => {
    const memberLease = () => ({
      stillHeld: () => stillHoldsMemberSyncLock(members.connectorId, members.runId),
    })

    it('hides a members connector one page per transaction', async () => {
      await seedDocuments(members.connectorId, [alice()])

      await expect(
        rewriteConnectorAcls(members.connectorId, [], { lease: memberLease() })
      ).resolves.toBe(true)

      expect(await writesPerTransaction(members.connectorId)).toEqual([
        PAGE,
        PAGE,
        DOCUMENTS - 2 * PAGE,
      ])
      await expectBounded(members.connectorId)
      expect((await storedAcls(members.connectorId)).every((acl) => acl.length === 0)).toBe(true)
    })

    it('stops writing once the lease is lost between pages', async () => {
      await seedDocuments(members.connectorId, [alice()])
      let pages = 0

      await expect(
        rewriteConnectorAcls(members.connectorId, [], {
          lease: memberLease(),
          beforeBatch: async () => {
            pages += 1
            /** The first beat precedes the window read, the second the first page. */
            if (pages === 3)
              await db
                .update(knowledgeConnector)
                .set({ memberSyncLockToken: generateId() })
                .where(eq(knowledgeConnector.id, members.connectorId))
          },
        })
      ).rejects.toBeInstanceOf(SyncLockLostException)

      const acls = await storedAcls(members.connectorId)
      expect(acls.filter((acl) => acl.length === 0)).toHaveLength(PAGE)
      expect(acls.filter((acl) => acl.length > 0)).toHaveLength(DOCUMENTS - PAGE)
    })
  })

  describe('stale member sweep', () => {
    it('defers a connector whose row a member run holds and still sweeps the others', async () => {
      const busy = members
      const idle = await seedKnowledgeMemberFixture(ids)
      for (const fixture of [busy, idle]) {
        await db
          .update(knowledgeConnector)
          .set({
            status: 'active',
            memberSyncStatus: 'idle',
            memberSyncLockToken: null,
            syncIntervalMinutes: 60,
            lastMemberSyncAt: new Date(),
          })
          .where(eq(knowledgeConnector.id, fixture.connectorId))
        /** Enrolled long enough ago that never having listed makes them stale. */
        await db
          .update(knowledgeConnectorMember)
          .set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) })
          .where(eq(knowledgeConnectorMember.connectorId, fixture.connectorId))
        const seeded = await seedDocuments(
          fixture.connectorId,
          fixture.members.map((member) => member.subjectToken).sort(),
          3
        )
        for (const member of fixture.members)
          await recordMemberObservations(
            db,
            member.id,
            seeded.map((row) => row.id),
            fixture.runId
          )
      }
      const observed = async (connectorId: string) =>
        (
          await db
            .select({ id: knowledgeDocumentObservation.memberId })
            .from(knowledgeDocumentObservation)
            .innerJoin(
              knowledgeConnectorMember,
              eq(knowledgeConnectorMember.id, knowledgeDocumentObservation.memberId)
            )
            .where(eq(knowledgeConnectorMember.connectorId, connectorId))
        ).length

      /** A member page of a running sync holds the busy connector's row for longer than a sweep page waits. */
      let release!: () => void
      let locked!: () => void
      const held = new Promise<void>((resolve) => {
        locked = resolve
      })
      const holder = db.transaction(async (tx) => {
        await tx
          .select({ id: knowledgeConnector.id })
          .from(knowledgeConnector)
          .where(eq(knowledgeConnector.id, busy.connectorId))
          .for('update')
        locked()
        await new Promise<void>((resolve) => {
          release = resolve
        })
      })
      await held
      try {
        const result = await sweepStaleMemberObservations(new Date(Date.now() + 1_000))
        expect(result.members).toBe(idle.members.length)
      } finally {
        release()
        await holder
      }

      expect(await observed(busy.connectorId)).toBe(busy.members.length * 3)
      expect(await observed(idle.connectorId)).toBe(0)
      expect((await storedAcls(idle.connectorId)).every((acl) => acl.length === 0)).toBe(true)
    }, 30_000)
  })

  describe('lockProjectionPage', () => {
    const withChunks = async (rows: { id: string }[], chunkCount: number) =>
      db
        .update(document)
        .set({ chunkCount })
        .where(
          inArray(
            document.id,
            rows.map((row) => row.id)
          )
        )
    const lockPage = (documentIds: string[]) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`)
        return memberObservations.lockProjectionPage(tx, documentIds)
      })
    const waitingOnLock = async () => {
      const [row] = await db.execute<{ waiting: boolean }>(
        sql`SELECT EXISTS (
          SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
          WHERE NOT granted AND datname = current_database()
        ) AS waiting`
      )
      return Boolean(row?.waiting)
    }

    it('locks only the page it will write, so a held document past it stalls nothing', async () => {
      const [first, held, last] = await seedDocuments(members.connectorId, [], 3)
      await withChunks([first, held, last], PROJECTION_ROW_BATCH_SIZE)
      const holder = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => undefined })
      try {
        await holder.begin(async (tx) => {
          await tx`SELECT id FROM document WHERE id = ${held.id} FOR UPDATE`
          await expect(lockPage([first.id, held.id, last.id])).resolves.toEqual({
            page: [first.id],
            rest: [held.id, last.id],
          })
        })
      } finally {
        await holder.end()
      }
    })

    it('cuts the page to what still fits once a concurrent commit grows its chunks', async () => {
      const [first, grown] = await seedDocuments(members.connectorId, [], 2)
      await withChunks([first, grown], PROJECTION_ROW_BATCH_SIZE / 2)
      const holder = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => undefined })
      try {
        let page: Promise<{ page: string[]; rest: string[] }> | undefined
        await holder.begin(async (tx) => {
          await tx`UPDATE document SET chunk_count = ${PROJECTION_ROW_BATCH_SIZE} WHERE id = ${grown.id}`
          page = db.transaction(async (lockTx) =>
            memberObservations.lockProjectionPage(lockTx, [first.id, grown.id])
          )
          await vi.waitFor(async () => expect(await waitingOnLock()).toBe(true), {
            timeout: 5_000,
            interval: 10,
          })
        })
        await expect(page).resolves.toEqual({ page: [first.id], rest: [grown.id] })
      } finally {
        await holder.end()
      }
    })
  })
})
