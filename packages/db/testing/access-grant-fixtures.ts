import type { db } from '@sim/db'
import { accessGrant, accessGrantItem, accessGrantMember, accessGrantScope } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'

type FixtureDatabase = typeof db

/**
 * Seeds an access grant giving `userIds` the items `itemKeys` (such as `feature:hideTablesTab`)
 * on top of the group that governs them: in `workspaceIds`, or everywhere when none are given.
 * Permission groups govern workspaces, not people, so a test that needs one person less
 * restricted than the rest of a governed workspace gives that person a grant. Deleting the
 * organization removes it. Returns the grant id.
 */
export async function insertAccessGrantFixture(
  database: FixtureDatabase,
  {
    organizationId,
    userIds,
    itemKeys,
    workspaceIds = [],
  }: { organizationId: string; userIds: string[]; itemKeys: string[]; workspaceIds?: string[] }
): Promise<string> {
  const grantId = generateId()
  await database.transaction(async (tx) => {
    await tx.insert(accessGrant).values({
      id: grantId,
      organizationId,
      name: `Fixture grant ${grantId}`,
      reason: 'Test fixture',
      appliesEverywhere: workspaceIds.length === 0,
    })
    await tx
      .insert(accessGrantItem)
      .values(itemKeys.map((targetKey) => ({ id: generateId(), grantId, targetKey })))
    await tx
      .insert(accessGrantMember)
      .values(userIds.map((userId) => ({ id: generateId(), grantId, userId })))
    if (workspaceIds.length)
      await tx
        .insert(accessGrantScope)
        .values(workspaceIds.map((workspaceId) => ({ id: generateId(), grantId, workspaceId })))
  })
  return grantId
}
