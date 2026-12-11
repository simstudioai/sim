import { setEnv } from '@sim/testing/mocks/env.mock'
import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import type { Mock } from 'vitest'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { validateInputsForBlock } from '@/lib/workflows/editing/validation'
import { AgentBlock } from '@/blocks/blocks/agent'
import { EvaluatorBlock } from '@/blocks/blocks/evaluator'
import { GuardrailsBlock } from '@/blocks/blocks/guardrails'
import { RouterV2Block } from '@/blocks/blocks/router'
import { TranslateBlock } from '@/blocks/blocks/translate'
import { getBlock } from '@/blocks/registry'

/**
 * The model field of the real model blocks through the real validator: which values each
 * block's option source lets an edit write. The registry is mocked globally (vitest.setup),
 * so it is pointed at the real block configs here.
 */
const BLOCKS: Record<string, unknown> = {
  agent: AgentBlock,
  router_v2: RouterV2Block,
  evaluator: EvaluatorBlock,
  translate: TranslateBlock,
  guardrails: GuardrailsBlock,
}

function validateModel(blockType: string, model: string) {
  const result = validateInputsForBlock(blockType, { model }, `${blockType}-1`)
  return { errors: result.errors, model: result.validInputs.model }
}

afterAll(resetEnvFlagsMock)

beforeEach(() => {
  ;(getBlock as Mock).mockImplementation((type: string) => BLOCKS[type])
})

afterEach(() => {
  setEnvFlags({ isHosted: false })
  setEnv({ OLLAMA_URL: undefined })
  envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReset().mockImplementation(() => [])
  envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReset().mockImplementation(() => null)
  setEnv({ BLACKLISTED_MODELS: undefined })
})

describe('models the deployment hides', () => {
  it.each(['agent', 'router_v2', 'translate'])(
    'refuses writing a model whose provider ALLOWED_MODEL_PROVIDERS leaves out on %s',
    (blockType) => {
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
      const { errors, model } = validateModel(blockType, 'claude-sonnet-4-0')
      expect(model).toBeUndefined()
      expect(errors[0]?.error).toContain('this deployment does not offer anthropic models')
      expect(validateModel(blockType, 'bedrock/anthropic.claude-sonnet-5-5').errors).toEqual([])
    }
  )

  it('refuses a hidden fallback row, and keeps blacklisted models writable as before', () => {
    setEnv({ BLACKLISTED_MODELS: 'gpt-4o' })
    expect(validateModel('agent', 'gpt-4o').errors).toEqual([])

    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    const result = validateInputsForBlock(
      'agent',
      { fallbackModels: [{ id: 'row-1', model: 'claude-sonnet-4-0' }] },
      'agent-1'
    )
    expect(result.errors[0]?.error).toContain('fallbackModels[0]: Model "claude-sonnet-4-0"')
  })

  it('judges an id no provider claims as Ollama, the provider it runs on', () => {
    setEnvFlags({ isHosted: true })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    expect(validateModel('agent', 'llama3.1:8b').errors[0]?.error).toContain(
      'this deployment does not offer ollama models'
    )
    expect(validateModel('agent', 'sim-auto').errors).toEqual([])
  })

  it('re-saves an Ollama name the block already holds once Ollama is no longer allowed', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    const saved = {
      model: 'llama3.1:8b',
      fallbackModels: [{ id: 'row-1', model: 'mistral:latest' }],
    }
    for (const blockType of ['router_v2', 'agent']) {
      expect(validateInputsForBlock(blockType, saved, `${blockType}-1`, saved).errors).toEqual([])
    }
    expect(validateModel('router_v2', 'llama3.1:8b').errors).toHaveLength(1)
  })

  it('still refuses a saved id that cannot run when no allowlist is set, as before', () => {
    setEnvFlags({ isHosted: true })
    const saved = { model: 'llama3.1:8b' }
    expect(validateInputsForBlock('router_v2', saved, 'router_v2-1', saved).errors).toHaveLength(1)
  })

  it('keeps a hidden model the block already holds writable, so saved workflows still save', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    const saved = { model: 'claude-sonnet-4-0', fallbackModels: [{ id: 'row-1', model: 'gpt-4o' }] }
    const result = validateInputsForBlock('agent', saved, 'agent-1', saved)
    expect(result.errors).toEqual([])
    expect(
      validateInputsForBlock('agent', { model: 'gpt-4o' }, 'agent-1', saved).errors
    ).toHaveLength(1)
  })
})

describe('agent model field', () => {
  it.each(['<start.model>', '{{MODEL_ID}}', 'llama3.1:8b', 'sim-auto', 'ft:gpt-4o:org::abc'])(
    'passes %s through unchanged, as it always has',
    (model) => {
      setEnvFlags({ isHosted: true })
      expect(validateModel('agent', model)).toEqual({ errors: [], model })
    }
  )
})

describe('router and evaluator model fields', () => {
  it.each(['router_v2', 'evaluator'])('accepts a reference on %s', (blockType) => {
    expect(validateModel(blockType, '<start.model>')).toEqual({
      errors: [],
      model: '<start.model>',
    })
    expect(validateModel(blockType, '{{MODEL_ID}}')).toEqual({ errors: [], model: '{{MODEL_ID}}' })
  })

  it.each(['router_v2', 'evaluator'])(
    'accepts sim-auto on %s on hosted Sim, where the model router resolves it',
    (blockType) => {
      setEnvFlags({ isHosted: true })
      expect(validateModel(blockType, ' Sim-Auto ')).toEqual({ errors: [], model: 'sim-auto' })
    }
  )

  it('rejects sim-auto on self-hosted Sim, where Auto is never offered', () => {
    const { errors, model } = validateModel('router_v2', 'sim-auto')
    expect(model).toBeUndefined()
    expect(errors[0]?.error).toBe(
      'Block "router_v2" does not offer Auto ("sim-auto") on a self-hosted deployment; set model to a concrete model id from components/blocks/router_v2.json (the model.options array).'
    )
  })
})

describe('translate and guardrails model fields', () => {
  it.each(['translate', 'guardrails'])(
    'rejects sim-auto on %s, which sends its model straight to the provider',
    (blockType) => {
      setEnvFlags({ isHosted: true })
      const { errors, model } = validateModel(blockType, 'sim-auto')
      expect(model).toBeUndefined()
      expect(errors[0]?.error).toBe(
        `Block "${blockType}" does not offer Auto ("sim-auto"); set model to a concrete model id from components/blocks/${blockType}.json (the model.options array).`
      )
    }
  )
})

describe('model ids no provider declares', () => {
  const CATALOG_BLOCKS = ['router_v2', 'evaluator', 'translate', 'guardrails']

  it.each(CATALOG_BLOCKS)(
    'accepts an installed Ollama model on %s where Ollama is reachable',
    (blockType) => {
      expect(validateModel(blockType, 'llama3.1:8b')).toEqual({ errors: [], model: 'llama3.1:8b' })
      setEnvFlags({ isHosted: true })
      setEnv({ OLLAMA_URL: 'http://ollama.internal:11434' })
      expect(validateModel(blockType, 'qwen3:latest')).toEqual({
        errors: [],
        model: 'qwen3:latest',
      })
    }
  )

  it.each(CATALOG_BLOCKS)('rejects it on %s on hosted Sim with no Ollama', (blockType) => {
    setEnvFlags({ isHosted: true })
    const { errors, model } = validateModel(blockType, 'llama3.1:8b')
    expect(model).toBeUndefined()
    expect(errors[0]?.error).toContain('Unknown model id')
  })

  it.each(['gpt-oss:20b', 'mistral:latest'])(
    'accepts %s, an installed Ollama model sharing a cloud prefix, where it runs on Ollama',
    (model) => {
      expect(validateModel('router_v2', model)).toEqual({ errors: [], model })
      setEnvFlags({ isHosted: true })
      expect(validateModel('router_v2', model).errors[0]?.error).toContain('Unknown model id')
    }
  )

  it.each(['hhao/qwen2.5-coder-tools', 'hf.co/bartowski/Llama-3.2-1B-Instruct-GGUF:Q4_K_M'])(
    'accepts a namespaced Ollama library name such as %s',
    (model) => {
      expect(validateModel('router_v2', model)).toEqual({ errors: [], model })
    }
  )

  it.each(['best available model', 'llama3.1:8b:extra', 'model/'])(
    'still rejects %s, which is not an Ollama model name',
    (model) => {
      const { errors } = validateModel('router_v2', model)
      expect(errors[0]?.error).toContain('Unknown model id')
    }
  )

  it.each(['claude-sonnet-4.6', 'groq/'])(
    'still rejects %s, which a provider claims, so it never reaches Ollama',
    (model) => {
      const { errors } = validateModel('router_v2', model)
      expect(errors[0]?.error).toContain('Unknown model id')
    }
  )

  it('rejects it when the Ollama provider is blacklisted', () => {
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['ollama'])
    const { errors } = validateModel('router_v2', 'llama3.1:8b')
    expect(errors[0]?.error).toContain('Unknown model id')
  })
})

describe('fallback model rows', () => {
  function validateFallback(blockType: string, model: string) {
    const result = validateInputsForBlock(
      blockType,
      { fallbackModels: [{ id: 'row-1', model }] },
      `${blockType}-1`
    )
    return { errors: result.errors, rows: result.validInputs.fallbackModels }
  }

  it.each(['agent', 'router_v2', 'evaluator'])(
    'accepts an installed Ollama model on %s where Ollama is reachable, as the model field does',
    (blockType) => {
      const { errors, rows } = validateFallback(blockType, 'mistral:latest')
      expect(errors).toEqual([])
      expect(rows).toEqual([expect.objectContaining({ model: 'mistral:latest' })])
    }
  )

  it('rejects it on hosted Sim with no Ollama', () => {
    setEnvFlags({ isHosted: true })
    const { errors } = validateFallback('agent', 'mistral:latest')
    expect(errors[0]?.error).toContain('unknown model id "mistral:latest"')
  })

  it('rejects it when the Ollama provider is blacklisted', () => {
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['ollama'])
    const { errors } = validateFallback('agent', 'mistral:latest')
    expect(errors[0]?.error).toContain('unknown model id "mistral:latest"')
  })

  it('still rejects sim-auto and free text', () => {
    expect(validateFallback('agent', 'sim-auto').errors[0]?.error).toContain('sim-auto')
    expect(validateFallback('agent', 'best available model').errors[0]?.error).toContain(
      'unknown model id'
    )
  })
})
