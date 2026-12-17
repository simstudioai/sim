/** Unused tag definition cleanup against PostgreSQL: what counts as still using a definition. */
import { db } from '@sim/db'
import {
  document,
  embedding,
  knowledgeBaseTagDefinitions,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { asc, eq, inArray } from 'drizzle-orm'
import { afterAll, expect, it } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { cleanupUnusedTagDefinitions } from '@/lib/knowledge/tags/service'
import { embeddingVectorValues } from '@/lib/knowledge/vector-columns'

const ids = createKnowledgeAclFixtureIds()

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  await db.$client.end()
})

it('keeps definitions an archived document or its chunks still use', async () => {
  const { knowledgeBaseId } = ids
  const documentId = generateId()
  await seedKnowledgeAclFixture(ids)
  // The fixture defines tag1, used here by the document alone; tag2 only by its chunk; tag3 unused.
  await db.insert(knowledgeBaseTagDefinitions).values(
    (['tag2', 'tag3'] as const).map((tagSlot) => ({
      id: generateId(),
      knowledgeBaseId,
      tagSlot,
      displayName: tagSlot,
      fieldType: 'text',
    }))
  )
  await db.insert(document).values({
    id: documentId,
    knowledgeBaseId,
    filename: 'archived.txt',
    fileUrl: 'data:text/plain;base64,YQ==',
    fileSize: 1,
    mimeType: 'text/plain',
    processingStatus: 'completed',
    tag1: 'document',
    archivedAt: new Date(),
  })
  await db.insert(embedding).values({
    id: generateId(),
    documentId,
    knowledgeBaseId,
    chunkIndex: 0,
    chunkHash: documentId,
    content: 'Archived chunk',
    contentLength: 14,
    tokenCount: 2,
    startOffset: 0,
    endOffset: 14,
    tag2: 'chunk',
    ...embeddingVectorValues(
      1536,
      Array.from({ length: 1536 }, (_, index) => (index === 389 ? 1 : 0))
    ),
  })

  expect(await cleanupUnusedTagDefinitions(knowledgeBaseId, 'fixture')).toBe(1)

  const kept = await db
    .select({ tagSlot: knowledgeBaseTagDefinitions.tagSlot })
    .from(knowledgeBaseTagDefinitions)
    .where(eq(knowledgeBaseTagDefinitions.knowledgeBaseId, knowledgeBaseId))
    .orderBy(asc(knowledgeBaseTagDefinitions.tagSlot))
  expect(kept).toEqual([{ tagSlot: 'tag1' }, { tagSlot: 'tag2' }])
})
