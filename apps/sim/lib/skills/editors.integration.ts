/**
 * Skill editors against real PostgreSQL: the roster is workspace admins plus explicit editors still
 * in the workspace, and a grant resolves its target by user id or email through the SQL lookup.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { permissions, skill, skillMember, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

import { listSkillEditors } from '@/lib/skills/access'
import { grantSkillEditorUseCase } from '@/lib/skills/application/use-cases'

describe('skill editors in PostgreSQL', () => {
  const workspaceId = generateId()
  const skillId = generateId()
  const [adminId, editorId, readerId, leaverId, outsiderId, twinId, twinCasedId] = Array.from(
    { length: 7 },
    () => generateId()
  )
  const userIds = [adminId, editorId, readerId, leaverId, outsiderId, twinId, twinCasedId]
  /** Two accounts whose emails differ only in case, so both fold to the same address. */
  const twinEmail = `twin-${workspaceId}@skill-editors.test`
  const emailOf = (id: string) =>
    id === twinId
      ? twinEmail
      : id === twinCasedId
        ? twinEmail.toUpperCase()
        : `${id}@skill-editors.test`
  const session = (userId: string): SessionPrincipal => ({
    kind: 'session',
    userId,
    sessionId: generateId(),
  })

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: `User ${id}`,
        email: emailOf(id),
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Skill editors',
      ownerId: adminId,
      billedAccountUserId: adminId,
      organizationId: null,
      workspaceMode: 'personal',
    })
    await db.insert(permissions).values(
      [
        [adminId, 'admin'],
        [editorId, 'write'],
        [readerId, 'read'],
        [twinId, 'read'],
        [twinCasedId, 'read'],
      ].map(([userId, permissionType]) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: permissionType as 'admin' | 'write' | 'read',
      }))
    )
    await db.insert(skill).values({
      id: skillId,
      workspaceId,
      userId: adminId,
      name: 'skill-editors-test',
      description: 'Skill editors test',
      content: 'Skill editors test',
    })
    /** The leaver keeps an editor row but no longer holds a grant in the workspace. */
    await db.insert(skillMember).values([
      { id: generateId(), skillId, userId: editorId },
      { id: generateId(), skillId, userId: leaverId },
    ])
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it('lists workspace admins and explicit editors still in the workspace, nobody else', async () => {
    const editors = await listSkillEditors(
      { id: skillId, workspaceId },
      { includeInheritedAdmins: true }
    )

    expect(editors.map(({ userId, isWorkspaceAdmin }) => ({ userId, isWorkspaceAdmin }))).toEqual(
      [
        { userId: adminId, isWorkspaceAdmin: true },
        { userId: editorId, isWorkspaceAdmin: false },
      ].sort((left, right) => compareStrings(emailOf(left.userId), emailOf(right.userId)))
    )
  })

  it('grants a member found by email whatever its case and spacing', async () => {
    const result = await grantSkillEditorUseCase.execute({
      principal: session(adminId),
      input: {
        workspaceId,
        skillId,
        target: { kind: 'email', email: ` ${emailOf(readerId).toUpperCase()} ` },
      },
    })

    expect(result).toMatchObject({ created: true })
    const rows = await db
      .select({ userId: skillMember.userId })
      .from(skillMember)
      .where(eq(skillMember.skillId, skillId))
    expect(rows.map((row) => row.userId)).toContain(readerId)
  })

  it('refuses someone outside the workspace by id or email, and a workspace admin', async () => {
    const grant = (
      target: { kind: 'user_id'; userId: string } | { kind: 'email'; email: string }
    ) =>
      grantSkillEditorUseCase.execute({
        principal: session(adminId),
        input: { workspaceId, skillId, target },
      })

    await expect(grant({ kind: 'user_id', userId: outsiderId })).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(grant({ kind: 'email', email: emailOf(leaverId) })).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(grant({ kind: 'user_id', userId: adminId })).rejects.toMatchObject({
      code: 'validation',
      message: 'Workspace admins can always edit skills',
    })
  })

  it('refuses an email two members share once folded, and still grants each by user id', async () => {
    const grant = (
      target: { kind: 'user_id'; userId: string } | { kind: 'email'; email: string }
    ) =>
      grantSkillEditorUseCase.execute({
        principal: session(adminId),
        input: { workspaceId, skillId, target },
      })

    await expect(grant({ kind: 'email', email: twinEmail })).rejects.toMatchObject({
      code: 'validation',
      message: 'More than one workspace member uses this email. Choose the person by user ID.',
    })
    await expect(grant({ kind: 'user_id', userId: twinId })).resolves.toMatchObject({
      created: true,
    })
    await expect(grant({ kind: 'user_id', userId: twinCasedId })).resolves.toMatchObject({
      created: true,
    })
    const rows = await db
      .select({ userId: skillMember.userId })
      .from(skillMember)
      .where(eq(skillMember.skillId, skillId))
    expect(rows.map((row) => row.userId)).toEqual(expect.arrayContaining([twinId, twinCasedId]))
  })
})
