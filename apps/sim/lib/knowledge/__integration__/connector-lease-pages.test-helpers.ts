/**
 * Real PostgreSQL coverage for the connector-lease ACL writers: every transaction that holds the
 * connector row assigns at most one page of ACLs, a lease lost between pages stops the writes that
 * follow, and an interrupted member-sync disable resumes to a disabled connector with every ACL
 * revoked. The `document` ACL trigger installed by the migrations fires on every page.
 */
import { db } from '@sim/db'
import { document, knowledgeConnector, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
  seedKnowledgeMemberFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import * as memberAccess from '@/lib/knowledge/connectors/member-access'
import { type LeaseTransaction, stillHoldsSyncLock } from '@/lib/knowledge/connectors/sync-lock'

/** ACL assignments a single connector-lease transaction may write. */
export const PAGE = 25
/** Documents `seedDocuments` creates by default: more than two pages. */
export const DOCUMENTS = 60

/** Reassigned before every test by {@link useLeasePageFixture}; importers read the live binding. */
export let ids: ReturnType<typeof createKnowledgeAclFixtureIds>
/** The fixture's member-sync seed, reassigned before every test like {@link ids}. */
export let members: Awaited<ReturnType<typeof seedKnowledgeMemberFixture>>

/** Installs the ACL write-logging triggers and seeds a fresh admin and members connector per test. */
export function useLeasePageFixture() {
  beforeAll(async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('Unexpected provider request in the lease page fixture')
    })
    vi.spyOn(memberAccess, 'mintKnowledgeConnectorMemberToken').mockResolvedValue({
      accessToken: 'fixture-token',
      refreshed: false,
    })
    /** Records, for every ACL assignment, the transaction that made it. */
    await db.execute(sql`CREATE TABLE IF NOT EXISTS lease_page_acl_writes (
      document_id text NOT NULL, connector_id text, xact text NOT NULL,
      lock_timeout text NOT NULL, statement_timeout text NOT NULL
    )`)
    await db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION log_lease_page_acl_write() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        INSERT INTO lease_page_acl_writes VALUES (NEW.id, NEW.connector_id, pg_current_xact_id()::text,
          current_setting('lock_timeout'), current_setting('statement_timeout'));
        RETURN NEW;
      END $$`)
    )
    await db.execute(sql`DROP TRIGGER IF EXISTS log_lease_page_acl_write ON document`)
    await db.execute(sql`CREATE TRIGGER log_lease_page_acl_write AFTER UPDATE OF acl ON document
      FOR EACH ROW EXECUTE FUNCTION log_lease_page_acl_write()`)
    /** Records, for every projection row the document trigger rewrites, its table and transaction. */
    await db.execute(sql`CREATE TABLE IF NOT EXISTS lease_page_projection_writes (
      projection text NOT NULL, document_id text NOT NULL, xact text NOT NULL
    )`)
    await db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION log_lease_page_projection_write() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        INSERT INTO lease_page_projection_writes VALUES (TG_TABLE_NAME, NEW.document_id, pg_current_xact_id()::text);
        RETURN NEW;
      END $$`)
    )
    for (const projection of ['embedding_search']) {
      await db.execute(
        sql.raw(`DROP TRIGGER IF EXISTS log_lease_page_projection_write ON ${projection}`)
      )
      await db.execute(
        sql.raw(`CREATE TRIGGER log_lease_page_projection_write AFTER UPDATE OF acl ON ${projection}
          FOR EACH ROW EXECUTE FUNCTION log_lease_page_projection_write()`)
      )
    }
  })

  beforeEach(async () => {
    ids = createKnowledgeAclFixtureIds()
    await seedKnowledgeAclFixture(ids, { connectorType: 'google_drive' })
    members = await seedKnowledgeMemberFixture(ids)
  })

  afterEach(async () => {
    await db.execute(sql`DROP TRIGGER IF EXISTS fail_after_acl_writes ON document`)
    await db.execute(sql`DELETE FROM lease_page_acl_writes`)
    await db.execute(sql`DELETE FROM lease_page_projection_writes`)
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  })

  afterAll(async () => {
    await db.execute(sql`DROP TRIGGER IF EXISTS log_lease_page_acl_write ON document`)
    await db.execute(sql`DROP FUNCTION IF EXISTS log_lease_page_acl_write()`)
    await db.execute(sql`DROP FUNCTION IF EXISTS fail_after_acl_writes()`)
    await db.execute(sql`DROP TABLE IF EXISTS lease_page_acl_writes`)
    for (const projection of ['embedding_search'])
      await db.execute(
        sql.raw(`DROP TRIGGER IF EXISTS log_lease_page_projection_write ON ${projection}`)
      )
    await db.execute(sql`DROP FUNCTION IF EXISTS log_lease_page_projection_write()`)
    await db.execute(sql`DROP TABLE IF EXISTS lease_page_projection_writes`)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await db.$client.end()
  })
}

/**
 * Inserts `count` completed documents on `connectorId` sharing `acl`, ten chunks each; returns the
 * rows.
 */
export const seedDocuments = async (connectorId: string, acl: string[], count = DOCUMENTS) => {
  const rows = Array.from({ length: count }, (_unused, index) => ({
    id: generateId(),
    knowledgeBaseId: ids.knowledgeBaseId,
    connectorId,
    externalId: `file-${String(index).padStart(3, '0')}`,
    filename: `file-${index}`,
    fileUrl: '',
    fileSize: 0,
    mimeType: 'text/plain',
    processingStatus: 'completed',
    contentHash: 'fixture-content',
    /** Ten chunks each, so a page of projection rows holds 25 documents. */
    chunkCount: 10,
    acl,
  }))
  await db.insert(document).values(rows)
  return rows
}

/** The stored ACL of every document on `connectorId`. */
export const storedAcls = async (connectorId: string) =>
  (
    await db
      .select({ externalId: document.externalId, acl: document.acl })
      .from(document)
      .where(eq(document.connectorId, connectorId))
  ).map((row) => row.acl)

/** ACL assignments per transaction, for one connector. */
export const writesPerTransaction = async (connectorId: string) =>
  (
    await db.execute<{ writes: number }>(sql`
        SELECT count(*)::int AS writes FROM lease_page_acl_writes
        WHERE connector_id = ${connectorId} GROUP BY xact ORDER BY writes DESC`)
  ).map((row) => row.writes)

/** Every ACL assignment ran under the bounds of a connector-lease transaction. */
export const expectBounded = async (connectorId: string) => {
  const bounds = await db.execute<{ lock: string; statement: string }>(sql`
      SELECT DISTINCT lock_timeout AS lock, statement_timeout AS statement
      FROM lease_page_acl_writes WHERE connector_id = ${connectorId}`)
  expect([...bounds]).toEqual([{ lock: '15s', statement: '30s' }])
}

/** Takes the lease away once `held` pages have committed, as a reclaim between pages would. */
export const losingAfter = (
  held: number,
  inner: LeaseTransaction,
  lose: () => Promise<unknown>
) => {
  let opened = 0
  const lossy: LeaseTransaction = async (write) => {
    opened += 1
    if (opened === held + 1) await lose()
    return inner(write)
  }
  return lossy
}

/**
 * A lease probe that holds while the admin connector's sync lock still carries the fixture's token.
 */
export const adminLease = () => ({
  stillHeld: () => stillHoldsSyncLock(ids.connectorId, ids.lockId),
})
/** Overwrites the admin connector's lock token, as another worker reclaiming the lease would. */
export const reclaimAdmin = () =>
  db
    .update(knowledgeConnector)
    .set({ syncLockToken: generateId() })
    .where(eq(knowledgeConnector.id, ids.connectorId))
