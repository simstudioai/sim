import { describe, expect, it } from 'vitest'
import { resolveTypedOptionValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/combobox/typed-value'

const GLM_HOSTS = [
  { id: 'glm-5.3', displayLabel: 'GLM 5.3' },
  { id: 'nebius/zai-org/glm-5.3', displayLabel: 'GLM 5.3' },
  { id: 'fireworks/glm-5.3', displayLabel: 'GLM 5.3' },
  { id: 'gpt-4o' },
]

describe('resolveTypedOptionValue', () => {
  it('stores the selected host when the input still shows its readable name', () => {
    expect(resolveTypedOptionValue('GLM 5.3', GLM_HOSTS, 'fireworks/glm-5.3')).toBe(
      'fireworks/glm-5.3'
    )
  })

  it('stores the first host for a readable name typed over another selection', () => {
    expect(resolveTypedOptionValue('GLM 5.3', GLM_HOSTS, 'gpt-4o')).toBe('glm-5.3')
    expect(resolveTypedOptionValue('GLM 5.3', GLM_HOSTS, 'GLM 5.')).toBe('glm-5.3')
  })

  it('stores ids, custom ids and references exactly as typed', () => {
    expect(resolveTypedOptionValue('gpt-4o', GLM_HOSTS, 'glm-5.3')).toBe('gpt-4o')
    expect(
      resolveTypedOptionValue(
        'arn:aws:bedrock:us-east-1:123456789012:inference-profile/custom',
        GLM_HOSTS,
        'glm-5.3'
      )
    ).toBe('arn:aws:bedrock:us-east-1:123456789012:inference-profile/custom')
    expect(resolveTypedOptionValue('llama3.1:8b', GLM_HOSTS, undefined)).toBe('llama3.1:8b')
    expect(resolveTypedOptionValue('<start.model>', GLM_HOSTS, undefined)).toBe('<start.model>')
  })
})
