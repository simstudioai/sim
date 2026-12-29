import { AuditAction } from '@sim/audit'
import { db } from '@sim/db'
import {
  auditLog,
  document,
  documentReview,
  embedding,
  folder,
  knowledgeBase,
  knowledgeConnector,
  userStats,
  userTableDefinitions,
  workflow,
  workflowBlocks,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workspace,
  workspaceForkResourceMap,
  workspaceOperationReceipt,
} from '@sim/db/schema'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import type { DbTransaction } from '@/lib/db/types'
import { deleteKnowledgeBase, restoreKnowledgeBase } from '@/lib/knowledge/service'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import { deleteFile, headObject, uploadFile } from '@/lib/uploads/core/storage-service'
import { performCreateWorkflowTransition } from '@/lib/workflows/orchestration/workflow-lifecycle'
import { duplicateWorkflow } from '@/lib/workflows/persistence/duplicate'
import '@/app/api/v2/workspaces/[workspaceId]/fork/push/preview/route'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import {
  createChild,
  createdWorkspaceIds,
  principal,
  sourceWorkflowId,
  sourceWorkspaceId,
  useForkSyncFixture,
  userId,
} from '@/lib/workspaces/__integration__/fork-sync.test-helpers'
import {
  previewWorkspaceSync,
  syncWorkspace,
} from '@/ee/workspace-forking/application/create-and-sync'
import { assertForkSourceVersions } from '@/ee/workspace-forking/application/revision'
import { setForkSyncDefault } from '@/ee/workspace-forking/application/sync-default'
import { clearFailedForkResourceReferences } from '@/ee/workspace-forking/lib/copy/cleanup-failed'
import { runForkContentCopy } from '@/ee/workspace-forking/lib/copy/content-copy-runner'
import {
  copyForkResourceContainers,
  copyForkResourceContent,
  type ForkContentPlan,
  planForkMappedKbDocumentCopies,
} from '@/ee/workspace-forking/lib/copy/copy-resources'
import { loadSourceDeployedStates } from '@/ee/workspace-forking/lib/copy/deploy-bridge'
import {
  ForkCopyContinuation,
  type ForkCopyProgress,
} from '@/ee/workspace-forking/lib/copy/progress'
import { persistCopiedResourceMappings } from '@/ee/workspace-forking/lib/mapping/mapping-store'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

describe('authorized fork and sync against PostgreSQL', () => {
  useForkSyncFixture()

  it('validates a mapped table dependent through a Copilot CLI push preview', async () => {
    const childId = await createChild()
    const [sourceVersion] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(
        and(
          eq(workflowDeploymentVersion.workflowId, sourceWorkflowId),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
    const sourceTableId = generateId()
    const childTableId = generateId()
    const schema = { columns: [{ id: 'col_key', name: 'key', type: 'string', unique: true }] }
    await db.insert(userTableDefinitions).values([
      {
        id: sourceTableId,
        workspaceId: sourceWorkspaceId,
        name: `Source table ${sourceTableId}`,
        schema,
        createdBy: userId,
      },
      { id: childTableId, workspaceId: childId, name: 'Child table', schema, createdBy: userId },
    ])
    const sourceState = structuredClone(sourceVersion.state) as WorkflowState
    sourceState.blocks.upsert = {
      id: 'upsert',
      type: 'table',
      name: 'Upsert',
      enabled: true,
      position: { x: 400, y: 0 },
      subBlocks: {
        operation: { id: 'operation', type: 'dropdown', value: 'upsert_row' },
        tableSelector: { id: 'tableSelector', type: 'table-selector', value: sourceTableId },
        conflictColumnSelector: {
          id: 'conflictColumnSelector',
          type: 'column-selector',
          value: 'col_key',
        },
      },
      outputs: {},
    }
    const transport = createScopedCliTransport('http://localhost:3000', {
      userId,
      workspaceId: sourceWorkspaceId,
      chatId: generateId(),
      secretAuthority: NO_SECRET_AUTHORITY,
    })
    try {
      await db
        .update(workflowDeploymentVersion)
        .set({ state: sourceState })
        .where(eq(workflowDeploymentVersion.id, sourceVersion.id))
      const response = await withWorkspaceInvocationScope({ workspaceId: sourceWorkspaceId }, () =>
        transport(
          `http://localhost:3000/api/v2/workspaces/${sourceWorkspaceId}/fork/push/preview`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              otherWorkspaceId: childId,
              mappings: [
                { resourceType: 'table', sourceId: sourceTableId, targetId: childTableId },
              ],
              dependentValues: [
                {
                  sourceWorkflowId,
                  sourceBlockId: 'upsert',
                  subBlockKey: 'conflictColumnSelector',
                  value: 'col_key',
                },
              ],
            }),
          }
        )
      )
      const body = await response.json()
      expect(response.status, JSON.stringify(body)).toBe(200)
      expect(body.data.configuration).toContainEqual(
        expect.objectContaining({
          sourceBlockId: 'upsert',
          subBlockKey: 'conflictColumnSelector',
          currentValue: 'col_key',
          discoveryWorkspaceId: childId,
        })
      )
    } finally {
      await db
        .update(workflowDeploymentVersion)
        .set({ state: sourceVersion.state })
        .where(eq(workflowDeploymentVersion.id, sourceVersion.id))
    }
  })

  it('refuses inherited folder locks with no committed mutation', async () => {
    const childId = await createChild()
    const [target] = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    const folderId = generateId()
    await db.insert(folder).values({
      id: folderId,
      workspaceId: childId,
      userId,
      name: 'Locked',
      resourceType: 'workflow',
      locked: true,
    })
    await db.update(workflow).set({ folderId }).where(eq(workflow.id, target.id))
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    const preview = await previewWorkspaceSync.execute({ principal, input })
    const requestId = generateId()
    await expect(
      syncWorkspace.execute({
        principal,
        input: { ...input, requestId, previewFingerprint: preview.previewFingerprint },
      })
    ).rejects.toThrow('locked')
    expect(
      await db
        .select()
        .from(workspaceOperationReceipt)
        .where(eq(workspaceOperationReceipt.requestId, requestId))
    ).toHaveLength(0)
  })

  it('checks source snapshot content as well as deployment identity under apply locks', async () => {
    const loaded = await loadSourceDeployedStates(sourceWorkspaceId)
    const expected = loaded.sourceVersionIds.get(sourceWorkflowId)!
    await db.transaction(async (tx) => {
      const [version] = await tx
        .select()
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.id, expected.id))
      const changed = structuredClone(version.state) as WorkflowState
      Object.values(changed.blocks)[0].name = 'Changed immutable source'
      await tx
        .update(workflowDeploymentVersion)
        .set({ state: changed })
        .where(eq(workflowDeploymentVersion.id, expected.id))
      await expect(
        assertForkSourceVersions(tx, sourceWorkspaceId, loaded.sourceVersionIds)
      ).rejects.toThrow('Source deployment changed')
      await tx
        .update(workflowDeploymentVersion)
        .set({ state: version.state })
        .where(eq(workflowDeploymentVersion.id, expected.id))
      await assertForkSourceVersions(tx, sourceWorkspaceId, loaded.sourceVersionIds)
    })
  })

  it('leaves undeployed source targets alone and archives mapped targets only after source deletion', async () => {
    const childId = await createChild()
    const [target] = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    try {
      await db.update(workflow).set({ isDeployed: false }).where(eq(workflow.id, sourceWorkflowId))
      let preview = await previewWorkspaceSync.execute({ principal, input })
      let result = await syncWorkspace.execute({
        principal,
        input: {
          ...input,
          requestId: generateId(),
          previewFingerprint: preview.previewFingerprint,
        },
      })
      expect(result.archived).toBe(0)
      let [stored] = await db.select().from(workflow).where(eq(workflow.id, target.id))
      expect(stored.archivedAt).toBeNull()
      await db
        .update(workflow)
        .set({ archivedAt: new Date() })
        .where(eq(workflow.id, sourceWorkflowId))
      preview = await previewWorkspaceSync.execute({ principal, input })
      result = await syncWorkspace.execute({
        principal,
        input: {
          ...input,
          requestId: generateId(),
          previewFingerprint: preview.previewFingerprint,
        },
      })
      expect(result.archived).toBe(1)
      ;[stored] = await db.select().from(workflow).where(eq(workflow.id, target.id))
      expect(stored.archivedAt).not.toBeNull()
    } finally {
      await db
        .update(workflow)
        .set({ isDeployed: true, archivedAt: null })
        .where(eq(workflow.id, sourceWorkflowId))
    }
  })

  it('preserves exclusions and refuses stale exclusion choices atomically', async () => {
    const childId = await createChild()
    const [target] = await db.select().from(workflow).where(eq(workflow.workspaceId, childId))
    const input = {
      workspaceId: sourceWorkspaceId,
      otherWorkspaceId: childId,
      direction: 'push' as const,
    }
    const oldPreview = await previewWorkspaceSync.execute({ principal, input })
    await db.update(workflow).set({ forkSyncExcluded: true }).where(eq(workflow.id, target.id))
    const refusedId = generateId()
    await expect(
      syncWorkspace.execute({
        principal,
        input: {
          ...input,
          requestId: refusedId,
          previewFingerprint: oldPreview.previewFingerprint,
        },
      })
    ).rejects.toThrow('stale')
    const preview = await previewWorkspaceSync.execute({ principal, input })
    expect(preview.excludedTargets).toContainEqual(expect.objectContaining({ id: target.id }))
    const applied = await syncWorkspace.execute({
      principal,
      input: { ...input, requestId: generateId(), previewFingerprint: preview.previewFingerprint },
    })
    expect(applied.operation!.resourceIds).not.toContain(target.id)
    expect(
      await db
        .select()
        .from(workflowDeploymentOperation)
        .where(eq(workflowDeploymentOperation.workflowId, target.id))
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(workspaceOperationReceipt)
        .where(eq(workspaceOperationReceipt.requestId, refusedId))
    ).toHaveLength(0)
  })

  /**
   * The opt-in policy end to end: set from a fork, it reaches the parent and changes only
   * what differs, filing one audit entry in each changed workspace's own log; a genuinely
   * new workflow (created, duplicated, or a fork's starter) and a new fork take it; a forked
   * copy stays synced; no existing workflow moves; and an archived member is walked through
   * for the lineage root but never written.
   */
  it('gives new workflows the lineage fork-sync default while copies stay synced', async () => {
    const childId = await createChild()
    const excludedFor = async (workflowId: string) =>
      (
        await db
          .select({ excluded: workflow.forkSyncExcluded })
          .from(workflow)
          .where(eq(workflow.id, workflowId))
      )[0]?.excluded
    const policyOf = async (workspaceId: string) =>
      (
        await db
          .select({ excluded: workspace.forkSyncNewWorkflowsExcluded })
          .from(workspace)
          .where(eq(workspace.id, workspaceId))
      )[0]?.excluded
    const setDefault = (workspaceId: string, excludeNewWorkflows: boolean) =>
      setForkSyncDefault.execute({ principal, input: { workspaceId, excludeNewWorkflows } })
    /** Every audit entry a change issued from `originId` filed, whichever workspace it named. */
    const auditedFrom = (originId: string) =>
      db
        .select({
          workspaceId: auditLog.workspaceId,
          resourceId: auditLog.resourceId,
          resourceName: auditLog.resourceName,
          metadata: auditLog.metadata,
        })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, AuditAction.WORKSPACE_FORK_SYNC_DEFAULT_CHANGED),
            sql`${auditLog.metadata} ->> 'originWorkspaceId' = ${originId}`
          )
        )
    try {
      const first = await setDefault(childId, true)
      expect(first.changedWorkspaces.map((member) => member.id)).toEqual(
        expect.arrayContaining([sourceWorkspaceId, childId])
      )
      expect((await setDefault(childId, true)).changedWorkspaces).toEqual([])
      expect(await policyOf(sourceWorkspaceId)).toBe(true)

      // Each changed member's admins see the change in their own log, under that workspace's name.
      const changed = new Map(
        (
          await db
            .select({ id: workspace.id, name: workspace.name })
            .from(workspace)
            .where(
              inArray(
                workspace.id,
                first.changedWorkspaces.map((member) => member.id)
              )
            )
        ).map((member) => [member.id, member.name])
      )
      await vi.waitFor(
        async () => {
          const entries = await auditedFrom(childId)
          // Exactly the changed members, once each: no missing, duplicate, or extra entry,
          // including from the no-op repeat issued from the same workspace.
          expect(entries.map((entry) => entry.resourceId).sort()).toEqual(
            [...changed.keys()].sort()
          )
          for (const entry of entries) {
            expect(entry.workspaceId).toBe(entry.resourceId)
            expect(entry.resourceName).toBe(changed.get(entry.resourceId!))
            expect(entry.metadata).toMatchObject({
              forkSyncNewWorkflowsExcluded: true,
              originWorkspaceId: childId,
              originWorkspaceName: changed.get(childId),
            })
          }
        },
        { timeout: 5000 }
      )
      expect(await excludedFor(sourceWorkflowId)).toBe(false)

      const [copy] = await db
        .select({ id: workflow.id, excluded: workflow.forkSyncExcluded })
        .from(workflow)
        .where(eq(workflow.workspaceId, childId))
      expect(copy.excluded).toBe(false)

      const created = await performCreateWorkflowTransition({
        userId,
        workspaceId: childId,
        name: `New ${generateId()}`,
      })
      expect(await excludedFor(created.workflow!.id)).toBe(true)

      // Duplicating a SYNCED workflow still yields a new, excluded one.
      const duplicated = await duplicateWorkflow({
        sourceWorkflowId: copy.id,
        userId,
        name: `Duplicate ${generateId()}`,
        workspaceId: childId,
      })
      expect(await excludedFor(duplicated.id)).toBe(true)

      const newForkId = await createChild()
      expect(await policyOf(newForkId)).toBe(true)
      expect(
        await db
          .select({ excluded: workflow.forkSyncExcluded })
          .from(workflow)
          .where(eq(workflow.workspaceId, newForkId))
      ).toEqual([{ excluded: false }])

      // The child has nothing deployed, so its fork gets a starter workflow, written in the
      // same transaction that created the grandchild and its inherited policy.
      const grandchildId = await createChild(childId)
      expect(
        await db
          .select({ excluded: workflow.forkSyncExcluded })
          .from(workflow)
          .where(eq(workflow.workspaceId, grandchildId))
      ).toEqual([{ excluded: true }])

      await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, childId))
      const fromGrandchild = await setDefault(grandchildId, false)
      // Every live member flips back - the ones the first change covered and the two forks
      // created since - while the archived child is neither written nor audited.
      const expectedFromGrandchild = [
        ...[...changed.keys()].filter((id) => id !== childId),
        newForkId,
        grandchildId,
      ].sort()
      expect(fromGrandchild.changedWorkspaces.map((member) => member.id).sort()).toEqual(
        expectedFromGrandchild
      )
      for (const id of expectedFromGrandchild) expect(await policyOf(id)).toBe(false)
      expect(await policyOf(childId)).toBe(true)
      await vi.waitFor(
        async () => {
          const entries = await auditedFrom(grandchildId)
          expect(entries.map((entry) => entry.resourceId).sort()).toEqual(expectedFromGrandchild)
        },
        { timeout: 5000 }
      )
    } finally {
      await db.update(workspace).set({ archivedAt: null }).where(eq(workspace.id, childId))
      await setDefault(sourceWorkspaceId, false)
    }
  })
  async function seedKnowledgeCopy() {
    const childWorkspaceId = generateId()
    const sourceWorkspaceId = generateId()
    createdWorkspaceIds.push(sourceWorkspaceId, childWorkspaceId)
    await insertWorkspaceFixture(
      db,
      [childWorkspaceId, sourceWorkspaceId].map((id) => ({
        id,
        forkedFromWorkspaceId: id === childWorkspaceId ? sourceWorkspaceId : null,
        name: 'Knowledge copy fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      }))
    )
    const sourceId = generateId()
    const childId = generateId()
    await db.insert(knowledgeBase).values([
      { id: sourceId, workspaceId: sourceWorkspaceId, userId, name: `Source ${sourceId}` },
      { id: childId, workspaceId: childWorkspaceId, userId, name: 'Target fixture' },
    ])
    const [source] = await db
      .insert(document)
      .values({
        id: generateId(),
        knowledgeBaseId: sourceId,
        filename: 'Copy fixture',
        fileUrl: '',
        fileSize: 0,
        mimeType: 'text/plain',
        processingStatus: 'completed',
      })
      .returning()
    return { sourceWorkspaceId, childWorkspaceId, sourceId, childId, source }
  }

  it('never copies a document from a workspace outside the fork edge into a mapped target KB', async () => {
    const childId = await createChild()
    const foreign = await seedKnowledgeCopy()
    const attackerKbId = generateId()
    await db
      .insert(knowledgeBase)
      .values({ id: attackerKbId, workspaceId: childId, userId, name: 'Attacker' })

    const result = await syncWorkspace.execute({
      principal,
      input: {
        workspaceId: sourceWorkspaceId,
        otherWorkspaceId: childId,
        direction: 'push',
        mappings: [
          { resourceType: 'knowledge_base', sourceId: foreign.sourceId, targetId: attackerKbId },
        ],
        dependentValues: [
          {
            workflowId: generateId(),
            blockId: 'b1',
            subBlockKey: 'documentId',
            value: foreign.source.id,
          },
        ],
      },
    })

    expect(result.redeployed).toBe(1)
    expect(
      await db.select().from(document).where(eq(document.knowledgeBaseId, attackerKbId))
    ).toEqual([])
    expect(
      await db
        .select()
        .from(workspaceForkResourceMap)
        .where(
          and(
            eq(workspaceForkResourceMap.childWorkspaceId, childId),
            eq(workspaceForkResourceMap.resourceType, 'knowledge_document')
          )
        )
    ).toEqual([])
  })

  it('refuses to fill a queued document copy from outside the source workspace', async () => {
    const fixture = await seedKnowledgeCopy()
    const foreign = await seedKnowledgeCopy()
    const childDocId = generateId()
    await db.insert(document).values({
      ...foreign.source,
      id: childDocId,
      knowledgeBaseId: fixture.childId,
      archivedAt: new Date(),
    })
    const result = await copyForkResourceContent({
      contentPlan: {
        sourceWorkspaceId: fixture.sourceWorkspaceId,
        childWorkspaceId: fixture.childWorkspaceId,
        userId,
        tables: [],
        knowledgeBases: [],
        skills: [],
        documents: [
          {
            sourceDocId: foreign.source.id,
            childDocId,
            childKnowledgeBaseId: fixture.childId,
            storageKey: null,
            fileUrl: '',
            fileSize: 0,
            filename: foreign.source.filename,
            mimeType: foreign.source.mimeType,
          },
        ],
      },
      control: { progress: { completed: [], tables: {}, embeddings: {} } },
    })
    expect(result).toMatchObject({ copied: 0, failed: 1 })
    const [placeholder] = await db.select().from(document).where(eq(document.id, childDocId))
    expect(placeholder.archivedAt).not.toBeNull()
  })

  it('copies ordinary knowledge containers but excludes retired Search containers', async () => {
    const fixture = await seedKnowledgeCopy()
    const retiredId = generateId()
    await db.insert(knowledgeBase).values({
      id: retiredId,
      workspaceId: fixture.sourceWorkspaceId,
      userId,
      name: 'Retired Search fixture',
      isSearchIndex: true,
    })
    const copied = await db.transaction((tx) =>
      copyForkResourceContainers({
        tx,
        sourceWorkspaceId: fixture.sourceWorkspaceId,
        childWorkspaceId: fixture.childWorkspaceId,
        userId,
        now: new Date(),
        selection: {
          customTools: [],
          skills: [],
          mcpServers: [],
          workflowMcpServers: [],
          tables: [],
          knowledgeBases: [fixture.sourceId, retiredId],
        },
        workflowIdMap: new Map(),
        documentMappingContext: {
          edgeChildWorkspaceId: fixture.childWorkspaceId,
          sourceIsParent: true,
        },
      })
    )
    expect(copied.contentPlan.knowledgeBases.map((entry) => entry.sourceId)).toEqual([
      fixture.sourceId,
    ])
    expect(
      await db
        .select()
        .from(knowledgeBase)
        .where(
          and(
            eq(knowledgeBase.workspaceId, fixture.childWorkspaceId),
            eq(knowledgeBase.isSearchIndex, true)
          )
        )
    ).toEqual([])
  })

  it.each(['source', 'target'] as const)(
    'does not plan document copies for a retired Search %s',
    async (retiredSide) => {
      const fixture = await seedKnowledgeCopy()
      const retiredId = retiredSide === 'source' ? fixture.sourceId : fixture.childId
      await db
        .update(knowledgeBase)
        .set({ isSearchIndex: true })
        .where(eq(knowledgeBase.id, retiredId))
      const plan = () =>
        db.transaction((tx) =>
          planForkMappedKbDocumentCopies({
            tx,
            sourceWorkspaceId: fixture.sourceWorkspaceId,
            resolver: (kind, id) =>
              kind === 'knowledge-base' && id === fixture.sourceId ? fixture.childId : null,
            referencedDocumentIds: [fixture.source.id],
            alreadyCopiedSourceDocIds: new Set(),
            now: new Date(),
          })
        )
      const refused = await plan()
      expect(refused.documents).toEqual([])
      expect(refused.mappingEntries).toEqual([])
      expect(
        await db.select().from(document).where(eq(document.knowledgeBaseId, fixture.childId))
      ).toEqual([])

      await db
        .update(knowledgeBase)
        .set({ isSearchIndex: false })
        .where(eq(knowledgeBase.id, retiredId))
      const allowed = await plan()
      expect(allowed.documents).toHaveLength(1)
      const [placeholder] = await db
        .select()
        .from(document)
        .where(eq(document.knowledgeBaseId, fixture.childId))
      expect(placeholder.archivedAt).not.toBeNull()
      expect(allowed.docIdMap.get(fixture.source.id)).toBe(placeholder.id)
    }
  )

  it('keeps the mapping of a target a review archived without queueing a copy over it', async () => {
    const fixture = await seedKnowledgeCopy()
    const plan = () =>
      db.transaction((tx) =>
        planForkMappedKbDocumentCopies({
          tx,
          sourceWorkspaceId: fixture.sourceWorkspaceId,
          resolver: (kind, id) =>
            kind === 'knowledge-base' && id === fixture.sourceId ? fixture.childId : null,
          referencedDocumentIds: [fixture.source.id],
          alreadyCopiedSourceDocIds: new Set(),
          now: new Date(),
        })
      )
    const childDocId = (await plan()).docIdMap.get(fixture.source.id) ?? ''
    const unfilled = await plan()
    expect(unfilled.documents.map((entry) => entry.childDocId)).toEqual([childDocId])

    const archivedAt = new Date()
    await db
      .update(document)
      .set({ storageKey: `kb/fork-${childDocId}`, fileSize: 10, archivedAt })
      .where(eq(document.id, childDocId))
    await db
      .insert(documentReview)
      .values({ documentId: childDocId, knowledgeBaseId: fixture.childId, archivedAt })
    const reviewed = await plan()
    expect(reviewed.documents).toEqual([])
    expect(reviewed.docIdMap.get(fixture.source.id)).toBe(childDocId)
    expect(reviewed.mappingEntries).toHaveLength(1)
  })

  /**
   * A stored document of the source, and the placeholder its copies fill. Each `run` is one queued
   * copy, as two syncs planned before either copied anything would leave it.
   */
  async function seedQueuedCopy() {
    const fixture = await seedKnowledgeCopy()
    const content = Buffer.from('Stored fork copy fixture')
    const storageKey = `kb/${generateId()}-fixture.txt`
    const storeSource = () =>
      uploadFile({
        file: content,
        fileName: 'fixture.txt',
        contentType: 'text/plain',
        context: 'knowledge-base',
        customKey: storageKey,
        preserveKey: true,
        persistMetadata: false,
      })
    /** Makes every copy that has not read the stored source yet fail. */
    const loseSource = () => deleteFile({ key: storageKey, context: 'knowledge-base' })
    await storeSource()
    await db.insert(userStats).values({ id: generateId(), userId }).onConflictDoNothing()
    await db
      .update(document)
      .set({ storageKey, fileUrl: `/api/files/serve/${storageKey}`, fileSize: content.length })
      .where(eq(document.id, fixture.source.id))
    const childDocId = generateId()
    await db.insert(document).values({
      ...fixture.source,
      id: childDocId,
      knowledgeBaseId: fixture.childId,
      archivedAt: new Date(),
    })
    const contentPlan: ForkContentPlan = {
      sourceWorkspaceId: fixture.sourceWorkspaceId,
      childWorkspaceId: fixture.childWorkspaceId,
      userId,
      tables: [],
      knowledgeBases: [],
      skills: [],
      documents: [
        {
          sourceDocId: fixture.source.id,
          childDocId,
          childKnowledgeBaseId: fixture.childId,
          storageKey,
          fileUrl: '',
          fileSize: content.length,
          filename: fixture.source.filename,
          mimeType: fixture.source.mimeType,
        },
      ],
      documentMappingContext: {
        edgeChildWorkspaceId: fixture.childWorkspaceId,
        sourceIsParent: true,
      },
    }
    const run = (checkpoint?: (progress: ForkCopyProgress) => Promise<void>) =>
      copyForkResourceContent({
        contentPlan,
        control: { progress: { completed: [], tables: {}, embeddings: {} }, checkpoint },
      })
    const target = async () =>
      (await db.select().from(document).where(eq(document.id, childDocId)))[0]
    onTestFinished(async () => {
      for (const key of [storageKey, `kb/fork-${childDocId}-${sha256Hex(content)}`]) {
        if (await headObject(key, 'knowledge-base'))
          await deleteFile({ key, context: 'knowledge-base' })
      }
    })
    /** Bytes charged to the target workspace and to its payer. */
    const charged = async () => {
      const [usage] = await db
        .select({ workspace: workspace.storageUsedBytes, payer: userStats.storageUsedBytes })
        .from(workspace)
        .innerJoin(userStats, eq(userStats.userId, workspace.billedAccountUserId))
        .where(eq(workspace.id, fixture.childWorkspaceId))
      return usage
    }
    return {
      fixture,
      childDocId,
      contentPlan,
      content,
      bytes: content.length,
      storeSource,
      loseSource,
      run,
      target,
      charged,
    }
  }

  /**
   * A queued copy with everything a sync writes around it, which a failed copy cleans up: the
   * document's mapping, and the references to it in a target workflow's draft and deployment.
   */
  async function seedSyncedCopy() {
    const copy = await seedQueuedCopy()
    const { fixture, childDocId, contentPlan } = copy
    await persistCopiedResourceMappings({
      executor: db,
      edgeChildWorkspaceId: fixture.childWorkspaceId,
      userId,
      sourceIsParent: true,
      entries: [
        {
          resourceType: 'knowledge_document',
          parentResourceId: fixture.source.id,
          childResourceId: childDocId,
        },
      ],
    })
    const workflowId = generateId()
    const blockId = generateId()
    const subBlocks = {
      operation: { id: 'operation', type: 'dropdown', value: 'get_document' },
      knowledgeBaseSelector: {
        id: 'knowledgeBaseSelector',
        type: 'knowledge-base-selector',
        value: fixture.childId,
      },
      documentSelector: { id: 'documentSelector', type: 'document-selector', value: childDocId },
    }
    const block = { id: blockId, type: 'knowledge', name: 'Read document', subBlocks }
    const now = new Date()
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId: fixture.childWorkspaceId,
      name: 'Document reader',
      isDeployed: true,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(workflowBlocks).values({ ...block, workflowId, positionX: '0', positionY: '0' })
    await db.insert(workflowDeploymentVersion).values({
      id: generateId(),
      workflowId,
      version: 1,
      state: { blocks: { [blockId]: block }, edges: [], loops: {}, parallels: {} },
      isActive: true,
      createdBy: userId,
    })
    /** One whole background copy; `snapshots` is the durable one, which leaves references alone. */
    const runSync = async (
      options: {
        snapshots?: boolean
        documents?: ForkContentPlan['documents']
        checkpoint?: (progress: ForkCopyProgress) => Promise<void>
      } = {}
    ) => {
      let report: { copied: number; failed: number } | undefined
      await runForkContentCopy(
        {
          contentPlan: { ...contentPlan, documents: options.documents ?? contentPlan.documents },
          blobTasks: [],
          deployedTargetWorkflowIds: [workflowId],
        },
        {
          preserveSnapshots: options.snapshots,
          control: {
            progress: { completed: [], tables: {}, embeddings: {} },
            checkpoint: options.checkpoint,
          },
          onComplete: async (result) => {
            report = result
          },
        }
      )
      return report
    }
    /** What the target workspace holds of the copy, from its row to the references to it. */
    const state = async () => {
      const [draft] = await db
        .select({ subBlocks: workflowBlocks.subBlocks })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.id, blockId))
      const [deployed] = await db
        .select({ state: workflowDeploymentVersion.state })
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.workflowId, workflowId))
      const mappings = await db
        .select({ target: workspaceForkResourceMap.childResourceId })
        .from(workspaceForkResourceMap)
        .where(eq(workspaceForkResourceMap.childWorkspaceId, fixture.childWorkspaceId))
      return {
        document: await copy.target(),
        mappings: mappings.map((mapping) => mapping.target),
        draft: (draft.subBlocks as typeof subBlocks).documentSelector.value,
        deployed: (deployed.state as { blocks: Record<string, typeof block> }).blocks[blockId]
          .subBlocks.documentSelector.value,
        charged: await copy.charged(),
      }
    }
    return { ...copy, workflowId, runSync, state }
  }

  it.each(['before', 'during'] as const)(
    'neither restores nor charges again a finished copy a review archived %s a second queued copy',
    async (archived) => {
      const { fixture, childDocId, bytes, run, target, charged } = await seedQueuedCopy()
      const finishFirstCopyAndArchive = async () => {
        expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
        const archivedAt = new Date()
        await db.update(document).set({ archivedAt }).where(eq(document.id, childDocId))
        await db
          .insert(documentReview)
          .values({ documentId: childDocId, knowledgeBaseId: fixture.childId, archivedAt })
        return { document: await target(), charged: await charged() }
      }
      let finished = archived === 'before' ? await finishFirstCopyAndArchive() : undefined
      let startedCopying = false
      /** A copy records its document in the checkpoint before it writes anything. */
      const result = await run(async ({ embeddings }) => {
        if (!embeddings[childDocId] || startedCopying) return
        startedCopying = true
        finished ??= await finishFirstCopyAndArchive()
      })
      expect(result).toEqual({ copied: 1, failed: 0, failures: [] })
      expect(startedCopying).toBe(archived === 'during')
      expect(finished?.charged.workspace).toBe(bytes)
      expect(await charged()).toEqual(finished?.charged)
      expect(await target()).toEqual(finished?.document)
    }
  )

  it.each([{ snapshots: false }, { snapshots: true }])(
    'keeps a copy another sync finished when a second copy of it fails (snapshots: $snapshots)',
    async ({ snapshots }) => {
      const { childDocId, bytes, run, loseSource, runSync, state } = await seedSyncedCopy()
      let finished: Awaited<ReturnType<typeof state>> | undefined
      const report = await runSync({
        snapshots,
        checkpoint: async () => {
          if (finished) return
          expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
          await loseSource()
          finished = await state()
        },
      })
      expect(finished).toMatchObject({
        document: { archivedAt: null },
        mappings: [childDocId],
        draft: childDocId,
        deployed: childDocId,
      })
      expect(finished?.charged.workspace).toBe(bytes)
      expect(await state()).toEqual(finished)
      expect(report).toEqual({ copied: 1, failed: 0 })
    }
  )

  it('keeps a copy another sync finished after a second copy of it failed', async () => {
    const {
      fixture,
      childDocId,
      bytes,
      contentPlan,
      run,
      storeSource,
      loseSource,
      runSync,
      state,
    } = await seedSyncedCopy()
    const [lost] = await db
      .insert(document)
      .values({ ...fixture.source, id: generateId(), storageKey: `kb/${generateId()}-lost.txt` })
      .returning()
    const lostEntry = {
      ...contentPlan.documents[0],
      sourceDocId: lost.id,
      childDocId: generateId(),
    }
    await db.insert(document).values({
      ...fixture.source,
      id: lostEntry.childDocId,
      knowledgeBaseId: fixture.childId,
      archivedAt: new Date(),
    })
    await loseSource()
    let finished: Awaited<ReturnType<typeof state>> | undefined
    /** Fails the shared document, then starts a lost one, before which the first copy catches up. */
    const report = await runSync({
      documents: [...contentPlan.documents, lostEntry],
      checkpoint: async ({ embeddings }) => {
        if (!embeddings[lostEntry.childDocId] || finished) return
        await storeSource()
        expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
        finished = await state()
      },
    })
    expect(report).toEqual({ copied: 0, failed: 2 })
    expect(finished).toMatchObject({ document: { archivedAt: null }, mappings: [childDocId] })
    expect(finished?.charged.workspace).toBe(bytes)
    expect(await state()).toEqual(finished)
  })

  /** Runs `work` in a transaction that stays open, with its locks, until `release`. */
  function holdTransaction(work: (tx: DbTransaction) => Promise<unknown>) {
    const pid = createDeferred<number>()
    const released = createDeferred<void>()
    const done = db.transaction(async (tx) => {
      const [backend] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await work(tx)
      pid.resolve(backend.pid)
      await released.promise
    })
    // Fails the test at once, with the real error, when `work` throws before `pid` is known.
    done.catch(pid.reject)
    return {
      pid: pid.promise,
      release: () => {
        released.resolve()
        return done
      },
    }
  }

  /** The backend waiting for a lock `blockerPid` holds, once there is one. */
  function waiterOn(blockerPid: number) {
    return vi.waitFor(
      async () => {
        const [waiting] = await db.execute<{ pid: number }>(sql`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database()
            AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
        `)
        expect(waiting).toBeDefined()
        return waiting.pid
      },
      { timeout: 5_000, interval: 25 }
    )
  }

  it('waits for a copy in its final step before deciding whether a failed one is removed', async () => {
    const { fixture, childDocId, bytes, contentPlan, workflowId, run, state } =
      await seedSyncedCopy()
    /** A copy charges the workspace last, so this holds its final step open just before commit. */
    const holder = holdTransaction((tx) =>
      tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, fixture.childWorkspaceId))
        .for('no key update')
    )
    try {
      const first = run()
      const firstPid = await waiterOn(await holder.pid)
      const cleanup = clearFailedForkResourceReferences({
        childWorkspaceId: fixture.childWorkspaceId,
        failures: [
          {
            kind: 'knowledge-document',
            childId: childDocId,
            childKnowledgeBaseId: fixture.childId,
          },
        ],
        deployedTargetWorkflowIds: [workflowId],
        documentMappingContext: contentPlan.documentMappingContext,
      })
      await waiterOn(firstPid)
      await holder.release()
      expect(await first).toEqual({ copied: 1, failed: 0, failures: [] })
      expect(await cleanup).toEqual({ cleared: 0, clearingFailed: false })
    } finally {
      await holder.release()
    }
    const kept = await state()
    expect(kept).toMatchObject({
      document: { archivedAt: null },
      mappings: [childDocId],
      draft: childDocId,
      deployed: childDocId,
    })
    expect(kept.charged.workspace).toBe(bytes)
  })

  it('removes the placeholder of a copy nobody finished, with its mapping and references', async () => {
    const { loseSource, runSync, state } = await seedSyncedCopy()
    await loseSource()
    expect(await runSync()).toEqual({ copied: 0, failed: 1 })
    expect(await state()).toMatchObject({
      document: undefined,
      mappings: [],
      draft: '',
      deployed: '',
      charged: { workspace: 0 },
    })
  })

  it('leaves no document behind when a copy starts after a failed one removed its placeholder', async () => {
    const { storeSource, loseSource, runSync, state } = await seedSyncedCopy()
    await loseSource()
    expect(await runSync()).toEqual({ copied: 0, failed: 1 })
    await storeSource()
    expect(await runSync()).toEqual({ copied: 0, failed: 1 })
    expect(await state()).toMatchObject({
      document: undefined,
      mappings: [],
      charged: { workspace: 0 },
    })
  })

  it.each(['is deleted', 'has a finished copy archived by a review'] as const)(
    'takes back the whole charge of a failed copy whose knowledge base %s meanwhile',
    async (event) => {
      const { fixture, bytes, contentPlan, charged } = await seedQueuedCopy()
      const lostId = generateId()
      const lostCopyId = `fork_document_${sha256Hex(`document:${fixture.childId}:${lostId}`).slice(0, 40)}`
      await db.insert(document).values({
        ...fixture.source,
        id: lostId,
        storageKey: `kb/${generateId()}-lost.txt`,
      })
      const copies = () =>
        db
          .select()
          .from(document)
          .where(
            and(
              eq(document.knowledgeBaseId, fixture.childId),
              sql`${document.id} LIKE 'fork_document_%'`
            )
          )
      let happened = false
      /** One document finishes while the other, whose file is lost, waits here to start. */
      const copy = () =>
        copyForkResourceContent({
          contentPlan: {
            ...contentPlan,
            documents: [],
            knowledgeBases: [
              { sourceId: fixture.sourceId, childId: fixture.childId, documentIdMap: {} },
            ],
          },
          control: {
            progress: { completed: [], tables: {}, embeddings: {} },
            checkpoint: async ({ embeddings }) => {
              if (!embeddings[lostCopyId] || happened) return
              happened = true
              const finished = await vi.waitFor(
                async () => {
                  const active = (await copies()).find((row) => !row.archivedAt)
                  expect(active).toBeDefined()
                  return active
                },
                { timeout: 5_000, interval: 25 }
              )
              expect((await charged()).workspace).toBe(bytes)
              if (event === 'is deleted') {
                await deleteKnowledgeBase(fixture.childId, generateId())
                return
              }
              const archivedAt = new Date()
              await db
                .update(document)
                .set({ archivedAt })
                .where(eq(document.id, finished?.id ?? ''))
              await db.insert(documentReview).values({
                documentId: finished?.id ?? '',
                knowledgeBaseId: fixture.childId,
                archivedAt,
              })
            },
          },
        })
      expect(await copy()).toMatchObject({ copied: 0, failed: 1 })
      expect(happened).toBe(true)
      expect((await charged()).workspace).toBe(0)
      for (const row of await copies())
        expect(row).toMatchObject({
          archivedAt: expect.any(Date),
          storageKey: null,
          fileUrl: '',
          fileSize: 0,
        })
      expect(
        await db
          .select()
          .from(documentReview)
          .where(eq(documentReview.knowledgeBaseId, fixture.childId))
      ).toEqual([])
      /** A second failure finds nothing left to take back. */
      expect(await copy()).toMatchObject({ copied: 0, failed: 1 })
      expect((await charged()).workspace).toBe(0)
    }
  )

  /** A whole knowledge base to copy: one document that copies, and one whose file is lost. */
  async function seedFailingBaseCopy() {
    const copy = await seedQueuedCopy()
    const { fixture } = copy
    /** The base is a fresh copy, so it starts without the document other tests queue into it. */
    await db.delete(document).where(eq(document.id, copy.childDocId))
    const copyIdOf = (sourceDocumentId: string) =>
      `fork_document_${sha256Hex(`document:${fixture.childId}:${sourceDocumentId}`).slice(0, 40)}`
    const lostId = generateId()
    const lostKey = `kb/${generateId()}-lost.txt`
    await db
      .insert(document)
      .values({ ...fixture.source, id: lostId, storageKey: lostKey, fileSize: copy.bytes })
    const contentPlan: ForkContentPlan = {
      ...copy.contentPlan,
      documents: [],
      knowledgeBases: [{ sourceId: fixture.sourceId, childId: fixture.childId, documentIdMap: {} }],
    }
    const documents = () =>
      db.select().from(document).where(eq(document.knowledgeBaseId, fixture.childId))
    const base = async () =>
      (await db.select().from(knowledgeBase).where(eq(knowledgeBase.id, fixture.childId)))[0]
    /** The placeholder and mapping a sync writes for a document its workflows reference. */
    const planCopy = async (sourceDocumentId: string) => {
      const id = copyIdOf(sourceDocumentId)
      await db.insert(document).values({
        ...fixture.source,
        id,
        knowledgeBaseId: fixture.childId,
        archivedAt: new Date(),
      })
      await persistCopiedResourceMappings({
        executor: db,
        edgeChildWorkspaceId: fixture.childWorkspaceId,
        userId,
        sourceIsParent: true,
        entries: [
          {
            resourceType: 'knowledge_document',
            parentResourceId: sourceDocumentId,
            childResourceId: id,
          },
        ],
      })
      return id
    }
    const mappings = async () =>
      (
        await db
          .select({ target: workspaceForkResourceMap.childResourceId })
          .from(workspaceForkResourceMap)
          .where(eq(workspaceForkResourceMap.childWorkspaceId, fixture.childWorkspaceId))
      ).map(({ target }) => target)
    /** What a resumed run starts from: the last progress a run saved. */
    let saved: ForkCopyProgress = { completed: [], tables: {}, embeddings: {} }
    /** Runs `meanwhile` once the first document has finished and before the lost one fails. */
    const runBase = async (options: {
      snapshots: boolean
      resumed?: boolean
      meanwhile?: () => Promise<void>
    }) => {
      let ran = false
      let report: { copied: number; failed: number } | undefined
      await runForkContentCopy(
        { contentPlan, blobTasks: [] },
        {
          preserveSnapshots: options.snapshots,
          control: {
            progress: options.resumed
              ? structuredClone(saved)
              : { completed: [], tables: {}, embeddings: {} },
            checkpoint: async (progress) => {
              if (!progress.embeddings[copyIdOf(lostId)] || ran) {
                saved = structuredClone(progress)
                return
              }
              ran = true
              await vi.waitFor(
                async () =>
                  expect((await documents()).some((row) => row.storageKey && !row.archivedAt)).toBe(
                    true
                  ),
                { timeout: 5_000, interval: 25 }
              )
              await options.meanwhile?.()
              saved = structuredClone(progress)
            },
          },
          onComplete: async (result) => {
            report = result
          },
        }
      )
      if (options.meanwhile) expect(ran).toBe(true)
      return report
    }
    onTestFinished(async () => {
      for (const sourceDocumentId of [fixture.source.id, lostId]) {
        const key = `kb/fork-${copyIdOf(sourceDocumentId)}-${sha256Hex(copy.content)}`
        if (await headObject(key, 'knowledge-base'))
          await deleteFile({ key, context: 'knowledge-base' })
      }
    })
    return { ...copy, contentPlan, planCopy, mappings, lostKey, documents, base, runBase }
  }

  it.each(['document', 'connector'] as const)(
    'keeps a failed copy of a knowledge base restorable when a person added a %s and deleted it',
    async (added) => {
      const { fixture, runBase, documents, base, charged } = await seedFailingBaseCopy()
      const addedId = generateId()
      const report = await runBase({
        snapshots: false,
        meanwhile: async () => {
          if (added === 'document') {
            await db
              .insert(document)
              .values({ ...fixture.source, id: addedId, knowledgeBaseId: fixture.childId })
          } else {
            await db.insert(knowledgeConnector).values({
              id: addedId,
              knowledgeBaseId: fixture.childId,
              connectorType: 'github',
              sourceConfig: {},
            })
          }
          await deleteKnowledgeBase(fixture.childId, generateId())
        },
      })
      expect(report).toEqual({ copied: 0, failed: 1 })
      expect((await base())?.deletedAt).toEqual(expect.any(Date))
      await restoreKnowledgeBase(fixture.childId, generateId())
      const left = await documents()
      expect(left.map(({ id, archivedAt }) => ({ id, archivedAt }))).toEqual(
        added === 'document' ? [{ id: addedId, archivedAt: null }] : []
      )
      expect((await charged()).workspace).toBe(0)
    }
  )

  it.each(['the same document', 'another document'] as const)(
    'keeps %s another sync finished in a knowledge base whose whole copy fails',
    async (shared) => {
      const { fixture, bytes, contentPlan, planCopy, mappings, runBase, documents, base, charged } =
        await seedFailingBaseCopy()
      let sharedSource = fixture.source
      if (shared === 'another document') {
        const [stored] = await db.select().from(document).where(eq(document.id, fixture.source.id))
        const otherBaseId = generateId()
        await db.insert(knowledgeBase).values({
          id: otherBaseId,
          workspaceId: fixture.sourceWorkspaceId,
          userId,
          name: 'Other source',
        })
        ;[sharedSource] = await db
          .insert(document)
          .values({ ...stored, id: generateId(), knowledgeBaseId: otherBaseId })
          .returning()
      }
      const sharedCopyId = await planCopy(sharedSource.id)
      expect(
        await copyForkResourceContent({
          contentPlan: {
            ...contentPlan,
            knowledgeBases: [],
            documents: [
              {
                sourceDocId: sharedSource.id,
                childDocId: sharedCopyId,
                childKnowledgeBaseId: fixture.childId,
                storageKey: null,
                fileUrl: '',
                fileSize: bytes,
                filename: sharedSource.filename,
                mimeType: sharedSource.mimeType,
              },
            ],
          },
        })
      ).toEqual({ copied: 1, failed: 0, failures: [] })
      const finished = await documents()
      expect(finished).toMatchObject([{ id: sharedCopyId, archivedAt: null, fileSize: bytes }])

      expect(await runBase({ snapshots: false })).toEqual({ copied: 0, failed: 1 })
      expect((await base())?.deletedAt).toBeNull()
      expect(await documents()).toEqual(finished)
      expect((await charged()).workspace).toBe(bytes)
      expect(await mappings()).toEqual([sharedCopyId])
    }
  )

  it('charges a rolled back document again only when a later copy of its knowledge base brings it back', async () => {
    const { fixture, bytes, content, lostKey, runBase, documents, charged } =
      await seedFailingBaseCopy()
    expect(await runBase({ snapshots: true })).toEqual({ copied: 0, failed: 1 })
    await deleteKnowledgeBase(fixture.childId, generateId())
    await restoreKnowledgeBase(fixture.childId, generateId())
    expect((await documents()).filter((row) => !row.archivedAt)).toEqual([])
    expect((await charged()).workspace).toBe(0)

    await uploadFile({
      file: content,
      fileName: 'lost.txt',
      contentType: 'text/plain',
      context: 'knowledge-base',
      customKey: lostKey,
      preserveKey: true,
      persistMetadata: false,
    })
    onTestFinished(() => deleteFile({ key: lostKey, context: 'knowledge-base' }))
    expect(await runBase({ snapshots: true })).toEqual({ copied: 1, failed: 0 })
    expect((await documents()).filter((row) => !row.archivedAt)).toHaveLength(2)
    expect((await charged()).workspace).toBe(2 * bytes)
  })

  it('keeps what an earlier run finished when a resumed copy of a knowledge base fails', async () => {
    const { fixture, bytes, planCopy, mappings, runBase, documents, charged } =
      await seedFailingBaseCopy()
    const finishedId = await planCopy(fixture.source.id)
    await expect(
      runBase({
        snapshots: true,
        meanwhile: async () => {
          throw new ForkCopyContinuation('Out of time')
        },
      })
    ).rejects.toThrow('Out of time')
    expect(await runBase({ snapshots: true, resumed: true })).toEqual({ copied: 0, failed: 1 })
    const active = (await documents()).filter((row) => !row.archivedAt)
    expect(active).toMatchObject([
      { id: finishedId, fileSize: bytes, storageKey: expect.any(String) },
    ])
    expect((await charged()).workspace).toBe(bytes)
    expect(await mappings()).toEqual([finishedId])
  })

  it.each([
    { fails: 'once', failures: 1, keepsMapping: false },
    { fails: 'every time', failures: 1000, keepsMapping: true },
  ])(
    'still takes back the charge of a failed copy when removing its mappings fails $fails',
    async ({ failures, keepsMapping }) => {
      const { fixture, planCopy, mappings, runBase, documents, charged } =
        await seedFailingBaseCopy()
      const plannedId = await planCopy(fixture.source.id)
      /** A sequence keeps counting across the transactions the error rolls back. */
      const name = `fail_mapping_${generateId().replaceAll('-', '')}`
      await db.execute(sql.raw(`CREATE SEQUENCE ${name}`))
      await db.execute(
        sql.raw(`
          CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF OLD.child_workspace_id = '${fixture.childWorkspaceId}'
              AND nextval('${name}') <= ${failures} THEN
              RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01';
            END IF;
            RETURN OLD;
          END $$`)
      )
      await db.execute(
        sql.raw(`
          CREATE TRIGGER ${name} BEFORE DELETE ON workspace_fork_resource_map
          FOR EACH ROW EXECUTE FUNCTION ${name}()`)
      )
      try {
        expect(await runBase({ snapshots: true })).toEqual({ copied: 0, failed: 1 })
      } finally {
        await db.execute(sql.raw(`DROP FUNCTION ${name}() CASCADE`))
        await db.execute(sql.raw(`DROP SEQUENCE ${name}`))
      }
      expect((await documents()).filter((row) => !row.archivedAt || row.storageKey)).toEqual([])
      expect((await charged()).workspace).toBe(0)
      expect(await mappings()).toEqual(keepsMapping ? [plannedId] : [])
    }
  )

  it('keeps a failed copy of a knowledge base when an upload to it commits while it is dropped', async () => {
    const fixture = await seedKnowledgeCopy()
    const [workflowId, blockId, uploadedId] = [generateId(), generateId(), generateId()]
    const now = new Date()
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId: fixture.childWorkspaceId,
      name: 'Knowledge reader',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(workflowBlocks).values({
      id: blockId,
      workflowId,
      type: 'knowledge',
      name: 'Read',
      subBlocks: {
        knowledgeBaseSelector: {
          id: 'knowledgeBaseSelector',
          type: 'knowledge-base-selector',
          value: fixture.childId,
        },
      },
      positionX: '0',
      positionY: '0',
    })
    const editing = holdTransaction((tx) =>
      tx
        .select({ id: workflowBlocks.id })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.id, blockId))
        .for('update')
    )
    let uploading: ReturnType<typeof holdTransaction> | undefined
    try {
      const cleanup = clearFailedForkResourceReferences({
        childWorkspaceId: fixture.childWorkspaceId,
        failures: [{ kind: 'knowledge-base', childId: fixture.childId, documentChildIds: [] }],
      })
      /** The cleanup found the base empty and is clearing references when the upload starts. */
      await waiterOn(await editing.pid)
      uploading = holdTransaction(async (tx) => {
        await tx
          .select({ id: knowledgeBase.id })
          .from(knowledgeBase)
          .where(eq(knowledgeBase.id, fixture.childId))
          .for('no key update')
        await tx
          .insert(document)
          .values({ ...fixture.source, id: uploadedId, knowledgeBaseId: fixture.childId })
      })
      const uploadPid = await uploading.pid
      await editing.release()
      await waiterOn(uploadPid)
      await uploading.release()
      await cleanup
    } finally {
      await editing.release()
      await uploading?.release()
    }
    expect(
      await db.select().from(document).where(eq(document.knowledgeBaseId, fixture.childId))
    ).toMatchObject([{ id: uploadedId }])
  })

  it.each(['knowledge base', 'storage'] as const)(
    'reports a failure and leaves the document alone when its ID is taken with another %s',
    async (conflict) => {
      const { fixture, childDocId, runSync, state } = await seedSyncedCopy()
      const otherBaseId = generateId()
      await db.insert(knowledgeBase).values({
        id: otherBaseId,
        workspaceId: fixture.childWorkspaceId,
        userId,
        name: 'Other target',
      })
      const taken =
        conflict === 'storage'
          ? { storageKey: `kb/${generateId()}-other.txt` }
          : { knowledgeBaseId: otherBaseId }
      const report = await runSync({
        checkpoint: async () => {
          await db
            .update(document)
            .set({ ...taken, archivedAt: null })
            .where(eq(document.id, childDocId))
        },
      })
      expect(report).toEqual({ copied: 0, failed: 1 })
      const { document: left, ...rest } = await state()
      expect(left).toMatchObject({ ...taken, archivedAt: null })
      expect(rest).toMatchObject({
        mappings: [],
        draft: '',
        deployed: '',
        charged: { workspace: 0 },
      })
    }
  )

  it('keeps the mapping of a failed copy whose placeholder stays for another copy to finish', async () => {
    const { childDocId, run, storeSource, loseSource, runSync, state } = await seedSyncedCopy()
    await loseSource()
    expect(await runSync({ snapshots: true })).toEqual({ copied: 0, failed: 1 })
    await storeSource()
    expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
    expect(await state()).toMatchObject({
      document: { archivedAt: null },
      mappings: [childDocId],
      draft: childDocId,
      deployed: childDocId,
    })
  })

  it.each(['before', 'during'] as const)(
    'keeps a finished copy whose knowledge base is deleted %s a second copy of it',
    async (deleted) => {
      const { fixture, run, runSync, state } = await seedSyncedCopy()
      const finishFirstCopyAndDelete = async () => {
        expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
        const active = await state()
        await deleteKnowledgeBase(fixture.childId, generateId())
        return active
      }
      let finished = deleted === 'before' ? await finishFirstCopyAndDelete() : undefined
      await runSync({
        checkpoint: async () => {
          finished ??= await finishFirstCopyAndDelete()
        },
      })
      await restoreKnowledgeBase(fixture.childId, generateId())
      expect(await state()).toEqual(finished)
    }
  )

  it('fills a copy whose knowledge base is deleted and restored while it runs', async () => {
    const { fixture, childDocId, bytes, runSync, state } = await seedSyncedCopy()
    let restored = false
    const report = await runSync({
      checkpoint: async () => {
        if (restored) return
        restored = true
        await deleteKnowledgeBase(fixture.childId, generateId())
        await restoreKnowledgeBase(fixture.childId, generateId())
      },
    })
    expect(report).toEqual({ copied: 1, failed: 0 })
    expect(await state()).toMatchObject({
      document: { archivedAt: null, storageKey: expect.any(String), fileSize: bytes },
      mappings: [childDocId],
      draft: childDocId,
      deployed: childDocId,
      charged: { workspace: bytes },
    })
  })

  it.each([{ snapshots: false }, { snapshots: true }])(
    'never takes an unfilled copy for a finished one when its knowledge base is restored after it fails (snapshots: $snapshots)',
    async ({ snapshots }) => {
      const { fixture, childDocId, bytes, contentPlan, run, runSync, target, charged } =
        await seedSyncedCopy()
      const otherBaseId = generateId()
      await db.insert(knowledgeBase).values({
        id: otherBaseId,
        workspaceId: fixture.childWorkspaceId,
        userId,
        name: 'Other target',
      })
      const [other] = await db
        .insert(document)
        .values({ ...fixture.source, id: generateId() })
        .returning()
      const otherEntry = {
        ...contentPlan.documents[0],
        sourceDocId: other.id,
        childDocId: generateId(),
        childKnowledgeBaseId: otherBaseId,
      }
      await db.insert(document).values({
        ...fixture.source,
        id: otherEntry.childDocId,
        knowledgeBaseId: otherBaseId,
        archivedAt: new Date(),
      })
      await deleteKnowledgeBase(fixture.childId, generateId())
      let restored = false
      /** Fails the document in the deleted base, then restores the base before the cleanup. */
      const report = await runSync({
        snapshots,
        documents: [...contentPlan.documents, otherEntry],
        checkpoint: async ({ embeddings }) => {
          if (!embeddings[otherEntry.childDocId] || restored) return
          restored = true
          await restoreKnowledgeBase(fixture.childId, generateId())
        },
      })
      expect(report).toEqual({ copied: 1, failed: 1 })
      if (!snapshots) {
        expect(await target()).toBeUndefined()
        return
      }
      expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
      expect(await target()).toMatchObject({ id: childDocId, archivedAt: null, fileSize: bytes })
      expect((await charged()).workspace).toBe(bytes)
    }
  )

  it('restores a document without a file that was active when its knowledge base was deleted', async () => {
    const { childId, source } = await seedKnowledgeCopy()
    const fileless = { ...source, knowledgeBaseId: childId }
    const [active, placeholder] = [generateId(), generateId()]
    await db.insert(document).values([
      { ...fileless, id: active },
      { ...fileless, id: placeholder, archivedAt: new Date(Date.now() - 1000) },
    ])
    await deleteKnowledgeBase(childId, generateId())
    await restoreKnowledgeBase(childId, generateId())
    const restored = await db
      .select({ id: document.id })
      .from(document)
      .where(and(eq(document.knowledgeBaseId, childId), isNull(document.archivedAt)))
    expect(restored).toEqual([{ id: active }])
  })

  it('still fills an unfinished copy that a review asked about but never archived', async () => {
    const { fixture, childDocId, run, target } = await seedQueuedCopy()
    await db.insert(documentReview).values({
      documentId: childDocId,
      knowledgeBaseId: fixture.childId,
      requestedAt: new Date(),
    })
    expect(await run()).toEqual({ copied: 1, failed: 0, failures: [] })
    expect((await target()).archivedAt).toBeNull()
  })

  it.each(['source', 'target', 'target during copy', 'ordinary'] as const)(
    'checks retired Search admission for queued content with %s',
    async (retiredSide) => {
      const fixture = await seedKnowledgeCopy()
      const childDocId = generateId()
      await db.insert(document).values({
        ...fixture.source,
        id: childDocId,
        knowledgeBaseId: fixture.childId,
        archivedAt: new Date(),
      })
      if (retiredSide === 'source' || retiredSide === 'target') {
        await db
          .update(knowledgeBase)
          .set({ isSearchIndex: true })
          .where(
            eq(knowledgeBase.id, retiredSide === 'source' ? fixture.sourceId : fixture.childId)
          )
      }
      const progress: ForkCopyProgress = { completed: [], tables: {}, embeddings: {} }
      const result = await copyForkResourceContent({
        contentPlan: {
          sourceWorkspaceId: fixture.sourceWorkspaceId,
          childWorkspaceId: fixture.childWorkspaceId,
          userId,
          tables: [],
          knowledgeBases: [],
          skills: [],
          documents: [
            {
              sourceDocId: fixture.source.id,
              childDocId,
              childKnowledgeBaseId: fixture.childId,
              storageKey: null,
              fileUrl: '',
              fileSize: 0,
              filename: fixture.source.filename,
              mimeType: fixture.source.mimeType,
            },
          ],
        },
        control: {
          progress,
          checkpoint: async () => {
            if (retiredSide === 'target during copy')
              await db
                .update(knowledgeBase)
                .set({ isSearchIndex: true })
                .where(eq(knowledgeBase.id, fixture.childId))
          },
        },
      })
      const [copied] = await db.select().from(document).where(eq(document.id, childDocId))
      if (retiredSide === 'ordinary') {
        expect(result).toMatchObject({ copied: 1, failed: 0 })
        expect(copied.archivedAt).toBeNull()
      } else {
        expect(result).toMatchObject({ copied: 0, failed: 1 })
        expect(copied.archivedAt).not.toBeNull()
        expect(
          await db.select().from(embedding).where(eq(embedding.documentId, childDocId))
        ).toEqual([])
        if (retiredSide !== 'target during copy') expect(progress.embeddings).toEqual({})
      }
      const [targetWorkspace] = await db
        .select()
        .from(workspace)
        .where(eq(workspace.id, fixture.childWorkspaceId))
      expect(targetWorkspace.storageUsedBytes).toBe(0)
    }
  )
})
