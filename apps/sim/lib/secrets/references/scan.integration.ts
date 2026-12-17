/**
 * The secret-reference scan against real PostgreSQL once typed secrets are sealed (SIM-1392): a
 * reference inside a literal secret (`Bearer {{KEY}}`) is sealed with it, so no text match on the
 * stored row can see it, yet the scan must still report the block using the secret.
 */
import { db } from '@sim/db'
import { user, workflow, workflowBlocks, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { scanSecretReferences } from '@/lib/secrets/references/scan'

const owner = `secret-scan-owner-${generateId()}`
const workspaceId = generateId()
const workflowId = generateId()

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Secret Scan',
    email: `${owner}@secret-scan.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Secret Scan',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'Uses a secret',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

beforeEach(async () => {
  vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
  await db.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('scanning for a secret referenced inside a sealed field', () => {
  it('reports the block whose sealed key names the secret', async () => {
    const blockId = generateId()
    await db.insert(workflowBlocks).values({
      id: blockId,
      workflowId,
      type: 'openai',
      name: 'OpenAI',
      positionX: '0',
      positionY: '0',
      subBlocks: {
        apiKey: { id: 'apiKey', type: 'short-input', value: 'Bearer {{OPENAI_SECRET}}' },
      },
    })
    const [stored] = await db.execute<{ text: string }>(
      sql`SELECT sub_blocks::text AS text FROM workflow_blocks WHERE id = ${blockId}`
    )
    expect(stored.text).not.toContain('OPENAI_SECRET')

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.workflows.map((entry) => entry.workflowId)).toEqual([workflowId])
  })

  it('reports nothing for a sealed field that names another secret', async () => {
    await db.insert(workflowBlocks).values({
      id: generateId(),
      workflowId,
      type: 'openai',
      name: 'OpenAI',
      positionX: '0',
      positionY: '0',
      subBlocks: {
        apiKey: { id: 'apiKey', type: 'short-input', value: 'Bearer {{OTHER_SECRET}}' },
      },
    })

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.workflows).toEqual([])
  })
})
