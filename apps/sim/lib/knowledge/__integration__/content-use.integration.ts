/**
 * Knowledge document use against real PostgreSQL: returning a document's content (a search hit, a
 * chunk, its original) stamps `document.last_used_at`; listing it, matching its title, reading its
 * metadata, and hashing its original do not.
 */
import { db } from '@sim/db'
import { document, embedding, knowledgeBase, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { flushContentUse, withoutContentUse } from '@/lib/content-use/record'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { listKnowledgeChunks, readKnowledgeChunk } from '@/lib/knowledge/application/chunks'
import {
  listKnowledgeDocuments,
  readKnowledgeDocument,
} from '@/lib/knowledge/application/documents'
import { readOriginalKnowledgeDocument } from '@/lib/knowledge/application/read-original-document'
import { searchKnowledge } from '@/lib/knowledge/application/search'
import { embeddingVectorValues } from '@/lib/knowledge/vector-columns'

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
    .select({ lastUsedAt: document.lastUsedAt })
    .from(document)
    .where(eq(document.id, documentId))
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

  it('does not stamp a search whose results no person or agent reads', async () => {
    const tag = `guard-${generateId()}`
    const doc = await seedDocument(tag)
    const result = await withoutContentUse(() =>
      searchKnowledge.execute({
        principal,
        input: {
          workspaceId: ids.workspaceId,
          knowledgeBaseIds: [ids.knowledgeBaseId],
          topK: 5,
          tagFilters: [{ tagName: 'Fixture', operator: 'eq', value: tag }],
        },
      })
    )
    expect(result.results).toHaveLength(1)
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

  it('stamps a document when its original is read, but not when it is only hashed', async () => {
    const opened = await seedDocument('public')
    const hashed = await seedDocument('public')
    const input = (documentId: string) => ({
      knowledgeBaseId: ids.knowledgeBaseId,
      documentId,
      assertedWorkspaceId: ids.workspaceId,
    })
    const read = await readOriginalKnowledgeDocument.execute({
      principal,
      input: input(opened.id),
    })
    expect(read.sourceAvailable).toBe(true)
    await withoutContentUse(() =>
      readOriginalKnowledgeDocument.execute({ principal, input: input(hashed.id) })
    )
    expect(await lastUsedAt(opened.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(hashed.id)).toBeNull()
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

  it('shows lastUsedAt on the document list once a document is used', async () => {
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
  })
})
