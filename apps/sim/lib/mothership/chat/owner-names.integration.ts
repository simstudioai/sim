/** Proves against real PostgreSQL what each chat turn is told about the place it works in. */
import { db } from '@sim/db'
import { permissions, project, user, workspace } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildCopilotRequestPayload } from '@/lib/mothership/chat/payload'
import { ChatPayloadSchema } from '@/lib/mothership/generated/protocol'

describe('the workspace a chat turn names', () => {
  const ownerId = generateId()
  const projectId = generateId()
  const workspaceId = generateId()

  const workspaceTurn = async (userId: string) => {
    const payload = await buildCopilotRequestPayload({
      message: 'Which workspace is this?',
      userId,
      principal: createSessionPrincipal({ userId }),
      userMessageId: generateId(),
      workspaceId,
      mode: 'agent',
      model: '',
    })
    return ChatPayloadSchema.parse(payload)
  }

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Owner',
      email: `${ownerId}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(project).values({ id: projectId, name: 'Names fixture', ownerId })
    await db.insert(workspace).values({
      id: workspaceId,
      projectId,
      name: 'Revenue Ops',
      ownerId,
      billedAccountUserId: ownerId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
      userId: ownerId,
      permissionType: 'admin',
    })
  })

  afterAll(async () => {
    await db.delete(permissions).where(eq(permissions.entityId, workspaceId))
    await db.delete(workspace).where(eq(workspace.id, workspaceId))
    await db.delete(project).where(eq(project.id, projectId))
    await db.delete(user).where(eq(user.id, ownerId))
  })

  it('names the workspace, and its new name on the turn after a rename', async () => {
    expect((await workspaceTurn(ownerId)).inventory?.workspaceName).toBe('Revenue Ops')
    await db.update(workspace).set({ name: 'Growth' }).where(eq(workspace.id, workspaceId))
    expect((await workspaceTurn(ownerId)).inventory?.workspaceName).toBe('Growth')
  })
})
