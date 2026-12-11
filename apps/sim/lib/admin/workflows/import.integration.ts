/**
 * An Admin export response imported through the Admin import into another workspace, against real
 * PostgreSQL: the copy keeps the source workflow's name and description, not only its state.
 */
import { db } from '@sim/db'
import { user, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createRouteContext } from '@sim/testing/helpers/http'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { GET as exportWorkflow } from '@/app/api/v1/admin/workflows/[id]/export/route'
import { POST as importWorkflow } from '@/app/api/v1/admin/workflows/import/route'

const ADMIN_KEY = vi.hoisted(() => {
  process.env.ADMIN_API_KEY = 'admin-workflow-import-fixture-key'
  return process.env.ADMIN_API_KEY
})

const ownerId = `admin-import-${generateId()}`
const sourceWorkspaceId = generateId()
const targetWorkspaceId = generateId()

afterAll(async () => {
  await deleteWorkspaceFixture(db, inArray(workspace.id, [sourceWorkspaceId, targetWorkspaceId]))
  await db.delete(user).where(eq(user.id, ownerId))
})

function adminRequest(method: string, path: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-admin-key': ADMIN_KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function importInto(workspaceId: string, workflowPayload: unknown): Promise<string> {
  const response = await importWorkflow(
    adminRequest('POST', '/api/v1/admin/workflows/import', {
      workspaceId,
      workflow: workflowPayload,
    }),
    {}
  )
  expect(response.status).toBe(200)
  const body = await response.json()
  return body.workflowId
}

describe('Admin workflow import of an Admin export', () => {
  it('keeps the exported name and description', async () => {
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Admin Import',
      email: `${ownerId}@admin-import.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(
      db,
      [sourceWorkspaceId, targetWorkspaceId].map((id) => ({
        id,
        ownerId,
        billedAccountUserId: ownerId,
        name: `Admin import ${id}`,
      }))
    )
    const sourceId = await importInto(sourceWorkspaceId, {
      workflow: { name: 'Quarterly report', description: 'Builds the quarterly numbers' },
      state: { blocks: {}, edges: [], loops: {}, parallels: {} },
    })

    const exported = await exportWorkflow(
      adminRequest('GET', `/api/v1/admin/workflows/${sourceId}/export`),
      createRouteContext({ id: sourceId })
    )
    expect(exported.status).toBe(200)
    const copyId = await importInto(targetWorkspaceId, await exported.json())

    const [copy] = await db
      .select({ name: workflow.name, description: workflow.description })
      .from(workflow)
      .where(eq(workflow.id, copyId))
    expect(copy).toEqual({ name: 'Quarterly report', description: 'Builds the quarterly numbers' })
  })
})
