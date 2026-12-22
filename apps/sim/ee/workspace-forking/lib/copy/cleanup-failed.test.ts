import {
  document,
  knowledgeBase,
  userTableDefinitions,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
} from '@sim/db/schema'
import {
  dbChainMockFns,
  flattenMockConditions,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

// The reference indexer resolves a tool's params via the tool registry; stub it so loading the
// remap module never pulls the full registry (this file only exercises top-level selectors).
vi.mock('@/tools/params', () => ({
  getToolIdForOperation: () => undefined,
  getSubBlocksForToolInput: (
    _toolId: string,
    _type: string,
    _values: unknown,
    _modes: unknown,
    provided?: { subBlocks?: SubBlockConfig[] }
  ) => ({ subBlocks: provided?.subBlocks ?? [] }),
  formatParameterLabel: (label: string) => label,
}))

import type { ForkRemapKind } from '@/lib/workflows/references/remap-references'
import { getBlock } from '@/blocks/registry'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import {
  clearFailedForkResourceReferences,
  clearFailedReferencesInDeploymentVersions,
  clearFailedReferencesInWorkflows,
  rewriteDeploymentVersionState,
} from '@/ee/workspace-forking/lib/copy/cleanup-failed'
import type { ForkCopyResolver } from '@/ee/workspace-forking/lib/remap/fork-bootstrap'

const mockInvalidateDeployedStateCache =
  workflowsPersistenceUtilsMockFns.mockInvalidateDeployedStateCache

const blockWith = (subBlocks: SubBlockConfig[]): BlockConfig =>
  ({ name: 'Knowledge', description: '', subBlocks, outputs: {} }) as unknown as BlockConfig

/** A KB block whose `documentId` (document-selector) hangs off `knowledgeBaseId` (kb-selector). */
const kbBlockConfig = () =>
  blockWith([
    { id: 'knowledgeBaseId', title: 'KB', type: 'knowledge-base-selector' },
    { id: 'documentId', title: 'Doc', type: 'document-selector', dependsOn: ['knowledgeBaseId'] },
  ])

/** An agent block whose `tools` tool-input holds a KB tool with a nested `knowledgeBaseId` param. */
const agentToolConfig = (type: string): BlockConfig => {
  if (type === 'agent') return blockWith([{ id: 'tools', title: 'Tools', type: 'tool-input' }])
  if (type === 'kbtool')
    return blockWith([{ id: 'knowledgeBaseId', title: 'KB', type: 'knowledge-base-selector' }])
  return undefined as unknown as BlockConfig
}

/** A deployment-version state whose agent block references `kbId` inside a tool-input tool param. */
const agentVersionState = (kbId: string) => ({
  blocks: {
    'agent-1': {
      id: 'agent-1',
      type: 'agent',
      name: 'Agent',
      subBlocks: {
        tools: {
          id: 'tools',
          type: 'tool-input',
          value: [{ type: 'kbtool', toolId: 'kbtool_search', params: { knowledgeBaseId: kbId } }],
        },
      },
    },
  },
  edges: [],
  loops: {},
  parallels: {},
})

type AgentStateBlocks = {
  blocks: {
    'agent-1': { subBlocks: { tools: { value: Array<{ params: { knowledgeBaseId: string } }> } } }
  }
}
const nestedKbValue = (state: unknown) =>
  (state as AgentStateBlocks).blocks['agent-1'].subBlocks.tools.value[0].params.knowledgeBaseId

/** A serialized deployment-version state whose single block points its KB selector at `kbId`. */
const versionState = (kbId: string) => ({
  blocks: {
    'block-1': {
      id: 'block-1',
      type: 'knowledge',
      name: 'KB Block',
      subBlocks: {
        knowledgeBaseId: { id: 'knowledgeBaseId', type: 'knowledge-base-selector', value: kbId },
        documentId: { id: 'documentId', type: 'document-selector', value: 'doc-keep' },
      },
    },
  },
  edges: [],
  loops: {},
  parallels: {},
})

const draftBlockRow = (kbId: string) => ({
  id: 'b-1',
  workflowId: 'wf-1',
  type: 'knowledge',
  subBlocks: {
    knowledgeBaseId: { id: 'knowledgeBaseId', type: 'knowledge-base-selector', value: kbId },
    documentId: { id: 'documentId', type: 'document-selector', value: 'doc-keep' },
  },
})

/** A draft block whose `file-upload` subblock points at a copied workspace-file storage key. */
const fileBlockRow = (fileKey: string) => ({
  id: 'b-file',
  workflowId: 'wf-1',
  type: 'agent',
  subBlocks: {
    file: { id: 'file', type: 'file-upload', value: { key: fileKey, name: 'a.png' } },
  },
})

const failedKbResolver: ForkCopyResolver = (kind, id) =>
  kind === 'knowledge-base' && id === 'failed-kb' ? null : id

const failedByKind = () =>
  new Map<ForkRemapKind, Set<string>>([['knowledge-base', new Set(['failed-kb'])]])

type StateBlocks = { blocks: Record<string, { subBlocks: Record<string, { value: unknown }> }> }
const kbValue = (state: unknown) =>
  (state as StateBlocks).blocks['block-1'].subBlocks.knowledgeBaseId.value
const docValue = (state: unknown) =>
  (state as StateBlocks).blocks['block-1'].subBlocks.documentId.value

/** Every `update(table).set(values)` pair, in call order (one `set` per `update`). */
const updates = () =>
  dbChainMockFns.update.mock.calls.map((call, index) => ({
    table: call[0],
    values: dbChainMockFns.set.mock.calls[index]?.[0] as Record<string, unknown>,
  }))

/** The table of every `delete(table)` call, in call order. */
const deletes = () => dbChainMockFns.delete.mock.calls.map((call) => ({ table: call[0] }))

afterAll(resetDbChainMock)

describe('cleanup-failed', () => {
  beforeEach(() => {
    resetDbChainMock()
    vi.mocked(getBlock).mockReturnValue(kbBlockConfig())
  })

  describe('rewriteDeploymentVersionState', () => {
    it('clears a block ref that resolves to a failed id and its dependents', () => {
      const result = rewriteDeploymentVersionState(versionState('failed-kb'), failedKbResolver)
      expect(result.changed).toBe(true)
      expect(kbValue(result.state)).toBe('')
      // documentId hangs off knowledgeBaseId, so the cleared parent clears it too.
      expect(docValue(result.state)).toBe('')
    })

    // The deployed-version sweep must clear EVERY subblock variety the draft sweep does -
    // including a failed id nested in an agent block's `tool-input` tool params, not only
    // top-level selectors - via the shared remapForkSubBlocks/clearFailedSubBlockReferences.
    it('clears a failed id nested in an agent tool-input param inside a deployed version', () => {
      vi.mocked(getBlock).mockImplementation((type) => agentToolConfig(type))
      const result = rewriteDeploymentVersionState(agentVersionState('failed-kb'), failedKbResolver)
      expect(result.changed).toBe(true)
      expect(nestedKbValue(result.state)).toBe('')
    })
  })

  describe('clearFailedReferencesInWorkflows', () => {
    it('sweeps the draft blocks and returns the affected workflow ids', async () => {
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [draftBlockRow('failed-kb')])

      const affected = await clearFailedReferencesInWorkflows('child-ws', failedByKind())

      expect([...affected]).toEqual(['wf-1'])
      expect(updates()).toHaveLength(1)
      expect(updates()[0].table).toBe(workflowBlocks)
      const cleared = updates()[0].values.subBlocks as Record<string, { value: unknown }>
      expect(cleared.knowledgeBaseId.value).toBe('')
      expect(cleared.documentId.value).toBe('')
    })
  })

  describe('clearFailedReferencesInDeploymentVersions', () => {
    it('rewrites a version referencing a failed id and invalidates its deployed-state cache', async () => {
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-1', version: 5, state: versionState('failed-kb') },
      ])

      await clearFailedReferencesInDeploymentVersions(new Set(['wf-1']), failedByKind(), 'test')

      expect(updates()).toHaveLength(1)
      expect(updates()[0].table).toBe(workflowDeploymentVersion)
      expect(kbValue(updates()[0].values.state)).toBe('')
      expect(docValue(updates()[0].values.state)).toBe('')
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledTimes(1)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledWith('dv-1')
    })

    it('writes only the changed version when a workflow mixes referencing and non-referencing versions', async () => {
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-active', version: 5, state: versionState('failed-kb') },
        { id: 'dv-old', version: 4, state: versionState('other-kb') },
      ])

      await clearFailedReferencesInDeploymentVersions(new Set(['wf-1']), failedByKind(), 'test')

      expect(updates()).toHaveLength(1)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledTimes(1)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledWith('dv-active')
    })

    it('attempts every workflow, then reports a workflow-scoped cleanup failure', async () => {
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-failed', version: 5, state: versionState('failed-kb') },
      ])
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-cleaned', version: 5, state: versionState('failed-kb') },
      ])
      dbChainMockFns.set.mockImplementationOnce(() => {
        throw new Error('first workflow update failed')
      })

      await expect(
        clearFailedReferencesInDeploymentVersions(
          new Set(['wf-failed', 'wf-cleaned']),
          failedByKind(),
          'test'
        )
      ).rejects.toThrow('Failed to clear deployment-version references for 1 workflow(s)')

      // The second workflow is still processed after the first workflow's update fails.
      expect(dbChainMockFns.update).toHaveBeenCalledTimes(2)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledTimes(1)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledWith('dv-cleaned')
    })
  })

  describe('clearFailedForkResourceReferences', () => {
    it('keeps a failed copied knowledge base when it contains a non-fork document', async () => {
      queueTableRows(knowledgeBase, [{ id: 'failed-kb' }])

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [{ kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] }],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 0, clearingFailed: false })
      expect(dbChainMockFns.update).not.toHaveBeenCalled()
      expect(dbChainMockFns.delete).not.toHaveBeenCalled()
      expect(mockInvalidateDeployedStateCache).not.toHaveBeenCalled()
    })

    it('clears only failed fork-document references when a user document keeps the KB alive', async () => {
      queueTableRows(knowledgeBase, [{ id: 'failed-kb' }])
      queueTableRows(knowledgeBase, [{ id: 'failed-kb' }])
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [
        {
          ...draftBlockRow('failed-kb'),
          subBlocks: {
            ...draftBlockRow('failed-kb').subBlocks,
            documentId: {
              id: 'documentId',
              type: 'document-selector',
              value: 'fork_document_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            },
          },
        },
      ])

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [
          {
            kind: 'knowledge-base',
            childId: 'failed-kb',
            documentChildIds: ['fork_document_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
          },
        ],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 1, clearingFailed: false })
      const cleared = updates()[0].values.subBlocks as Record<string, { value: unknown }>
      expect(cleared.knowledgeBaseId.value).toBe('failed-kb')
      expect(cleared.documentId.value).toBe('')
      expect(deletes().map(({ table }) => table)).toEqual([document])
    })

    it('leaves only the document whose placeholder could not be dropped', async () => {
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [draftBlockRow('other-kb')])
      dbChainMockFns.transaction.mockRejectedValueOnce(new Error('connection lost'))

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [
          { kind: 'knowledge-document', childId: 'doc-keep', childKnowledgeBaseId: 'other-kb' },
          { kind: 'table', childId: 'failed-table' },
        ],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 1, clearingFailed: true })
      expect(updates()).toEqual([])
      expect(deletes()).toEqual([{ table: userTableDefinitions }])
    })

    it('keeps a knowledge base it could not check and still cleans up the rest', async () => {
      queueTableRows(workflow, [])
      dbChainMockFns.limit.mockRejectedValueOnce(new Error('connection lost'))

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [
          { kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] },
          { kind: 'table', childId: 'failed-table' },
        ],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 1, clearingFailed: true })
      expect(deletes()).toEqual([{ table: userTableDefinitions }])
    })

    it('drops the other knowledge bases when dropping one fails', async () => {
      queueTableRows(workflow, [])
      dbChainMockFns.transaction.mockRejectedValueOnce(new Error('connection lost'))

      await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [
          { kind: 'knowledge-base', childId: 'stuck-kb', documentChildIds: [] },
          { kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] },
        ],
        requestId: 'test',
      })

      expect(deletes()).toEqual([{ table: knowledgeBase }])
      // The delete's own condition is the last one built.
      expect(flattenMockConditions(dbChainMockFns.where.mock.lastCall?.[0])).toContainEqual({
        type: 'eq',
        left: knowledgeBase.id,
        right: 'failed-kb',
      })
    })

    it('sweeps a deployed target version even when no draft referenced the failed id', async () => {
      // Draft is clean (other-kb), but a deployed target version still points at the dropped
      // placeholder - the deployed-target scope (not draft divergence) catches it.
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [draftBlockRow('other-kb')])
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-1', version: 5, state: versionState('failed-kb') },
      ])

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [{ kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] }],
        deployedTargetWorkflowIds: ['wf-deployed'],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 1, clearingFailed: false })
      expect(updates().map((u) => u.table)).toContain(workflowDeploymentVersion)
      expect(mockInvalidateDeployedStateCache).toHaveBeenCalledWith('dv-1')
      // Clearing succeeded, so the placeholder is dropped.
      expect(deletes()[0].table).toBe(knowledgeBase)
    })

    it('clears a file-upload reference to a failed copied blob and drops no row', async () => {
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [fileBlockRow('workspace/child/failed.png')])

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [{ kind: 'file', childKey: 'workspace/child/failed.png' }],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 1, clearingFailed: false })
      expect(updates()).toHaveLength(1)
      expect(updates()[0].table).toBe(workflowBlocks)
      const cleared = updates()[0].values.subBlocks as Record<string, { value: unknown }>
      expect(cleared.file.value).toBe('')
      // A failed file has no placeholder row to drop (the metadata row stays re-uploadable).
      expect(deletes()).toHaveLength(0)
    })

    it('reports cleared:0 + clearingFailed and skips the placeholder drop when a clear phase throws', async () => {
      // A clear-phase failure must not drop the placeholder: that would turn an empty placeholder
      // into a dangling reference to a deleted row. Make the draft block UPDATE throw.
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [draftBlockRow('failed-kb')])
      dbChainMockFns.update.mockImplementation(() => {
        throw new Error('update failed')
      })
      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [{ kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] }],
        requestId: 'test',
      })
      // The count must NOT overstate: nothing was cleared and the flag marks cleanup incomplete.
      expect(cleaned).toEqual({ cleared: 0, clearingFailed: true })
      // The drop is skipped, so the placeholder row survives (no delete issued).
      expect(dbChainMockFns.delete).not.toHaveBeenCalled()
    })

    it('keeps placeholders when a deployed-version cleanup fails after draft cleanup succeeds', async () => {
      queueTableRows(workflow, [{ id: 'wf-1' }])
      queueTableRows(workflowBlocks, [draftBlockRow('other-kb')])
      queueTableRows(workflowDeploymentVersion, [
        { id: 'dv-failed', version: 5, state: versionState('failed-kb') },
      ])
      dbChainMockFns.set.mockImplementationOnce(() => {
        throw new Error('deployment update failed')
      })

      const cleaned = await clearFailedForkResourceReferences({
        childWorkspaceId: 'child-ws',
        failures: [{ kind: 'knowledge-base', childId: 'failed-kb', documentChildIds: [] }],
        deployedTargetWorkflowIds: ['wf-deployed'],
        requestId: 'test',
      })

      expect(cleaned).toEqual({ cleared: 0, clearingFailed: true })
      expect(dbChainMockFns.delete).not.toHaveBeenCalled()
    })
  })
})
