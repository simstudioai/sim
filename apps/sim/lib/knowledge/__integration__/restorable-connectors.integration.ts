/**
 * Real PostgreSQL coverage for disconnecting a knowledge base source under the organization's
 * `detachedConnectorDocumentRetentionHours` policy: the kept documents are hidden and restorable,
 * a restore brings them back, and once the window passes the ordinary connector deletion removes
 * them. Without the policy, or when the documents are deleted with the source, nothing changes.
 */
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  type DataRetentionSettings,
  document,
  knowledgeBase,
  knowledgeConnector,
  organization,
  outboxEvent,
  type RetentionOverride,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateOrganizationDataRetentionBodySchema } from '@/lib/api/contracts/organization'
import { drainConnectorEvent } from '@/lib/knowledge/__integration__/drain-connector-event'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { SYSTEM_ACCESS_SCOPE } from '@/lib/knowledge/access/types'
import {
  deleteKnowledgeConnector,
  listKnowledgeConnectors,
  restoreKnowledgeConnector,
} from '@/lib/knowledge/application/connectors'
import {
  KNOWLEDGE_CONNECTOR_CLEANUP_EVENT,
  KNOWLEDGE_CONNECTOR_DETACH_EVENT,
} from '@/lib/knowledge/connectors/outbox-events'
import {
  expireRestorableConnectors,
  resolveDetachedDocumentRetentionHours,
} from '@/lib/knowledge/connectors/restorable'
import { getDocuments } from '@/lib/knowledge/documents/service'
import { saveDataRetention } from '@/lib/organizations/data-retention'

const flags = vi.hoisted(() => ({ billing: false, dataRetention: true }))
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env-flags')>()
  return {
    ...actual,
    get isBillingEnabled() {
      return flags.billing
    },
    get isDataRetentionEnabled() {
      return flags.dataRetention
    },
    /** Self-hosted access control grants every Enterprise feature; billing tests run hosted. */
    get isAccessControlEnabled() {
      return flags.billing ? false : actual.isAccessControlEnabled
    },
  }
})

type Fixture = ReturnType<typeof createKnowledgeAclFixtureIds>
const fixtures: Fixture[] = []
const DOCUMENTS = 3
const DOCUMENT_BYTES = 10
const SEVEN_DAYS_HOURS = 7 * 24

beforeEach(() => {
  flags.billing = false
  flags.dataRetention = true
})

afterAll(async () => {
  for (const ids of fixtures) {
    await db
      .delete(outboxEvent)
      .where(sql`${outboxEvent.payload}->>'knowledgeBaseId' = ${ids.knowledgeBaseId}`)
    await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  }
  await db.$client.end()
})

async function seed(settings: DataRetentionSettings | null) {
  const ids = createKnowledgeAclFixtureIds()
  fixtures.push(ids)
  await seedKnowledgeAclFixture(ids)
  await db
    .update(knowledgeConnector)
    .set({ accessMode: 'workspace', status: 'active', syncLockToken: null })
    .where(eq(knowledgeConnector.id, ids.connectorId))
  await db
    .update(organization)
    .set({ dataRetentionSettings: settings })
    .where(eq(organization.id, ids.organizationId))
  await db.insert(document).values(
    Array.from({ length: DOCUMENTS }, () => ({
      id: generateId(),
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId: ids.connectorId,
      externalId: generateId(),
      filename: 'source.txt',
      fileUrl: 'data:text/plain;base64,c291cmNl',
      fileSize: DOCUMENT_BYTES,
      mimeType: 'text/plain',
      processingStatus: 'completed' as const,
      acl: ['ws'],
    }))
  )
  const principal: Principal = { kind: 'session', userId: ids.aliceId, sessionId: 'fixture' }
  const target = { knowledgeBaseId: ids.knowledgeBaseId, connectorId: ids.connectorId }
  return { ids, principal, target }
}

async function visibleDocuments(ids: Fixture) {
  const { documents } = await getDocuments(ids.knowledgeBaseId, {}, 'fixture', SYSTEM_ACCESS_SCOPE)
  return documents.length
}

async function connectorRow(ids: Fixture) {
  const [row] = await db
    .select()
    .from(knowledgeConnector)
    .where(eq(knowledgeConnector.id, ids.connectorId))
  return row
}

async function pendingEvents(ids: Fixture, eventType: string) {
  return db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, eventType),
        sql`${outboxEvent.payload}->>'connectorId' = ${ids.connectorId}`
      )
    )
}

async function storageUsed(ids: Fixture) {
  const [row] = await db
    .select({ bytes: workspace.storageUsedBytes })
    .from(workspace)
    .where(eq(workspace.id, ids.workspaceId))
  return Number(row?.bytes ?? 0)
}

/** Moves a held connector's deadline, standing in for the time that would pass. */
async function setDeadline(ids: Fixture, restorableUntil: Date) {
  await db
    .update(knowledgeConnector)
    .set({ restorableUntil })
    .where(eq(knowledgeConnector.id, ids.connectorId))
}

/** Observes an operation started while a lock holds it, so its outcome is read after the release. */
const settle = (operation: Promise<unknown>) =>
  operation.then(
    () => 'fulfilled' as const,
    (error: unknown) => error
  )

describe('disconnecting a source under a document retention policy', () => {
  it('hides the kept documents, charges nothing, and lists the source as restorable', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    const before = await storageUsed(ids)
    const result = await deleteKnowledgeConnector.execute({
      principal,
      input: { ...target, deleteDocuments: false },
    })
    expect(result).toMatchObject({ documentsDeleted: 0, documentsKept: DOCUMENTS })
    expect(result.restorableUntil).toBeInstanceOf(Date)

    const row = await connectorRow(ids)
    expect(row.detachedAt).not.toBeNull()
    expect(row.restorableUntil?.getTime()).toBe(
      (row.detachedAt as Date).getTime() + SEVEN_DAYS_HOURS * 60 * 60 * 1000
    )
    expect(row.detachReservedBytes).toBe(0)
    expect(await storageUsed(ids)).toBe(before)
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_DETACH_EVENT)).toEqual([])
    expect(await visibleDocuments(ids)).toBe(0)

    const restorable = await listKnowledgeConnectors.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, state: 'restorable' },
    })
    expect(
      restorable.connectors.map(({ id, restorableUntil }) => ({ id, restorableUntil }))
    ).toEqual([{ id: ids.connectorId, restorableUntil: row.restorableUntil }])
    const live = await listKnowledgeConnectors.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId },
    })
    expect(live.connectors).toEqual([])
  })

  it('restores the source, its documents, and its sync', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: { ...target } })
    expect(await restoreKnowledgeConnector.execute({ principal, input: target })).toMatchObject({
      restored: true,
      status: 'active',
    })

    const row = await connectorRow(ids)
    expect(row).toMatchObject({ detachedAt: null, restorableUntil: null, status: 'active' })
    expect(row.nextSyncAt).not.toBeNull()
    expect(await visibleDocuments(ids)).toBe(DOCUMENTS)
  })

  it('answers a repeated restore with the connector as it now is', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    await restoreKnowledgeConnector.execute({ principal, input: target })
    await db
      .update(knowledgeConnector)
      .set({ status: 'syncing' })
      .where(eq(knowledgeConnector.id, ids.connectorId))
    const before = await connectorRow(ids)

    expect(await restoreKnowledgeConnector.execute({ principal, input: target })).toMatchObject({
      restored: false,
      status: 'syncing',
    })
    expect(await connectorRow(ids)).toEqual(before)
  })

  it('reports a connector that does not exist, or belongs to another base, as not found', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await expect(
      restoreKnowledgeConnector.execute({
        principal,
        input: { ...target, connectorId: generateId() },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      restoreKnowledgeConnector.execute({
        principal,
        input: { ...target, knowledgeBaseId: generateId() },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect((await connectorRow(ids)).status).toBe('active')
  })

  it('tells the connector list how long a removal would hold its documents', async () => {
    const { ids, principal } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    const { connectors } = await listKnowledgeConnectors.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, withRemovalRetention: true },
    })
    expect(connectors.map((connector) => connector.keptDocumentRetentionHours)).toEqual([
      SEVEN_DAYS_HOURS,
    ])
  })

  it('refuses a restore once the window has passed', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    await setDeadline(ids, new Date(Date.now() - 1000))
    await expect(
      restoreKnowledgeConnector.execute({ principal, input: target })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await visibleDocuments(ids)).toBe(0)
  })

  it('deletes the documents through the ordinary connector deletion once the window passes', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    await expireRestorableConnectors()
    expect((await connectorRow(ids)).deletedAt).toBeNull()

    await setDeadline(ids, new Date(Date.now() - 1000))
    await expireRestorableConnectors()
    const retired = await connectorRow(ids)
    expect(retired.deletedAt).not.toBeNull()
    expect(retired.restorableUntil).toBeNull()
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)).toHaveLength(1)

    await expireRestorableConnectors()
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)).toHaveLength(1)

    await drainConnectorEvent(ids.connectorId, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)
    expect(await connectorRow(ids)).toBeUndefined()
    const remaining = await db
      .select({ id: document.id })
      .from(document)
      .where(eq(document.knowledgeBaseId, ids.knowledgeBaseId))
    expect(remaining).toEqual([])
  })

  it('keeps the deadline it was given when the setting later changes', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    const { restorableUntil } = await connectorRow(ids)
    await db
      .update(organization)
      .set({ dataRetentionSettings: { detachedConnectorDocumentRetentionHours: null } })
      .where(eq(organization.id, ids.organizationId))
    await expireRestorableConnectors()
    expect(await connectorRow(ids)).toMatchObject({ restorableUntil, deletedAt: null })
    expect(await visibleDocuments(ids)).toBe(0)
  })
})

describe('disconnecting a source without the policy', () => {
  it.each([
    ['no setting', null, { billing: false, dataRetention: true }],
    [
      'the setting where data retention is off',
      { detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS },
      { billing: false, dataRetention: false },
    ],
    [
      'the setting on an organization without Enterprise',
      { detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS },
      { billing: true, dataRetention: false },
    ],
  ] as const)('releases the kept documents as before with %s', async (_label, settings, env) => {
    flags.billing = env.billing
    flags.dataRetention = env.dataRetention
    const { ids, principal, target } = await seed(settings)
    const before = await storageUsed(ids)
    const result = await deleteKnowledgeConnector.execute({ principal, input: target })
    expect(result).toMatchObject({ documentsKept: DOCUMENTS, restorableUntil: null })
    const row = await connectorRow(ids)
    expect(row.restorableUntil).toBeNull()
    expect(row.detachReservedBytes).toBe(DOCUMENTS * DOCUMENT_BYTES)
    expect(await storageUsed(ids)).toBe(before + DOCUMENTS * DOCUMENT_BYTES)
    expect(await visibleDocuments(ids)).toBe(DOCUMENTS)

    await drainConnectorEvent(ids.connectorId, KNOWLEDGE_CONNECTOR_DETACH_EVENT)
    const released = await db
      .select({ connectorId: document.connectorId })
      .from(document)
      .where(eq(document.knowledgeBaseId, ids.knowledgeBaseId))
    expect(released).toEqual(Array.from({ length: DOCUMENTS }, () => ({ connectorId: null })))
  })

  it('deletes the documents with the source when asked, even with the setting on', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    const result = await deleteKnowledgeConnector.execute({
      principal,
      input: { ...target, deleteDocuments: true },
    })
    expect(result).toMatchObject({
      documentsDeleted: DOCUMENTS,
      documentsKept: 0,
      restorableUntil: null,
    })
    const row = await connectorRow(ids)
    expect(row).toMatchObject({ detachedAt: null, restorableUntil: null })
    expect(row.deletedAt).not.toBeNull()
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)).toHaveLength(1)
  })
})

describe('the retention period a workspace gets', () => {
  it.each<[string, Omit<RetentionOverride, 'workspaceId'> | null, number | null]>([
    ['the organization value', null, 48],
    [
      'its own override over the organization value',
      { detachedConnectorDocumentRetentionHours: 72 },
      72,
    ],
    [
      'off when its override turns the policy off',
      { detachedConnectorDocumentRetentionHours: null },
      null,
    ],
    [
      'the organization value when its override leaves the field out',
      { logRetentionHours: 24 },
      48,
    ],
  ])('is %s', async (_label, override, expected) => {
    const ids = createKnowledgeAclFixtureIds()
    fixtures.push(ids)
    await seedKnowledgeAclFixture(ids)
    await db
      .update(organization)
      .set({
        dataRetentionSettings: {
          detachedConnectorDocumentRetentionHours: 48,
          ...(override
            ? { retentionOverrides: [{ ...override, workspaceId: ids.workspaceId }] }
            : {}),
        },
      })
      .where(eq(organization.id, ids.organizationId))
    expect(
      await resolveDetachedDocumentRetentionHours({
        workspaceId: ids.workspaceId,
        organizationId: null,
      })
    ).toBe(expected)
  })
})

describe('saving one document policy', () => {
  it.each([
    [{ detachedConnectorDocumentRetentionHours: 48 }],
    [{ unusedDocumentReviewHours: 48 }],
    [{ detachedConnectorDocumentRetentionHours: null }],
    [{ unusedDocumentReviewHours: null }],
  ])('keeps the other, and both in workspace overrides: %o', async (change) => {
    const { ids } = await seed(null)
    const sent = {
      detachedConnectorDocumentRetentionHours: 168,
      unusedDocumentReviewHours: 720,
      retentionOverrides: [
        {
          workspaceId: ids.workspaceId,
          detachedConnectorDocumentRetentionHours: 72,
          unusedDocumentReviewHours: null,
        },
      ],
    }
    await saveDataRetention(
      ids.organizationId,
      updateOrganizationDataRetentionBodySchema.parse(sent),
      { meetingsEnabled: false }
    )
    await saveDataRetention(
      ids.organizationId,
      updateOrganizationDataRetentionBodySchema.parse(change),
      { meetingsEnabled: false }
    )
    const [row] = await db
      .select({ settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, ids.organizationId))
    expect(row.settings).toEqual({ ...sent, ...change })
  })
})

describe('a restore racing the expiry of the same source', () => {
  /**
   * Holds the connector's row lock so the operations `whileLocked` starts queue behind it, in the
   * order they reach the lock, then releases it.
   */
  async function withConnectorLocked(
    ids: Fixture,
    whileLocked: (waitForWaiters: (count: number) => Promise<void>) => Promise<void>
  ) {
    const release = createDeferred<void>()
    const locked = createDeferred<number>()
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: knowledgeConnector.id })
        .from(knowledgeConnector)
        .where(eq(knowledgeConnector.id, ids.connectorId))
        .for('update')
      const [{ pid }] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      locked.resolve(pid)
      await release.promise
    })
    const holderPid = await locked.promise
    /** Waits until `count` sessions queue behind the holder, directly or behind another waiter. */
    const waitForWaiters = async (count: number) => {
      for (let attempt = 0; attempt < 1_000; attempt++) {
        const queued = new Set<number>()
        let frontier = [holderPid]
        while (frontier.length > 0) {
          const rows = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE pg_blocking_pids(pid) && ${sql.raw(`ARRAY[${frontier.join(',')}]::int[]`)}`)
          frontier = rows.map((row) => row.pid).filter((pid) => !queued.has(pid))
          for (const pid of frontier) queued.add(pid)
        }
        if (queued.size >= count) return
        await sleep(10)
      }
      throw new Error(`Expected ${count} sessions waiting on the connector lock`)
    }
    try {
      await whileLocked(waitForWaiters)
    } finally {
      release.resolve()
      await holder
    }
  }

  it('lets a restore requested before the deadline win over an expiry that listed it after', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    const deadline = new Date(Date.now() + 60 * 60 * 1000)
    await setDeadline(ids, deadline)

    /**
     * The restore takes its request time before the deadline and the expiry its snapshot after it.
     * Only `Date` is faked, so the clock moves exactly when the test moves it while database waits
     * and timers keep running for real.
     */
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    let restore: Promise<unknown> = Promise.resolve()
    let expiry: Promise<unknown> = Promise.resolve()
    try {
      await withConnectorLocked(ids, async (waitForWaiters) => {
        restore = settle(restoreKnowledgeConnector.execute({ principal, input: target }))
        await waitForWaiters(1)
        vi.setSystemTime(deadline.getTime() + 1000)
        expiry = expireRestorableConnectors()
        await waitForWaiters(2)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(await restore).toBe('fulfilled')
    await expiry

    expect(await connectorRow(ids)).toMatchObject({
      detachedAt: null,
      restorableUntil: null,
      deletedAt: null,
    })
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)).toEqual([])
    expect(await visibleDocuments(ids)).toBe(DOCUMENTS)
  })

  it('refuses a restore that waited behind the expiry that deleted the source', async () => {
    const { ids, principal, target } = await seed({
      detachedConnectorDocumentRetentionHours: SEVEN_DAYS_HOURS,
    })
    await deleteKnowledgeConnector.execute({ principal, input: target })
    await setDeadline(ids, new Date(Date.now() - 1000))

    let restore: Promise<unknown> = Promise.resolve()
    let expiry: Promise<unknown> = Promise.resolve()
    await withConnectorLocked(ids, async (waitForWaiters) => {
      expiry = expireRestorableConnectors()
      await waitForWaiters(1)
      restore = settle(restoreKnowledgeConnector.execute({ principal, input: target }))
      await waitForWaiters(2)
    })
    await expiry
    expect(await restore).toMatchObject({ code: 'not_found' })

    const row = await connectorRow(ids)
    expect(row.deletedAt).not.toBeNull()
    expect(await pendingEvents(ids, KNOWLEDGE_CONNECTOR_CLEANUP_EVENT)).toHaveLength(1)
    expect(await visibleDocuments(ids)).toBe(0)
  })
})
