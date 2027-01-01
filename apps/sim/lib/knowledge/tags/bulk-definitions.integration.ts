/** Bulk tag definitions against PostgreSQL: the result names only what committed. */
import { db } from '@sim/db'
import { knowledgeBaseTagDefinitions, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { asc, eq, inArray } from 'drizzle-orm'
import { afterAll, expect, it } from 'vitest'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { createOrUpdateTagDefinitionsBulk } from '@/lib/knowledge/tags/service'

const ids = createKnowledgeAclFixtureIds()

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  await db.$client.end()
})

it('commits the definitions around one whose write fails, and reports only those', async () => {
  const { knowledgeBaseId } = ids
  await seedKnowledgeAclFixture(ids)

  // Postgres refuses a NUL byte in text, so the middle insert fails at the database.
  const result = await createOrUpdateTagDefinitionsBulk(
    knowledgeBaseId,
    {
      definitions: [
        { tagSlot: 'tag2', displayName: 'Alpha', fieldType: 'text' },
        { tagSlot: 'tag3', displayName: 'Be\u0000ta', fieldType: 'text' },
        { tagSlot: 'tag4', displayName: 'Gamma', fieldType: 'text' },
      ],
    },
    'bulk-savepoints'
  )

  const stored = await db
    .select({ displayName: knowledgeBaseTagDefinitions.displayName })
    .from(knowledgeBaseTagDefinitions)
    .where(eq(knowledgeBaseTagDefinitions.knowledgeBaseId, knowledgeBaseId))
    .orderBy(asc(knowledgeBaseTagDefinitions.tagSlot))
  expect(result.created.map((definition) => definition.displayName)).toEqual(['Alpha', 'Gamma'])
  expect(result.errors).toHaveLength(1)
  expect(stored.map((definition) => definition.displayName)).toEqual(['Fixture', 'Alpha', 'Gamma'])
})
