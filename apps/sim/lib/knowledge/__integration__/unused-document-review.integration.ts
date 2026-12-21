/**
 * The unused document review against real PostgreSQL (SIM-1253): who each weekly digest goes to,
 * when a review opens, Keep, Remove, the 30-day archive, Restore and who may answer, and the
 * setting's workspace override. The mailer is the only fake; a review opens only once it accepts
 * the digest.
 */
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  contentUseTracking,
  type DataRetentionSettings,
  document,
  documentLastUsed,
  documentReview,
  documentReviewDigest,
  knowledgeBase,
  knowledgeConnector,
  member,
  organization,
  outboxEvent,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  settings,
  user,
  workspace,
} from '@sim/db/schema'
import { insertAccessGrantFixture } from '@sim/db/testing/access-grant-fixtures'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  sessionUserId: null as string | null,
  blockedEmails: [] as string[],
}))
vi.mock('@/lib/auth/access-control', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/access-control')>()
  return {
    ...actual,
    getAccessControlConfig: async () => ({
      ...(await actual.getAccessControlConfig()),
      blockedEmails: state.blockedEmails,
    }),
  }
})
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env-flags')>()
  return { ...actual, isBillingEnabled: false, isDataRetentionEnabled: true }
})
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () =>
    state.sessionUserId
      ? { user: { id: state.sessionUserId }, session: { id: 'session-fixture' } }
      : null,
}))

import type { CursorKey } from '@/lib/api/list-query'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { SYSTEM_ACCESS_SCOPE } from '@/lib/knowledge/access/types'
import {
  keepReviewedDocuments,
  listArchivedReviewDocuments,
  listDocumentReview,
  removeReviewedDocuments,
  restoreReviewedDocuments,
} from '@/lib/knowledge/application/document-review'
import { getDocuments } from '@/lib/knowledge/documents/service'
import {
  archiveAwaitingDocumentsTx,
  runUnusedDocumentReview,
  unusedDocumentReviewOutboxHandlers,
} from '@/lib/knowledge/documents/unused-review'
import { UNUSED_DOCUMENT_DIGEST_EVENT } from '@/lib/knowledge/documents/unused-review-event'
import {
  deleteKnowledgeBase,
  restoreKnowledgeBase,
  updateKnowledgeBase,
} from '@/lib/knowledge/service'
import { POST as keepRoute } from '@/app/api/workspaces/[id]/document-review/keep/route'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_HOURS = 7 * 24

const organizationOn = generateId()
const organizationOff = generateId()
/** Its only admin is an organization admin with no permission row on the workspace. */
const organizationInherited = generateId()
const userIds: string[] = []
const workspaceIds: string[] = []
/** Each pass runs in its own UTC week, so the week's digest claim never hides a later test's. */
let week = 0

type Role = 'admin' | 'write' | 'read'

async function seedUser(options: { unsubscribed?: boolean } = {}) {
  const id = generateId()
  userIds.push(id)
  const now = new Date()
  await db.insert(user).values({
    id,
    name: `Reviewer ${id.slice(0, 6)}`,
    email: emailOf(id),
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  if (options.unsubscribed) {
    await db.insert(settings).values({
      id: generateId(),
      userId: id,
      emailPreferences: { unsubscribeNotifications: true },
    })
  }
  return id
}

/** A workspace with one knowledge base and the members given, in `organizationId`. */
async function seedWorkspace(organizationId: string, members: Record<string, Role>) {
  const workspaceId = generateId()
  workspaceIds.push(workspaceId)
  const [ownerId] = Object.keys(members)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    organizationId,
    name: 'Unused review',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values(
    Object.entries(members).map(([userId, permissionType]) => ({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType,
    }))
  )
  const knowledgeBaseId = generateId()
  await db.insert(knowledgeBase).values({
    id: knowledgeBaseId,
    userId: ownerId,
    workspaceId,
    name: `Uploads ${knowledgeBaseId}`,
    chunkingConfig: { maxSize: 1024, minSize: 1, overlap: 20 },
  })
  return { workspaceId, knowledgeBaseId }
}

async function seedDocument(
  knowledgeBaseId: string,
  options: {
    uploadedBy: string | null
    ageDays?: number
    usedDaysAgo?: number
    connectorId?: string
  }
) {
  const id = generateId()
  await db.insert(document).values({
    id,
    knowledgeBaseId,
    filename: `unused-${id}.txt`,
    fileUrl: 'data:text/plain;base64,dW51c2Vk',
    fileSize: 6,
    mimeType: 'text/plain',
    processingStatus: 'completed',
    uploadedBy: options.uploadedBy,
    connectorId: options.connectorId,
    externalId: options.connectorId ? generateId() : undefined,
    uploadedAt: new Date(Date.now() - (options.ageDays ?? 30) * DAY_MS),
  })
  if (options.usedDaysAgo !== undefined) {
    await db.insert(documentLastUsed).values({
      documentId: id,
      lastUsedAt: new Date(Date.now() - options.usedDaysAgo * DAY_MS),
    })
  }
  return id
}

/** Inserts `count` unused documents in one statement, all uploaded `ageDays` ago by `uploadedBy`. */
async function seedDocuments(
  knowledgeBaseId: string,
  count: number,
  options: { uploadedBy: string | null; ageDays: number }
) {
  const ids = Array.from({ length: count }, () => generateId())
  await db.insert(document).values(
    ids.map((id) => ({
      id,
      knowledgeBaseId,
      filename: `unused-${id}.txt`,
      fileUrl: 'data:text/plain;base64,dW51c2Vk',
      fileSize: 6,
      mimeType: 'text/plain',
      processingStatus: 'completed' as const,
      uploadedBy: options.uploadedBy,
      uploadedAt: new Date(Date.now() - options.ageDays * DAY_MS),
    }))
  )
  return ids
}

const emailOf = (userId: string) => `${userId}@unused-review.test`

async function setTrackingStart(daysAgo: number) {
  const trackingStartedAt = new Date(Date.now() - daysAgo * DAY_MS)
  await db
    .insert(contentUseTracking)
    .values({ id: 'content-use', trackingStartedAt })
    .onConflictDoUpdate({ target: contentUseTracking.id, set: { trackingStartedAt } })
}

/** Runs one pass of the cron in the next week, then delivers every digest it queued. */
async function runWeek() {
  week++
  const result = await runUnusedDocumentReview(undefined, new Date(Date.now() + week * 7 * DAY_MS))
  const queued = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, UNUSED_DOCUMENT_DIGEST_EVENT),
        eq(outboxEvent.status, 'pending')
      )
    )
  for (const { id } of queued) {
    let outcome = 'pending'
    // A failed send is retried until its last attempt, which gives up and completes.
    for (let attempt = 0; attempt < 10 && outcome === 'pending'; attempt++) {
      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() - 1_000) })
        .where(eq(outboxEvent.id, id))
      outcome = await processOutboxEventById(id, unusedDocumentReviewOutboxHandlers)
    }
    expect(outcome).toBe('completed')
  }
  return result
}

/** The filenames each recipient's digests listed, by user id. */
function digestsByRecipient(): Map<string, string> {
  const sent = new Map<string, string>()
  for (const [options] of emailMailerMockFns.mockSendEmail.mock.calls) {
    const { to, html } = options as { to: string; html: string }
    const userId = to.split('@')[0]
    sent.set(userId, `${sent.get(userId) ?? ''}${html}`)
  }
  return sent
}

async function reviewOf(documentId: string) {
  const [row] = await db
    .select()
    .from(documentReview)
    .where(eq(documentReview.documentId, documentId))
  return row
}

async function archivedAtOf(documentId: string) {
  const [row] = await db
    .select({ archivedAt: document.archivedAt })
    .from(document)
    .where(eq(document.id, documentId))
  return row?.archivedAt ?? null
}

/** Moves a document's review request `days` into the past. */
async function backdateRequest(documentId: string, days: number) {
  await db
    .update(documentReview)
    .set({ requestedAt: sql`now() - make_interval(days => ${days})` })
    .where(eq(documentReview.documentId, documentId))
}

const session = (userId: string): Principal => ({
  kind: 'session',
  userId,
  sessionId: 'session-fixture',
})

const answer = (workspaceId: string, documentIds: string[]) => ({ workspaceId, documentIds })

beforeAll(async () => {
  const onSettings: DataRetentionSettings = { unusedDocumentReviewHours: WEEK_HOURS }
  await db.insert(organization).values([
    {
      id: organizationOn,
      name: 'Review on',
      slug: organizationOn,
      dataRetentionSettings: onSettings,
    },
    { id: organizationOff, name: 'Review off', slug: organizationOff },
    {
      id: organizationInherited,
      name: 'Review inherited',
      slug: organizationInherited,
      dataRetentionSettings: onSettings,
    },
  ])
  await setTrackingStart(60)
})

beforeEach(() => {
  state.sessionUserId = null
  state.blockedEmails = []
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  emailMailerMockFns.mockSendEmail.mockReset()
  emailMailerMockFns.mockSendEmail.mockResolvedValue({
    success: true,
    message: 'sent',
    data: { id: 'provider-message' },
  })
})

afterAll(async () => {
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, UNUSED_DOCUMENT_DIGEST_EVENT))
  await db
    .delete(documentReviewDigest)
    .where(inArray(documentReviewDigest.workspaceId, workspaceIds))
  await db.delete(knowledgeBase).where(inArray(knowledgeBase.workspaceId, workspaceIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationOn, organizationOff, organizationInherited]))
  await db.delete(user).where(inArray(user.id, userIds))
  await db.$client.end()
})

describe('unused document review', () => {
  it('asks the uploader about an unused upload, and not a used, recent, or synced one', async () => {
    const uploader = await seedUser()
    const admin = await seedUser()
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [admin]: 'admin',
      [uploader]: 'write',
    })
    const connectorId = generateId()
    await db.insert(knowledgeConnector).values({
      id: connectorId,
      knowledgeBaseId,
      connectorType: 'confluence',
      sourceConfig: {},
      status: 'active',
    })
    const unused = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const used = await seedDocument(knowledgeBaseId, { uploadedBy: uploader, usedDaysAgo: 1 })
    const recent = await seedDocument(knowledgeBaseId, { uploadedBy: uploader, ageDays: 2 })
    const synced = await seedDocument(knowledgeBaseId, { uploadedBy: uploader, connectorId })

    await runWeek()

    const digest = digestsByRecipient().get(uploader) ?? ''
    expect(digest).toContain(`unused-${unused}`)
    for (const id of [used, recent, synced]) expect(digest).not.toContain(`unused-${id}`)
    expect(digestsByRecipient().get(admin)).toBeUndefined()
    expect((await reviewOf(unused))?.requestedAt).toBeInstanceOf(Date)
    for (const id of [used, recent, synced]) expect(await reviewOf(id)).toBeUndefined()
  })

  it('measures a document never used from when use tracking began', async () => {
    const uploader = await seedUser()
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const old = await seedDocument(knowledgeBaseId, { uploadedBy: uploader, ageDays: 400 })
    try {
      await setTrackingStart(3)
      await runWeek()
      expect(await reviewOf(old)).toBeUndefined()
    } finally {
      await setTrackingStart(60)
    }
    await runWeek()
    expect((await reviewOf(old))?.requestedAt).toBeInstanceOf(Date)
  })

  it('restarts the unused period on Keep', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const kept = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()

    const result = await keepReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [kept]),
    })
    expect(result.documentIds).toEqual([kept])
    expect((await reviewOf(kept))?.requestedAt).toBeNull()

    emailMailerMockFns.mockSendEmail.mockClear()
    await runWeek()
    expect(digestsByRecipient().get(uploader) ?? '').not.toContain(`unused-${kept}`)

    await db
      .update(documentReview)
      .set({ keptAt: sql`now() - make_interval(days => 8)` })
      .where(eq(documentReview.documentId, kept))
    await runWeek()
    expect((await reviewOf(kept))?.requestedAt).toBeInstanceOf(Date)
  })

  it('archives a removed document, hiding it from its knowledge base', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const removed = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()

    const result = await removeReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [removed]),
    })
    expect(result.documentIds).toEqual([removed])
    expect(await archivedAtOf(removed)).toBeInstanceOf(Date)
    expect((await reviewOf(removed))?.archivedAt).toBeInstanceOf(Date)
    const { documents } = await getDocuments(knowledgeBaseId, {}, 'fixture', SYSTEM_ACCESS_SCOPE)
    expect(documents.map((doc) => doc.id)).not.toContain(removed)
  })

  it('archives a document unanswered for 30 days, but not one used since it was asked about', async () => {
    const uploader = await seedUser()
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const ignored = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const usedSince = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const notYet = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await backdateRequest(ignored, 31)
    await backdateRequest(usedSince, 31)
    await backdateRequest(notYet, 29)
    await db.insert(documentLastUsed).values({ documentId: usedSince, lastUsedAt: new Date() })

    await runWeek()

    expect(await archivedAtOf(ignored)).toBeInstanceOf(Date)
    expect(await archivedAtOf(usedSince)).toBeNull()
    expect((await reviewOf(usedSince))?.requestedAt).toBeNull()
    expect(await archivedAtOf(notYet)).toBeNull()
  })

  it('lets the uploader with write access or an admin restore, and refuses everyone else', async () => {
    const uploader = await seedUser()
    const admin = await seedUser()
    const otherWriter = await seedUser()
    const reader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [admin]: 'admin',
      [uploader]: 'write',
      [otherWriter]: 'write',
      [reader]: 'read',
    })
    const mine = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const adminRestores = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await removeReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [mine, adminRestores]),
    })

    const byOtherWriter = await restoreReviewedDocuments.execute({
      principal: session(otherWriter),
      input: answer(workspaceId, [mine]),
    })
    expect(byOtherWriter.documentIds).toEqual([])
    await expect(
      restoreReviewedDocuments.execute({
        principal: session(reader),
        input: answer(workspaceId, [mine]),
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      restoreReviewedDocuments.execute({
        principal: {
          kind: 'workspace_api_key',
          keyId: generateId(),
          access: 'write',
          workspaceId,
        } as never,
        input: answer(workspaceId, [mine]),
      })
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' })
    expect(await archivedAtOf(mine)).toBeInstanceOf(Date)

    await deleteKnowledgeBase(knowledgeBaseId, 'fixture')
    await restoreKnowledgeBase(knowledgeBaseId, 'fixture')
    expect(await archivedAtOf(mine)).toBeInstanceOf(Date)

    const byUploader = await restoreReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [mine]),
    })
    expect(byUploader.documentIds).toEqual([mine])
    expect(await archivedAtOf(mine)).toBeNull()
    const byAdmin = await restoreReviewedDocuments.execute({
      principal: session(admin),
      input: answer(workspaceId, [adminRestores]),
    })
    expect(byAdmin.documentIds).toEqual([adminRestores])
    const archived = await listArchivedReviewDocuments.execute({
      principal: session(uploader),
      input: { workspaceId, limit: 50 },
    })
    expect(archived.data).toEqual([])
  })

  it('sends admins the documents of an uploader who left, reads only, or cannot be emailed', async () => {
    const admin = await seedUser()
    const unsubscribedAdmin = await seedUser({ unsubscribed: true })
    const departed = await seedUser()
    const reader = await seedUser()
    const unsubscribed = await seedUser({ unsubscribed: true })
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [admin]: 'admin',
      [unsubscribedAdmin]: 'admin',
      [reader]: 'read',
      [unsubscribed]: 'write',
    })
    const docs = [
      await seedDocument(knowledgeBaseId, { uploadedBy: departed }),
      await seedDocument(knowledgeBaseId, { uploadedBy: reader }),
      await seedDocument(knowledgeBaseId, { uploadedBy: unsubscribed }),
      await seedDocument(knowledgeBaseId, { uploadedBy: null }),
    ]

    await runWeek()

    const digests = digestsByRecipient()
    for (const id of docs) expect(digests.get(admin)).toContain(`unused-${id}`)
    for (const userId of [unsubscribedAdmin, departed, reader, unsubscribed]) {
      expect(digests.get(userId)).toBeUndefined()
    }
    for (const id of docs) expect((await reviewOf(id))?.requestedAt).toBeInstanceOf(Date)
  })

  it('opens no review when nobody can be emailed, the email is skipped or fails, or there is no email service', async () => {
    const unsubscribedAdmin = await seedUser({ unsubscribed: true })
    const departed = await seedUser()
    const unreachable = await seedWorkspace(organizationOn, { [unsubscribedAdmin]: 'admin' })
    const orphan = await seedDocument(unreachable.knowledgeBaseId, { uploadedBy: departed })

    const uploader = await seedUser()
    const reachable = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const skipped = await seedDocument(reachable.knowledgeBaseId, { uploadedBy: uploader })
    emailMailerMockFns.mockSendEmail.mockResolvedValue({
      success: true,
      message: 'Email skipped (user unsubscribed)',
      data: { id: 'skipped-unsubscribed' },
    })
    await runWeek()
    expect(await reviewOf(orphan)).toBeUndefined()
    expect(await reviewOf(skipped)).toBeUndefined()

    emailMailerMockFns.mockSendEmail.mockResolvedValue({
      success: false,
      message: 'provider unavailable',
    })
    await runWeek()
    expect(emailMailerMockFns.mockSendEmail).toHaveBeenCalled()
    expect(await reviewOf(skipped)).toBeUndefined()

    emailMailerMockFns.mockHasEmailService.mockReturnValue(false)
    emailMailerMockFns.mockSendEmail.mockClear()
    const result = await runWeek()
    expect(result.claimed).toBe(0)
    expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
    expect(await reviewOf(skipped)).toBeUndefined()
  })

  it('sends each recipient one digest a week however often the cron runs', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const claimsOf = () =>
      db
        .select({ weekStart: documentReviewDigest.weekStart })
        .from(documentReviewDigest)
        .where(
          and(
            eq(documentReviewDigest.workspaceId, workspaceId),
            eq(documentReviewDigest.userId, uploader)
          )
        )

    await runWeek()
    week--
    await runWeek()
    expect(await claimsOf()).toHaveLength(1)
    const sentTo = emailMailerMockFns.mockSendEmail.mock.calls.filter(
      ([options]) => (options as { to: string }).to === `${uploader}@unused-review.test`
    )
    expect(sentTo).toHaveLength(1)

    await runWeek()
    expect(await claimsOf()).toHaveLength(2)
  })

  it('follows a workspace override over the organization, and turning it off drops pending reviews', async () => {
    const uploader = await seedUser()
    const overriddenOff = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const overriddenOn = await seedWorkspace(organizationOff, { [uploader]: 'admin' })
    const later = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const offDoc = await seedDocument(overriddenOff.knowledgeBaseId, { uploadedBy: uploader })
    const onDoc = await seedDocument(overriddenOn.knowledgeBaseId, { uploadedBy: uploader })
    const pending = await seedDocument(later.knowledgeBaseId, { uploadedBy: uploader })
    await db
      .update(organization)
      .set({
        dataRetentionSettings: {
          unusedDocumentReviewHours: WEEK_HOURS,
          retentionOverrides: [
            { workspaceId: overriddenOff.workspaceId, unusedDocumentReviewHours: null },
          ],
        },
      })
      .where(eq(organization.id, organizationOn))
    await db
      .update(organization)
      .set({
        dataRetentionSettings: {
          retentionOverrides: [
            { workspaceId: overriddenOn.workspaceId, unusedDocumentReviewHours: WEEK_HOURS },
          ],
        },
      })
      .where(eq(organization.id, organizationOff))

    try {
      await runWeek()
      expect(await reviewOf(offDoc)).toBeUndefined()
      expect((await reviewOf(onDoc))?.requestedAt).toBeInstanceOf(Date)
      expect((await reviewOf(pending))?.requestedAt).toBeInstanceOf(Date)

      await backdateRequest(pending, 31)
      await db
        .update(organization)
        .set({
          dataRetentionSettings: {
            unusedDocumentReviewHours: WEEK_HOURS,
            retentionOverrides: [
              { workspaceId: overriddenOff.workspaceId, unusedDocumentReviewHours: null },
              { workspaceId: later.workspaceId, unusedDocumentReviewHours: null },
            ],
          },
        })
        .where(eq(organization.id, organizationOn))
      await runWeek()
      expect(await archivedAtOf(pending)).toBeNull()
      expect((await reviewOf(pending))?.requestedAt).toBeNull()
    } finally {
      await db
        .update(organization)
        .set({ dataRetentionSettings: { unusedDocumentReviewHours: WEEK_HOURS } })
        .where(eq(organization.id, organizationOn))
      await db
        .update(organization)
        .set({ dataRetentionSettings: null })
        .where(eq(organization.id, organizationOff))
    }
  })

  it('answers only a signed-in POST, and the digest carries no answer links', async () => {
    const uploader = await seedUser()
    const outsider = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    const html = digestsByRecipient().get(uploader) ?? ''
    expect(html).toContain(`/workspace/${workspaceId}/knowledge/review`)
    expect(html).not.toMatch(/document-review\/(keep|remove|restore)/)

    const post = async (userId: string | null) => {
      state.sessionUserId = userId
      const response = await keepRoute(
        new NextRequest(
          `http://localhost:3000/api/workspaces/${workspaceId}/document-review/keep`,
          {
            method: 'POST',
            body: JSON.stringify({ documentIds: [doc] }),
          }
        ),
        { params: Promise.resolve({ id: workspaceId }) }
      )
      return response.status
    }
    expect(await post(null)).toBe(401)
    expect([403, 404]).toContain(await post(outsider))
    expect((await reviewOf(doc))?.requestedAt).toBeInstanceOf(Date)
    expect(await post(uploader)).toBe(200)
    expect((await reviewOf(doc))?.requestedAt).toBeNull()
  })
  it('sends an inherited organization admin the documents of an uploader who left', async () => {
    const orgAdmin = await seedUser()
    const departed = await seedUser()
    const owner = await seedUser()
    await db.insert(member).values({
      id: generateId(),
      organizationId: organizationInherited,
      userId: orgAdmin,
      role: 'admin',
    })
    const { knowledgeBaseId } = await seedWorkspace(organizationInherited, { [owner]: 'read' })
    const orphan = await seedDocument(knowledgeBaseId, { uploadedBy: departed })

    await runWeek()

    expect(digestsByRecipient().get(orgAdmin)).toContain(`unused-${orphan}`)
    expect((await reviewOf(orphan))?.requestedAt).toBeInstanceOf(Date)
  })

  it('keeps documents nobody can be asked about from crowding out ones somebody can', async () => {
    const uploader = await seedUser()
    const unsubscribedAdmin = await seedUser({ unsubscribed: true })
    const departed = await seedUser()
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [unsubscribedAdmin]: 'admin',
      [uploader]: 'write',
    })
    const orphanIds = await seedDocuments(knowledgeBaseId, 1_000, {
      uploadedBy: departed,
      ageDays: 300,
    })
    const reachable = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })

    await runWeek()

    expect(digestsByRecipient().get(uploader)).toContain(`unused-${reachable}`)
    expect(await reviewOf(orphanIds[0])).toBeUndefined()
  })

  it('stops asking about an awaiting document once it is used', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await db.insert(documentLastUsed).values({ documentId: doc, lastUsedAt: new Date() })

    emailMailerMockFns.mockSendEmail.mockClear()
    await runWeek()

    expect((await reviewOf(doc))?.requestedAt).toBeNull()
    expect(digestsByRecipient().get(uploader) ?? '').not.toContain(`unused-${doc}`)
    const listed = await listDocumentReview.execute({
      principal: session(uploader),
      input: { workspaceId, limit: 50 },
    })
    expect(listed.data).toEqual([])
  })
  it('treats an admin on the access-control list as unreachable', async () => {
    const uploader = await seedUser()
    const blockedAdmin = await seedUser()
    const departed = await seedUser()
    state.blockedEmails = [emailOf(blockedAdmin)]
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [blockedAdmin]: 'admin',
      [uploader]: 'write',
    })
    const [firstOrphan] = await seedDocuments(knowledgeBaseId, 1_000, {
      uploadedBy: departed,
      ageDays: 300,
    })
    const reachable = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })

    await runWeek()

    expect(digestsByRecipient().get(uploader)).toContain(`unused-${reachable}`)
    expect(digestsByRecipient().get(blockedAdmin)).toBeUndefined()
    expect(await reviewOf(firstOrphan)).toBeUndefined()
  })

  it('treats an uploader on the access-control list as unreachable', async () => {
    const uploader = await seedUser()
    const blockedUploader = await seedUser()
    const unsubscribedAdmin = await seedUser({ unsubscribed: true })
    state.blockedEmails = [emailOf(blockedUploader)]
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [unsubscribedAdmin]: 'admin',
      [blockedUploader]: 'write',
      [uploader]: 'write',
    })
    const [firstBlocked] = await seedDocuments(knowledgeBaseId, 1_000, {
      uploadedBy: blockedUploader,
      ageDays: 300,
    })
    const reachable = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })

    await runWeek()

    expect(digestsByRecipient().get(uploader)).toContain(`unused-${reachable}`)
    expect(digestsByRecipient().get(blockedUploader)).toBeUndefined()
    expect(await reviewOf(firstBlocked)).toBeUndefined()
  })

  it("lists a recipient's documents when the workspace has more candidates than one digest reads", async () => {
    const busy = await seedUser()
    const uploader = await seedUser()
    const { knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [busy]: 'admin',
      [uploader]: 'write',
    })
    await seedDocuments(knowledgeBaseId, 1_000, { uploadedBy: busy, ageDays: 300 })
    const newer = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })

    await runWeek()

    expect(digestsByRecipient().get(uploader)).toContain(`unused-${newer}`)
    expect((await reviewOf(newer))?.requestedAt).toBeInstanceOf(Date)
  })
  it('takes reviews along when a knowledge base moves, under the destination policy', async () => {
    const uploader = await seedUser()
    const source = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const destination = await seedWorkspace(organizationOn, { [uploader]: 'admin' })
    const pending = await seedDocument(source.knowledgeBaseId, { uploadedBy: uploader })
    const removed = await seedDocument(source.knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await removeReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(source.workspaceId, [removed]),
    })
    await backdateRequest(pending, 31)
    await db
      .update(organization)
      .set({
        dataRetentionSettings: {
          unusedDocumentReviewHours: WEEK_HOURS,
          retentionOverrides: [
            { workspaceId: destination.workspaceId, unusedDocumentReviewHours: null },
          ],
        },
      })
      .where(eq(organization.id, organizationOn))

    try {
      await updateKnowledgeBase(
        source.knowledgeBaseId,
        { workspaceId: destination.workspaceId },
        'fixture',
        { actorUserId: uploader }
      )
      await runWeek()

      expect(await archivedAtOf(pending)).toBeNull()
      expect((await reviewOf(pending))?.requestedAt).toBeNull()
      const inSource = await listArchivedReviewDocuments.execute({
        principal: session(uploader),
        input: { workspaceId: source.workspaceId, limit: 50 },
      })
      expect(inSource.data).toEqual([])
      const inDestination = await listArchivedReviewDocuments.execute({
        principal: session(uploader),
        input: { workspaceId: destination.workspaceId, limit: 50 },
      })
      expect(inDestination.data.map((doc) => doc.id)).toEqual([removed])
      const restored = await restoreReviewedDocuments.execute({
        principal: session(uploader),
        input: answer(destination.workspaceId, [removed]),
      })
      expect(restored.documentIds).toEqual([removed])
    } finally {
      await db
        .update(organization)
        .set({ dataRetentionSettings: { unusedDocumentReviewHours: WEEK_HOURS } })
        .where(eq(organization.id, organizationOn))
    }
  })

  it('leaves out everyone the workspace group withholds the Knowledge Base from', async () => {
    const admin = await seedUser()
    const withheldAdmin = await seedUser()
    const withheldUploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [admin]: 'admin',
      [withheldAdmin]: 'admin',
      [withheldUploader]: 'write',
    })
    const groupId = generateId()
    await db.insert(permissionGroup).values({
      id: groupId,
      organizationId: organizationOn,
      createdBy: admin,
      name: `No knowledge ${groupId}`,
      config: { hideKnowledgeBaseTab: true },
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: groupId,
      workspaceId,
      organizationId: organizationOn,
    })
    await db
      .insert(member)
      .values({ id: generateId(), organizationId: organizationOn, userId: admin, role: 'member' })
    await insertAccessGrantFixture(db, {
      organizationId: organizationOn,
      userIds: [admin],
      itemKeys: ['feature:hideKnowledgeBaseTab'],
      workspaceIds: [workspaceId],
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: withheldUploader })

    try {
      await runWeek()

      const digests = digestsByRecipient()
      expect(digests.get(admin)).toContain(`unused-${doc}`)
      expect(digests.get(withheldAdmin)).toBeUndefined()
      expect(digests.get(withheldUploader)).toBeUndefined()
    } finally {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, groupId))
    }
  })

  it('pages through archived documents, newest first', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const docs = await seedDocuments(knowledgeBaseId, 3, { uploadedBy: uploader, ageDays: 30 })
    await runWeek()
    for (const id of docs) {
      await removeReviewedDocuments.execute({
        principal: session(uploader),
        input: answer(workspaceId, [id]),
      })
    }

    const first = await listArchivedReviewDocuments.execute({
      principal: session(uploader),
      input: { workspaceId, limit: 2 },
    })
    expect(first.data).toHaveLength(2)
    expect(first.nextCursorKeys).not.toBeNull()
    const second = await listArchivedReviewDocuments.execute({
      principal: session(uploader),
      input: { workspaceId, limit: 2, cursorKeys: first.nextCursorKeys ?? undefined },
    })
    expect(second.data).toHaveLength(1)
    expect(second.nextCursorKeys).toBeNull()
    expect([...first.data, ...second.data].map((doc) => doc.id).sort()).toEqual([...docs].sort())
  })
  it('does not reopen a request another digest opened and someone answered after this one was planned', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    // The send runs after this digest was planned: another digest opens the request, then Keep.
    emailMailerMockFns.mockSendEmail.mockImplementation(async ({ to }: { to: string }) => {
      if (to !== emailOf(uploader)) {
        return { success: true, message: 'sent', data: { id: 'provider-message' } }
      }
      await db
        .insert(documentReview)
        .values({ documentId: doc, knowledgeBaseId, requestedAt: new Date() })
      await keepReviewedDocuments.execute({
        principal: session(uploader),
        input: answer(workspaceId, [doc]),
      })
      return { success: true, message: 'sent', data: { id: 'provider-message' } }
    })

    await runWeek()

    const review = await reviewOf(doc)
    expect(review?.keptAt).toBeInstanceOf(Date)
    expect(review?.requestedAt).toBeNull()
  })

  it('opens no new requests while a recipient already has a full page awaiting, and pages them', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const awaitingIds = await seedDocuments(knowledgeBaseId, 1_000, {
      uploadedBy: uploader,
      ageDays: 30,
    })
    await db.insert(documentReview).values(
      awaitingIds.map((documentId, index) => ({
        documentId,
        knowledgeBaseId,
        requestedAt: new Date(Date.now() - (index + 1) * 1_000),
      }))
    )
    const extra = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })

    await runWeek()

    expect(await reviewOf(extra)).toBeUndefined()
    const seen = new Set<string>()
    let cursorKeys: CursorKey[] | undefined
    for (let page = 0; page < 30; page++) {
      const listed = await listDocumentReview.execute({
        principal: session(uploader),
        input: { workspaceId, limit: 100, cursorKeys },
      })
      for (const doc of listed.data) seen.add(doc.id)
      if (!listed.nextCursorKeys) break
      cursorKeys = listed.nextCursorKeys
    }
    expect(seen.size).toBe(1_000)
    expect([...seen].sort()).toEqual([...awaitingIds].sort())
  })

  it('clears a review archive left behind when something else unarchived the document', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const swept = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const restored = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await removeReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [swept, restored]),
    })
    // An older release restoring the base clears the document's archive but not the review's.
    await db
      .update(document)
      .set({ archivedAt: null })
      .where(inArray(document.id, [swept, restored]))

    const byRestore = await restoreReviewedDocuments.execute({
      principal: session(uploader),
      input: answer(workspaceId, [restored]),
    })
    expect(byRestore.documentIds).toEqual([restored])
    expect((await reviewOf(restored))?.archivedAt).toBeNull()

    await runWeek()
    const review = await reviewOf(swept)
    expect(review?.archivedAt).toBeNull()
    expect(review?.keptAt).toBeInstanceOf(Date)
  })

  it('leaves a retired workspace alone, and asks again once it is active', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    // Still inside its 30 days, so the digest queued below has something to list.
    const recent = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    const setRetired = (retiredAt: Date | null) =>
      db.update(workspace).set({ retiredAt }).where(eq(workspace.id, workspaceId))
    await runWeek()
    expect((await reviewOf(doc))?.requestedAt).toBeInstanceOf(Date)

    // Queues next week's digest while the workspace is still active.
    week++
    await runUnusedDocumentReview(undefined, new Date(Date.now() + week * 7 * DAY_MS))
    await backdateRequest(doc, 31)
    await setRetired(new Date())
    emailMailerMockFns.mockSendEmail.mockClear()
    await runWeek()

    expect(digestsByRecipient().get(uploader)).toBeUndefined()
    expect(await archivedAtOf(doc)).toBeNull()
    for (const id of [doc, recent]) expect((await reviewOf(id))?.requestedAt).toBeNull()

    await setRetired(null)
    await runWeek()
    expect(digestsByRecipient().get(uploader)).toContain(`unused-${doc}`)
    expect((await reviewOf(doc))?.requestedAt).toBeInstanceOf(Date)
  })

  it('releases an expired document whose workspace was retired after the run read its policies', async () => {
    const uploader = await seedUser()
    const { workspaceId, knowledgeBaseId } = await seedWorkspace(organizationOn, {
      [uploader]: 'admin',
    })
    const doc = await seedDocument(knowledgeBaseId, { uploadedBy: uploader })
    await runWeek()
    await backdateRequest(doc, 31)
    await db.update(workspace).set({ retiredAt: new Date() }).where(eq(workspace.id, workspaceId))

    const archived = await db.transaction((tx) => archiveAwaitingDocumentsTx(tx, [doc], 'expired'))

    expect(archived).toEqual([])
    expect(await archivedAtOf(doc)).toBeNull()
    expect((await reviewOf(doc))?.requestedAt).toBeNull()
  })
})
