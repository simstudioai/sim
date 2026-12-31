import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Invariants of the projection layer that no schema can express.
 *
 * Each one has been a real defect: a projection handing out the registry's own
 * arrays, a hosted-key answer that ignored the deployment, an options function
 * that could leave a process-global store stubbed, and a routine registry shape
 * logged as a warning on every sweep.
 */
vi.mock('@/tools/tool-ids', () => ({ resolveToolId: (toolId: string) => toolId }))

import { projectBlockDetail } from '@/lib/catalog/projection/block-detail'
import { projectBlockSummary } from '@/lib/catalog/projection/block-summary'
import {
  AsyncOptionsFunctionError,
  projectSubBlock,
  resolveSubBlockOptions,
} from '@/lib/catalog/projection/subblock'
import { resetDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getBlockMeta } from '@/blocks/registry'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import {
  getAgentModelOptions,
  getApiKeyCondition,
  getApiKeyRequiredCondition,
} from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { SIM_AUTO_MODEL_ID } from '@/providers/models'
import { getToolMetadata } from '@/tools/metadata'
import { getToolOutputsMetadata } from '@/tools/metadata-outputs'

vi.mocked(getToolMetadata).mockImplementation((toolId: string) =>
  toolId === 'hosted_tool'
    ? ({
        id: 'hosted_tool',
        name: 'Hosted',
        description: 'Hosted.',
        hostedApiKey: 'always',
      } as unknown as ReturnType<typeof getToolMetadata>)
    : undefined
)
vi.mocked(getToolOutputsMetadata).mockReturnValue({})
vi.mocked(getBlockMeta).mockReturnValue({ tags: ['messaging'] } as unknown as ReturnType<
  typeof getBlockMeta
>)

function block(overrides: Partial<BlockConfig> & { type: string }): BlockConfig {
  return {
    name: overrides.type,
    description: 'A block.',
    category: 'tools',
    bgColor: '#000000',
    icon: (() => null) as unknown as BlockConfig['icon'],
    subBlocks: [],
    tools: { access: [] },
    inputs: {},
    outputs: {},
    ...overrides,
  } as BlockConfig
}

describe('projections never hand out registry state', () => {
  it('copies the arrays a block summary publishes', () => {
    const config = block({
      type: 'slack',
      triggers: { enabled: true, available: ['slack_webhook'] },
      tools: { access: ['slack_message'] },
    })

    const summary = projectBlockSummary(config)
    summary.triggerIds.push('injected')
    summary.toolIds.push('injected')
    summary.tags.push('injected')

    expect(config.triggers?.available).toEqual(['slack_webhook'])
    expect(config.tools?.access).toEqual(['slack_message'])
  })
})

describe('conditional requirement is published as a condition, not as required', () => {
  const field = (overrides: Partial<SubBlockConfig>): SubBlockConfig =>
    ({ id: 'apiKey', type: 'short-input', ...overrides }) as SubBlockConfig

  it('reports a required field gated by a non-operation condition as optional with requiredWhen', () => {
    const projected = projectSubBlock(
      field({ required: true, condition: { field: 'model', value: ['gpt-4o'], not: true } })
    )

    expect(projected.required).toBe(false)
    expect(projected.requiredWhen).toEqual({ field: 'model', value: ['gpt-4o'], not: true })
    expect(projected.condition).toEqual({ field: 'model', value: ['gpt-4o'], not: true })
  })

  it("publishes the agent API key as required once a model is chosen, not the field's visibility", () => {
    const projected = projectSubBlock(
      field({ required: getApiKeyRequiredCondition(), condition: getApiKeyCondition() })
    )

    expect(projected.required).toBe(false)
    expect(projected.requiredWhen).toEqual({
      field: 'model',
      value: '__no_model_selected__',
      not: true,
    })
  })

  it('resolves a condition-shaped required to optional plus the clause', () => {
    const projected = projectSubBlock(
      field({ required: () => ({ field: 'memoryType', value: 'conversation' }) })
    )

    expect(projected.required).toBe(false)
    expect(projected.requiredWhen).toEqual({ field: 'memoryType', value: 'conversation' })
  })
})

describe('model picker options', () => {
  it('marks hosted models on a resolved option list and leaves other pickers alone', () => {
    const model = projectSubBlock({
      id: 'model',
      type: 'combobox',
      options: () => [{ id: 'gpt-4o', label: 'gpt-4o' }, { id: 'my-local-model' }],
    } as unknown as SubBlockConfig)
    expect(model.options).toEqual([
      { id: 'gpt-4o', label: 'gpt-4o', hosted: true },
      { id: 'my-local-model' },
    ])

    const other = projectSubBlock({
      id: 'voice',
      type: 'dropdown',
      options: [{ id: 'gpt-4o', label: 'gpt-4o' }],
    } as unknown as SubBlockConfig)
    expect(other.options).toEqual([{ id: 'gpt-4o', label: 'gpt-4o' }])
  })
})

describe('options functions must be synchronous', () => {
  /**
   * The providers store is substituted process-wide for the duration of the
   * call, so an asynchronous options function would expose its substitute state
   * to every other caller. It fails loudly rather than degrading to no options.
   */
  it('throws rather than swallowing a thenable result', () => {
    const subBlock = {
      id: 'model',
      type: 'combobox',
      options: () => Promise.resolve([{ id: 'gpt', label: 'gpt' }]),
    } as unknown as SubBlockConfig

    expect(() => resolveSubBlockOptions(subBlock)).toThrow(AsyncOptionsFunctionError)
  })
})

describe('a field publishes the value type its block declares, never a guessed one', () => {
  const config = block({
    type: 'sheets',
    subBlocks: [
      { id: 'operation', type: 'dropdown', options: [{ id: 'read', label: 'Read' }] },
      { id: 'spreadsheetSelector', type: 'file-selector', canonicalParamId: 'spreadsheetId' },
      {
        id: 'rowLimit',
        type: 'short-input',
        condition: { field: 'operation', value: 'read' },
      },
    ] as SubBlockConfig[],
    inputs: {
      operation: { type: 'string' },
      spreadsheetId: { type: 'string' },
      rowLimit: { type: 'number' },
    },
  })
  const detail = projectBlockDetail(config, { deployment: { hostedKeys: false } })
  const field = (fields: typeof detail.inputSchema, id: string) =>
    fields.find((candidate) => candidate.id === id)

  it('joins a picker through its canonical param and an operation field through its id', () => {
    expect(field(detail.inputSchema, 'spreadsheetSelector')?.valueType).toBe('string')
    expect(field(detail.operationInputSchema.read ?? [], 'rowLimit')?.valueType).toBe('number')
  })
})

describe('a block output publishes its nested shape', () => {
  it("keeps a json output's members and an array output's element shape", () => {
    const row = { id: { type: 'string' }, data: { type: 'json', description: 'Cells' } } as const
    const declared = { ...row, internal: { type: 'string', hiddenFromDisplay: true } } as const
    const config = block({
      type: 'rows',
      outputs: {
        row: {
          type: 'json',
          description: 'One row',
          condition: { field: 'operation', value: 'get_row' },
          properties: declared,
        },
        rows: { type: 'array', items: { type: 'json', properties: declared } },
      },
    })
    expect(projectBlockDetail(config, { deployment: { hostedKeys: false } }).outputs).toEqual({
      row: {
        type: 'json',
        description: 'One row',
        properties: row,
      },
      rows: {
        type: 'array',
        items: {
          type: 'json',
          properties: row,
        },
      },
    })
  })
})

describe('model picker default', () => {
  const agentModelField = (): SubBlockConfig => ({
    id: 'model',
    type: 'combobox',
    defaultValue: DEFAULT_BLOCK_MODEL,
    options: getAgentModelOptions,
  })
  afterEach(() => {
    resetEnvFlagsMock()
    resetDeploymentShape()
  })

  it('publishes Auto as the default where the deployment offers it', () => {
    setEnvFlags({ isHosted: true })
    resetDeploymentShape()
    expect(projectSubBlock(agentModelField()).defaultValue).toBe(SIM_AUTO_MODEL_ID)
  })

  it('keeps the declared default on a self-hosted deployment', () => {
    expect(projectSubBlock(agentModelField()).defaultValue).toBe(DEFAULT_BLOCK_MODEL)
  })
})

describe('an operation no tool backs publishes the outputs it can produce', () => {
  it('lists outputs gated on that operation and ungated ones, never another operation’s', () => {
    const config = block({
      type: 'accounts',
      subBlocks: [
        {
          id: 'operation',
          type: 'dropdown',
          options: [
            { label: 'Find', id: 'find' },
            { label: 'Status', id: 'status' },
          ],
        },
      ],
      tools: { access: [] },
      outputs: {
        credentialId: {
          type: 'string',
          condition: { field: 'operation', value: ['find', 'status'] },
        },
        connected: { type: 'boolean', condition: { field: 'operation', value: 'status' } },
        email: { type: 'string', condition: { field: 'operation', value: 'status', not: true } },
        count: { type: 'number' },
      },
    })
    const { operations } = projectBlockDetail(config, { deployment: { hostedKeys: false } })
    expect(Object.keys(operations.find.outputs).sort()).toEqual(['count', 'credentialId', 'email'])
    expect(Object.keys(operations.status.outputs).sort()).toEqual([
      'connected',
      'count',
      'credentialId',
    ])
  })
})
