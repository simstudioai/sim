import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import { auditLog, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const organizationId = generateId()
const ownerId = generateId()
const ownedWorkspace = generateId()
const personalWorkspace = generateId()
const entryIds: string[] = []

async function storedOrganization(
  params: Pick<Parameters<typeof recordAuditOnce>[1], 'workspaceId' | 'metadata'> & {
    organizationResource?: string
  }
) {
  const id = generateId()
  entryIds.push(id)
  const { organizationResource, ...entry } = params
  await recordAuditOnce(id, {
    ...entry,
    actorId: null,
    action: AuditAction.WORKSPACE_UPDATED,
    resourceType: organizationResource
      ? AuditResourceType.ORGANIZATION
      : AuditResourceType.WORKSPACE,
    resourceId: organizationResource,
  })
  const [row] = await db
    .select({ organizationId: auditLog.organizationId })
    .from(auditLog)
    .where(eq(auditLog.id, id))
  return row.organizationId
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Audit organization fixture',
    email: `${ownerId}@audit-organization.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Audit organization fixture', slug: organizationId })
  await insertWorkspaceFixture(
    db,
    [ownedWorkspace, personalWorkspace].map((id) => ({
      id,
      name: 'Audit organization fixture',
      ownerId,
      billedAccountUserId: ownerId,
      ...(id === ownedWorkspace ? { organizationId, workspaceMode: 'organization' as const } : {}),
    }))
  )
})

afterAll(async () => {
  await db.delete(auditLog).where(inArray(auditLog.id, entryIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [ownedWorkspace, personalWorkspace]))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('the organization stored with an audit entry', () => {
  it('is the one its workspace is in as the entry is written', async () => {
    expect(await storedOrganization({ workspaceId: ownedWorkspace })).toBe(organizationId)
  })

  it('is the one an organization-level entry names, in its metadata or as its resource', async () => {
    expect(await storedOrganization({ metadata: { organizationId } })).toBe(organizationId)
    expect(await storedOrganization({ organizationResource: organizationId })).toBe(organizationId)
  })

  it('is empty for an entry in no organization', async () => {
    expect(await storedOrganization({ workspaceId: personalWorkspace })).toBeNull()
    expect(await storedOrganization({})).toBeNull()
  })
})
