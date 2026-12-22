/**
 * Background indexing in an organization workspace is attributed to the organization's owner, so a
 * default member credit limit the owner is over must not stop it (SIM-1509). Real PostgreSQL and the
 * real document processor; only extraction and the embedding provider are stubbed.
 */
import { db } from '@sim/db'
import {
  document,
  embedding,
  knowledgeBase,
  member,
  organization,
  organizationMemberUsageLimit,
  subscription,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
}))
vi.mock('@/lib/knowledge/documents/processor', () => ({
  processDocument: async () => ({
    chunks: [{ text: 'Orion fixture', metadata: { startIndex: 0, endIndex: 13 } }],
    metadata: { chunkCount: 1, tokenCount: 2, characterCount: 13 },
  }),
}))
vi.mock('@/lib/knowledge/embeddings', () => ({
  generateEmbeddings: async () => ({
    embeddings: [Array(1536).fill(0.2)],
    billableTokens: 0,
    modelName: 'text-embedding-3-small',
    pricingId: 'text-embedding-3-small',
  }),
}))

import { resolveSystemBillingAttribution } from '@/lib/billing/core/attribution'
import { resetUsageGateCache } from '@/lib/billing/core/usage-gate-cache'
import * as embeddingClient from '@/lib/embeddings/client'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { processDocumentAsync } from '@/lib/knowledge/documents/service'

describe('document indexing with the organization owner over the default member limit', () => {
  const ids = createKnowledgeAclFixtureIds()
  const source = {
    filename: 'fixture.txt',
    fileUrl: 'data:text/plain,fixture',
    fileSize: 7,
    mimeType: 'text/plain',
  }

  beforeAll(async () => {
    await seedKnowledgeAclFixture(ids)
    vi.spyOn(embeddingClient, 'assertKnowledgeEmbeddingCapacity').mockResolvedValue(undefined)
    await db.insert(member).values({
      id: generateId(),
      userId: ids.aliceId,
      organizationId: ids.organizationId,
      role: 'owner',
    })
    await db.insert(userStats).values({ id: generateId(), userId: ids.aliceId })
    const now = Date.now()
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: ids.organizationId,
      status: 'active',
      metadata: { workspaces: 'unlimited' },
      periodStart: new Date(now - 86_400_000),
      periodEnd: new Date(now + 86_400_000),
    })
    await db
      .update(organization)
      .set({ orgUsageLimit: '1000', defaultMemberUsageLimit: '0' })
      .where(eq(organization.id, ids.organizationId))
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(subscription).where(eq(subscription.referenceId, ids.organizationId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
    await db.$client.end()
  })

  async function indexDocument() {
    resetUsageGateCache()
    const documentId = generateId()
    await db
      .insert(document)
      .values({ id: documentId, knowledgeBaseId: ids.knowledgeBaseId, ...source })
    const billing = await resolveSystemBillingAttribution(ids.workspaceId)
    expect(billing.actorUserId).toBe(ids.aliceId)
    const outcome = await processDocumentAsync(
      ids.knowledgeBaseId,
      documentId,
      source,
      {},
      billing
    ).then(
      () => null,
      (error: unknown) => error
    )
    const [row] = await db
      .select({ status: document.processingStatus })
      .from(document)
      .where(eq(document.id, documentId))
    const chunks = await db
      .select({ id: embedding.id })
      .from(embedding)
      .where(eq(embedding.documentId, documentId))
    return { outcome, status: row.status, chunks: chunks.length }
  }

  it('indexes the document', async () => {
    expect(await indexDocument()).toEqual({ outcome: null, status: 'completed', chunks: 1 })
  })

  it('is refused at a cap set on the owner', async () => {
    await db.insert(organizationMemberUsageLimit).values({
      id: generateId(),
      organizationId: ids.organizationId,
      userId: ids.aliceId,
      usageLimit: '0',
    })

    expect(await indexDocument()).toMatchObject({
      outcome: { name: 'UsageLimitDocumentProcessingError' },
      status: 'failed',
      chunks: 0,
    })
  })
})
