import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { describe, expect, it } from 'vitest'
import { GuardrailsBlock } from '@/blocks/blocks/guardrails'

const BEDROCK_FIELDS = [
  'bedrockAuthMode',
  'bedrockCredential',
  'bedrockManualCredential',
  'bedrockAccessKeyId',
  'bedrockSecretKey',
  'bedrockRegion',
]

const BEDROCK_HALLUCINATION_CHECK = {
  validationType: 'hallucination',
  model: 'bedrock/my-inference-profile',
}

const visibleBedrockFields = (values: Record<string, unknown>) =>
  GuardrailsBlock.subBlocks
    .filter((subBlock) => BEDROCK_FIELDS.includes(subBlock.id))
    .filter((subBlock) => evaluateSubBlockCondition(subBlock.condition, values))
    .map((subBlock) => subBlock.id)

const toolParams = (params: Record<string, unknown>) => {
  const build = GuardrailsBlock.tools.config?.params
  if (!build) throw new Error('GuardrailsBlock.tools.config.params is missing')
  return build({ input: 'claim', knowledgeBaseId: 'kb-1', ...params })
}

describe('Guardrails Bedrock credential', () => {
  it('offers a saved AWS credential for a hallucination check on a Bedrock model', () => {
    expect(
      visibleBedrockFields({ ...BEDROCK_HALLUCINATION_CHECK, bedrockAuthMode: 'credential' })
    ).toEqual(['bedrockAuthMode', 'bedrockCredential', 'bedrockManualCredential', 'bedrockRegion'])
  })

  it('keeps showing access keys on a hallucination check saved before auth modes', () => {
    expect(visibleBedrockFields(BEDROCK_HALLUCINATION_CHECK)).toEqual([
      'bedrockAuthMode',
      'bedrockAccessKeyId',
      'bedrockSecretKey',
      'bedrockRegion',
    ])
  })

  it('shows no Bedrock field outside the hallucination check or for another provider', () => {
    expect(
      visibleBedrockFields({ ...BEDROCK_HALLUCINATION_CHECK, validationType: 'json' })
    ).toEqual([])
    expect(visibleBedrockFields({ validationType: 'hallucination', model: 'gpt-4o' })).toEqual([])
  })

  it('sends the saved AWS credential with the Bedrock scoring call', () => {
    expect(
      toolParams({
        ...BEDROCK_HALLUCINATION_CHECK,
        bedrockAuthMode: 'credential',
        bedrockCredential: 'aws-cred',
      })
    ).toEqual({ bedrockCredential: 'aws-cred' })
  })

  it('refuses a Bedrock hallucination check set to a saved credential with none selected', () => {
    expect(() =>
      toolParams({ ...BEDROCK_HALLUCINATION_CHECK, bedrockAuthMode: 'credential' })
    ).toThrow('Select an AWS credential for Bedrock')
  })

  it('drops a leftover credential on access keys, another provider, or another check', () => {
    for (const values of [
      { ...BEDROCK_HALLUCINATION_CHECK, bedrockCredential: 'aws-cred' },
      { ...BEDROCK_HALLUCINATION_CHECK, bedrockAuthMode: 'access_keys', bedrockCredential: 'x' },
      { validationType: 'hallucination', model: 'gpt-4o', bedrockAuthMode: 'credential' },
      { ...BEDROCK_HALLUCINATION_CHECK, validationType: 'pii', bedrockAuthMode: 'credential' },
    ]) {
      expect(toolParams(values), JSON.stringify(values)).toEqual({ bedrockCredential: undefined })
    }
  })
})
