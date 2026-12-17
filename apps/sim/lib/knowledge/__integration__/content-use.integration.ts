/**
 * Knowledge document use against real PostgreSQL: returning a document's content (a search hit, a
 * chunk, its original) stamps `document_last_used`; listing it, matching its title, reading its
 * metadata, and the hallucination guardrail's search do not.
 */
import { db } from '@sim/db'
import {
  document,
  documentLastUsed,
  embedding,
  knowledgeBase,
  organization,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/embeddings', async () => ({
  ...(await import('@/lib/embeddings/client')),
  embedKnowledge: async (texts: string[]) => ({
    embeddings: texts.map(() => [1, ...Array<number>(1535).fill(0)]),
    totalTokens: texts.length,
    billableTokens: 0,
    isBYOK: true,
    modelName: 'text-embedding-3-small',
    pricingId: 'text-embedding-3-small',
  }),
}))

import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { flushContentUse } from '@/lib/content-use/record'
import { searchKnowledgeAsExecutor } from '@/lib/internal/knowledge/search'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { toInternalKnowledgeDocument } from '@/lib/knowledge/api/internal-route'
import { listKnowledgeChunks, readKnowledgeChunk } from '@/lib/knowledge/application/chunks'
import {
  listKnowledgeDocuments,
  readKnowledgeDocument,
} from '@/lib/knowledge/application/documents'
import { readOriginalKnowledgeDocument } from '@/lib/knowledge/application/read-original-document'
import { searchKnowledge } from '@/lib/knowledge/application/search'
import { embeddingVectorValues } from '@/lib/knowledge/vector-columns'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const ids = createKnowledgeAclFixtureIds()
const principal = { kind: 'session' as const, userId: ids.aliceId, sessionId: generateId() }
const seeded = seedKnowledgeAclFixture(ids)

async function seedDocument(tag: string) {
  await seeded
  const id = generateId()
  const content = `content of ${id}`
  await db.insert(document).values({
    id,
    knowledgeBaseId: ids.knowledgeBaseId,
    filename: `${id}.txt`,
    fileUrl: `data:text/plain;base64,${Buffer.from(content).toString('base64')}`,
    fileSize: Buffer.byteLength(content),
    mimeType: 'text/plain',
    processingStatus: 'completed',
    chunkCount: 1,
    tag1: tag,
    acl: ['ws'],
    aclRequirements: [],
    aclVerifiedAt: new Date(),
  })
  const chunkId = generateId()
  await db.insert(embedding).values({
    id: chunkId,
    documentId: id,
    knowledgeBaseId: ids.knowledgeBaseId,
    chunkIndex: 0,
    ...embeddingVectorValues(1536, [1, ...Array<number>(1535).fill(0)]),
    chunkHash: sha256Hex(content),
    content,
    contentLength: content.length,
    tokenCount: 4,
    startOffset: 0,
    endOffset: content.length,
    tag1: tag,
  })
  return { id, chunkId }
}

async function lastUsedAt(documentId: string) {
  await flushContentUse()
  const [row] = await db
    .select({ lastUsedAt: documentLastUsed.lastUsedAt })
    .from(documentLastUsed)
    .where(eq(documentLastUsed.documentId, documentId))
  return row?.lastUsedAt ?? null
}

afterAll(async () => {
  await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
})

describe('knowledge document use', () => {
  it('stamps the documents a search returns, and only those', async () => {
    const tag = `hit-${generateId()}`
    const hit = await seedDocument(tag)
    const other = await seedDocument(`other-${generateId()}`)
    const result = await searchKnowledge.execute({
      principal,
      input: {
        workspaceId: ids.workspaceId,
        knowledgeBaseIds: [ids.knowledgeBaseId],
        topK: 5,
        tagFilters: [{ tagName: 'Fixture', operator: 'eq', value: tag }],
      },
    })
    expect(result.results.map((item) => item.documentId)).toEqual([hit.id])
    expect(await lastUsedAt(hit.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(other.id)).toBeNull()
  })

  it("does not stamp the documents the hallucination guardrail's search returns", async () => {
    const doc = await seedDocument('public')
    const workflowId = generateId()
    await db.insert(workflow).values({
      id: workflowId,
      userId: ids.aliceId,
      workspaceId: ids.workspaceId,
      name: 'Guardrail fixture',
      lastSynced: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const { results } = await searchKnowledgeAsExecutor({
      knowledgeBaseIds: [ids.knowledgeBaseId],
      query: 'content',
      topK: 50,
      workspaceId: ids.workspaceId,
      context: {
        userId: ids.aliceId,
        workspaceId: ids.workspaceId,
        workflowId,
        executorDelegationOrigin: { workflowId, subjectUserId: ids.aliceId },
      },
      billingAttribution: await resolveBillingAttribution({
        actorUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
      }),
      resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([], {
        userId: ids.aliceId,
        workspaceId: ids.workspaceId,
      }),
      modelInputPaths: [],
    })
    expect(results.map((item) => item.documentId)).toContain(doc.id)
    expect(await lastUsedAt(doc.id)).toBeNull()
  })

  it('stamps a document when one of its chunks is read', async () => {
    const doc = await seedDocument('public')
    await readKnowledgeChunk.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: doc.id, chunkId: doc.chunkId },
    })
    expect(await lastUsedAt(doc.id)).toBeInstanceOf(Date)
  })

  it('stamps a document when its chunks are listed with their text', async () => {
    const doc = await seedDocument('public')
    await listKnowledgeChunks.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: doc.id },
    })
    expect(await lastUsedAt(doc.id)).toBeInstanceOf(Date)
  })

  it('stamps a document when its original is read', async () => {
    const doc = await seedDocument('public')
    const read = await readOriginalKnowledgeDocument.execute({
      principal,
      input: {
        knowledgeBaseId: ids.knowledgeBaseId,
        documentId: doc.id,
        assertedWorkspaceId: ids.workspaceId,
      },
    })
    expect(read.sourceAvailable).toBe(true)
    expect(await lastUsedAt(doc.id)).toBeInstanceOf(Date)
  })

  it('stamps nothing for a listing, a title match, or a metadata read', async () => {
    const doc = await seedDocument('public')
    const listed = await listKnowledgeDocuments.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, search: doc.id },
    })
    expect(listed.documents.map((item) => item.id)).toEqual([doc.id])
    await readKnowledgeDocument.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: doc.id },
    })
    expect(await lastUsedAt(doc.id)).toBeNull()
  })

  it('shows lastUsedAt on the document list and detail once a document is used', async () => {
    const doc = await seedDocument('public')
    await readKnowledgeChunk.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: doc.id, chunkId: doc.chunkId },
    })
    const stamped = await lastUsedAt(doc.id)
    expect(stamped).toBeInstanceOf(Date)
    const listed = await listKnowledgeDocuments.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, search: doc.id },
    })
    expect(listed.documents[0]?.lastUsedAt).toEqual(stamped)
    // The internal routes present it as a wire date.
    expect(toInternalKnowledgeDocument(listed.documents[0]).lastUsedAt).toBe(stamped?.toISOString())
    const detail = await readKnowledgeDocument.execute({
      principal,
      input: { knowledgeBaseId: ids.knowledgeBaseId, documentId: doc.id },
    })
    expect(detail.document.lastUsedAt).toEqual(stamped)
  })
})
