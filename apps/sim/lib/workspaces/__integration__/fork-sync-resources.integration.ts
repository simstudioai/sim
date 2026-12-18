import { AuditAction } from '@sim/audit'
import { db } from '@sim/db'
import {
  auditLog,
  document,
  documentReview,
  embedding,
  folder,
  knowledgeBase,
  userStats,
  userTableDefinitions,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workspace,
  workspaceForkResourceMap,
  workspaceOperationReceipt,
} from '@sim/db/schema'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import { deleteFile, uploadFile } from '@/lib/uploads/core/storage-service'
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
import {
  copyForkResourceContainers,
  copyForkResourceContent,
  planForkMappedKbDocumentCopies,
} from '@/ee/workspace-forking/lib/copy/copy-resources'
import { loadSourceDeployedStates } from '@/ee/workspace-forking/lib/copy/deploy-bridge'
import type { ForkCopyProgress } from '@/ee/workspace-forking/lib/copy/progress'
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
    await uploadFile({
      file: content,
      fileName: 'fixture.txt',
      contentType: 'text/plain',
      context: 'knowledge-base',
      customKey: storageKey,
      preserveKey: true,
      persistMetadata: false,
    })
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
    const run = (checkpoint?: (progress: ForkCopyProgress) => Promise<void>) =>
      copyForkResourceContent({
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
              storageKey,
              fileUrl: '',
              fileSize: content.length,
              filename: fixture.source.filename,
              mimeType: fixture.source.mimeType,
            },
          ],
        },
        control: { progress: { completed: [], tables: {}, embeddings: {} }, checkpoint },
      })
    const target = async () =>
      (await db.select().from(document).where(eq(document.id, childDocId)))[0]
    onTestFinished(async () => {
      const copiedKey = (await target()).storageKey
      for (const key of copiedKey ? [storageKey, copiedKey] : [storageKey])
        await deleteFile({ key, context: 'knowledge-base' })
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
    return { fixture, childDocId, bytes: content.length, run, target, charged }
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
