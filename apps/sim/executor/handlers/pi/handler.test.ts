import { envFlagsMockFns, resetEnvFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import {
  MockIntegrationNotAllowedError,
  MockModelNotAllowedError,
  MockToolNotAllowedError,
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockRunLocal,
  mockRunCloud,
  mockRunCloudBranch,
  mockRunCloudPlan,
  mockRunCloudReview,
  mockResolveKey,
  mockResolveSkills,
  mockLoadMemory,
  mockAppendMemory,
  mockResolvePiModelId,
  mockIsPiSupportedProvider,
  mockParseSearchProvider,
  mockResolveSearchKey,
  mockBuildSearchTool,
  mockBuildSimToolSpecs,
  mockNotifyDeprecatedModelUsed,
} = vi.hoisted(() => ({
  mockNotifyDeprecatedModelUsed: vi.fn(),
  mockRunLocal: vi.fn(),
  mockRunCloud: vi.fn(),
  mockRunCloudBranch: vi.fn(),
  mockRunCloudPlan: vi.fn(),
  mockRunCloudReview: vi.fn(),
  mockResolveKey: vi.fn(),
  mockResolveSkills: vi.fn(),
  mockLoadMemory: vi.fn(),
  mockAppendMemory: vi.fn(),
  mockResolvePiModelId: vi.fn(),
  mockIsPiSupportedProvider: vi.fn(),
  mockParseSearchProvider: vi.fn(),
  mockResolveSearchKey: vi.fn(),
  mockBuildSearchTool: vi.fn(),
  mockBuildSimToolSpecs: vi.fn(),
}))

vi.mock('@/executor/handlers/pi/core/keys', () => ({
  resolvePiModelKey: mockResolveKey,
  computePiCost: () => ({ input: 0, output: 0, total: 0 }),
  parsePiSearchProvider: mockParseSearchProvider,
  resolvePiSearchKey: mockResolveSearchKey,
  PI_SEARCH_PROVIDERS: {
    exa: { label: 'Exa', toolId: 'exa_search' },
    serper: { label: 'Serper', toolId: 'serper_search' },
  },
}))
vi.mock('@/executor/handlers/pi/search/tool', () => ({
  buildPiSearchToolSpec: mockBuildSearchTool,
}))
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)
vi.mock('@/executor/handlers/pi/core/context', () => ({
  resolvePiSkills: mockResolveSkills,
  loadPiMemory: mockLoadMemory,
  appendPiMemory: mockAppendMemory,
}))
vi.mock('@/executor/handlers/pi/local/sim-tools', () => ({
  buildSimToolSpecs: mockBuildSimToolSpecs,
}))
vi.mock('@/executor/handlers/pi/local/backend', () => ({ runLocalPi: mockRunLocal }))
vi.mock('@/executor/handlers/pi/cloud/authoring/backend', () => ({
  runCloudPi: mockRunCloud,
  runCloudBranchPi: mockRunCloudBranch,
}))
vi.mock('@/executor/handlers/pi/cloud/plan/backend', () => ({ runCloudPlanPi: mockRunCloudPlan }))
vi.mock('@/executor/handlers/pi/cloud/review/backend', () => ({
  runCloudReviewPi: mockRunCloudReview,
}))
vi.mock('@/providers/pi-providers', () => ({
  isPiSupportedProvider: mockIsPiSupportedProvider,
  resolvePiModelId: mockResolvePiModelId,
}))
vi.mock('@/providers/utils', () => providersUtilsMock)
vi.mock('@/lib/workflows/notifications/deprecated-model', () => ({
  notifyDeprecatedModelUsed: mockNotifyDeprecatedModelUsed,
}))
vi.mock('@/blocks/utils', () => ({
  parseOptionalNumberInput: (
    value: unknown,
    label: string,
    options: { integer?: boolean; min?: number; max?: number } = {}
  ) => {
    if (value === undefined || value === null || value === '') return undefined
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) throw new Error(`Invalid number for ${label}`)
    if (options.integer && !Number.isInteger(parsed)) {
      throw new Error(`Invalid number for ${label}: expected an integer`)
    }
    if (options.min !== undefined && parsed < options.min) {
      throw new Error(`${label} must be at least ${options.min}`)
    }
    if (options.max !== undefined && parsed > options.max) {
      throw new Error(`${label} must be at most ${options.max}`)
    }
    return parsed
  },
}))

import { getBlockTypesByToolName } from '@/blocks/registry'
import type { PiRunContext } from '@/executor/handlers/pi/core/backend'
import { parsePiReviewMentions, PiBlockHandler } from '@/executor/handlers/pi/handler'
import type { ExecutionContext, StreamingExecution } from '@/executor/types'
import { readTrustedExecutionCost } from '@/executor/utils/errors'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { getModelSuccessor } from '@/providers/models'
import type { SerializedBlock } from '@/serializer/types'

const mockAssertPermissionsAllowed = permissionCheckMockFns.mockAssertPermissionsAllowed
const mockGetBlockTypesByToolName = vi.mocked(getBlockTypesByToolName)
const mockValidateModelProvider = permissionCheckMockFns.mockValidateModelProvider
const mockGetProviderFromModel = providersUtilsMockFns.mockGetProviderFromModel

const block = { id: 'blk', metadata: { id: 'pi' } } as unknown as SerializedBlock

function ctx(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    workflowId: 'wf',
    workspaceId: 'ws',
    userId: 'user',
    metadata: {},
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
    ...overrides,
  } as ExecutionContext
}

function localInputs(extra: Record<string, unknown> = {}) {
  return {
    mode: 'local',
    task: 'do the thing',
    model: 'claude',
    host: 'box.example.com',
    username: 'deploy',
    authMethod: 'password',
    password: 'pw',
    repoPath: '/srv/repo',
    ...extra,
  }
}

describe('PiBlockHandler', () => {
  const handler = new PiBlockHandler()

  beforeEach(() => {
    mockGetProviderFromModel.mockReturnValue('anthropic')
    mockIsPiSupportedProvider.mockReturnValue(true)
    mockResolvePiModelId.mockImplementation((_providerId: string, modelId: string) => modelId)
    mockResolveKey.mockResolvedValue({ apiKey: 'k', isBYOK: true })
    mockParseSearchProvider.mockReturnValue('none')
    mockResolveSearchKey.mockReturnValue('search-key')
    mockBuildSearchTool.mockReturnValue({ name: 'web_search' })
    mockAssertPermissionsAllowed.mockResolvedValue(undefined)
    mockBuildSimToolSpecs.mockResolvedValue([])
    mockResolveSkills.mockResolvedValue([])
    mockLoadMemory.mockResolvedValue([])
    mockAppendMemory.mockResolvedValue(undefined)
    mockRunLocal.mockResolvedValue({
      totals: {
        finalText: 'hi',
        inputTokens: 1,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: [],
        toolCalls: [],
      },
    })
    mockRunCloud.mockResolvedValue({
      totals: {
        finalText: 'done',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: [],
        toolCalls: [],
      },
      prUrl: 'https://github.com/o/r/pull/1',
      branch: 'pi/abc',
      changedFiles: ['a.ts'],
      diff: 'diff',
    })
    mockRunCloudBranch.mockResolvedValue({
      totals: {
        finalText: 'updated',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: [],
        toolCalls: [],
      },
      branch: 'feature/existing',
      changedFiles: ['b.ts'],
      diff: 'branch diff',
    })
    mockRunCloudPlan.mockResolvedValue({
      totals: {
        finalText: '# Plan\nDo it',
        inputTokens: 3,
        outputTokens: 4,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: [],
        toolCalls: [],
      },
    })
    mockRunCloudReview.mockResolvedValue({
      totals: {
        finalText: 'looks good',
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: [],
        toolCalls: [],
      },
      reviewUrl: 'https://github.com/o/r/pull/7#pullrequestreview-1',
      commentsPosted: 2,
    })
  })

  it('projects activated task secrets at the final Pi input boundary', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: 'secret-value', encryptedValue: 'ciphertext' },
      { name: 'UNUSED', plaintext: 'x', encryptedValue: 'unused-ciphertext' },
    ])
    registry.recordResolvedAtInputPath('API_KEY', 'secret-value', ['task'])
    registry.recordResolvedInputProjection(
      ['task'],
      'Use secret-value without changing Box.',
      'Use {{API_KEY}} without changing Box.'
    )
    registry.recordResolved('UNUSED', 'x')

    await handler.execute(
      ctx({ resolvedSecretTraceRegistry: registry }),
      block,
      localInputs({ task: 'Use secret-value without changing Box.' })
    )

    expect(mockRunLocal.mock.calls[0][0].task).toBe('Use {{API_KEY}} without changing Box.')
  })

  it('fails closed when task provenance is incomplete', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    registry.markIncomplete('unspecified')

    await expect(
      handler.execute(
        ctx({ resolvedSecretTraceRegistry: registry }),
        block,
        localInputs({ task: 'ordinary task' })
      )
    ).rejects.toThrow('Pi input could not be safely projected')
    expect(mockResolveKey).not.toHaveBeenCalled()
    expect(mockRunLocal).not.toHaveBeenCalled()
  })

  it('rejects an unavailable model with replacement guidance before credentials or remote setup', async () => {
    mockResolvePiModelId.mockReturnValue(undefined)

    await expect(handler.execute(ctx(), block, localInputs())).rejects.toThrow(
      /not available.*Choose a supported Pi model/
    )
    expect(mockResolveKey).not.toHaveBeenCalled()
    expect(mockRunLocal).not.toHaveBeenCalled()
    expect(mockRunCloud).not.toHaveBeenCalled()
    expect(mockRunCloudPlan).not.toHaveBeenCalled()
    expect(mockRunCloudReview).not.toHaveBeenCalled()
  })

  it('refuses a model the permission group denies before credentials or remote setup', async () => {
    mockValidateModelProvider.mockRejectedValueOnce(new MockModelNotAllowedError('claude'))

    await expect(handler.execute(ctx(), block, localInputs())).rejects.toThrow(
      MockModelNotAllowedError
    )
    expect(mockResolveKey).not.toHaveBeenCalled()
    expect(mockRunLocal).not.toHaveBeenCalled()
  })

  it('runs a retired model on its successor when Pi lists the successor', async () => {
    const successor = getModelSuccessor('claude-opus-4-1')
    expect(successor).toBeTruthy()

    const output = (await handler.execute(
      ctx(),
      block,
      localInputs({ model: 'claude-opus-4-1' })
    )) as { model: string }

    expect(output.model).toBe(successor)
  })

  it("runs a retired model on its successor's Pi stand-in when Pi does not list the successor", async () => {
    mockResolvePiModelId.mockImplementation((_providerId: string, modelId: string) =>
      modelId === 'claude-opus-5-6' ? undefined : modelId
    )

    const output = (await handler.execute(
      ctx(),
      block,
      localInputs({ model: 'claude-opus-4-1' })
    )) as { model: string }

    expect(output.model).toBe('claude-opus-5-5')
  })

  it('keeps a retired model whose successor Pi does not list, instead of failing the catalog check', async () => {
    mockResolvePiModelId.mockImplementation((_providerId: string, modelId: string) =>
      modelId === 'claude-opus-4-1' ? modelId : undefined
    )

    const output = (await handler.execute(
      ctx(),
      block,
      localInputs({ model: 'claude-opus-4-1' })
    )) as { model: string }

    expect(output.model).toBe('claude-opus-4-1')
    expect(mockValidateModelProvider).toHaveBeenCalledWith(
      'user',
      'ws',
      'claude-opus-4-1',
      expect.anything(),
      null
    )
    expect(mockNotifyDeprecatedModelUsed).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4-1', successor: null })
    )
  })

  it('adds successful Function tool cost once to a non-streaming Local Dev result', async () => {
    mockBuildSimToolSpecs.mockImplementation(
      async (
        _ctx: unknown,
        _blockId: string,
        _tools: unknown,
        functionToolCost: { total: number }
      ) => {
        functionToolCost.total += 0.125
        return []
      }
    )

    const output = (await handler.execute(ctx(), block, localInputs())) as { cost: unknown }

    expect(output.cost).toEqual({ input: 0, output: 0, toolCost: 0.125, total: 0.125 })
  })

  it('bills the cloud sandbox a Pi session ran in, even when the model is BYOK', async () => {
    // The regression this guards: the agent's own sandbox runs on Sim's provider
    // account, so a BYOK run whose model cost is zero by definition would
    // otherwise report no cost at all for tens of minutes of paid compute.
    mockRunCloud.mockImplementation(async (_params: unknown, context: PiRunContext) => {
      if (context.sandboxCost) context.sandboxCost.total += 0.0842
      return {
        totals: {
          finalText: 'done',
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turns: [],
        },
      }
    })

    const output = (await handler.execute(ctx(), block, {
      mode: 'cloud',
      task: 'do it',
      model: 'claude',
      owner: 'o',
      repo: 'r',
      githubToken: 'ghp',
    })) as { cost: unknown }

    expect(output.cost).toEqual({ input: 0, output: 0, toolCost: 0.0842, total: 0.0842 })
  })

  it('keeps the sandbox charge on a cloud session whose agent reported an error', async () => {
    // The backend returned, so the sandbox was billed and the sink holds the
    // charge — but this path throws instead of reaching buildOutput, which is
    // what would otherwise have published it.
    mockRunCloud.mockImplementation(async (_params: unknown, context: PiRunContext) => {
      if (context.sandboxCost) context.sandboxCost.total += 0.0631
      return {
        totals: {
          finalText: '',
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turns: [],
          errorMessage: 'agent gave up',
        },
      }
    })

    const error = await handler
      .execute(ctx(), block, {
        mode: 'cloud',
        task: 'do it',
        model: 'claude',
        owner: 'o',
        repo: 'r',
        githubToken: 'ghp',
      })
      .catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(Error)
    // `toolCost` is absent by design: the trusted envelope validates exactly the
    // three numeric fields it will let cross the handler boundary. `total` is
    // what the ledger bills on, and it carries the sandbox charge intact.
    expect(readTrustedExecutionCost(error)).toEqual({ input: 0, output: 0, total: 0.0631 })
  })

  it.each(['cloud', 'cloud_branch'])(
    'requires reviewer mentions and bounds maxRounds in %s',
    async (mode) => {
      const inputs = {
        mode,
        task: 'build it',
        model: 'claude',
        owner: 'o',
        repo: 'r',
        githubToken: 'ghp',
        ...(mode === 'cloud_branch' ? { targetBranch: 'feature/existing' } : {}),
        babysitMode: true,
        reviewMentions: '@greptile',
      }
      await handler.execute(ctx(), block, inputs)
      const backend = mode === 'cloud' ? mockRunCloud : mockRunCloudBranch
      expect(backend.mock.calls[0][0].babysit.maxRounds).toBe(3)

      await expect(handler.execute(ctx(), block, { ...inputs, maxRounds: '11' })).rejects.toThrow(
        /at most 10/
      )
      await expect(
        handler.execute(ctx(), block, { ...inputs, reviewMentions: ' , ' })
      ).rejects.toThrow(/requires at least one reviewer mention/)
      expect(backend).toHaveBeenCalledTimes(1)
    }
  )

  it('ignores stale Babysit fields when the Create PR toggle is off', async () => {
    await handler.execute(ctx(), block, {
      mode: 'cloud',
      task: 'build it',
      model: 'claude',
      owner: 'o',
      repo: 'r',
      githubToken: 'ghp',
      babysitMode: false,
      maxRounds: '99',
      reviewMentions: '',
      draft: true,
    })

    expect(mockRunCloud.mock.calls[0][0]).toMatchObject({ draft: true })
    expect(mockRunCloud.mock.calls[0][0]).not.toHaveProperty('babysit')
  })

  it('parses review mentions as a bounded, trimmed list', () => {
    expect(parsePiReviewMentions(' @one, , @two ')).toEqual(['@one', '@two'])
    expect(parsePiReviewMentions('')).toEqual([])
    expect(() => parsePiReviewMentions(Array.from({ length: 11 }, () => '@x').join(','))).toThrow(
      /at most 10/
    )
  })

  it.each(['0', '-1', '1.5'])('rejects invalid pull request number %s', async (pullNumber) => {
    await expect(
      handler.execute(ctx(), block, {
        mode: 'cloud_review',
        task: 'x',
        model: 'claude',
        owner: 'o',
        repo: 'r',
        githubToken: 'ghp',
        pullNumber,
      })
    ).rejects.toThrow(/pullNumber/)
  })

  it('rejects autonomous approval reviews', async () => {
    await expect(
      handler.execute(ctx(), block, {
        mode: 'cloud_review',
        task: 'x',
        model: 'claude',
        owner: 'o',
        repo: 'r',
        githubToken: 'ghp',
        pullNumber: '7',
        reviewEvent: 'APPROVE',
      })
    ).rejects.toThrow(/COMMENT or REQUEST_CHANGES/)
    expect(mockRunCloudReview).not.toHaveBeenCalled()
  })

  describe('optional web search', () => {
    it('resolves the key and builds the host tool for Local Dev', async () => {
      mockParseSearchProvider.mockReturnValue('exa')

      await handler.execute(
        ctx(),
        block,
        localInputs({ searchProvider: 'exa', searchApiKey: 'field-key' })
      )

      // No workspaceId: there is no stored-key lookup left to scope.
      expect(mockResolveSearchKey).toHaveBeenCalledWith({
        provider: 'exa',
        apiKey: 'field-key',
      })
      expect(mockBuildSearchTool).toHaveBeenCalledWith(
        expect.anything(),
        { provider: 'exa', apiKey: 'search-key' },
        'local',
        'search-key'
      )
      expect(mockRunLocal.mock.calls[0][0].search).toEqual({
        provider: 'exa',
        apiKey: 'search-key',
        tool: { name: 'web_search' },
      })
    })

    it('replays search-key normalization on the resolver-recorded projection', async () => {
      mockParseSearchProvider.mockReturnValue('exa')
      mockResolveSearchKey.mockImplementation(({ apiKey }: { apiKey?: string }) => apiKey?.trim())
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'SEARCH_KEY', plaintext: ' key\n', encryptedValue: 'ciphertext' },
      ])
      registry.recordResolvedAtInputPath('SEARCH_KEY', ' key\n', ['searchApiKey'])
      registry.recordResolvedInputProjection(['searchApiKey'], ' key\n', '{{SEARCH_KEY}}')

      await handler.execute(
        ctx({ resolvedSecretTraceRegistry: registry }),
        block,
        localInputs({ searchProvider: 'exa', searchApiKey: ' key\n' })
      )

      expect(mockBuildSearchTool).toHaveBeenCalledWith(
        expect.anything(),
        { provider: 'exa', apiKey: 'key' },
        'local',
        '{{SEARCH_KEY}}'
      )
    })

    it('passes Create PR the key without a host tool, which the sandbox could never call', async () => {
      mockParseSearchProvider.mockReturnValue('exa')

      await handler.execute(ctx(), block, {
        mode: 'cloud',
        task: 'do it',
        model: 'claude',
        owner: 'o',
        repo: 'r',
        githubToken: 'ghp',
        searchProvider: 'exa',
      })

      expect(mockBuildSearchTool).not.toHaveBeenCalled()
      expect(mockRunCloud.mock.calls[0][0].search).toEqual({
        provider: 'exa',
        apiKey: 'search-key',
      })
    })

    it('checks the tool denylist before touching the key', async () => {
      mockParseSearchProvider.mockReturnValue('exa')
      mockAssertPermissionsAllowed.mockRejectedValue(new MockToolNotAllowedError('exa_search'))

      await expect(
        handler.execute(ctx(), block, localInputs({ searchProvider: 'exa' }))
      ).rejects.toThrow(/Exa search is not allowed based on your permission group settings/)

      expect(mockResolveSearchKey).not.toHaveBeenCalled()
      expect(mockRunLocal).not.toHaveBeenCalled()
    })

    it('names the search setting when the group withholds the search integration', async () => {
      mockParseSearchProvider.mockReturnValue('exa')
      mockAssertPermissionsAllowed.mockRejectedValue(new MockIntegrationNotAllowedError('exa'))

      await expect(
        handler.execute(ctx(), block, localInputs({ searchProvider: 'exa' }))
      ).rejects.toThrow(/Set Internet Search to None or ask an admin/)
      expect(mockResolveSearchKey).not.toHaveBeenCalled()
    })

    it('fails the run before a sandbox is created when the key is missing', async () => {
      mockParseSearchProvider.mockReturnValue('exa')
      mockResolveSearchKey.mockImplementation(() => {
        throw new Error('Exa search requires your own Exa API key.')
      })

      await expect(
        handler.execute(ctx(), block, {
          mode: 'cloud',
          task: 'do it',
          model: 'claude',
          owner: 'o',
          repo: 'r',
          githubToken: 'ghp',
          searchProvider: 'exa',
        })
      ).rejects.toThrow(/requires your own Exa API key/)

      expect(mockRunCloud).not.toHaveBeenCalled()
    })
  })

  describe('GitHub in cloud modes', () => {
    const cloudInputs = (extra: Record<string, unknown> = {}) => ({
      mode: 'cloud',
      task: 'do it',
      model: 'claude',
      owner: 'o',
      repo: 'r',
      githubToken: 'ghp',
      ...extra,
    })

    beforeEach(() => {
      mockGetBlockTypesByToolName.mockImplementation((toolName: string) =>
        toolName.startsWith('github_') ? ['github', 'github_v2', 'github_v3'] : []
      )
    })

    afterEach(() => {
      mockGetBlockTypesByToolName.mockReturnValue([])
      resetEnvFlagsMock()
    })

    /** A group that denies `deniedToolId`, as the real denylist check refuses it. */
    function denyTool(deniedToolId: string): void {
      mockAssertPermissionsAllowed.mockImplementation(async ({ toolId }: { toolId?: string }) => {
        if (toolId === deniedToolId) throw new MockToolNotAllowedError(deniedToolId)
      })
    }

    it('refuses Create PR before the run when the group denies opening a PR', async () => {
      denyTool('github_create_pr')

      await expect(handler.execute(ctx(), block, cloudInputs())).rejects.toThrow(
        /Create PR uses GitHub\. Tool "github_create_pr" is not allowed/
      )
      expect(mockRunCloud).not.toHaveBeenCalled()
    })

    it('refuses Plan before the run when the allowlist leaves out GitHub', async () => {
      /** The real check throws its own error class, not the mock's, so its message reaches the run. */
      const actual = await vi.importActual<
        typeof import('@/lib/permission-groups/permission-check')
      >('@/lib/permission-groups/permission-check')
      mockAssertPermissionsAllowed.mockImplementation(actual.assertPermissionsAllowed)
      envFlagsMockFns.getAllowedIntegrationsFromEnv.mockReturnValue(['exa'])

      await expect(
        handler.execute(ctx({ workspaceId: undefined }), block, cloudInputs({ mode: 'cloud_plan' }))
      ).rejects.toThrow(/Integration "github\w*" is not allowed/)
      expect(mockRunCloudPlan).not.toHaveBeenCalled()
    })

    it('refuses Review Code before the run when the group denies submitting a review', async () => {
      denyTool('github_create_pr_review_v2')

      await expect(
        handler.execute(ctx(), block, cloudInputs({ mode: 'cloud_review', pullNumber: 7 }))
      ).rejects.toThrow(/Review Code uses GitHub/)
      expect(mockRunCloudReview).not.toHaveBeenCalled()
    })

    it('checks the Babysit tools only when Babysit Mode is on', async () => {
      denyTool('github_reply_review_thread')

      await handler.execute(ctx(), block, cloudInputs())
      expect(mockRunCloud).toHaveBeenCalledTimes(1)

      await expect(
        handler.execute(
          ctx(),
          block,
          cloudInputs({ babysitMode: true, reviewMentions: '@reviewer' })
        )
      ).rejects.toThrow(/Create PR uses GitHub/)
      expect(mockRunCloud).toHaveBeenCalledTimes(1)
    })
  })

  it('streams text when the block is selected for streaming output', async () => {
    mockBuildSimToolSpecs.mockImplementation(
      async (
        _ctx: unknown,
        _blockId: string,
        _tools: unknown,
        functionToolCost: { total: number }
      ) => {
        functionToolCost.total += 0.25
        return []
      }
    )
    mockRunLocal.mockImplementation(async (_params, runCtx) => {
      runCtx.onEvent({ type: 'text', text: 'streamed' })
      return {
        totals: {
          finalText: 'streamed',
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turns: [],
          toolCalls: [],
        },
      }
    })

    const result = (await handler.execute(
      ctx({ stream: true, selectedOutputs: ['blk'] }),
      block,
      localInputs()
    )) as StreamingExecution

    expect('stream' in result).toBe(true)

    const reader = result.stream.getReader()
    const decoder = new TextDecoder()
    let text = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value)
    }
    expect(text).toContain('streamed')
    expect(result.execution.output.content).toBe('streamed')
    expect(result.execution.output.cost).toEqual({
      input: 0,
      output: 0,
      toolCost: 0.25,
      total: 0.25,
    })
  })
})
