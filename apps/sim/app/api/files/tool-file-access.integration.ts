import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { db } from '@sim/db'
import { member, organization, permissions, user, workspace, workspaceFiles } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { resolveInternalFileUrl } from '@/lib/uploads/utils/file.server'
import { assertToolFileAccess } from '@/app/api/files/authorization'

/** An unattended run reads files as the org owner, so the run's workspace must bound the read. */

const logger = createLogger('ToolFileAccessIntegration')
const organizationId = generateId()
const ownerId = generateId()
const colleagueId = generateId()
const memberId = generateId()
const runWorkspaceId = generateId()
const otherWorkspaceId = generateId()
const otherFileKey = `workspace/${otherWorkspaceId}/${Date.now()}-${generateId()}-secret.pdf`
const otherExecutionKey = `execution/${otherWorkspaceId}/${generateId()}/${generateId()}/out.txt`
const checks: { name: string; status: string; error?: string }[] = []

beforeAll(async () => {
  await db.insert(user).values(
    [ownerId, colleagueId, memberId].map((id) => ({
      id,
      email: `${id}@tool-file-access.invalid`,
      name: 'Tool file access fixture',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values({ id: organizationId, name: 'Org', slug: organizationId })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
    { id: generateId(), organizationId, userId: colleagueId, role: 'member' },
    { id: generateId(), organizationId, userId: memberId, role: 'member' },
  ])
  const [, otherWorkspace] = await insertWorkspaceFixture(db, [
    {
      id: runWorkspaceId,
      ownerId: memberId,
      billedAccountUserId: ownerId,
      organizationId,
      name: 'Member workspace',
    },
    {
      id: otherWorkspaceId,
      ownerId: colleagueId,
      billedAccountUserId: ownerId,
      organizationId,
      name: 'Colleague workspace',
    },
  ])
  await db.insert(permissions).values([
    {
      id: generateId(),
      userId: memberId,
      entityType: 'workspace',
      entityId: runWorkspaceId,
      permissionType: 'admin',
    },
    {
      id: generateId(),
      userId: colleagueId,
      entityType: 'workspace',
      entityId: otherWorkspaceId,
      permissionType: 'admin',
    },
  ])
  await db.insert(workspaceFiles).values({
    id: generateId(),
    projectId: otherWorkspace.projectId,
    key: otherFileKey,
    userId: colleagueId,
    workspaceId: otherWorkspaceId,
    context: 'workspace',
    originalName: 'secret.pdf',
    contentType: 'application/pdf',
    sizeBytes: 1,
  })
})

afterAll(async () => {
  try {
    await db.delete(workspaceFiles).where(eq(workspaceFiles.key, otherFileKey))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [runWorkspaceId, otherWorkspaceId]))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [ownerId, colleagueId, memberId]))
  } finally {
    await db.$client.end()
    const reportPath = process.env.TOOL_FILE_ACCESS_REPORT_PATH
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true })
      await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    }
  }
})

async function check(name: string, run: () => Promise<void>) {
  try {
    await run()
    checks.push({ name, status: 'passed' })
  } catch (error) {
    checks.push({ name, status: 'failed', error: getErrorMessage(error) })
    throw error
  }
}

async function readerCanRead(key: string, userId: string, workspaceId: string) {
  return (await assertToolFileAccess(key, { userId, workspaceId }, 'request', logger)) === null
}

it('binds an integration block file read to the run workspace, not the billed account', async () => {
  await check('billed org owner cannot read another workspace file from a member run', async () => {
    expect(await readerCanRead(otherFileKey, ownerId, runWorkspaceId)).toBe(false)
  })
  await check('billed org owner cannot read another workspace execution file', async () => {
    expect(await readerCanRead(otherExecutionKey, ownerId, runWorkspaceId)).toBe(false)
  })
  await check('the file owning workspace run still reads it', async () => {
    expect(await readerCanRead(otherFileKey, ownerId, otherWorkspaceId)).toBe(true)
    expect(await readerCanRead(otherExecutionKey, ownerId, otherWorkspaceId)).toBe(true)
  })
  await check('billed org owner cannot presign another workspace file by serve URL', async () => {
    const resolution = await resolveInternalFileUrl(
      `/api/files/serve/${otherFileKey}`,
      { userId: ownerId, workspaceId: runWorkspaceId },
      'request',
      logger
    )
    expect(resolution.error?.status).toBe(404)
  })
  await check('a member run still cannot read a workspace it is not in', async () => {
    expect(await readerCanRead(otherFileKey, memberId, runWorkspaceId)).toBe(false)
  })
})
