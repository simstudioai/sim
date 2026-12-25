import { WorkflowLockedError } from '@sim/platform-authz/workflow'
import { envFlagsMockFns, resetEnvFlagsMock, workflowAuthzMockFns } from '@sim/testing'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { realtimeNotifyMock, realtimeNotifyMockFns } from '@sim/testing/mocks/realtime-notify.mock'
import {
  workflowContextMock,
  workflowContextMockFns,
} from '@sim/testing/mocks/workflow-context.mock'
import {
  workflowDeploymentStatusMock,
  workflowDeploymentStatusMockFns,
} from '@sim/testing/mocks/workflow-deployment-status.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  prepare: vi.fn(),
  collectGraphIds: vi.fn(),
  assertIdsUnclaimed: vi.fn(),
  validate: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workflows/application/context', () => workflowContextMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/workflows/persistence/prepare-state', () => ({
  prepareWorkflowStateForPersistence: mocks.prepare,
}))
vi.mock('@/lib/workflows/persistence/replace-normalized-state', () => ({
  replaceWorkflowNormalizedState: mocks.replace,
  collectWorkflowGraphIds: mocks.collectGraphIds,
  assertWorkflowGraphIdsUnclaimed: mocks.assertIdsUnclaimed,
}))
vi.mock('@/lib/workflows/sanitization/validation', () => ({
  validateWorkflowState: mocks.validate,
}))
vi.mock('@/lib/workflows/deployment-status', () => workflowDeploymentStatusMock)
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

import { OrchestrationError } from '@/lib/core/orchestration/types'
import { replaceWorkflowState } from '@/lib/workflows/application/replace-workflow-state'
import { validateInputsForBlock } from '@/lib/workflows/editing/validation'
import { AgentBlock } from '@/blocks/blocks/agent'
import { ExaBlock } from '@/blocks/blocks/exa'
import { ImageGeneratorV2Block } from '@/blocks/blocks/image_generator'
import { VideoGeneratorV3Block } from '@/blocks/blocks/video_generator'
import { getBlock } from '@/blocks/registry'

const mockNeedsRedeployment = workflowDeploymentStatusMockFns.mockCheckNeedsRedeployment

const mockLoadNormalized = workflowsPersistenceUtilsMockFns.mockLoadWorkflowFromNormalizedTables

const mockRecordAudit = auditMockFns.mockRecordAudit
const mockResolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const mockResolveContext = workflowContextMockFns.mockResolveActiveWorkflowApplicationContext
const mockNotify = realtimeNotifyMockFns.mockNotifyWorkflowUpdated

const defaultGetBlock = vi.mocked(getBlock).getMockImplementation()

const BLOCK = {
  id: 'block-1',
  type: 'starter',
  name: 'Start',
  position: { x: 0, y: 0 },
  subBlocks: {},
  outputs: {},
  enabled: true,
}

const context = {
  workflowId: 'workflow-1',
  workflow: { id: 'workflow-1', name: 'Daily digest', workspaceId: 'workspace-1' },
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-1',
}

const sessionPrincipal = createSessionPrincipal()

const input = { workflowId: 'workflow-1', blocks: { 'block-1': BLOCK }, edges: [] }

describe('replaceWorkflowState', () => {
  beforeEach(() => {
    vi.mocked(getBlock).mockImplementation((type) =>
      type === 'video_generator_v3'
        ? VideoGeneratorV3Block
        : type === 'image_generator_v2'
          ? ImageGeneratorV2Block
          : type === 'exa'
            ? ExaBlock
            : type === 'agent'
              ? AgentBlock
              : defaultGetBlock?.(type)
    )
    mockResolveContext.mockResolvedValue(context)
    mockResolvePermission.mockResolvedValue('write')
    workflowAuthzMockFns.mockAssertWorkflowMutable.mockResolvedValue(undefined)
    mocks.validate.mockReturnValue({ valid: true, errors: [], warnings: [] })
    mocks.replace.mockResolvedValue({
      warnings: [],
      state: { blocks: { 'block-1': BLOCK }, edges: [], loops: {}, parallels: {} },
    })
    mockNeedsRedeployment.mockResolvedValue(true)
    mocks.prepare.mockReturnValue({
      state: { blocks: { 'block-1': BLOCK }, edges: [], loops: {}, parallels: {} },
      warnings: [],
    })
    mocks.collectGraphIds.mockReturnValue({ blockIds: ['block-1'], edgeIds: [], subflowIds: [] })
    mocks.assertIdsUnclaimed.mockResolvedValue(undefined)
    mockLoadNormalized.mockResolvedValue({ blocks: {}, edges: [], loops: {}, parallels: {} })
  })

  it.each([
    { provider: 'openai', model: 'gpt-image-2', size: '1024x1024', quality: 'high' },
    {
      provider: 'gemini',
      model: 'gemini-3-pro-image-preview',
      resolution: '2K',
      aspectRatio: '16:9',
    },
    {
      provider: 'falai',
      model: 'nano-banana-2',
      resolution: '1K',
      aspectRatio: '1:1',
      enableSafetyChecker: true,
      enableWebSearch: false,
    },
  ])('saves configured $provider image workflows through the state API', async (settings) => {
    const block = {
      ...BLOCK,
      type: 'image_generator_v2',
      subBlocks: Object.fromEntries(
        Object.entries(settings).map(([id, value]) => [
          id,
          { id, type: 'dropdown' as const, value },
        ])
      ),
    }
    await expect(
      replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: { ...input, blocks: { 'block-1': block } },
      })
    ).resolves.toMatchObject({ workflowId: 'workflow-1' })
  })

  it.each([
    { provider: 'runway', model: 'gen4.5', duration: '5', aspectRatio: '1280:720' },
    { provider: 'minimax', model: 'MiniMax-H3', resolution: '2K', duration: '7' },
    { provider: 'falai', model: 'fal-ai/kandinsky5/text-to-video', falDuration: '5' },
  ])('saves configured $provider video workflows through the state API', async (settings) => {
    const block = {
      ...BLOCK,
      type: 'video_generator_v3',
      subBlocks: Object.fromEntries(
        Object.entries(settings).map(([id, value]) => [
          id,
          { id, type: 'dropdown' as const, value },
        ])
      ),
    }
    await expect(
      replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: { ...input, blocks: { 'block-1': block } },
      })
    ).resolves.toMatchObject({ workflowId: 'workflow-1' })
  })

  /**
   * Two things this pins that a same-shape input and output cannot: the write
   * carries the **sanitized** graph, not the caller's body, and the reported
   * counts come from what was persisted, not from what was asked for. The
   * fixture deliberately makes the two differ.
   */
  it('writes the sanitized graph and counts what was persisted, not what was sent', async () => {
    const DROPPED_BLOCK = { ...BLOCK, id: 'block-2', name: 'Dropped' }
    const DROPPED_EDGE = { id: 'edge-9', source: 'block-1', target: 'block-2' }
    mocks.validate.mockReturnValue({
      valid: true,
      errors: [],
      warnings: ['Dropped block "block-2"'],
      sanitizedState: { blocks: { 'block-1': BLOCK }, edges: [], loops: {}, parallels: {} },
    })

    await expect(
      replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: {
          workflowId: 'workflow-1',
          blocks: { 'block-1': BLOCK, 'block-2': DROPPED_BLOCK },
          edges: [DROPPED_EDGE],
        },
      })
    ).resolves.toMatchObject({
      workflowId: 'workflow-1',
      blocksCount: 1,
      edgesCount: 0,
      needsRedeployment: true,
    })

    expect(mocks.replace).toHaveBeenCalledWith({
      subject: authenticatedPerson('user-1'),
      workflowId: 'workflow-1',
      workspaceId: 'workspace-1',
      attributedUserId: 'user-1',
      state: { blocks: { 'block-1': BLOCK }, edges: [], variables: undefined },
    })
  })

  /**
   * `PUT /state` used to pass `variables` through verbatim while
   * `PATCH /variables` re-keyed by variable id and coerced each value onto its
   * declared type, so the same column held two shapes depending on which write
   * reached it last — which is why the read side carries defensive parsing.
   * Both writes now share one normalizer.
   */
  it('re-keys variables by their own id and coerces each value onto its declared type', async () => {
    await replaceWorkflowState.execute({
      principal: sessionPrincipal,
      input: {
        ...input,
        variables: {
          'stale-key': { id: 'var-1', name: 'retries', type: 'number', value: '42' },
          'another-stale-key': { id: 'var-2', name: 'enabled', type: 'boolean', value: 'true' },
          'json-key': { id: 'var-3', name: 'tags', type: 'array', value: '["a","b"]' },
        },
      },
    })

    expect(mocks.replace).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          variables: {
            'var-1': { id: 'var-1', name: 'retries', type: 'number', value: 42 },
            'var-2': { id: 'var-2', name: 'enabled', type: 'boolean', value: true },
            'var-3': { id: 'var-3', name: 'tags', type: 'array', value: ['a', 'b'] },
          },
        }),
      })
    )
  })

  it('derives the audit source from the acting principal and notifies after it', async () => {
    await replaceWorkflowState.execute({ principal: sessionPrincipal, input })

    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'workflow.updated',
        resourceId: 'workflow-1',
        resourceName: 'Daily digest',
        metadata: expect.objectContaining({
          operation: 'workflows.state.replace',
          op: 'replace_state',
          blocksCount: 1,
          source: 'session',
        }),
      })
    )
    expect(mockRecordAudit).toHaveBeenCalledBefore(mockNotify)
    expect(mockNotify).toHaveBeenCalledWith('workflow-1')
  })

  it('refuses a locked workflow before validating or writing', async () => {
    workflowAuthzMockFns.mockAssertWorkflowMutable.mockRejectedValue(
      new WorkflowLockedError('Workflow is locked')
    )

    await expect(
      replaceWorkflowState.execute({ principal: sessionPrincipal, input })
    ).rejects.toMatchObject({ code: 'locked' })

    expect(mocks.validate).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('rejects a semantically invalid graph without writing', async () => {
    mocks.validate.mockReturnValue({
      valid: false,
      errors: ['Edge references an unknown block'],
      warnings: [],
    })

    await expect(
      replaceWorkflowState.execute({ principal: sessionPrincipal, input })
    ).rejects.toMatchObject({ code: 'validation' })

    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mockRecordAudit).not.toHaveBeenCalled()
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('records neither audit nor notification when the write fails', async () => {
    mocks.replace.mockRejectedValue(new Error('constraint violation'))

    await expect(
      replaceWorkflowState.execute({ principal: sessionPrincipal, input })
    ).rejects.toThrow('constraint violation')

    expect(mockRecordAudit).not.toHaveBeenCalled()
    expect(mockNotify).not.toHaveBeenCalled()
  })

  describe('dry run', () => {
    it('persists nothing, audits nothing, and notifies nobody', async () => {
      const result = await replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: { ...input, dryRun: true },
      })

      expect(result.dryRun).toBe(true)
      expect(mocks.replace).not.toHaveBeenCalled()
      expect(mockRecordAudit).not.toHaveBeenCalled()
      expect(mockNotify).not.toHaveBeenCalled()
    })

    /**
     * A dry run that reports clean for a body that cannot commit is worse than
     * the fault it hides. It checks the ids the write would actually insert —
     * the prepared graph's, not the caller's body's.
     */
    it('refuses a graph whose ids another workflow already owns', async () => {
      mocks.assertIdsUnclaimed.mockRejectedValueOnce(
        new OrchestrationError('conflict', 'Block ids already used by another workflow: block-1')
      )

      await expect(
        replaceWorkflowState.execute({
          principal: sessionPrincipal,
          input: { ...input, dryRun: true },
        })
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(mocks.replace).not.toHaveBeenCalled()
    })

    it('checks the ids the prepared graph would insert, not the ids sent', async () => {
      const prepared = { blocks: { 'block-1': BLOCK }, edges: [], loops: {}, parallels: {} }
      mocks.prepare.mockReturnValue({ state: prepared, warnings: [] })

      await replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: { ...input, dryRun: true },
      })

      expect(mocks.collectGraphIds).toHaveBeenCalledWith(prepared)
      expect(mocks.assertIdsUnclaimed).toHaveBeenCalledWith(expect.anything(), 'workflow-1', {
        blockIds: ['block-1'],
        edgeIds: [],
        subflowIds: [],
      })
    })
  })

  describe('models ALLOWED_MODEL_PROVIDERS leaves out', () => {
    afterEach(() => {
      resetEnvFlagsMock()
    })

    function replaceWithAgentModel(model: string) {
      return replaceWorkflowState.execute({
        principal: sessionPrincipal,
        input: {
          ...input,
          blocks: {
            [BLOCK.id]: {
              ...BLOCK,
              type: 'agent',
              subBlocks: { model: { id: 'model', type: 'combobox', value: model } },
            },
          },
        },
      })
    }

    it('re-saves a workflow that already holds one, and refuses writing a new one', async () => {
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
      mockLoadNormalized.mockResolvedValue({
        blocks: {
          [BLOCK.id]: {
            ...BLOCK,
            type: 'agent',
            subBlocks: { model: { id: 'model', type: 'combobox', value: 'claude-sonnet-4-0' } },
          },
        },
        edges: [],
        loops: {},
        parallels: {},
      })

      await expect(replaceWithAgentModel('claude-sonnet-4-0')).resolves.toMatchObject({
        workflowId: 'workflow-1',
      })
      await expect(replaceWithAgentModel('gpt-4o')).rejects.toThrow(
        'this deployment does not offer openai models'
      )
    })
  })

  describe('registry input validation', () => {
    for (const dryRun of [true, false]) {
      it.each(['type', 'category', 'text', 'highlights', 'summary'])(
        `rejects the same dynamic %s value as operations apply (dryRun=${dryRun})`,
        async (field) => {
          const value = `<start.${field}>`
          const { errors } = validateInputsForBlock('exa', { [field]: value }, BLOCK.id)
          expect(errors).toHaveLength(1)
          await expect(
            replaceWorkflowState.execute({
              principal: sessionPrincipal,
              input: {
                ...input,
                dryRun,
                blocks: {
                  [BLOCK.id]: {
                    ...BLOCK,
                    type: 'exa',
                    advancedMode: true,
                    subBlocks: { [field]: { id: field, type: 'short-input', value } },
                  },
                },
              },
            })
          ).rejects.toThrow(errors[0].error)
          expect(mocks.replace).not.toHaveBeenCalled()
          expect(mockNotify).not.toHaveBeenCalled()
          expect(mockRecordAudit).not.toHaveBeenCalled()
        }
      )
    }
  })

  describe('Mothership attachment identity on state replacement', () => {
    const copilotPrincipal = {
      kind: 'delegated' as const,
      serviceId: 'copilot',
      subjectUserId: 'user-1',
      workspaceId: 'workspace-1',
      delegationId: 'tool-call-1',
      audience: 'sim:workflows',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2099-01-01T00:00:00Z'),
    }
    const block = {
      ...BLOCK,
      type: 'agent',
      subBlocks: {
        tools: {
          id: 'tools',
          type: 'tool-input' as const,
          value: [{ type: 'exa', operation: 'exa_search', title: 'Existing label' }],
        },
      },
    }
    const replacement = { ...input, blocks: { [BLOCK.id]: block } }

    it.each([false, true])('rejects new aliases before persistence (dryRun=%s)', async (dryRun) => {
      await expect(
        replaceWorkflowState.execute({
          principal: copilotPrincipal,
          input: { ...replacement, dryRun },
        })
      ).rejects.toThrow('attachment names are read-only')
      expect(mocks.replace).not.toHaveBeenCalled()
      expect(mockNotify).not.toHaveBeenCalled()
    })

    it('preserves an existing label when replacing the graph and editing other fields', async () => {
      mockLoadNormalized.mockResolvedValue({
        blocks: { [BLOCK.id]: block },
        edges: [],
        loops: {},
        parallels: {},
      })
      await expect(
        replaceWorkflowState.execute({
          principal: copilotPrincipal,
          input: { ...replacement, blocks: { [BLOCK.id]: { ...block, name: 'Updated Agent' } } },
        })
      ).resolves.toMatchObject({ dryRun: false })
      expect(mocks.replace).toHaveBeenCalledWith(
        expect.objectContaining({
          state: expect.objectContaining({
            blocks: { [BLOCK.id]: { ...block, name: 'Updated Agent' } },
          }),
        })
      )
    })
  })

  /**
   * A replace stores blocks and their tool wiring wholesale, and the policies
   * deciding which of those a member may add take a human subject. A workspace
   * API key has none, and both substitutes fail open — the billing owner is a
   * different, typically less-constrained person — so the operation refuses one
   * outright rather than writing a graph it cannot evaluate. Without this,
   * `PUT …/state` stored what `POST …/operations` refuses.
   */
  describe('reference resolution identity', () => {
    it('refuses a workspace API key, which names no human to evaluate', async () => {
      await expect(
        replaceWorkflowState.execute({
          principal: createWorkspaceApiKeyPrincipal(),
          input,
        })
      ).rejects.toThrow()
    })
  })
})
