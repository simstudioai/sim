import assert from 'node:assert/strict'
import { db } from '@sim/db'
import {
  outboxEvent,
  workflow,
  workflowBlocks,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workspace,
  workspaceForkResourceMap,
  workspaceForkWorkflowSync,
  workspaceOperationReceipt,
  workspaceSandbox,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import * as workflowMcpSync from '@/lib/mcp/workflow-mcp-sync'
import { readWorkflowVersion } from '@/lib/workflows/application/read-workflow-version'
import { workflowDeploymentOutboxHandlers } from '@/lib/workflows/deployment-outbox'
import {
  admitAnyGraph,
  finishPreparedWorkflowDeployment,
  performActivateVersion,
  performFullDeploy,
} from '@/lib/workflows/orchestration/deploy'
import {
  createChild,
  createdWorkspaceIds,
  principal,
  sourceWorkflowId,
  sourceWorkspaceId,
  useForkSyncFixture,
  userId,
} from '@/lib/workspaces/__integration__/fork-sync.test-helpers'
import { getWorkspaceOperation } from '@/lib/workspaces/operations/application'
import { workspaceOperationOutboxHandlers } from '@/lib/workspaces/operations/outbox'
import type { WorkspaceOperationReport } from '@/lib/workspaces/operations/receipts'
import {
  forkWorkspace,
  previewWorkspaceFork,
  previewWorkspaceSync,
  syncWorkspace,
} from '@/ee/workspace-forking/application/create-and-sync'
import {
  rollbackWorkspaceFork,
  unlinkWorkspaceFork,
} from '@/ee/workspace-forking/application/recovery-and-mappings'
import { getWorkspaceSyncDetails } from '@/ee/workspace-forking/application/sync-details'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

async function finishDeployments(report: WorkspaceOperationReport) {
  const registry = { ...workflowDeploymentOutboxHandlers, ...workspaceOperationOutboxHandlers }
  for (const id of report.effectEventIds ?? []) {
    const outcome = await processOutboxEventById(id, registry)
    const [storedEvent] = await db
      .select({ lastError: outboxEvent.lastError, status: outboxEvent.status })
      .from(outboxEvent)
      .where(eq(outboxEvent.id, id))
    expect(outcome, `Outbox effect ${id}: ${JSON.stringify(storedEvent)}`).toBe('completed')
  }
  return getWorkspaceOperation.execute({
    principal,
    input: { workspaceId: report.workspaceId, operationId: report.operationId },
  })
}

describe('authorized fork and sync against PostgreSQL', () => {
  useForkSyncFixture()

  it('forks once under concurrent requests and creates only drafts', async () => {
    const input = { workspaceId: sourceWorkspaceId, name: 'Fork destination fixture' }
    const preview = await previewWorkspaceFork.execute({ principal, input })
    expect(preview.workflows).toHaveLength(1)
    const apply = {
      ...input,
      requestId: generateId(),
      previewFingerprint: preview.previewFingerprint,
    }
    const results = await Promise.all(
      Array.from({ length: 5 }, () => forkWorkspace.execute({ principal, input: apply }))
    )
    const childId = results[0].workspace.id
    createdWorkspaceIds.push(childId)
    expect(new Set(results.map((result) => result.workspace.id)).size).toBe(1)
    const rows = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    expect(rows).toHaveLength(1)
    expect(rows[0].isDeployed).toBe(false)
    expect(
      await db
        .select()
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.workflowId, rows[0].id))
    ).toHaveLength(0)
    expect((await forkWorkspace.execute({ principal, input: apply })).operation?.operationId).toBe(
      results[0].operation?.operationId
    )
    await expect(
      forkWorkspace.execute({ principal, input: { ...apply, name: 'Different fork' } })
    ).rejects.toThrow('different inputs')
  })

  it('admits one immutable deployment when the parent pushes to its child', async () => {
    const childId = await createChild()
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    const preview = await previewWorkspaceSync.execute({ principal, input })
    expect(preview.ready).toBe(true)
    expect(preview.workflows[0]).toMatchObject({
      comparison: { status: 'unavailable', reason: 'no_baseline' },
    })
    const apply = {
      ...input,
      requestId: generateId(),
      previewFingerprint: preview.previewFingerprint,
    }
    const results = await Promise.all(
      Array.from({ length: 5 }, () => syncWorkspace.execute({ principal, input: apply }))
    )
    expect(new Set(results.map((result) => result.operation?.operationId)).size).toBe(1)
    const report = results[0].operation!
    expect(report.applied).toBe(true)
    expect(report.deploymentOperationIds).toHaveLength(1)
    const pending = await previewWorkspaceSync.execute({ principal, input })
    expect(pending.workflows[0]).toMatchObject({
      comparison: { status: 'unavailable', reason: 'no_baseline' },
    })
    const [attempt] = await db
      .select()
      .from(workflowDeploymentOperation)
      .where(eq(workflowDeploymentOperation.id, report.deploymentOperationIds![0]))
    const [version] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(eq(workflowDeploymentVersion.id, attempt.deploymentVersionId))
    await db
      .update(workflowBlocks)
      .set({ name: 'A later draft edit' })
      .where(
        and(eq(workflowBlocks.workflowId, attempt.workflowId), eq(workflowBlocks.type, 'function'))
      )
    const [unchanged] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(eq(workflowDeploymentVersion.id, attempt.deploymentVersionId))
    expect(unchanged.state).toEqual(version.state)
    const completed = await finishDeployments(report)
    expect(completed.status).toBe('completed')
    expect(completed.deployments).toEqual([
      expect.objectContaining({ ready: true, operationId: attempt.id }),
    ])
    const [active] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(eq(workflowDeploymentVersion.id, attempt.deploymentVersionId))
    expect(active.isActive).toBe(true)
    expect(active.state).toEqual(version.state)
    const synced = await previewWorkspaceSync.execute({ principal, input })
    const [sourceVersion] = await db
      .select({ id: workflowDeploymentVersion.id, version: workflowDeploymentVersion.version })
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, sourceWorkflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
    expect(synced.workflows[0]).toMatchObject({
      sourceWorkflowId,
      comparison: { status: 'available', base: sourceVersion, target: sourceVersion },
    })

    const [identity] = await db
      .select()
      .from(workspaceForkResourceMap)
      .where(
        and(
          eq(workspaceForkResourceMap.childWorkspaceId, childId),
          eq(workspaceForkResourceMap.resourceType, 'workflow')
        )
      )
    expect(identity.parentResourceId).toBe(sourceWorkflowId)
    expect(identity.childResourceId).toBe(attempt.workflowId)
    expect(
      await db
        .select()
        .from(workspaceOperationReceipt)
        .where(eq(workspaceOperationReceipt.requestId, apply.requestId))
    ).toHaveLength(1)
    expect((await syncWorkspace.execute({ principal, input: apply })).operation?.operationId).toBe(
      report.operationId
    )
    expect(
      await db
        .select({ id: workflowDeploymentOperation.id })
        .from(workflowDeploymentOperation)
        .where(eq(workflowDeploymentOperation.workflowId, attempt.workflowId))
    ).toEqual([{ id: attempt.id }])
    expect(
      await db
        .select({ id: workflowDeploymentVersion.id })
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.workflowId, attempt.workflowId))
    ).toEqual([{ id: attempt.deploymentVersionId }])
  })
  it('keeps exact directed baselines through activation, supersession, undo, retention, and source rollback', async () => {
    const childId = await createChild()
    const siblingId = await createChild()
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    const preview = () => previewWorkspaceSync.execute({ principal, input })
    const comparison = async () => {
      const [item] = (await preview()).workflows
      if (item.action === 'archive') throw new Error('Fixture source must remain deployed')
      return item.comparison
    }
    const admit = async () => {
      const current = await preview()
      const result = await syncWorkspace.execute({
        principal,
        input: {
          ...input,
          requestId: generateId(),
          previewFingerprint: current.previewFingerprint,
        },
      })
      assert(result.operation)
      return result.operation
    }
    const [initial] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, sourceWorkflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
    const first = { id: initial.id, version: initial.version }
    const seeded = await admit()
    await finishDeployments(seeded)
    const targetId = seeded.resourceIds[0]
    const sibling = await previewWorkspaceSync.execute({
      principal,
      input: { ...input, otherWorkspaceId: siblingId },
    })
    expect(sibling.workflows[0]).toMatchObject({
      comparison: { status: 'unavailable', reason: 'no_baseline' },
    })
    const reverse = await previewWorkspaceSync.execute({
      principal,
      input: { workspaceId: childId, otherWorkspaceId: sourceWorkspaceId, direction: 'push' },
    })
    expect(reverse.workflows[0]).toMatchObject({
      comparison: { status: 'unavailable', reason: 'no_baseline' },
    })

    const sourceDeploy = await performFullDeploy({
      admitDraft: admitAnyGraph,
      workflowId: sourceWorkflowId,
      auditActor: { actorId: userId },
      userId,
    })
    expect(sourceDeploy.success).toBe(true)
    assert(sourceDeploy.deploymentVersionId && typeof sourceDeploy.version === 'number')
    const second = { id: sourceDeploy.deploymentVersionId, version: sourceDeploy.version }
    expect(second.id).not.toBe(first.id)
    expect(await comparison()).toEqual({
      status: 'available',
      base: first,
      target: second,
    })
    const pending = await admit()
    expect(await comparison()).toEqual({
      status: 'available',
      base: first,
      target: second,
    })
    expect(
      (
        await performFullDeploy({
          admitDraft: admitAnyGraph,
          workflowId: targetId,
          auditActor: { actorId: userId },
          userId,
        })
      ).success
    ).toBe(true)
    await finishDeployments(pending)
    const pendingOperationId = pending.deploymentOperationIds?.[0]
    assert(pendingOperationId)
    const [superseded] = await db
      .select()
      .from(workflowDeploymentOperation)
      .where(eq(workflowDeploymentOperation.id, pendingOperationId))
    expect(superseded.status).toBe('superseded')
    expect(
      await finishPreparedWorkflowDeployment({ operation: superseded }, generateId())
    ).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await comparison()).toEqual({
      status: 'available',
      base: first,
      target: second,
    })

    const details = await getWorkspaceSyncDetails.execute({ principal, input })
    const synced = await syncWorkspace.execute({
      principal,
      input: { ...input, expectedSourceVersions: details.sourceVersions },
    })
    expect(synced.redeployed).toBe(1)
    expect(await comparison()).toEqual({
      status: 'available',
      base: second,
      target: second,
    })
    const blockedCutover = vi
      .spyOn(workflowMcpSync, 'syncMcpToolsForWorkflow')
      .mockRejectedValue(new Error('Rollback cutover temporarily unavailable'))
    try {
      const pendingUndo = await rollbackWorkspaceFork.execute({
        principal,
        input: { workspaceId: childId, otherWorkspaceId: sourceWorkspaceId },
      })
      expect(pendingUndo.pendingActivations).toEqual([targetId])
      expect(await comparison()).toEqual({
        status: 'available',
        base: second,
        target: second,
      })
    } finally {
      blockedCutover.mockRestore()
    }
    const undone = await rollbackWorkspaceFork.execute({
      principal,
      input: { workspaceId: childId, otherWorkspaceId: sourceWorkspaceId },
    })
    expect(undone.pendingActivations).toEqual([])
    expect(await comparison()).toEqual({
      status: 'available',
      base: first,
      target: second,
    })
    expect((await syncWorkspace.execute({ principal, input })).redeployed).toBe(1)
    expect(await comparison()).toEqual({
      status: 'available',
      base: second,
      target: second,
    })

    expect(
      (
        await performFullDeploy({
          admitDraft: admitAnyGraph,
          workflowId: targetId,
          auditActor: { actorId: userId },
          userId,
        })
      ).success
    ).toBe(true)
    await db
      .delete(workflowDeploymentOperation)
      .where(
        and(
          eq(workflowDeploymentOperation.workflowId, targetId),
          sql`${workflowDeploymentOperation.generation} < (SELECT max(generation) FROM workflow_deployment_operation WHERE workflow_id = ${targetId})`
        )
      )
    expect(await comparison()).toEqual({
      status: 'available',
      base: second,
      target: second,
    })
    expect(
      (
        await performActivateVersion({
          admitVersion: admitAnyGraph,
          workflowId: sourceWorkflowId,
          version: first.version,
          auditActor: { actorId: userId },
          userId,
        })
      ).success
    ).toBe(true)
    expect(await comparison()).toEqual({
      status: 'available',
      base: second,
      target: first,
    })

    await db.delete(workflowDeploymentVersion).where(eq(workflowDeploymentVersion.id, second.id))
    expect(await comparison()).toEqual({
      status: 'unavailable',
      reason: 'missing_baseline',
      target: first,
    })
    const replacement = await performFullDeploy({
      admitDraft: admitAnyGraph,
      workflowId: sourceWorkflowId,
      auditActor: { actorId: userId },
      userId,
    })
    expect(replacement.success).toBe(true)
    expect(replacement.version).toBe(second.version)
    expect(replacement.deploymentVersionId).not.toBe(second.id)
    await expect(
      readWorkflowVersion.execute({
        principal,
        input: {
          workflowId: sourceWorkflowId,
          version: second.version,
          expectedDeploymentVersionId: second.id,
        },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await comparison()).toMatchObject({
      status: 'unavailable',
      reason: 'missing_baseline',
    })
    expect((await syncWorkspace.execute({ principal, input })).redeployed).toBe(1)
    await db
      .delete(workflowDeploymentOperation)
      .where(eq(workflowDeploymentOperation.workflowId, targetId))
    const latest = await performFullDeploy({
      admitDraft: admitAnyGraph,
      workflowId: sourceWorkflowId,
      auditActor: { actorId: userId },
      userId,
    })
    expect(latest.success).toBe(true)
    expect((await syncWorkspace.execute({ principal, input })).redeployed).toBe(1)
    assert(latest.deploymentVersionId && typeof latest.version === 'number')
    const newest = { id: latest.deploymentVersionId, version: latest.version }
    expect(await comparison()).toEqual({
      status: 'available',
      base: newest,
      target: newest,
    })

    const syncHistory = () =>
      db
        .select({ id: workspaceForkWorkflowSync.deploymentOperationId })
        .from(workspaceForkWorkflowSync)
        .where(eq(workspaceForkWorkflowSync.childWorkspaceId, childId))
    expect((await syncHistory()).length).toBeGreaterThan(0)
    await unlinkWorkspaceFork.execute({
      principal,
      input: { workspaceId: childId, otherWorkspaceId: sourceWorkspaceId },
    })
    expect(await syncHistory()).toEqual([])
    expect(
      await db
        .select({ parent: workspace.forkedFromWorkspaceId })
        .from(workspace)
        .where(eq(workspace.id, childId))
    ).toEqual([{ parent: null }])
    expect(
      await db.select({ id: workflow.id }).from(workflow).where(eq(workflow.id, targetId))
    ).toEqual([{ id: targetId }])
  })

  it.each([
    { acting: 'child', direction: 'pull' as const },
    { acting: 'child', direction: 'push' as const },
    { acting: 'parent', direction: 'pull' as const },
  ])(
    'uses canonical source/target orientation for $acting $direction',
    async ({ acting, direction }) => {
      const childId = await createChild()
      const [childWorkflow] = await db
        .select()
        .from(workflow)
        .where(eq(workflow.workspaceId, childId))
      const seed = {
        workspaceId: sourceWorkspaceId,
        otherWorkspaceId: childId,
        direction: 'push' as const,
      }
      const seedPreview = await previewWorkspaceSync.execute({ principal, input: seed })
      const seeded = await syncWorkspace.execute({
        principal,
        input: {
          ...seed,
          requestId: generateId(),
          previewFingerprint: seedPreview.previewFingerprint,
        },
      })
      await finishDeployments(seeded.operation!)
      const input = {
        workspaceId: acting === 'child' ? childId : sourceWorkspaceId,
        otherWorkspaceId: acting === 'child' ? sourceWorkspaceId : childId,
        direction,
      }
      const preview = await previewWorkspaceSync.execute({ principal, input })
      const result = await syncWorkspace.execute({
        principal,
        input: {
          ...input,
          requestId: generateId(),
          previewFingerprint: preview.previewFingerprint,
        },
      })
      const targetId =
        (acting === 'child') === (direction === 'push') ? sourceWorkflowId : childWorkflow.id
      expect(result.operation?.resourceIds).toContain(targetId)
      expect((await finishDeployments(result.operation!)).status).toBe('completed')
      const [mapping] = await db
        .select()
        .from(workspaceForkResourceMap)
        .where(
          and(
            eq(workspaceForkResourceMap.childWorkspaceId, childId),
            eq(workspaceForkResourceMap.resourceType, 'workflow')
          )
        )
      expect(mapping.parentResourceId).toBe(sourceWorkflowId)
      expect(mapping.childResourceId).toBe(childWorkflow.id)
    }
  )

  it('refuses a changed target graph before committing a receipt or deployment', async () => {
    const childId = await createChild()
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    const preview = await previewWorkspaceSync.execute({ principal, input })
    const [target] = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    await db
      .update(workflowBlocks)
      .set({ name: 'Concurrent edit' })
      .where(eq(workflowBlocks.workflowId, target.id))
    const requestId = generateId()
    await expect(
      syncWorkspace.execute({
        principal,
        input: { ...input, requestId, previewFingerprint: preview.previewFingerprint },
      })
    ).rejects.toMatchObject({
      details: expect.objectContaining({ applied: false, reason: 'stale_preview' }),
    })
    expect(
      await db
        .select()
        .from(workspaceOperationReceipt)
        .where(eq(workspaceOperationReceipt.requestId, requestId))
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(workflowDeploymentOperation)
        .where(eq(workflowDeploymentOperation.workflowId, target.id))
    ).toHaveLength(0)
  })

  it('commits inline sandbox mappings with sync only after a fresh preview in parent-to-child orientation', async () => {
    const childId = await createChild()
    const [target] = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    const [sourceVersion] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, sourceWorkflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
    const sourceSandboxId = generateId()
    const childSandboxId = generateId()
    await db.insert(workspaceSandbox).values([
      {
        id: sourceSandboxId,
        workspaceId: sourceWorkspaceId,
        name: `Source sandbox ${sourceSandboxId}`,
        language: 'javascript',
        specHash: 'fork-source-fixture',
        createdBy: userId,
      },
      {
        id: childSandboxId,
        workspaceId: childId,
        name: 'Child sandbox',
        language: 'javascript',
        specHash: 'fork-child-fixture',
        createdBy: userId,
      },
    ])
    const sourceState = structuredClone(sourceVersion.state) as WorkflowState
    const sourceFunction = Object.values(sourceState.blocks).find(
      (block) => block.type === 'function'
    )
    if (!sourceFunction) throw new Error('The source fixture requires a Function block')
    sourceFunction.subBlocks.sandboxId = {
      id: 'sandboxId',
      type: 'combobox',
      value: sourceSandboxId,
    }
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
      mappings: [
        { resourceType: 'sandbox' as const, sourceId: sourceSandboxId, targetId: childSandboxId },
      ],
    }
    const readSandboxMappings = () =>
      db
        .select()
        .from(workspaceForkResourceMap)
        .where(
          and(
            eq(workspaceForkResourceMap.childWorkspaceId, childId),
            eq(workspaceForkResourceMap.resourceType, 'sandbox')
          )
        )
    try {
      await db
        .update(workflowDeploymentVersion)
        .set({ state: sourceState })
        .where(eq(workflowDeploymentVersion.id, sourceVersion.id))
      const preview = await previewWorkspaceSync.execute({ principal, input })
      expect(preview.ready).toBe(true)
      expect(await readSandboxMappings()).toHaveLength(0)

      await db
        .update(workflowBlocks)
        .set({ name: 'Concurrent sandbox draft edit' })
        .where(and(eq(workflowBlocks.workflowId, target.id), eq(workflowBlocks.type, 'function')))
      const requestId = generateId()
      await expect(
        syncWorkspace.execute({
          principal,
          input: { ...input, requestId, previewFingerprint: preview.previewFingerprint },
        })
      ).rejects.toMatchObject({
        details: expect.objectContaining({ applied: false, reason: 'stale_preview' }),
      })
      expect(await readSandboxMappings()).toHaveLength(0)
      expect(
        await db
          .select()
          .from(workspaceOperationReceipt)
          .where(eq(workspaceOperationReceipt.requestId, requestId))
      ).toHaveLength(0)
      const [unchangedTarget] = await db
        .select()
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.workflowId, target.id), eq(workflowBlocks.type, 'function')))
      expect(unchangedTarget.name).toBe('Concurrent sandbox draft edit')
      expect(unchangedTarget.subBlocks).not.toHaveProperty('sandboxId.value', childSandboxId)

      const fresh = await previewWorkspaceSync.execute({ principal, input })
      expect(fresh.ready).toBe(true)
      expect(fresh.previewFingerprint).not.toBe(preview.previewFingerprint)
      expect(await readSandboxMappings()).toHaveLength(0)
      await expect(
        syncWorkspace.execute({
          principal,
          input: {
            ...input,
            expectedSourceVersions: [
              { workflowId: sourceWorkflowId, deploymentVersionId: generateId() },
            ],
          },
        })
      ).rejects.toMatchObject({
        details: expect.objectContaining({ applied: false, reason: 'stale_preview' }),
      })
      expect(await readSandboxMappings()).toHaveLength(0)
      const [stillUnchanged] = await db
        .select()
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.workflowId, target.id), eq(workflowBlocks.type, 'function')))
      expect(stillUnchanged.name).toBe('Concurrent sandbox draft edit')
      const result = await syncWorkspace.execute({
        principal,
        input: { ...input, requestId, previewFingerprint: fresh.previewFingerprint },
      })
      expect(result.operation?.applied).toBe(true)
      expect(await readSandboxMappings()).toEqual([
        expect.objectContaining({
          childWorkspaceId: childId,
          parentResourceId: sourceSandboxId,
          childResourceId: childSandboxId,
        }),
      ])
      const [mappedTarget] = await db
        .select()
        .from(workflowBlocks)
        .where(and(eq(workflowBlocks.workflowId, target.id), eq(workflowBlocks.type, 'function')))
      expect(mappedTarget.subBlocks).toMatchObject({ sandboxId: { value: childSandboxId } })
      expect(
        await db
          .select()
          .from(workspaceOperationReceipt)
          .where(eq(workspaceOperationReceipt.requestId, requestId))
      ).toEqual([expect.objectContaining({ id: result.operation!.operationId })])
      expect((await finishDeployments(result.operation!)).status).toBe('completed')
      const [deployedTarget] = await db
        .select()
        .from(workflowDeploymentVersion)
        .where(
          and(
            eq(workflowDeploymentVersion.workflowId, target.id),
            eq(workflowDeploymentVersion.isActive, true)
          )
        )
      expect(
        Object.values((deployedTarget.state as WorkflowState).blocks).find(
          (block) => block.type === 'function'
        )?.subBlocks
      ).toMatchObject({ sandboxId: { value: childSandboxId } })
    } finally {
      await db
        .update(workflowDeploymentVersion)
        .set({ state: sourceVersion.state })
        .where(eq(workflowDeploymentVersion.id, sourceVersion.id))
    }
  })
})
