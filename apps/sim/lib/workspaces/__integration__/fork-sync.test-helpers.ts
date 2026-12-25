import { db } from '@sim/db'
import {
  permissions,
  project,
  user,
  workflow,
  workflowDeploymentVersion,
  workspace,
} from '@sim/db/schema'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { admitWorkflowState, saveAdmittedWorkflowState } from '@/lib/workflows/persistence/utils'
import {
  forkWorkspace,
  previewWorkspaceFork,
} from '@/ee/workspace-forking/application/create-and-sync'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

/** Fixture user who administers the source workspace and owns every fork. */
export const userId = generateId()
/** Workspace every fork starts from; it allows personal API keys. */
export const sourceWorkspaceId = generateId()
/** The source workspace's workflow, deployed at version 1 with a Start-to-Function graph. */
export const sourceWorkflowId = generateId()
/** Write-access personal API key principal for the fixture user. */
export const principal = {
  kind: 'personal_api_key' as const,
  userId,
  keyId: generateId(),
  access: 'write' as const,
}
/** Workspaces the suite forked; teardown deletes them with the source. */
export const createdWorkspaceIds: string[] = []
const graph: WorkflowState = {
  blocks: {
    start: {
      id: 'start',
      type: 'start_trigger',
      name: 'Start',
      enabled: true,
      position: { x: 0, y: 0 },
      subBlocks: {},
      outputs: {},
    },
    compute: {
      id: 'compute',
      type: 'function',
      name: 'Compute',
      enabled: true,
      position: { x: 200, y: 0 },
      subBlocks: {
        language: { id: 'language', type: 'dropdown', value: 'javascript' },
        code: { id: 'code', type: 'code', value: 'return 42' },
      },
      outputs: {},
    },
  },
  edges: [
    {
      id: 'edge',
      source: 'start',
      target: 'compute',
      sourceHandle: 'source',
      targetHandle: 'target',
    },
  ],
  loops: {},
  parallels: {},
  variables: {},
}

/**
 * Previews and forks `parentWorkspaceId` as the API key principal, tracking the new workspace for
 * teardown; returns its id.
 */
export async function createChild(parentWorkspaceId = sourceWorkspaceId) {
  const input = { workspaceId: parentWorkspaceId, name: `Edge ${generateId()}` }
  const preview = await previewWorkspaceFork.execute({ principal, input })
  const result = await forkWorkspace.execute({
    principal,
    input: { ...input, requestId: generateId(), previewFingerprint: preview.previewFingerprint },
  })
  createdWorkspaceIds.push(result.workspace.id)
  return result.workspace.id
}

/** Seeds the shared source workspace, its deployed workflow, and its owner; removes every workspace the suite created afterwards. */
export function useForkSyncFixture() {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Fork fixture',
      email: `${userId}@workflow.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: sourceWorkspaceId,
      name: 'Fork source fixture',
      ownerId: userId,
      billedAccountUserId: userId,
      allowPersonalApiKeys: true,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: sourceWorkspaceId,
      permissionType: 'admin',
    })
    await db.insert(workflow).values({
      id: sourceWorkflowId,
      userId,
      workspaceId: sourceWorkspaceId,
      name: 'Deploy fixture',
      isDeployed: true,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    const admitted = await admitWorkflowState(graph, {
      subject: authenticatedPerson(userId),
      workspaceId: sourceWorkspaceId,
    })
    await db.transaction((tx) => saveAdmittedWorkflowState(tx, sourceWorkflowId, admitted))
    await db.insert(workflowDeploymentVersion).values({
      id: generateId(),
      workflowId: sourceWorkflowId,
      version: 1,
      state: graph,
      isActive: true,
      createdBy: userId,
    })
  })
  afterAll(async () => {
    await db.transaction(async (tx) => {
      await tx
        .delete(workspace)
        .where(inArray(workspace.id, [sourceWorkspaceId, ...createdWorkspaceIds]))
      await tx.delete(project).where(eq(project.ownerId, userId))
      await tx.delete(user).where(eq(user.id, userId))
    })
    await db.$client.end()
  })
}
