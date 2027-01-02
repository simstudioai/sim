import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv } from '@sim/testing'
import { permissionCheckMock } from '@sim/testing/mocks/permission-check.mock'
import { permissionGroupsResolveMockFns } from '@sim/testing/mocks/permission-groups-resolve.mock'
import Ajv from 'ajv/dist/2020'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mothershipBlockDetailSchema } from '@/lib/api/contracts/mothership-catalog'
import { type V2BlockDetail, v2BlockDetailSchema } from '@/lib/api/contracts/v2/catalog'
import { curateBlockDetail } from '@/lib/mothership/agent-cli/curation'
import { inputFormatValueSchema } from '@/lib/workflows/input-format-schema'
import { getBlock } from '@/blocks'
import { AgentBlock } from '@/blocks/blocks/agent'
import { RouterV2Block } from '@/blocks/blocks/router'
import { DEFAULT_BLOCK_MODEL, PI_DEFAULT_MODEL } from '@/providers/default-model'
import { getEvaluationModels, PROVIDER_DEFINITIONS } from '@/providers/models'

permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockImplementation(
  async () => permissionConfig.current
)

const { permissionConfig, denied } = vi.hoisted(() => ({
  permissionConfig: {
    current: null as {
      deniedTools?: string[]
      deniedModels?: string[]
      allowedModelProviders?: string[]
      defaultAgentModel?: string
    } | null,
  },
  denied: {
    current: {
      needsProjection: new Map<string, ReadonlySet<string>>(),
      fullyDenied: new Set<string>(),
    },
  },
}))

vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)

vi.mock('@/lib/integrations/tool-projection', () => ({
  resolveDeniedBlockOperations: vi.fn(() => denied.current),
}))

const viewer = { workspaceId: 'ws', userId: 'user' }

function blockDetail(): V2BlockDetail {
  return {
    id: 'slack',
    name: 'Slack',
    description: 'Messaging',
    category: 'tools',
    source: 'builtin',
    triggerAllowed: false,
    triggerCapable: false,
    triggerIds: [],
    triggers: [],
    tags: [],
    preview: false,
    operationIds: ['send', 'canvas'],
    toolIds: ['slack_send', 'slack_canvas'],
    inputSchema: [
      { id: 'operation', type: 'dropdown', options: [{ id: 'send' }, { id: 'canvas' }] },
    ],
    operationInputSchema: { send: [], canvas: [] },
    inputDefinitions: {},
    outputs: {},
    operations: {
      send: { toolId: 'slack_send', inputs: {}, outputs: {}, inputSchema: [] },
      canvas: { toolId: 'slack_canvas', inputs: {}, outputs: {}, inputSchema: [] },
    },
    tools: ['slack_send', 'slack_canvas'].map((id) => ({
      id,
      effect: 'write',
      name: id,
      description: '',
      hostedApiKey: 'none',
      params: {},
      outputs: {},
    })),
  }
}

function ok(stdout: string) {
  return { exitCode: 0, stdout, stderr: '' }
}

describe('curateBlockDetail', () => {
  beforeEach(() => {
    permissionConfig.current = null
    denied.current = { needsProjection: new Map(), fullyDenied: new Set() }
  })

  it.each(['agent', 'mothership'])(
    'publishes the %s attachment contract on demand only',
    async (id) => {
      const original = { ...blockDetail(), id, inputSchema: [{ id: 'tools', type: 'tool-input' }] }
      const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
      const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
      const field = detail.inputSchema[0]
      expect(field?.valueSchema).toMatchObject({
        type: 'array',
        items: { anyOf: expect.any(Array) },
      })
      expect(JSON.stringify(field?.valueSchema)).toContain('usageControlExpression')
      expect(JSON.stringify(field?.valueSchema)).toContain('force')
      expect(field?.toolBinding?.selectionMode).toBe(id === 'agent' ? 'explicit' : 'additive')
      expect(field?.toolBinding?.naming).toContain(
        id === 'agent' ? 'operations[operation].toolId' : 'call_integration_tool'
      )
      expect(v2BlockDetailSchema.parse(detail).inputSchema[0]).not.toHaveProperty('toolBinding')
      expect(v2BlockDetailSchema.parse(detail).inputSchema[0]).not.toHaveProperty('valueSchema')
      expect(original.inputSchema[0]).not.toHaveProperty('valueSchema')
    }
  )

  it('publishes the Evaluator metric types to the mothership without changing v2', async () => {
    const original = {
      ...blockDetail(),
      id: 'evaluator',
      inputSchema: [{ id: 'metrics', type: 'eval-input' }],
    }
    const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
    const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
    const metrics = detail.inputSchema[0]?.valueSchema?.items
    if (!metrics) throw new Error('the Evaluator metrics lost their value schema')
    const types = (metrics as { anyOf: unknown[] }).anyOf.map(
      (metric) => (metric as { properties: { type?: { const: string } } }).properties.type?.const
    )

    expect(types).toEqual(['score', 'passfail', 'label', undefined])
    expect(v2BlockDetailSchema.parse(detail).inputSchema[0]).not.toHaveProperty('valueSchema')
  })

  it.each(['start_trigger', 'api_trigger', 'input_trigger', 'human_in_the_loop'])(
    'publishes the input editor value contract for %s without changing v2',
    async (id) => {
      const original = {
        ...blockDetail(),
        id,
        inputSchema: [{ id: 'inputFormat', type: 'input-format' }],
      }
      const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
      const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
      const schema = detail.inputSchema[0]?.valueSchema
      expect(schema).toMatchObject({
        type: 'array',
        items: {
          required: ['name', 'type'],
          properties: {
            type: { enum: ['string', 'number', 'boolean', 'object', 'array', 'file[]'] },
          },
        },
      })
      expect(v2BlockDetailSchema.parse(detail).inputSchema[0]).not.toHaveProperty('valueSchema')
      if (id === 'start_trigger')
        expect(Object.keys(detail.outputs)).toEqual(['input', 'conversationId', 'files'])
      expect(
        inputFormatValueSchema.parse([{ name: 'documents', type: 'file[]', value: '[]' }])
      ).toEqual([{ name: 'documents', type: 'file[]', value: '[]' }])
    }
  )

  it('drops denied operations and their tools from a partially denied block', async () => {
    permissionConfig.current = { deniedTools: ['slack_canvas'] }
    denied.current = {
      needsProjection: new Map([['slack', new Set(['canvas'])]]),
      fullyDenied: new Set(),
    }
    const result = await curateBlockDetail(ok(JSON.stringify(blockDetail())), viewer)
    expect(result.exitCode).toBe(0)
    const curated = JSON.parse(result.stdout)
    expect(Object.keys(curated.operations)).toEqual(['send'])
    expect(curated.tools.map((tool: { id: string }) => tool.id)).toEqual(['slack_send'])
    expect(curated.operationIds).toEqual(['send'])
    expect(curated.operationInputSchema).toEqual({ send: [] })
    expect(curated.inputSchema[0].options).toEqual([{ id: 'send' }])
    expect(curated.toolIds).toEqual(['slack_send'])
  })

  it('adds canonical model hints only on the internal curated response', async () => {
    const models = Object.values(PROVIDER_DEFINITIONS)
      .flatMap((provider) => provider.models)
      .filter((model) => model.sunset?.status !== 'deprecated')
    const original = {
      ...blockDetail(),
      inputSchema: [
        {
          id: 'model',
          type: 'combobox',
          options: [...models.map((model) => ({ id: model.id })), { id: 'private-local-model' }],
        },
      ],
    }
    const publicShape = v2BlockDetailSchema.parse(original)
    expect(publicShape).toEqual(original)
    const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
    const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
    const field = detail.inputSchema[0]!
    expect(field.optionsAvailability).toContain(
      'deployment, provider credentials and model permissions'
    )
    expect(field.options).toHaveLength(original.inputSchema[0]!.options.length)
    for (const model of models) {
      const option = field.options!.find((option) => option.id === model.id)!
      expect(option.recommended).toBe(model.recommended || undefined)
      expect(option.speedOptimized).toBe(model.speedOptimized || undefined)
      expect(option.decision).toBe(model.capabilities.evaluation || undefined)
      expect(option.sunset).toEqual(model.sunset)
      expect(option).not.toHaveProperty('runnable')
      expect(option).not.toHaveProperty('pricing')
    }
    expect(field.options!.at(-1)).toEqual({ id: 'private-local-model' })
    expect(v2BlockDetailSchema.parse(detail)).toEqual(original)
  })

  it("publishes the decision questions' accepted shape as the field's value schema", async () => {
    const original = {
      ...blockDetail(),
      id: 'agent',
      inputSchema: [{ id: 'evaluationQuestions', type: 'code' }],
    }
    const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
    const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
    const accepts = new Ajv().compile(detail.inputSchema[0]?.valueSchema ?? false)

    expect(
      accepts({
        team: {
          type: 'choice',
          instructions: 'Owning team?',
          criteria: { billing: null, tech: 'Bugs' },
        },
        urgency: { type: 'score', instructions: 'How urgent?', criteria: ['low', 'high'] },
        spam: { type: 'noul', instructions: 'Is it spam?' },
      })
    ).toBe(true)
    expect(accepts({})).toBe(false)
    expect(accepts({ team: { type: 'choice', instructions: 'x', criteria: ['a', 'b'] } })).toBe(
      false
    )
    expect(accepts({ team: { type: 'choice', instructions: 'x', criteria: {} } })).toBe(false)
    expect(accepts({ urgency: { type: 'score', instructions: 'x', criteria: ['only'] } })).toBe(
      false
    )
    expect(accepts({ spam: { type: 'noul', instructions: 'x', criteria: { yes: 'y' } } })).toBe(
      false
    )
    expect(v2BlockDetailSchema.parse(detail).inputSchema[0]).not.toHaveProperty('valueSchema')
  })

  it('publishes which configuration produces each conditional output', async () => {
    const blocks = { agent: AgentBlock, router_v2: RouterV2Block }
    vi.mocked(getBlock).mockImplementation((id) => blocks[id as keyof typeof blocks])
    const decisionModels = { field: 'model', value: getEvaluationModels() }
    const read = async (id: string, outputs: Record<string, { type: string }>) => {
      const result = await curateBlockDetail(
        ok(JSON.stringify({ ...blockDetail(), id, outputs })),
        viewer
      )
      return mothershipBlockDetailSchema.parse(JSON.parse(result.stdout)).outputs
    }

    const agent = await read('agent', { answers: { type: 'json' }, content: { type: 'string' } })
    expect(agent.answers?.condition).toEqual(decisionModels)
    expect(agent.content).not.toHaveProperty('condition')

    const router = await read('router_v2', {
      reasoning: { type: 'string' },
      confidence: { type: 'number' },
    })
    expect(router.reasoning?.condition).toEqual({ ...decisionModels, not: true })
    expect(router.confidence?.condition).toEqual(decisionModels)
  })

  it('keeps an output condition that excludes an operation, unlike an operation gate', async () => {
    vi.mocked(getBlock).mockReturnValue({
      ...AgentBlock,
      outputs: {
        listed: { type: 'string', condition: { field: 'operation', value: 'send' } },
        excluded: { type: 'string', condition: { field: 'operation', value: 'send', not: true } },
      },
    })
    const outputs = { listed: { type: 'string' }, excluded: { type: 'string' } }

    const result = await curateBlockDetail(
      ok(JSON.stringify({ ...blockDetail(), outputs })),
      viewer
    )
    const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))

    expect(detail.outputs.listed).not.toHaveProperty('condition')
    expect(detail.outputs.excluded?.condition).toEqual({
      field: 'operation',
      value: 'send',
      not: true,
    })
  })

  describe("a new block's model default", () => {
    const agentWithAutoDefault = () => ({
      ...blockDetail(),
      id: 'agent',
      inputSchema: [
        {
          id: 'model',
          type: 'combobox',
          defaultValue: 'sim-auto',
          options: [{ id: 'sim-auto' }, { id: 'claude-sonnet-5-6' }, { id: 'gpt-6.2-sol' }],
        },
      ],
    })
    const defaultFor = async () => {
      const result = await curateBlockDetail(ok(JSON.stringify(agentWithAutoDefault())), viewer)
      return JSON.parse(result.stdout).inputSchema[0].defaultValue
    }

    it('stays on Auto for a viewer without a group policy', async () => {
      expect(await defaultFor()).toBe('sim-auto')
    })

    it("follows the viewer's group Agent default, as block creation does", async () => {
      permissionConfig.current = { defaultAgentModel: 'gpt-6.2-sol' }
      expect(await defaultFor()).toBe('gpt-6.2-sol')
    })

    it('drops to the declared default for a group that denies Auto', async () => {
      permissionConfig.current = { deniedModels: ['sim-auto'] }
      expect(await defaultFor()).toBe('claude-sonnet-5-6')
    })

    it("publishes the deployment's DEFAULT_MODEL where the built-in default would start", async () => {
      setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
      try {
        const selfHosted = agentWithAutoDefault()
        selfHosted.inputSchema[0].defaultValue = 'claude-sonnet-5-6'
        const result = await curateBlockDetail(ok(JSON.stringify(selfHosted)), viewer)
        expect(JSON.parse(result.stdout).inputSchema[0].defaultValue).toBe(
          'bedrock/anthropic.claude-sonnet-5-5'
        )

        permissionConfig.current = { deniedModels: ['sim-auto'] }
        expect(await defaultFor()).toBe('bedrock/anthropic.claude-sonnet-5-5')
      } finally {
        resetEnvMock()
      }
    })

    it('drops a denied block-specific default to the built-in one, not DEFAULT_MODEL', async () => {
      setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
      permissionConfig.current = { deniedModels: ['claude-sonnet-4-6'] }
      try {
        const pi = agentWithAutoDefault()
        pi.id = 'pi'
        pi.inputSchema[0].defaultValue = 'claude-sonnet-4-6'
        const result = await curateBlockDetail(ok(JSON.stringify(pi)), viewer)
        expect(JSON.parse(result.stdout).inputSchema[0].defaultValue).toBe(DEFAULT_BLOCK_MODEL)
      } finally {
        resetEnvMock()
      }
    })

    it('publishes a Pi model of the one provider the group allows', async () => {
      permissionConfig.current = { allowedModelProviders: ['openai'] }
      const pi = agentWithAutoDefault()
      pi.id = 'pi'
      pi.inputSchema[0].defaultValue = PI_DEFAULT_MODEL
      const result = await curateBlockDetail(ok(JSON.stringify(pi)), viewer)
      expect(JSON.parse(result.stdout).inputSchema[0].defaultValue).toMatch(/^gpt-/)
    })

    it('publishes no Pi default when the group allows no model Pi can run', async () => {
      permissionConfig.current = { allowedModelProviders: ['bedrock'] }
      const pi = agentWithAutoDefault()
      pi.id = 'pi'
      pi.inputSchema[0].defaultValue = PI_DEFAULT_MODEL
      const result = await curateBlockDetail(ok(JSON.stringify(pi)), viewer)
      expect(JSON.parse(result.stdout).inputSchema[0]).not.toHaveProperty('defaultValue')
    })

    it("publishes a Pi model of an allowed provider when the deployment hides Pi's own default", async () => {
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])
      try {
        const pi = agentWithAutoDefault()
        pi.id = 'pi'
        pi.inputSchema[0].defaultValue = PI_DEFAULT_MODEL
        const result = await curateBlockDetail(ok(JSON.stringify(pi)), viewer)
        expect(JSON.parse(result.stdout).inputSchema[0].defaultValue).toBe(
          PROVIDER_DEFINITIONS.openai.defaultModel
        )
      } finally {
        resetEnvFlagsMock()
      }
    })
  })

  it('applies denied operation projection before adding model hints', async () => {
    permissionConfig.current = { deniedTools: ['slack_canvas'] }
    denied.current.needsProjection.set('slack', new Set(['canvas']))
    const original = blockDetail()
    original.inputSchema.push({
      id: 'model',
      type: 'combobox',
      options: [{ id: 'claude-sonnet-5' }],
    })
    const result = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
    const detail = mothershipBlockDetailSchema.parse(JSON.parse(result.stdout))
    expect(Object.keys(detail.operations)).toEqual(['send'])
    expect(detail.inputSchema[0]!.options).toEqual([{ id: 'send' }])
    expect(detail.inputSchema[1]!.optionsAvailability).toBeDefined()
    denied.current.fullyDenied.add('slack')
    const blocked = await curateBlockDetail(ok(JSON.stringify(original)), viewer)
    expect(blocked.exitCode).toBe(1)
    expect(blocked.stdout).not.toContain('recommended')
  })

  it('refuses a fully denied block', async () => {
    permissionConfig.current = { deniedTools: ['slack_send', 'slack_canvas'] }
    denied.current = { needsProjection: new Map(), fullyDenied: new Set(['slack']) }
    const result = await curateBlockDetail(ok(JSON.stringify(blockDetail())), viewer)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('not available to you')
  })
})
