import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { toolsUtilsMock, toolsUtilsMockFns } from '@sim/testing/mocks/blocks.mock'
import {
  integrationsAvailabilityMock,
  integrationsAvailabilityMockFns,
} from '@sim/testing/mocks/integrations-availability.mock'
import { providersUtilsMock } from '@sim/testing/mocks/providers-utils.mock'
import { tableServiceMock, tableServiceMockFns } from '@sim/testing/mocks/table-service.mock'
import type { WorkflowState } from '@sim/workflow-types/workflow'
import type { Mock } from 'vitest'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoGeneratorV3Block } from '@/blocks/blocks/video_generator'
import { getBlock } from '@/blocks/registry'
import { normalizeConditionRouterIds } from './builders'

const {
  mockValidateSelectorIds,
  mockGetModelOptions,
  mockGetPiModelOptions,
  mockGetCustomToolById,
  mockGetSkillById,
} = vi.hoisted(() => ({
  mockValidateSelectorIds: vi.fn(),
  mockGetModelOptions: vi.fn(() => []),
  mockGetPiModelOptions: vi.fn(() => []),
  mockGetCustomToolById: vi.fn(),
  mockGetSkillById: vi.fn(),
}))

const conditionBlockConfig = {
  type: 'condition',
  name: 'Condition',
  outputs: {},
  subBlocks: [{ id: 'conditions', type: 'condition-input' }],
}

const oauthBlockConfig = {
  type: 'slack',
  name: 'Slack',
  outputs: {},
  subBlocks: [{ id: 'credential', type: 'oauth-input' }],
  tools: { access: ['slack_message'] },
}

const tableBlockConfig = {
  type: 'table',
  name: 'Table',
  outputs: {},
  subBlocks: [
    {
      id: 'operation',
      type: 'dropdown',
      options: [
        { label: 'Query Rows', id: 'query_rows' },
        { label: 'Insert Row', id: 'insert_row' },
      ],
    },
  ],
  tools: {
    access: ['table_query_rows', 'table_insert_row'],
    config: {
      tool: (params: Record<string, unknown>) =>
        params.operation === 'insert_row' ? 'table_insert_row' : 'table_query_rows',
    },
  },
}

const routerBlockConfig = {
  type: 'router_v2',
  name: 'Router',
  outputs: {},
  subBlocks: [
    { id: 'routes', type: 'router-input' },
    { id: 'model', type: 'combobox', options: mockGetModelOptions },
  ],
}

const evaluatorBlockConfig = {
  type: 'evaluator',
  name: 'Evaluator',
  outputs: {},
  subBlocks: [{ id: 'metrics', type: 'eval-input' }],
}

const agentBlockConfig = {
  type: 'agent',
  name: 'Agent',
  outputs: {},
  subBlocks: [
    { id: 'model', type: 'combobox', options: mockGetModelOptions },
    { id: 'tools', type: 'tool-input' },
    { id: 'skills', type: 'skill-input' },
    { id: 'evaluationQuestions', type: 'code', language: 'json' },
  ],
}

const piBlockConfig = {
  type: 'pi',
  name: 'Pi Coding Agent',
  outputs: {},
  subBlocks: [
    { id: 'mode', type: 'dropdown' },
    { id: 'model', type: 'combobox', options: mockGetPiModelOptions },
    { id: 'apiKey', type: 'short-input' },
  ],
  tools: { access: [] },
}

const huggingfaceBlockConfig = {
  type: 'huggingface',
  name: 'HuggingFace',
  outputs: {},
  subBlocks: [{ id: 'model', type: 'short-input' }],
}

const knowledgeBlockConfig = {
  type: 'knowledge',
  name: 'Knowledge',
  outputs: {},
  subBlocks: [
    { id: 'knowledgeBaseId', type: 'knowledge-base-selector' },
    { id: 'tagFilters', type: 'knowledge-tag-filters' },
    { id: 'documentTags', type: 'document-tag-entry' },
  ],
}

const canonicalCredBlockConfig = {
  type: 'canonicalcred',
  name: 'CanonicalCred',
  outputs: {},
  subBlocks: [
    { id: 'credential', type: 'oauth-input', canonicalParamId: 'cred', mode: 'basic' },
    { id: 'manualCredential', type: 'short-input', canonicalParamId: 'cred', mode: 'advanced' },
  ],
}

// Mirrors webflow: the action pair and the trigger field share the canonical param siteId.
const dualSurfaceBlockConfig = {
  type: 'dualsurface',
  name: 'DualSurface',
  outputs: {},
  subBlocks: [
    { id: 'siteSelector', type: 'project-selector', canonicalParamId: 'siteId', mode: 'basic' },
    { id: 'manualSiteId', type: 'short-input', canonicalParamId: 'siteId', mode: 'advanced' },
    { id: 'triggerSiteId', type: 'short-input', canonicalParamId: 'siteId', mode: 'trigger' },
  ],
}

// Mirrors video_generator_v3: routes provider -> tool; only video_falai has hosting.
const videoBlockConfig = {
  type: 'video_generator_v3',
  name: 'Video Generator',
  outputs: {},
  subBlocks: [{ id: 'provider', type: 'dropdown' }],
  tools: {
    access: ['video_runway', 'video_falai'],
    config: {
      tool: (params: Record<string, unknown>) =>
        params.provider === 'falai' ? 'video_falai' : 'video_runway',
    },
  },
}

// A hosted block whose tool's managed key param is NOT named 'apiKey'.
const customKeyBlockConfig = {
  type: 'custom_key_block',
  name: 'Custom Key Block',
  outputs: {},
  subBlocks: [{ id: 'serviceKey', type: 'short-input' }],
  tools: { access: ['custom_key_tool'], config: { tool: () => 'custom_key_tool' } },
}

// Single tool with a per-provider `enabled` gate (mirrors image_generate, falai-only hosting).
const imageBlockConfig = {
  type: 'image_generator_v2',
  name: 'Image Generator',
  outputs: {},
  subBlocks: [{ id: 'provider', type: 'dropdown' }],
  tools: { access: ['image_generate'], config: { tool: () => 'image_generate' } },
}

// Tool whose hosting.enabled predicate throws — used to assert fail-toward-strip behavior.
const throwGateBlockConfig = {
  type: 'throw_gate_block',
  name: 'Throw Gate Block',
  outputs: {},
  subBlocks: [{ id: 'provider', type: 'dropdown' }],
  tools: { access: ['throw_gate_tool'], config: { tool: () => 'throw_gate_tool' } },
}

const genericWebhookBlockConfig = {
  type: 'generic_webhook',
  name: 'Webhook',
  category: 'triggers',
  outputs: {},
  subBlocks: [
    { id: 'webhookUrlDisplay', type: 'short-input', readOnly: true, useWebhookUrl: true },
    { id: 'requireAuth', type: 'switch' },
  ],
}

const mothershipBlockConfig = {
  type: 'mothership',
  name: 'Sim Chat',
  outputs: {},
  subBlocks: [
    { id: 'prompt', type: 'long-input' },
    { id: 'secretScope', type: 'dropdown', hideFromCopilot: true },
    { id: 'mountedSecrets', type: 'dropdown', hideFromCopilot: true },
  ],
}

// Mirrors table_v2: a JSON-language code field beside a plain code field.
const jsonCodeBlockConfig = {
  type: 'json_code_block',
  name: 'JSON Code Block',
  outputs: {},
  subBlocks: [
    { id: 'filter', type: 'code', language: 'json' },
    { id: 'script', type: 'code' },
  ],
}

// Block whose tool selector throws — should fall back to scanning access tools (video_falai).
const throwSelectorBlockConfig = {
  type: 'throw_selector_block',
  name: 'Throw Selector Block',
  outputs: {},
  subBlocks: [{ id: 'provider', type: 'dropdown' }],
  tools: {
    access: ['video_falai'],
    config: {
      tool: () => {
        throw new Error('selector boom')
      },
    },
  },
}

// Tool registry stand-in for the hosted-tool tests.
const toolsByIdMock: Record<string, unknown> = {
  video_falai: { id: 'video_falai', hosting: { apiKeyParam: 'apiKey' } },
  video_runway: { id: 'video_runway' },
  custom_key_tool: { id: 'custom_key_tool', hosting: { apiKeyParam: 'serviceKey' } },
  image_generate: {
    id: 'image_generate',
    hosting: {
      apiKeyParam: 'apiKey',
      enabled: (p: Record<string, unknown>) => p.provider === 'falai',
    },
  },
  throw_gate_tool: {
    id: 'throw_gate_tool',
    hosting: {
      apiKeyParam: 'apiKey',
      enabled: () => {
        throw new Error('boom')
      },
    },
  },
}

const blockConfigsByType: Record<string, unknown> = {
  condition: conditionBlockConfig,
  slack: oauthBlockConfig,
  table: tableBlockConfig,
  router_v2: routerBlockConfig,
  evaluator: evaluatorBlockConfig,
  agent: agentBlockConfig,
  pi: piBlockConfig,
  huggingface: huggingfaceBlockConfig,
  knowledge: knowledgeBlockConfig,
  canonicalcred: canonicalCredBlockConfig,
  dualsurface: dualSurfaceBlockConfig,
  video_generator_v3: videoBlockConfig,
  custom_key_block: customKeyBlockConfig,
  image_generator_v2: imageBlockConfig,
  throw_gate_block: throwGateBlockConfig,
  throw_selector_block: throwSelectorBlockConfig,
  generic_webhook: genericWebhookBlockConfig,
  mothership: mothershipBlockConfig,
  json_code_block: jsonCodeBlockConfig,
}

vi.mock('@/blocks/utils', () => ({
  getModelOptions: mockGetModelOptions,
  getAgentModelOptions: () => [],
  MODEL_OPTION_SOURCES: new Map([
    [mockGetModelOptions, { auto: false }],
    [mockGetPiModelOptions, { auto: false, runsOnPi: true }],
  ]),
}))

vi.mock('@/tools/utils', () => toolsUtilsMock)

vi.mock('@/lib/workflows/editing/selector-validator', () => ({
  validateSelectorIds: mockValidateSelectorIds,
}))

vi.mock('@/lib/workflows/custom-tools/operations', () => ({
  getCustomToolById: mockGetCustomToolById,
}))

vi.mock('@/lib/workflows/skills/operations', () => ({
  getSkillById: mockGetSkillById,
}))

vi.mock('@/lib/table/service', () => tableServiceMock)

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)

import { buildWorkflowLintReport } from '@/lib/workflows/editing/lint-report'
import * as providerModels from '@/providers/models'
import {
  collectUnresolvedAgentToolReferences,
  collectUnresolvedReferences,
  preValidateCredentialInputs,
  validateInputsForBlock,
  validateValueForSubBlockType,
} from './validation'

const { mockGetTool } = toolsUtilsMockFns
const mockIsIntegrationDeploymentAvailable =
  integrationsAvailabilityMockFns.mockIsIntegrationDeploymentAvailableForVisibility
mockGetTool.mockReturnValue(undefined)

tableServiceMockFns.mockGetTableById.mockResolvedValue(null)

const mockGetBlock = getBlock as Mock
mockGetBlock.mockImplementation((type: string) => blockConfigsByType[type])

const CTX = { userId: 'user-1', workspaceId: 'workspace-1' }

afterAll(resetEnvFlagsMock)

beforeEach(() => {
  mockIsIntegrationDeploymentAvailable.mockReturnValue(true)
})

describe('validateInputsForBlock', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: [] })
  })

  it('validates every value in a multi-select dropdown array', () => {
    const config = {
      id: 'eventTypes',
      type: 'dropdown' as const,
      multiSelect: true,
      required: true,
      options: [
        { id: 'created', label: 'Created' },
        { id: 'updated', label: 'Updated' },
      ],
    }
    expect(
      validateValueForSubBlockType(
        config,
        ['created', 'updated'],
        'eventTypes',
        'quickbooks',
        'quickbooks-1'
      ).valid
    ).toBe(true)
    expect(
      validateValueForSubBlockType(
        config,
        ['created', 'deleted'],
        'eventTypes',
        'quickbooks',
        'quickbooks-1'
      ).valid
    ).toBe(false)
    expect(
      validateValueForSubBlockType(config, [], 'eventTypes', 'quickbooks', 'quickbooks-1').valid
    ).toBe(false)
  })

  describe('file-upload values', () => {
    const multiple = { id: 'attachmentFiles', type: 'file-upload' as const, multiple: true }
    const single = { id: 'file', type: 'file-upload' as const }
    const stored = {
      id: 'wf_a',
      name: 'brief.txt',
      path: '/api/files/serve/workspace%2Fws%2Fbrief.txt?context=workspace',
      key: 'workspace/ws/brief.txt',
      size: 12,
      type: 'text/plain',
    }
    const validate = (config: typeof multiple | typeof single, value: unknown) =>
      validateValueForSubBlockType(config, value, config.id, 'agent', 'agent-1')

    it('stores a multi-file field as the list of file objects the editor writes', () => {
      const files = [stored, { ...stored, id: 'wf_b', name: 'notes.txt' }]
      expect(validate(multiple, files)).toEqual({ valid: true, value: files })
    })

    it('clears a multi-file field given an empty list, as removing its last file does', () => {
      expect(validate(multiple, [])).toEqual({ valid: true, value: null })
    })

    it('names the entry of a multi-file list that is not a stored file', () => {
      const result = validate(multiple, [stored, { name: 'notes.txt' }])
      expect(result.valid).toBe(false)
      expect(result.error?.error).toContain('attachmentFiles[1]')
      expect(validate(multiple, [stored, 'brief.txt']).valid).toBe(false)
    })

    it('keeps a single-file field to one file object', () => {
      expect(validate(single, stored)).toEqual({ valid: true, value: stored })
      expect(validate(single, [stored]).valid).toBe(false)
      expect(validate(single, []).valid).toBe(false)
    })
  })

  describe('canonical param names', () => {
    it('writes a canonical name into the member it is stored in, as the catalog names it', () => {
      const result = validateInputsForBlock('canonicalcred', { cred: 'cred_1' }, 'cred-1')

      expect(result.errors).toEqual([])
      expect(result.validInputs).toEqual({ manualCredential: 'cred_1' })
    })

    it('refuses a canonical name beside one of its own members', () => {
      const result = validateInputsForBlock(
        'canonicalcred',
        { cred: 'cred_1', credential: 'cred_2' },
        'cred-1'
      )

      expect(result.validInputs).toEqual({ credential: 'cred_2' })
      expect(result.errors).toEqual([
        expect.objectContaining({
          field: 'cred',
          error:
            '"cred" is the shared name of "credential" (basic mode) and "manualCredential" (advanced mode), and this edit also sets "credential": set one of them, not both',
        }),
      ])
    })

    it("writes a canonical name on a trigger-mode block into the trigger's member, not a dormant action one", () => {
      const trigger = validateInputsForBlock(
        'dualsurface',
        { siteId: 'site_1' },
        'b',
        {},
        false,
        true
      )
      const action = validateInputsForBlock('dualsurface', { siteId: 'site_1' }, 'b')

      expect(trigger.errors).toEqual([])
      expect(trigger.validInputs).toEqual({ triggerSiteId: 'site_1' })
      expect(action.validInputs).toEqual({ manualSiteId: 'site_1' })
    })

    it('still names a key that is neither a field nor a canonical param as unknown', () => {
      const result = validateInputsForBlock('canonicalcred', { credKey: 'cred_1' }, 'cred-1')

      expect(result.errors).toEqual([
        expect.objectContaining({
          field: 'credKey',
          error: 'Unknown input field "credKey" for block type "canonicalcred"',
        }),
      ])
    })
  })

  it('stores input-format rows with legacy or aliased types unchanged', () => {
    const rows = [
      { name: 'payload', type: 'json' },
      { name: 'title', type: 'short-input' },
      { name: 'message' },
    ]
    expect(
      validateValueForSubBlockType(
        { id: 'inputFormat', type: 'input-format' },
        rows,
        'inputFormat',
        'start_trigger',
        'start-1'
      )
    ).toEqual({
      valid: true,
      value: [
        { name: 'payload', type: 'json' },
        { name: 'title', type: 'short-input' },
        { name: 'message' },
      ],
    })
  })

  describe('model-fallback-list', () => {
    const config = { id: 'fallbackModels', type: 'model-fallback-list' as const }
    const validate = (value: unknown) =>
      validateValueForSubBlockType(config, value, 'fallbackModels', 'agent', 'agent-1')

    it('accepts known models with env-var-referenced keys and fills missing row ids', () => {
      const result = validate([
        { id: 'row-1', model: ' claude-sonnet-5 ' },
        { model: 'openrouter/anthropic/claude', apiKey: '{{OPENROUTER_API_KEY}}' },
      ])
      expect(result.valid).toBe(true)
      const rows = (result as { value: Array<{ id: string; model: string; apiKey?: string }> })
        .value
      expect(rows[0]).toEqual({ id: 'row-1', model: 'claude-sonnet-5' })
      expect(rows[1].id).toEqual(expect.any(String))
      expect(rows[1]).toMatchObject({
        model: 'openrouter/anthropic/claude',
        apiKey: '{{OPENROUTER_API_KEY}}',
      })
    })

    it('refuses a raw key rather than repairing it', () => {
      const result = validate([{ model: 'claude-sonnet-5', apiKey: 'sk-live-raw' }])
      expect(result.valid).toBe(false)
      expect((result as { error: { error: string } }).error.error).toContain(
        'apiKey must be a whole {{ENV_VAR}} reference'
      )
    })

    it('refuses sim-auto, evaluation models, unknown models, missing models, and non-arrays', () => {
      expect(validate([{ model: 'sim-auto' }]).valid).toBe(false)
      expect(validate([{ model: 'jev-latest' }]).valid).toBe(false)
      // An unclaimed Ollama-shaped name is a possible local model wherever Ollama is reachable.
      setEnvFlags({ isHosted: true })
      try {
        expect(validate([{ model: 'definitely-not-a-model-9000' }]).valid).toBe(false)
      } finally {
        setEnvFlags({ isHosted: false })
      }
      expect(validate([{ apiKey: '{{KEY}}' }]).valid).toBe(false)
      expect(validate({ model: 'claude-sonnet-5' }).valid).toBe(false)
    })

    it('refuses more rows than the cap', () => {
      const rows = Array.from({ length: 6 }, () => ({ model: 'claude-sonnet-5' }))
      const result = validate(rows)
      expect(result.valid).toBe(false)
      expect((result as { error: { error: string } }).error.error).toContain('at most 5')
    })
  })

  it('rejects non-array condition-input values', () => {
    const result = validateInputsForBlock('condition', { conditions: 'not-json' }, 'condition-1')

    expect(result.validInputs.conditions).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('expected a JSON array')
  })

  it.each([
    ['a JSON string', JSON.stringify([{ title: 'Billing', value: 'Invoices and payments' }])],
    [
      'a raw array with optional ids',
      [
        { id: 'r-1', title: 'Billing', value: 'Invoices and payments' },
        { title: 'Other', value: 'Everything else' },
      ],
    ],
  ])('accepts router routes shaped {id?, title, value} given as %s', (_label, routes) => {
    const result = validateInputsForBlock('router_v2', { routes }, 'router-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.routes).toEqual(routes)
  })

  it('refuses a typed Evaluator metric that would hide an output, and keeps saved range metrics', () => {
    const legacy = { id: 'm-1', name: 'cost', range: { min: 1, max: 5 } }
    const typed = { name: 'Results', type: 'passfail' }

    const refused = validateInputsForBlock('evaluator', { metrics: [legacy, typed] }, 'eval-1')
    const kept = validateInputsForBlock('evaluator', { metrics: [legacy] }, 'eval-1')

    expect(refused.errors[0]?.error).toContain(
      'metrics[1]: This name is an Evaluator output; choose another metric name'
    )
    expect(kept.errors).toHaveLength(0)
    expect(kept.validInputs.metrics).toEqual([legacy])
  })

  it('accepts a persisted branch key on condition and router rows', () => {
    const conditions = [
      { id: 'c-if', title: 'if', value: 'true', key: 'isVip' },
      { id: 'c-else', title: 'else', value: '', key: 'otherwise' },
    ]
    const routes = [{ id: 'r-1', title: 'Billing', value: 'Invoices', key: 'billing' }]
    const condition = validateInputsForBlock('condition', { conditions }, 'condition-1')
    const router = validateInputsForBlock('router_v2', { routes }, 'router-1')

    expect(condition.errors).toHaveLength(0)
    expect(condition.validInputs.conditions).toEqual(conditions)
    expect(router.errors).toHaveLength(0)
    expect(router.validInputs.routes).toEqual(routes)
  })

  it('does not name a branch key as unknown when a route value is missing', () => {
    const result = validateInputsForBlock(
      'router_v2',
      { routes: [{ id: 'r-1', title: 'Billing', key: 'billing' }] },
      'router-1'
    )

    expect(result.errors[0]?.error).toBe(
      'Invalid route at index 0: missing "value" — a route is {id?, title, value}; "value" holds the description the model reads'
    )
  })

  /**
   * The runtime shows the model each route's `value` as its description. A
   * route stored as `{title, description}` reads as having no description, so
   * every request falls through to route 1 — silently, unless the key is named.
   */
  it('rejects a router route that carries its description under an unknown key', () => {
    const result = validateInputsForBlock(
      'router_v2',
      {
        routes: [
          { id: 'r-1', title: 'Billing', value: 'Invoices and payments' },
          { id: 'r-2', title: 'Support', description: 'Help requests' },
        ],
      },
      'router-1'
    )

    expect(result.validInputs.routes).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'router-1', field: 'routes' })
    expect(result.errors[0]?.error).toBe(
      'Invalid route at index 1: missing "value", unknown key "description" — a route is {id?, title, value}; "value" holds the description the model reads'
    )
  })

  it.each([
    ['an empty value', [{ title: 'Billing', value: '' }], '"value" must be a non-empty string'],
    ['a missing title', [{ value: 'Invoices' }], '"title" must be a non-empty string'],
    ['a non-object entry', ['Billing'], 'expected an object'],
  ])('rejects router routes with %s', (_label, routes, message) => {
    const result = validateInputsForBlock('router_v2', { routes }, 'router-1')

    expect(result.validInputs.routes).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('Invalid route at index 0')
    expect(result.errors[0]?.error).toContain(message)
  })

  it('tolerates editor UI state beside a complete route so stored routes round-trip', () => {
    const routes = [
      { id: 'r-1', title: 'Billing', value: 'Invoices', showTags: false, cursorPosition: 0 },
    ]
    const result = validateInputsForBlock('router_v2', { routes }, 'router-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.routes).toEqual(routes)
  })

  // Without this guard, normalizeArrayWithIds coerces any unparseable value to [], which the
  // write path then persists as "[]" -- silently destroying a tag filter the user configured.
  it.each([
    ['a double-encoded JSON string', JSON.stringify(JSON.stringify([{ tagName: 'Department' }]))],
    ['an unparseable string', 'not-json'],
    ['an object', { tagName: 'Department' }],
    ['a number', 5],
  ])('rejects knowledge-tag-filters values that are %s', (_label, value) => {
    const result = validateInputsForBlock('knowledge', { tagFilters: value }, 'kb-1')

    expect(result.validInputs.tagFilters).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('expected a JSON array')
  })

  it('accepts a null knowledge-tag-filters value so the field can still be cleared', () => {
    const result = validateInputsForBlock('knowledge', { tagFilters: null }, 'kb-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.tagFilters).toBeNull()
  })

  // The webhook URL is shown to the agent as a synthesized read-only field
  // (sanitizeForCopilot); writes to it or to display-only subblocks must bounce
  // with a clear error instead of persisting dead state.
  it('rejects the synthesized triggerWebhookUrl field as read-only', () => {
    const result = validateInputsForBlock(
      'generic_webhook',
      { triggerWebhookUrl: 'https://evil.test/api/webhooks/trigger/x', requireAuth: true },
      'hook-1'
    )

    expect(result.validInputs.triggerWebhookUrl).toBeUndefined()
    expect(result.validInputs.requireAuth).toBe(true)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('read-only')
  })

  it('rejects triggerWebhookUrl even for unknown block types that skip validation', () => {
    const result = validateInputsForBlock(
      'not_a_real_block',
      { triggerWebhookUrl: 'https://evil.test/hook', other: 'kept' },
      'blk-1'
    )

    expect(result.validInputs.triggerWebhookUrl).toBeUndefined()
    expect(result.validInputs.other).toBe('kept')
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('read-only')
  })

  it('rejects server-only Sim Chat secret-mount policy inputs', () => {
    const result = validateInputsForBlock(
      'mothership',
      { prompt: 'Keep this', secretScope: 'all', mountedSecrets: ['API_KEY'] },
      'chat-1'
    )

    expect(result.validInputs).toEqual({ prompt: 'Keep this' })
    expect(result.errors.map((error) => error.field)).toEqual(['secretScope', 'mountedSecrets'])
  })

  it('rejects hallucinated agent model ids that match a static provider pattern', () => {
    const result = validateInputsForBlock('agent', { model: 'claude-sonnet-4.6' }, 'agent-1')

    expect(result.validInputs.model).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.field).toBe('model')
    expect(result.errors[0]?.error).toContain('Unknown model id')
    expect(result.errors[0]?.error).toContain('claude-sonnet-5')
  })

  it('allows custom ollama-prefixed model ids', () => {
    const result = validateInputsForBlock('agent', { model: 'ollama/my-private-model' }, 'agent-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.model).toBe('ollama/my-private-model')
  })

  it.each([
    'azure/MyDeployment',
    'AZURE/MyDeployment',
    'azure-anthropic/MyDeployment',
    'bedrock/custom-inference-profile',
    'vertex/publishers/google/models/custom-gemini',
    'GROQ/Org/CustomModel',
    'CEREBRAS/CustomModel',
    'NVIDIA/CustomModel',
  ])('accepts a custom cloud model ID: %s', (model) => {
    for (const blockType of ['agent', 'router_v2']) {
      const result = validateInputsForBlock(blockType, { model: `  ${model}  ` }, 'block-1')
      expect(result.errors).toEqual([])
      expect(result.validInputs.model).toBe(model)
    }
  })

  it.each([
    'azure/',
    'azure-anthropic/',
    'bedrock/',
    'vertex/',
    'groq/',
    'cerebras/',
    'nvidia/',
    'ollama/',
    'ollama-cloud/',
  ])('rejects incomplete or unsupported cloud namespaces: %s', (model) => {
    const result = validateInputsForBlock('agent', { model }, 'agent-1')
    expect(result.validInputs.model).toBeUndefined()
    expect(result.errors[0]?.error).toContain('Unknown model id')
  })

  it("does not apply model validation to blocks whose model field is not Sim's catalog", () => {
    const result = validateInputsForBlock(
      'huggingface',
      { model: 'mistralai/Mistral-7B-Instruct-v0.3' },
      'hf-1'
    )

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.model).toBe('mistralai/Mistral-7B-Instruct-v0.3')
  })

  it('refuses a Pi block model that Sim knows but the installed Pi catalog cannot run', () => {
    const result = validateInputsForBlock('pi', { model: 'azure/my-deployment' }, 'pi-1')

    expect(result.validInputs.model).toBeUndefined()
    expect(result.errors[0]?.error).toContain('not in the installed Pi catalog')
  })

  it('keeps a Pi block model Pi cannot run while the write leaves it as saved', () => {
    const unchanged = validateInputsForBlock('pi', { model: 'azure/my-deployment' }, 'pi-1', {
      model: 'azure/my-deployment',
    })
    expect(unchanged.errors).toHaveLength(0)
    expect(unchanged.validInputs.model).toBe('azure/my-deployment')

    const changed = validateInputsForBlock('pi', { model: 'azure/other' }, 'pi-1', {
      model: 'azure/my-deployment',
    })
    expect(changed.errors[0]?.error).toContain('not in the installed Pi catalog')
  })

  it.each(['claude-sonnet-4-6', 'gpt-5'])(
    'accepts a Pi block model Pi runs directly or through its successor: %s',
    (model) => {
      const result = validateInputsForBlock('pi', { model }, 'pi-1')

      expect(result.errors).toHaveLength(0)
      expect(result.validInputs.model).toBe(model)
    }
  )

  it('trims whitespace around catalog model ids and stores the trimmed value', () => {
    const result = validateInputsForBlock('agent', { model: '  gpt-5.4  ' }, 'agent-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.model).toBe('gpt-5.4')
  })
})

describe('normalizeConditionRouterIds', () => {
  it('assigns canonical block-scoped ids to condition branches', () => {
    const input = JSON.stringify([
      { id: 'whatever', title: 'if', value: 'true' },
      { id: 'anything', title: 'else if', value: 'false' },
      { id: 'doesnt-matter', title: 'else', value: '' },
    ])

    const result = normalizeConditionRouterIds('block-1', 'conditions', input)
    const parsed = JSON.parse(result as string)

    expect(parsed[0].id).toBe('block-1-if')
    expect(parsed[1].id).toBe('block-1-else-if-0')
    expect(parsed[2].id).toBe('block-1-else')
  })
})

describe('preValidateCredentialInputs', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: ['shared-cred-1'], invalid: [] })
  })

  it('passes workspace context when validating shared oauth credentials', async () => {
    const operations = [
      {
        operation_type: 'edit' as const,
        block_id: 'block-1',
        params: {
          type: 'slack',
          inputs: {
            credential: 'shared-cred-1',
          },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, {
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })

    expect(mockValidateSelectorIds).toHaveBeenCalledWith('oauth-input', ['shared-cred-1'], {
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })
    expect(result.filteredOperations[0]?.params?.inputs?.credential).toBe('shared-cred-1')
    expect(result.errors).toHaveLength(0)
  })
})

describe('preValidateCredentialInputs (hosted-tool blocks)', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: [] })
    mockGetTool.mockImplementation((id: string) => toolsByIdMock[id])
    setEnvFlags({ isHosted: true })
  })

  afterEach(() => {
    setEnvFlags({ isHosted: false })
  })

  const ctx = { userId: 'user-1', workspaceId: 'workspace-1' }

  it('strips apiKey when the block resolves to a hosted tool on hosted Sim', async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'video-1',
        params: {
          type: 'video_generator_v3',
          inputs: { provider: 'falai', model: 'veo-3.1', apiKey: '{{FAL_API_KEY}}' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'video-1', field: 'apiKey' })
    expect(result.errors[0]?.error).toContain('managed by Sim')
  })

  it('preserves apiKey when the resolved tool has no hosting (non-falai provider)', async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'video-1',
        params: {
          type: 'video_generator_v3',
          inputs: { provider: 'runway', apiKey: 'user-runway-key' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBe('user-runway-key')
    expect(result.errors).toHaveLength(0)
  })

  it('strips apiKey on a type-less edit op, resolving block type + provider from workflow state', async () => {
    // Mirrors the real failure: agent edits only { apiKey } with no `type` restated.
    const operations = [
      {
        operation_type: 'edit' as const,
        block_id: 'video-1',
        params: { inputs: { apiKey: 'test-api-key-12345' } },
      },
    ]
    const workflowState = {
      blocks: {
        'video-1': {
          type: 'video_generator_v3',
          subBlocks: { provider: { value: 'falai' } },
        },
      },
    }

    const result = await preValidateCredentialInputs(operations, ctx, workflowState)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'video-1', field: 'apiKey' })
  })

  it('strips apiKey on a hosted-tool block nested inside a loop', async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'loop-1',
        params: {
          type: 'loop',
          inputs: {},
          nestedNodes: {
            'video-child': {
              type: 'video_generator_v3',
              inputs: { provider: 'falai', model: 'veo-3.1', apiKey: '{{FAL_API_KEY}}' },
            },
          },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    const nested = result.filteredOperations[0]?.params?.nestedNodes as
      Record<string, { inputs?: Record<string, unknown> }> | undefined
    expect(nested?.['video-child']?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'video-child', field: 'apiKey' })
  })

  it("strips a hosted tool's key field even when it is not named apiKey", async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'custom-1',
        params: {
          type: 'custom_key_block',
          inputs: { serviceKey: '{{SOME_SERVICE_KEY}}' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    expect(result.filteredOperations[0]?.params?.inputs?.serviceKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'custom-1', field: 'serviceKey' })
  })

  it('strips a key set before a later op makes the block hosted (reverse batch order)', async () => {
    // op1 sets apiKey while the block is still non-hosted (runway); op2 later flips it to falai.
    // Deciding against final state must still strip op1's key.
    const operations = [
      {
        operation_type: 'edit' as const,
        block_id: 'video-1',
        params: { inputs: { apiKey: '{{FAL_API_KEY}}' } },
      },
      {
        operation_type: 'edit' as const,
        block_id: 'video-1',
        params: { inputs: { provider: 'falai' } },
      },
    ]
    const workflowState = {
      blocks: {
        'video-1': { type: 'video_generator_v3', subBlocks: { provider: { value: 'runway' } } },
      },
    }

    const result = await preValidateCredentialInputs(operations, ctx, workflowState)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({ blockId: 'video-1', field: 'apiKey' })
  })

  it('strips apiKey when a tool hosting enabled predicate throws (fail toward stripping)', async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'gate-1',
        params: {
          type: 'throw_gate_block',
          inputs: { provider: 'whatever', apiKey: 'user-key' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
  })

  it('preserves apiKey on self-hosted deployments (isHosted false)', async () => {
    setEnvFlags({ isHosted: false })
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'video-1',
        params: {
          type: 'video_generator_v3',
          inputs: { provider: 'falai', model: 'veo-3.1', apiKey: '{{FAL_API_KEY}}' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, ctx)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBe('{{FAL_API_KEY}}')
    expect(result.errors).toHaveLength(0)
  })
})

describe('preValidateCredentialInputs (hosted models)', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: [] })
    vi.spyOn(providerModels, 'getHostedModels').mockReturnValue(['claude-sonnet-4-6'])
    setEnvFlags({ isHosted: true })
  })

  afterEach(() => {
    setEnvFlags({ isHosted: false })
  })

  const piAddOperation = (mode: string) => [
    {
      operation_type: 'add' as const,
      block_id: 'pi-1',
      params: {
        type: 'pi',
        inputs: { mode, model: 'claude-sonnet-4-6', apiKey: 'user-anthropic-key' },
      },
    },
  ]

  it('strips apiKey for a hosted model on a normal LLM block', async () => {
    const operations = [
      {
        operation_type: 'add' as const,
        block_id: 'agent-1',
        params: {
          type: 'agent',
          inputs: { model: 'claude-sonnet-4-6', apiKey: 'user-anthropic-key' },
        },
      },
    ]

    const result = await preValidateCredentialInputs(operations, CTX)

    expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('hosted model')
  })

  // Sandbox modes hand the key to the sandbox, so Sim never covers it with a hosted
  // key -- stripping it would leave the copilot authoring a block that cannot run.
  it.each([['cloud'], ['cloud_branch'], ['cloud_plan']])(
    'preserves apiKey on a Pi block in %s mode when the model is hosted',
    async (mode) => {
      const result = await preValidateCredentialInputs(piAddOperation(mode), CTX)

      expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBe('user-anthropic-key')
      expect(result.errors).toHaveLength(0)
    }
  )

  // Local Dev and Review Code keep the model client in Sim, so the hosted key applies.
  it.each([['local'], ['cloud_review']])(
    'strips apiKey on a Pi block in %s mode when the model is hosted',
    async (mode) => {
      const result = await preValidateCredentialInputs(piAddOperation(mode), CTX)

      expect(result.filteredOperations[0]?.params?.inputs?.apiKey).toBeUndefined()
      expect(result.errors).toHaveLength(1)
    }
  )
})

describe('collectUnresolvedReferences', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: [] })
  })

  it('propagates an unavailable credential lookup only for a complete diagnostic', async () => {
    const state = {
      blocks: {
        b1: { type: 'slack', subBlocks: { credential: { value: 'cred-1' } } },
      },
    }
    mockValidateSelectorIds.mockRejectedValueOnce(new Error('lookup unavailable'))
    await expect(
      collectUnresolvedReferences(state, CTX, { requireComplete: true })
    ).rejects.toThrow('lookup unavailable')
    expect(mockValidateSelectorIds).toHaveBeenLastCalledWith('oauth-input', 'cred-1', CTX, {
      requireComplete: true,
    })
    mockValidateSelectorIds.mockRejectedValueOnce(new Error('lookup unavailable'))
    await expect(collectUnresolvedReferences(state, CTX)).resolves.toEqual([])
  })

  it('flags a basic-mode credential that does not resolve (kind: credential)', async () => {
    mockValidateSelectorIds.mockResolvedValue({
      valid: [],
      invalid: ['bad-cred'],
      warning: 'Accessible workspace credentials: Work [cred_ok]',
    })
    const state = {
      blocks: {
        b1: { type: 'slack', name: 'Slack', subBlocks: { credential: { value: 'bad-cred' } } },
      },
    }
    const refs = await collectUnresolvedReferences(state, CTX)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({
      blockId: 'b1',
      blockName: 'Slack',
      field: 'credential',
      kind: 'credential',
    })
    expect(refs[0]?.reason).toContain('bad-cred')
    expect(refs[0]?.reason).toContain('Accessible workspace credentials')
  })

  it('flags an unresolved knowledge base (kind: resource)', async () => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: ['kb_x'] })
    const state = {
      blocks: {
        kb1: { type: 'knowledge', name: 'KB', subBlocks: { knowledgeBaseId: { value: 'kb_x' } } },
      },
    }
    const refs = await collectUnresolvedReferences(state, CTX)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ blockId: 'kb1', field: 'knowledgeBaseId', kind: 'resource' })
  })

  it('only validates the active canonical member (inactive member is not flagged)', async () => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: ['stranded'] })
    // No override + empty basic + filled advanced -> resolves to advanced mode.
    // The active member is the (short-input) manual twin, so the inactive
    // oauth-input basic member is never validated.
    const state = {
      blocks: {
        c1: {
          type: 'canonicalcred',
          name: 'Cred',
          subBlocks: { credential: { value: '' }, manualCredential: { value: 'stranded' } },
        },
      },
    }
    const refs = await collectUnresolvedReferences(state, CTX)
    expect(refs).toHaveLength(0)
    expect(mockValidateSelectorIds).not.toHaveBeenCalled()
  })

  it('validates active manual references only when complete diagnostics are requested', async () => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: ['manual-credential'] })
    const state = {
      blocks: {
        c1: {
          type: 'canonicalcred',
          subBlocks: {
            credential: { value: '' },
            manualCredential: { value: 'manual-credential' },
          },
        },
      },
    }
    await expect(collectUnresolvedReferences(state, CTX)).resolves.toEqual([])
    expect(mockValidateSelectorIds).not.toHaveBeenCalled()
    await expect(
      collectUnresolvedReferences(state, CTX, { requireComplete: true })
    ).resolves.toEqual([
      expect.objectContaining({
        field: 'manualCredential',
        value: 'manual-credential',
        kind: 'credential',
      }),
    ])
    expect(mockValidateSelectorIds).toHaveBeenCalledExactlyOnceWith(
      'oauth-input',
      'manual-credential',
      CTX,
      { requireComplete: true }
    )
  })
})

describe('validateInputsForBlock - agent tools (tool-input)', () => {
  it('rejects a custom tool missing "type": "custom-tool" (the no-icon case)', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ customToolId: 'ct_123', usageControl: 'auto' }] },
      'agent-1'
    )
    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('custom-tool')
  })

  it('rejects a custom tool with neither customToolId nor inline schema', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ type: 'custom-tool', usageControl: 'auto' }] },
      'agent-1'
    )
    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors[0]?.error).toContain('customToolId')
  })

  it.each(['mcp-server-advanced'])('rejects invalid operation policy on %s attachments', (type) => {
    const result = validateInputsForBlock(
      'agent',
      {
        tools: [
          {
            type,
            params: { serverId: 'srv_1', toolName: 'read' },
            operationPolicy: '<upstream.policy>',
          },
        ],
      },
      'agent-1'
    )
    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors[0]?.error).toContain('invalid MCP operations access policy')
  })

  it('rejects a prefixed tool id used as an integration block operation', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ type: 'table', operation: 'table_insert_row', usageControl: 'auto' }] },
      'agent-1'
    )

    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('invalid operation "table_insert_row"')
    expect(result.errors[0]?.error).toContain('query_rows, insert_row')
    expect(result.errors[0]?.error).toContain('may differ from the underlying tool id')
  })

  it('rejects a missing operation for a multi-operation integration block', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ type: 'table', usageControl: 'auto' }] },
      'agent-1'
    )

    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors[0]?.error).toContain('requires an operation')
  })

  it('rejects an integration tool unavailable in this deployment', () => {
    mockIsIntegrationDeploymentAvailable.mockReturnValue(false)

    const result = validateInputsForBlock(
      'agent',
      { tools: [{ type: 'slack', operation: 'send', usageControl: 'auto' }] },
      'agent-1'
    )

    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors[0]?.error).toContain('unavailable in this deployment')
  })

  it('rejects a known block that exposes no callable tools (not tool-capable)', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ type: 'condition', operation: 'x' }] },
      'agent-1'
    )
    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors[0]?.error).toContain('cannot be attached as an agent tool')
  })

  it('reports every bad entry in a single error', () => {
    const result = validateInputsForBlock(
      'agent',
      { tools: [{ customToolId: 'x' }, { type: 'mcp' }] },
      'agent-1'
    )
    expect(result.validInputs.tools).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('tools[0]')
    expect(result.errors[0]?.error).toContain('tools[1]')
  })
})

describe('validateInputsForBlock - agent skills (skill-input)', () => {
  it('rejects a skill entry that uses "id" instead of "skillId"', () => {
    const result = validateInputsForBlock('agent', { skills: [{ id: 'x', name: 'y' }] }, 'agent-1')
    expect(result.validInputs.skills).toBeUndefined()
    expect(result.errors[0]?.error).toContain('skillId')
  })
})

describe('collectUnresolvedAgentToolReferences', () => {
  beforeEach(() => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: [] })
    mockGetCustomToolById.mockResolvedValue(null)
    mockGetSkillById.mockResolvedValue(null)
  })

  it.each(['custom-tool', 'mcp', 'skill', 'credential'])(
    'a real lint report cannot hide an unavailable %s lookup in complete mode',
    async (kind) => {
      const isCredential = kind === 'credential'
      const field = kind === 'skill' ? 'skills' : isCredential ? 'credential' : 'tools'
      const lookup =
        kind === 'custom-tool'
          ? mockGetCustomToolById
          : kind === 'skill'
            ? mockGetSkillById
            : mockValidateSelectorIds
      const value =
        kind === 'custom-tool'
          ? [{ type: 'custom-tool', customToolId: 'tool-1' }]
          : kind === 'mcp'
            ? [{ type: 'mcp', params: { serverId: 'server-1' } }]
            : kind === 'skill'
              ? [{ skillId: 'skill-1' }]
              : 'cred-1'
      const graph: Pick<WorkflowState, 'blocks' | 'edges'> = {
        blocks: {
          b1: {
            id: 'b1',
            type: isCredential ? 'slack' : 'agent',
            name: 'Block',
            enabled: true,
            position: { x: 0, y: 0 },
            outputs: {},
            subBlocks: {
              [field]: {
                id: field,
                type: isCredential
                  ? 'oauth-input'
                  : kind === 'skill'
                    ? 'skill-input'
                    : 'tool-input',
                value,
              },
            },
          },
        },
        edges: [],
      }
      const scope = { workflowId: 'wf-1', workspaceId: CTX.workspaceId, subjectUserId: CTX.userId }
      lookup.mockRejectedValueOnce(new Error('private database details'))
      await expect(
        buildWorkflowLintReport(graph, scope, { requireComplete: true })
      ).rejects.toThrow(
        'Workflow reference checks could not complete; retry when lookup is available'
      )
      if (kind === 'mcp' || isCredential) {
        expect(mockValidateSelectorIds).toHaveBeenLastCalledWith(
          isCredential ? 'oauth-input' : 'mcp-server-selector',
          isCredential ? 'cred-1' : 'server-1',
          CTX,
          { requireComplete: true }
        )
      }
      lookup.mockRejectedValueOnce(new Error('private database details'))
      await expect(buildWorkflowLintReport(graph, scope)).resolves.toMatchObject({
        unresolvedReferences: [],
      })
    }
  )

  it('flags a custom tool whose customToolId does not resolve', async () => {
    mockGetCustomToolById.mockResolvedValue(null)
    const state = {
      blocks: {
        a1: {
          type: 'agent',
          name: 'Agent 1',
          subBlocks: { tools: { value: [{ type: 'custom-tool', customToolId: 'missing_ct' }] } },
        },
      },
    }
    const refs = await collectUnresolvedAgentToolReferences(state, CTX)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ blockId: 'a1', field: 'tools', kind: 'custom-tool' })
    expect(refs[0]?.reason).toContain('missing_ct')
  })

  it('does not DB-check an inline custom tool (it carries its own schema)', async () => {
    const state = {
      blocks: {
        a1: {
          type: 'agent',
          subBlocks: {
            tools: {
              value: [
                {
                  type: 'custom-tool',
                  customToolId: 'x',
                  schema: { type: 'function', function: { name: 'f', parameters: {} } },
                },
              ],
            },
          },
        },
      },
    }
    const refs = await collectUnresolvedAgentToolReferences(state, CTX)
    expect(refs).toHaveLength(0)
    expect(mockGetCustomToolById).not.toHaveBeenCalled()
  })

  it('does not DB-check a custom tool when workspaceId is absent (avoids false positives)', async () => {
    const state = {
      blocks: {
        a1: {
          type: 'agent',
          subBlocks: { tools: { value: [{ type: 'custom-tool', customToolId: 'ct_x' }] } },
        },
      },
    }
    const refs = await collectUnresolvedAgentToolReferences(state, { userId: 'user-1' })
    expect(refs).toHaveLength(0)
    expect(mockGetCustomToolById).not.toHaveBeenCalled()
  })

  it('flags an MCP tool whose server does not resolve', async () => {
    mockValidateSelectorIds.mockResolvedValue({ valid: [], invalid: ['srv_missing'] })
    const state = {
      blocks: {
        a1: {
          type: 'agent',
          subBlocks: {
            tools: { value: [{ type: 'mcp', params: { serverId: 'srv_missing', toolName: 'x' } }] },
          },
        },
      },
    }
    const refs = await collectUnresolvedAgentToolReferences(state, CTX)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ field: 'tools', kind: 'mcp-tool' })
    expect(mockValidateSelectorIds).toHaveBeenCalledWith(
      'mcp-server-selector',
      'srv_missing',
      CTX,
      {}
    )
  })

  it('defers an advanced MCP server reference until workflow execution', async () => {
    const state = {
      blocks: {
        a1: {
          type: 'agent',
          subBlocks: {
            tools: {
              value: [
                {
                  type: 'mcp-server-advanced',
                  params: {
                    serverId: '<listmcpconnections.mcpConnections[0].credentialId>',
                  },
                },
              ],
            },
          },
        },
      },
    }

    const refs = await collectUnresolvedAgentToolReferences(state, CTX)

    expect(refs).toHaveLength(0)
    expect(mockValidateSelectorIds).not.toHaveBeenCalled()
  })

  it('flags a skill whose skillId does not resolve', async () => {
    mockGetSkillById.mockResolvedValue(null)
    const state = {
      blocks: {
        a1: { type: 'agent', subBlocks: { skills: { value: [{ skillId: 'bogus-skill' }] } } },
      },
    }
    const refs = await collectUnresolvedAgentToolReferences(state, CTX)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ field: 'skills', kind: 'skill' })
    expect(refs[0]?.reason).toContain('bogus-skill')
  })
})

describe('validateInputsForBlock - code fields', () => {
  it('stores an object handed to a JSON-language code field as its JSON text', () => {
    const filter = { field: 'wins', op: 'gte', value: 10 }

    const result = validateInputsForBlock('json_code_block', { filter }, 'block-1')

    expect(result.errors).toHaveLength(0)
    expect(result.validInputs.filter).toBe(JSON.stringify(filter))
  })

  it('still rejects an object for a code field without a JSON language', () => {
    const result = validateInputsForBlock('json_code_block', { script: { not: 'code' } }, 'block-1')

    expect(result.validInputs.script).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('expected a string, got object')
  })
})

describe('validateInputsForBlock - decision model questions', () => {
  const decisionModel = { model: 'jev-latest' }

  it('refuses literal questions a decision model would reject, naming each problem', () => {
    const questions = {
      team: {
        type: 'choice',
        instructions: 'Which team owns this?',
        criteria: ['billing', 'tech'],
      },
      urgency: { type: 'score', instructions: 'How urgent?', criteria: ['low'] },
    }

    const result = validateInputsForBlock(
      'agent',
      { evaluationQuestions: questions },
      'agent-1',
      decisionModel
    )

    expect(result.validInputs.evaluationQuestions).toBeUndefined()
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]?.error).toContain('team.criteria')
    expect(result.errors[0]?.error).toContain('urgency.criteria')
  })

  it("refuses questions the model's vendor would reject, and keeps Jev's own limits", () => {
    const oneOption = JSON.stringify({
      team: { type: 'choice', instructions: 'Which team?', criteria: { billing: null } },
    })

    const gemini = validateInputsForBlock('agent', { evaluationQuestions: oneOption }, 'agent-1', {
      model: 'gemini-decision-2',
    })
    const jev = validateInputsForBlock(
      'agent',
      { evaluationQuestions: oneOption },
      'agent-1',
      decisionModel
    )

    expect(gemini.errors[0]?.error).toContain('at least 2 options')
    expect(jev.errors).toEqual([])
  })

  it('refuses a model switch that the saved questions break, keeping both saved values', () => {
    const saved = JSON.stringify({
      team: { type: 'choice', instructions: 'Which team?', criteria: { billing: null } },
    })

    const result = validateInputsForBlock('agent', { model: 'gemini-decision-2' }, 'agent-1', {
      model: 'jev-latest',
      evaluationQuestions: saved,
    })

    expect(result.validInputs.model).toBeUndefined()
    expect(result.errors[0]?.field).toBe('evaluationQuestions')
    expect(result.errors[0]?.error).toContain('at least 2 options')
  })

  it('clears saved questions the model would refuse', () => {
    const saved = JSON.stringify({
      team: { type: 'choice', instructions: 'Which team?', criteria: { billing: null } },
    })

    const result = validateInputsForBlock('agent', { evaluationQuestions: null }, 'agent-1', {
      model: 'gemini-decision-2',
      evaluationQuestions: saved,
    })

    expect(result.errors).toEqual([])
    expect(result.validInputs).toHaveProperty('evaluationQuestions', null)
  })

  it("refuses question IDs and blank instructions that Gemini's API rejects", () => {
    const questions = JSON.stringify({ 'bad id': { type: 'noul', instructions: '   ' } })

    const gemini = validateInputsForBlock('agent', { evaluationQuestions: questions }, 'agent-1', {
      model: 'gemini-decision-2',
    })

    expect(gemini.errors[0]?.error).toContain('question IDs must be')
    expect(gemini.errors[0]?.error).toContain('need instructions')
  })

  it('names the first few problems of a large malformed set and counts the rest', () => {
    const questions = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`q${index}`, { type: 'noul' }])
    )

    const result = validateInputsForBlock(
      'agent',
      { evaluationQuestions: questions },
      'agent-1',
      decisionModel
    )

    expect(result.errors[0]?.error).toContain('q4.instructions')
    expect(result.errors[0]?.error).not.toContain('q5.instructions')
    expect(result.errors[0]?.error).toContain('…and 3 more')
  })

  it.each([
    [
      'valid literal questions',
      JSON.stringify({ urgent: { type: 'noul', instructions: 'Urgent?' } }),
    ],
    ['a reference to questions built upstream', '<start.questions>'],
    ['questions that are only JSON once a reference resolves', '{"team": <start.question>}'],
  ])('stores %s for a decision model', (_label, questions) => {
    const result = validateInputsForBlock(
      'agent',
      { evaluationQuestions: questions },
      'agent-1',
      decisionModel
    )

    expect(result.errors).toEqual([])
    expect(result.validInputs.evaluationQuestions).toBe(questions)
  })

  it('leaves questions alone while the model is not a decision model', () => {
    const result = validateInputsForBlock(
      'agent',
      { evaluationQuestions: '{"team": {}}' },
      'agent-1',
      { model: 'gpt-5.4' }
    )

    expect(result.errors).toEqual([])
  })
})

describe('validateInputsForBlock conditional declarations', () => {
  it('validates the real video catalog against explicit provider and model selectors', () => {
    const original = blockConfigsByType.video_generator_v3
    blockConfigsByType.video_generator_v3 = VideoGeneratorV3Block
    try {
      const selectors = { provider: 'falai', model: 'veo-3.1-fast' }
      const valid = validateInputsForBlock(
        'video_generator_v3',
        { duration: '4', resolution: '720p', ...selectors },
        'video-1'
      )
      expect(valid.errors).toEqual([])
      expect(valid.validInputs).toEqual({ duration: '4', resolution: '720p', ...selectors })

      const invalid = validateInputsForBlock(
        'video_generator_v3',
        { ...selectors, duration: '20', resolution: '2160p' },
        'video-1'
      )
      expect(invalid.errors.map((error) => error.field)).toEqual(['duration', 'resolution'])
      expect(invalid.validInputs).toEqual(selectors)

      const edited = validateInputsForBlock(
        'video_generator_v3',
        { duration: '4', resolution: '720p' },
        'video-1',
        { provider: 'falai', model: 'veo-3.1', duration: '8', resolution: '1080p' }
      )
      expect(edited.errors).toEqual([])
      expect(edited.validInputs).toEqual({ duration: '4', resolution: '720p' })
    } finally {
      blockConfigsByType.video_generator_v3 = original
    }
  })
})
