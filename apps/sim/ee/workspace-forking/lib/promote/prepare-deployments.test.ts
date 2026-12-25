import { db } from '@sim/db'
import { queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { folderQueriesMock, folderQueriesMockFns } from '@sim/testing/mocks/folder-queries.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { triggersMock, triggersMockFns } from '@sim/testing/mocks/triggers.mock'
import { workflowsOrchestrationMock } from '@sim/testing/mocks/workflows-orchestration.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import type { GraphAdmission } from '@/lib/workflows/orchestration'
import type { BlockState, WorkflowState } from '@/stores/workflows/workflow/types'

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
}))

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/triggers', () => triggersMock)
vi.mock('@/lib/workflows/orchestration', () => workflowsOrchestrationMock)
vi.mock('@/lib/folders/queries', () => folderQueriesMock)
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)
vi.mock('@/lib/workflows/orchestration/deploy', () => ({
  prepareWorkflowSnapshotDeployment: mocks.prepare,
}))

import { prepareForkSyncDeployments } from '@/ee/workspace-forking/lib/promote/prepare-deployments'

const KEPT = 'wf-a-kept'
const NEW = 'wf-b-new'
const REFUSAL =
  "Creating a generic webhook trigger is not available under your organization's permission group"

const hook = {
  id: 'hook',
  type: 'generic_webhook',
  name: 'Webhook',
  position: { x: 0, y: 0 },
  enabled: true,
  triggerMode: true,
  outputs: {},
  subBlocks: {
    selectedTriggerId: { id: 'selectedTriggerId', type: 'dropdown', value: 'generic_webhook' },
  },
} as BlockState

function sync() {
  return prepareForkSyncDeployments(db, {
    subject: authenticatedPerson('promoter-1'),
    childWorkspaceId: 'child-ws',
    targetWorkspaceId: 'target-ws',
    promoteRunId: 'run-1',
    items: [
      { sourceWorkflowId: 'src-a', targetWorkflowId: KEPT },
      { sourceWorkflowId: 'src-b', targetWorkflowId: NEW },
    ],
    sourceVersions: new Map([
      ['src-a', { id: 'sv-a' }],
      ['src-b', { id: 'sv-b' }],
    ]),
    needsConfigurationIds: new Set(),
    auditActor: { actorId: 'promoter-1' },
    requestId: 'request-1',
  })
}

/**
 * A fork sync deploys every copied graph in the destination, so the group of
 * the promoter there decides whether a webhook trigger may go live, per
 * workflow, exactly as a deploy in that workspace would.
 */
describe('prepareForkSyncDeployments webhook-trigger gate', () => {
  beforeEach(() => {
    resetDbChainMock()
    triggersMockFns.mockIsTriggerValid.mockImplementation((id) => id === 'generic_webhook')
    queueTableRows(schemaMock.workflow, [
      { id: KEPT, locked: false, folderId: null },
      { id: NEW, locked: false, folderId: null },
    ])
    // Sorted by target id: the kept workflow's live rows are read first.
    queueTableRows(schemaMock.webhook, [
      { blockId: 'hook', providerConfig: { triggerId: 'generic_webhook' } },
    ])
    queueTableRows(schemaMock.webhook, [])
    folderQueriesMockFns.mockLoadActiveFolderPathIndex.mockResolvedValue([])
    workflowsPersistenceUtilsMockFns.mockLoadWorkflowDeploymentSnapshot.mockResolvedValue({
      blocks: { hook },
      edges: [],
      loops: {},
      parallels: {},
    } as WorkflowState)
    mocks.prepare.mockImplementation(
      async (input: { params: { admitDraft: GraphAdmission }; workflowState: WorkflowState }) => {
        const verdict = await input.params.admitDraft(input.workflowState, db)
        const refusal = typeof verdict === 'function' ? await verdict(db) : verdict
        return refusal
          ? { success: false, error: refusal.message, errorCode: refusal.code }
          : { success: true, operation: { id: 'operation-1' } }
      }
    )
  })

  it('refuses a new trigger, keeps a live one, and judges the promoter in the destination', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      disableWebhookTriggers: true,
    })

    const results = await sync()

    expect(results.get(KEPT)).toMatchObject({ success: true })
    expect(results.get(NEW)).toEqual({ success: false, error: REFUSAL, errorCode: 'forbidden' })
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledTimes(1)
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
      authenticatedPerson('promoter-1'),
      'target-ws',
      undefined,
      db
    )
  })

  it('deploys every trigger when the group grants them', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
    })

    const results = await sync()

    expect(results.get(KEPT)).toMatchObject({ success: true })
    expect(results.get(NEW)).toMatchObject({ success: true })
  })
})
