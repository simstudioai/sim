import { db } from '@sim/db'
import { document, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { bulkUpdateKnowledgeDocuments } from '@/lib/knowledge/application/documents'

const ids = createKnowledgeAclFixtureIds()
const principal = {
  kind: 'session' as const,
  userId: ids.aliceId,
  sessionId: 'fixture-bulk-filter',
}
const docs = [
  { id: generateId(), filename: 'invoice-march.txt', tag1: 'finance' },
  { id: generateId(), filename: 'invoice-april.txt', tag1: 'archive' },
  { id: generateId(), filename: 'handbook.txt', tag1: 'finance' },
]
const docIds = docs.map((doc) => doc.id)

beforeAll(async () => {
  await seedKnowledgeAclFixture(ids, { connectorType: 'google_drive' })
  await db.insert(document).values(
    docs.map((doc) => ({
      ...doc,
      knowledgeBaseId: ids.knowledgeBaseId,
      connectorId: ids.connectorId,
      externalId: doc.id,
      fileUrl: `https://fixture.test/${doc.id}`,
      fileSize: 10,
      mimeType: 'text/plain',
      processingStatus: 'completed',
      acl: [`u:${ids.aliceId}@fixture.test`],
      aclVerifiedAt: new Date(),
    }))
  )
})

async function resetDocuments() {
  await db
    .update(document)
    .set({ enabled: true, userExcluded: false })
    .where(inArray(document.id, docIds))
}

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
})

const financeTag = {
  tagSlot: 'tag1',
  fieldType: 'text' as const,
  operator: 'eq',
  value: 'finance',
}

const FILTERS = [
  { name: 'search', filter: { search: 'invoice' }, kept: ['handbook.txt'] },
  { name: 'tag', filter: { tagFilters: [financeTag] }, kept: ['invoice-april.txt'] },
  {
    name: 'search and tag',
    filter: { search: 'invoice', tagFilters: [financeTag] },
    kept: ['handbook.txt', 'invoice-april.txt'],
  },
]

describe('bulk operations on a filtered selection', () => {
  it.each([
    { operation: 'disable' as const, untouched: eq(document.enabled, true) },
    { operation: 'delete' as const, untouched: eq(document.userExcluded, false) },
  ])('$operation leaves documents outside the filter alone', async ({ operation, untouched }) => {
    for (const { name, filter, kept } of FILTERS) {
      await resetDocuments()
      await bulkUpdateKnowledgeDocuments.execute({
        principal,
        input: { knowledgeBaseId: ids.knowledgeBaseId, operation, selectAll: true, ...filter },
      })
      const remaining = await db
        .select({ filename: document.filename })
        .from(document)
        .where(and(inArray(document.id, docIds), untouched))
      expect(remaining.map((doc) => doc.filename).sort(), name).toEqual(kept)
    }
  })
})
