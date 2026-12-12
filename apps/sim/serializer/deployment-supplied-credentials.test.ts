import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { createBlock } from '@sim/testing/factories/block.factory'
import { blocksMock, createMockGetBlock } from '@sim/testing/mocks/blocks.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentBlock } from '@/blocks/blocks/agent'
import { EmbeddingsBlock } from '@/blocks/blocks/embeddings'
import { Serializer } from '@/serializer'
import type { BlockState } from '@/stores/workflows/workflow/types'

/** The real Agent and Embeddings definitions, so their credential fields are the ones under test. */
vi.mock('@/blocks', () => ({
  ...blocksMock,
  getBlock: createMockGetBlock({ agent: AgentBlock, embeddings: EmbeddingsBlock }),
}))

afterEach(resetEnvFlagsMock)

function block(type: string, values: Record<string, string>): BlockState {
  return createBlock({
    type,
    name: type,
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
    ),
  })
}

function serializedParams(state: BlockState): Record<string, unknown> {
  return new Serializer().serializeWorkflow({ [state.id]: state }, [], {}, {}, false).blocks[0]
    .config.params
}

const BEDROCK_KEYS = {
  bedrockAccessKeyId: 'AKIABLOCKOWNKEY00001',
  bedrockSecretKey: 'block-own-secret',
}

/**
 * Lending the deployment's AWS credentials covers calls that bring none. A block that holds its
 * own keys, possibly narrower than the deployment's role, keeps signing as itself.
 */
describe.each([
  ['Agent', 'agent', { model: 'bedrock/anthropic.claude-sonnet-5-5' }],
  ['Embeddings', 'embeddings', { provider: 'bedrock', input: 'hello' }],
])('%s block Bedrock keys once the deployment lends its AWS credentials', (_name, type, base) => {
  it('keeps serializing the keys a block holds', () => {
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

    expect(serializedParams(block(type, { ...base, ...BEDROCK_KEYS }))).toMatchObject(BEDROCK_KEYS)
  })

  it('sends no keys for a block that holds none, so the call signs with the deployment', () => {
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

    const params = serializedParams(
      block(type, { ...base, bedrockAccessKeyId: '', bedrockSecretKey: '' })
    )

    expect(params.bedrockAccessKeyId ?? null).toBeNull()
    expect(params.bedrockSecretKey ?? null).toBeNull()
  })
})

describe('Agent block Azure credentials once the deployment supplies Azure', () => {
  it('keeps the endpoint, version and API key a block holds', () => {
    setEnvFlags({ isAzureConfigured: true })
    const own = {
      azureEndpoint: 'https://block-own.openai.azure.com',
      azureApiVersion: '2024-10-21',
      apiKey: 'block-own-azure-key',
    }

    expect(serializedParams(block('agent', { model: 'azure/gpt-4o', ...own }))).toMatchObject(own)
  })

  it('sends none for a block that holds none, so the run uses the deployment values', () => {
    setEnvFlags({ isAzureConfigured: true })

    const params = serializedParams(block('agent', { model: 'azure/gpt-4o', azureEndpoint: '' }))

    expect(params.azureEndpoint ?? null).toBeNull()
    expect(params.apiKey ?? null).toBeNull()
  })
})
