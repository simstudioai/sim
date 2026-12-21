/** The SCIM mapping list's workspace labels against real PostgreSQL. */

import { db } from '@sim/db'
import {
  member,
  organization,
  scimConnection,
  scimGroup,
  scimGroupMapping,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { listScimGroupMappings } from '@/ee/scim/lib/application/admin/mappings'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: false,
  isScimEnabled: true,
}))

const organizationId = generateId()
const otherOrganizationId = generateId()
const adminId = generateId()
const connectionId = generateId()
const groupId = generateId()
const [mappedId, otherOrgWorkspaceId] = [generateId(), generateId()]

beforeAll(async () => {
  await db.insert(user).values({
    id: adminId,
    name: 'SCIM admin',
    email: `${adminId}@scim-mappings.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values([
    { id: organizationId, name: 'SCIM mappings', slug: organizationId },
    { id: otherOrganizationId, name: 'Other organization', slug: otherOrganizationId },
  ])
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'admin' })
  const row = (id: string, name: string, orgId: string) => ({
    id,
    name,
    ownerId: adminId,
    billedAccountUserId: adminId,
    organizationId: orgId,
    workspaceMode: 'organization' as const,
  })
  await insertWorkspaceFixture(db, [
    row(mappedId, 'Zebra research', organizationId),
    row(otherOrgWorkspaceId, 'Elsewhere', otherOrganizationId),
  ])
  await db.insert(scimConnection).values({ id: connectionId, organizationId, status: 'active' })
  await db.insert(scimGroup).values({
    id: groupId,
    connectionId,
    displayName: 'Engineering',
    displayNameKey: 'engineering',
    orderKey: groupId,
  })
  const mapping = (workspaceId: string) => ({
    id: generateId(),
    groupId,
    targetKind: 'workspace' as const,
    workspaceId,
    permissionType: 'write' as const,
  })
  await db.insert(scimGroupMapping).values([
    mapping(mappedId),
    mapping(otherOrgWorkspaceId),
    {
      ...mapping(mappedId),
      workspaceId: null,
      targetKind: 'org_role',
      role: 'admin',
      permissionType: null,
    },
  ])
})

afterAll(async () => {
  await db.delete(scimConnection).where(eq(scimConnection.id, connectionId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [mappedId, otherOrgWorkspaceId]))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(eq(user.id, adminId))
})

describe('SCIM group mapping list in PostgreSQL', () => {
  it("names each mapped workspace the organization owns, and no other organization's", async () => {
    const { groups } = await listScimGroupMappings.execute({
      principal: { kind: 'session', userId: adminId, sessionId: 'scim-mappings' },
      input: { organizationId },
    })
    const names = groups[0]?.mappings.map((mapping) => [mapping.workspaceId, mapping.workspaceName])
    expect(names).toHaveLength(3)
    expect(names).toEqual(
      expect.arrayContaining([
        [mappedId, 'Zebra research'],
        [otherOrgWorkspaceId, null],
        [null, null],
      ])
    )
  })
})
