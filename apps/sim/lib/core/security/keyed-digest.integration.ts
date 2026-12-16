/**
 * Stored hashes over workflow state across turning workflow-secret sealing on and off (SIM-1392),
 * against real PostgreSQL: a snapshot or a deploy request stored in one form is still found by a
 * process using the other, so neither dedupe nor idempotency breaks across the switch.
 */
import { db } from '@sim/db'
import { user, workflow, workflowExecutionSnapshots, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { storedDigest } from '@/lib/core/security/keyed-digest'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import type { WorkflowState } from '@/lib/logs/types'
import { prepareWorkflowDeployment } from '@/lib/workflows/persistence/deployment-operations'

const ownerId = generateId()
const workspaceId = generateId()
const workflowIds: string[] = []

function workflowState(key: string): WorkflowState {
  return {
    blocks: {
      a: {
        id: 'a',
        type: 'openai',
        name: 'OpenAI',
        position: { x: 0, y: 0 },
        enabled: true,
        outputs: {},
        subBlocks: { apiKey: { id: 'apiKey', type: 'short-input', value: key } },
      },
    },
    edges: [],
    loops: {},
    parallels: {},
  } as WorkflowState
}

async function insertWorkflow(): Promise<string> {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: ownerId,
    workspaceId,
    name: id,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  workflowIds.push(id)
  return id
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Digest forms',
    email: `${ownerId}@digest-forms.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Digest forms',
    ownerId,
    billedAccountUserId: ownerId,
  })
})

afterAll(async () => {
  if (workflowIds.length > 0) {
    await db
      .delete(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  }
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the digest form', () => {
  it('is the unkeyed sha256 while sealing is off or no key is usable', () => {
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
    const sealing = storedDigest('state', 'execution-snapshot')
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
    const off = storedDigest('state', 'execution-snapshot')
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
    vi.stubEnv('ENCRYPTION_KEY', 'not-a-hex-key')
    const badKey = storedDigest('state', 'execution-snapshot')

    expect(off).toEqual({ value: sealing.alternate, alternate: sealing.value })
    expect(badKey).toEqual({ value: sealing.alternate, alternate: null })
  })
})

describe('execution snapshots across the switch', () => {
  it.each([
    ['on', 'off'],
    ['off', 'on'],
  ])(
    'reuses a snapshot stored with sealing %s from a process with it %s',
    async (first, second) => {
      const workflowId = await insertWorkflow()
      const state = workflowState('sk-test-snapshot-key-1234567890')
      vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', first === 'on' ? 'true' : undefined)
      const stored = await snapshotService.resolveSnapshot(workflowId, state, { fresh: true })

      vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', second === 'on' ? 'true' : undefined)
      const resolved = await snapshotService.resolveSnapshot(workflowId, state, { fresh: true })

      const rows = await db
        .select({ id: workflowExecutionSnapshots.id })
        .from(workflowExecutionSnapshots)
        .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
      expect(resolved.id).toBe(stored.id)
      expect(rows).toHaveLength(1)
    }
  )
})

describe('deploy idempotency across the switch', () => {
  it('reuses the operation a retry stored under the other form of the same request', async () => {
    const workflowId = await insertWorkflow()
    const state = workflowState('sk-test-deploy-key-1234567890')
    const bind = (hash: string) => `retry-key:request:${hash}`
    const sealing = (() => {
      vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
      return storedDigest(JSON.stringify(state), 'deployment-request')
    })()
    if (!sealing.alternate) throw new Error('Sealing should yield an unkeyed alternate')

    const first = await prepareWorkflowDeployment({
      workflowId,
      actorId: ownerId,
      requestHash: sealing.alternate,
      idempotencyKey: bind(sealing.alternate),
      workflowState: state,
    })
    const retry = await prepareWorkflowDeployment({
      workflowId,
      actorId: ownerId,
      requestHash: sealing.value,
      idempotencyKey: bind(sealing.value),
      alternateRequest: { requestHash: sealing.alternate, idempotencyKey: bind(sealing.alternate) },
      workflowState: state,
    })

    if (!first.success || !retry.success) throw new Error('Both prepares should succeed')
    expect(retry.reused).toBe(true)
    expect(retry.operation.id).toBe(first.operation.id)
  })
})
