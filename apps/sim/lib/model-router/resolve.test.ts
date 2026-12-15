import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import {
  mothershipAgentUrlMock,
  mothershipAgentUrlMockFns,
} from '@sim/testing/mocks/mothership-agent-url.mock'
import {
  mothershipWorkerFetchMock,
  mothershipWorkerFetchMockFns,
} from '@sim/testing/mocks/mothership-worker-fetch.mock'
import {
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mothership/request/worker/fetch', () => mothershipWorkerFetchMock)
vi.mock('@/lib/mothership/server/agent-url', () => mothershipAgentUrlMock)

vi.mock('@/ee/access-control/utils/permission-check', () => permissionCheckMock)

vi.mock('@/providers/utils', () => providersUtilsMock)
vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

import {
  type AutoRoutingSignals,
  addAutoRoutingCost,
  resolveAutoModel,
  widenAutoRouting,
} from '@/lib/model-router/resolve'
import { ModelRouterRequest } from '@/lib/mothership/generated/model-router'
import type { ExecutionContext } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { getModelInputs } from '@/providers/models'

const mockFetchWorker = mothershipWorkerFetchMockFns.mockFetchWorker
const mockGetMothershipBaseURL = mothershipAgentUrlMockFns.mockGetMothershipBaseURL

const mockGetProviderFromModel = providersUtilsMockFns.mockGetProviderFromModel
const mockValidateModelProvider = permissionCheckMockFns.mockValidateModelProvider
const mockHasHostedModelKey = apiKeyByokMockFns.mockHasHostedModelKey

/** The providers the pool and fallback chain actually span, by model id. */
function providerOf(model: string): string {
  if (model.startsWith('fireworks/')) return 'fireworks'
  if (model.startsWith('claude-')) return 'anthropic'
  if (model.startsWith('gemini-')) return 'google'
  if (model.startsWith('gpt-')) return 'openai'
  throw new Error(`unknown model ${model}`)
}

/** A free payer, refused Sim's hosted keys, holding BYOK keys for only these providers. */
function freePayerWithKeysFor(...providers: string[]) {
  mockHasHostedModelKey.mockImplementation(async (provider: string) => providers.includes(provider))
}

setEnvFlags({ isHosted: true })
envFlagsMockFns.getCostMultiplier.mockReturnValue(2)
setEnv({ COPILOT_API_KEY: 'test-copilot-key' })
afterAll(() => {
  resetEnvFlagsMock()
  resetEnvMock()
})

const ctx = {
  userId: 'user-1',
  workspaceId: 'ws-1',
  workflowId: 'wf-1',
  executionId: 'exec-1',
  resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
} as unknown as ExecutionContext

/** Distinct-by-default signals so the module-level decision cache never collides across tests. */
let signalSeq = 0
function makeSignals(overrides: Partial<AutoRoutingSignals> = {}): AutoRoutingSignals {
  return {
    systemPrompt: `analyze the quarterly report ${++signalSeq}`,
    lastMessage: 'here is the data to reconcile against the ledger',
    messageCount: 1,
    toolNames: ['exa_search'],
    mediaKind: 'none',
    hasResponseFormat: false,
    approxInputTokens: 5000,
    ...overrides,
  }
}

function routerResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: () => Promise.resolve(body) }
}

describe('addAutoRoutingCost', () => {
  it('adds a billable routing call to a settled provider cost', () => {
    expect(addAutoRoutingCost({ input: 0.001, output: 0.002, total: 0.003 }, 0.0005)).toEqual({
      input: 0.001,
      output: 0.002,
      routing: 0.0005,
      total: 0.0035,
    })
  })
})

describe('resolveAutoModel', () => {
  beforeEach(() => {
    mockGetMothershipBaseURL.mockResolvedValue('https://copilot.test')
    mockValidateModelProvider.mockResolvedValue(undefined)
    mockGetProviderFromModel.mockImplementation(providerOf)
    mockHasHostedModelKey.mockResolvedValue(true)
  })

  it('never crosses media kinds when walking down from a denied tier', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '3' }))
    // gpt-6.2-sol denied; the file column must drop to sonnet, never to a
    // Fireworks model that cannot accept the attachment at all.
    mockValidateModelProvider.mockImplementation(async (_u, _w, model: string) => {
      if (model === 'gpt-6.2-sol') throw new Error('provider blocked')
    })

    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals({ mediaKind: 'file' }),
      fallbackModel: 'claude-sonnet-5',
    })

    expect(result.model).toBe('claude-sonnet-5-5')
    expect(result.tier).toBe('3')
  })

  it.each(['1', '2', '3'] as const)(
    'routes audio and video at tier %s to a model that can watch and hear them',
    async (choice) => {
      mockFetchWorker.mockResolvedValue(routerResponse({ choice }))

      const result = await resolveAutoModel({
        ctx,
        blockId: 'b1',
        signals: makeSignals({ mediaKind: 'media' }),
        fallbackModel: 'claude-sonnet-5',
      })

      expect(result.tier).toBe(choice)
      expect(getModelInputs(result.model)).toEqual(expect.arrayContaining(['audio', 'video']))
      // Every other provider in the pool and fallback chain would refuse the video.
      expect(result.backups).toEqual([])
    }
  )

  it('falls back only to a model that can watch and hear the attachment', async () => {
    mockFetchWorker.mockRejectedValue(new Error('timeout'))

    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals({ mediaKind: 'media' }),
      fallbackModel: 'caller-fallback',
    })

    // The deployment default is Claude, which cannot read video; Google's default can.
    expect(result).toMatchObject({ model: 'gemini-3.8-flash', decidedBy: 'fallback' })
  })

  it('uses the router choice and applies the cost multiplier when billable', async () => {
    mockFetchWorker.mockResolvedValue(
      routerResponse({
        choice: '2',
        decidedBy: 'llm',
        usage: {
          model: 'claude-haiku-5-5',
          inputTokens: 900,
          cachedInputTokens: 0,
          outputTokens: 2,
          cost: 0.001,
        },
        billable: true,
      })
    )
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    expect(result.model).toBe('fireworks/glm-5.3')
    expect(result.tier).toBe('2')
    expect(result.decidedBy).toBe('llm')
    expect(result.billableRoutingCost).toBeCloseTo(0.002)
  })

  it('sends a request body the worker contract accepts', async () => {
    // The worker answers 400 to a body its contract rejects, e.g. a tier id outside its alphabet.
    mockFetchWorker.mockResolvedValue(routerResponse(null, false, 503))
    await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    const init = mockFetchWorker.mock.lastCall?.[1] as RequestInit | undefined
    const parsed = ModelRouterRequest.safeParse(JSON.parse(String(init?.body)))
    expect(parsed.error).toBeUndefined()
    expect(parsed.data?.candidates.map((c) => c.id)).toEqual(['1', '2', '3'])
  })

  it('does not bill when the response omits billable (fail-safe)', async () => {
    mockFetchWorker.mockResolvedValue(
      routerResponse({
        choice: '1',
        usage: {
          model: 'claude-haiku-5-5',
          inputTokens: 900,
          cachedInputTokens: 0,
          outputTokens: 2,
          cost: 0.001,
        },
      })
    )
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    expect(result.model).toBe('fireworks/glm-5.3')
    expect(result.billableRoutingCost).toBe(0)
  })

  it('falls back to the default model when the router call fails', async () => {
    mockFetchWorker.mockRejectedValue(new Error('timeout'))
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'caller-fallback',
    })
    expect(result.model).toBe(DEFAULT_BLOCK_MODEL)
    expect(result.decidedBy).toBe('fallback')
  })

  it('falls back when every pool model is denied by workspace permissions', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    mockValidateModelProvider.mockImplementation(async (_userId, _workspaceId, model) => {
      if (model !== 'sim-auto') throw new Error('provider blocked')
    })
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'caller-fallback',
    })
    // Nothing is usable, so the caller's own fallback runs and reports the refusal itself.
    expect(result.model).toBe('caller-fallback')
    expect(result.decidedBy).toBe('fallback')
    expect(result.backups).toEqual([])
  })

  it('refuses a denied sim-auto instead of running a pool or fallback model', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    const denied = new Error('Model sim-auto is not allowed')
    mockValidateModelProvider.mockImplementation(async (_userId, _workspaceId, model) => {
      if (model === 'sim-auto') throw denied
    })

    await expect(
      resolveAutoModel({
        ctx,
        blockId: 'b1',
        signals: makeSignals(),
        fallbackModel: 'claude-sonnet-5',
      })
    ).rejects.toBe(denied)
    expect(mockFetchWorker).not.toHaveBeenCalled()

    setEnvFlags({ isHosted: false })
    try {
      await expect(
        resolveAutoModel({
          ctx,
          blockId: 'b1',
          signals: makeSignals(),
          fallbackModel: 'claude-sonnet-5',
        })
      ).rejects.toBe(denied)
    } finally {
      setEnvFlags({ isHosted: true })
    }
  })
  it('backs a routed model with one on another provider', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    // Every text candidate is on Fireworks, so the backup must leave it.
    expect(result.model).toBe('fireworks/glm-5.3')
    expect(result.backups).toEqual(['claude-sonnet-5-5'])
  })

  it('skips a backup this run cannot serve', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    freePayerWithKeysFor('fireworks', 'openai')
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    expect(result.model).toBe('fireworks/glm-5.3')
    expect(result.backups).toEqual(['gpt-6-luna'])
  })

  it('routes a payer without a Fireworks key to a model they hold a key for, without routing', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '2' }))
    freePayerWithKeysFor('openai')
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    // Nothing in the text column is servable, so the router's answer could not be used.
    expect(mockFetchWorker).not.toHaveBeenCalled()
    expect(result.model).toBe('gpt-6-luna')
    expect(result.decidedBy).toBe('fallback')
    expect(result.backups).toEqual([])
  })

  it('serves the next pool candidate of a tier when the first is not permitted', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '3' }))
    mockValidateModelProvider.mockImplementation(async (_u, _w, model: string) => {
      if (model === 'fireworks/kimi-k3.1-pro') throw new Error('model denied')
    })
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'claude-sonnet-5',
    })
    expect(result.model).toBe('fireworks/kimi-k3')
    expect(result.tier).toBe('3')
  })

  it("on a self-hosted deployment runs the caller's fallback model, without routing or backups", async () => {
    setEnvFlags({ isHosted: false })
    try {
      const result = await resolveAutoModel({
        ctx,
        blockId: 'b1',
        signals: makeSignals(),
        fallbackModel: 'caller-fallback',
      })
      // The block's only key is the one its API Key field asks for: the default model's.
      expect(mockFetchWorker).not.toHaveBeenCalled()
      expect(mockHasHostedModelKey).not.toHaveBeenCalled()
      expect(result).toMatchObject({ model: 'caller-fallback', decidedBy: 'fallback', backups: [] })
    } finally {
      setEnvFlags({ isHosted: true })
    }
  })
  it('keeps the routed model when its key check fails instead of dropping to the fallback', async () => {
    // A database blip, or a payer balance that cannot be read, is not a missing key.
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    mockHasHostedModelKey.mockRejectedValue(new Error('connection terminated'))
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals(),
      fallbackModel: 'caller-fallback',
    })
    expect(result).toMatchObject({ model: 'fireworks/glm-5.3', decidedBy: 'llm' })
  })

  it('routes up the column when nothing at or below the chosen tier is servable', async () => {
    // Gemini (image tier 1) is denied, so a tier-1 image task takes the Kimi tier above it.
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '1' }))
    mockValidateModelProvider.mockImplementation(async (_u, _w, model: string) => {
      if (model === 'gemini-3.8-flash') throw new Error('model denied')
    })
    const result = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals({ mediaKind: 'image' }),
      fallbackModel: 'caller-fallback',
    })
    expect(result).toMatchObject({ model: 'fireworks/kimi-k3.1-pro', tier: '1', decidedBy: 'llm' })
  })
})

describe('widenAutoRouting', () => {
  beforeEach(() => {
    mockGetMothershipBaseURL.mockResolvedValue('https://copilot.test')
    mockValidateModelProvider.mockResolvedValue(undefined)
    mockGetProviderFromModel.mockImplementation(providerOf)
    mockHasHostedModelKey.mockResolvedValue(true)
  })

  it('moves a text turn whose memory replays a video to the media column at the same tier', async () => {
    mockFetchWorker.mockResolvedValue(routerResponse({ choice: '2' }))
    const routing = await resolveAutoModel({
      ctx,
      blockId: 'b1',
      signals: makeSignals({ mediaKind: 'none' }),
      fallbackModel: 'claude-sonnet-5',
    })
    expect(routing.model).toBe('fireworks/glm-5.3')

    const widened = await widenAutoRouting({
      ctx,
      routing,
      routedKind: 'none',
      mediaKind: 'media',
      fallbackModel: 'claude-sonnet-5',
    })

    expect(widened).toMatchObject({ model: 'gemini-4-hydrogen', tier: '2', decidedBy: 'llm' })
    expect(widened.backups).toEqual([])
    expect(mockFetchWorker).toHaveBeenCalledTimes(1)
  })
})
