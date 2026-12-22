import { describe, expect, it, vi } from 'vitest'
import { AgentBlock } from '@/blocks/blocks/agent'

vi.mock('@/blocks', () => ({
  getAllBlocks: vi.fn(() => [
    {
      type: 'tool-type-1',
      tools: {
        access: ['tool-id-1'],
      },
    },
    {
      type: 'tool-type-2',
      tools: {
        access: ['tool-id-2'],
      },
    },
  ]),
}))

describe('AgentBlock', () => {
  const paramsFunction = AgentBlock.tools.config?.params

  if (!paramsFunction) {
    throw new Error('AgentBlock.tools.config.params function is missing')
  }

  it('does not mark Messages when the response format is only known at run time', () => {
    const messages = AgentBlock.subBlocks.find((subBlock) => subBlock.id === 'messages')
    const missing = (responseFormat: string) =>
      messages?.missingWhen?.({ model: 'gpt-4o', responseFormat })

    expect(missing('{"type":"object","properties":{}}')).toBe(true)
    expect(missing('<start.format>')).toBe(false)
  })

  describe('tools.config.params function', () => {
    it('should filter out tools with usageControl set to "none"', () => {
      const params = {
        model: 'gpt-4o',
        systemPrompt: 'You are a helpful assistant.',
        tools: [
          {
            type: 'tool-type-1',
            title: 'Tool 1',
            usageControl: 'auto',
          },
          {
            type: 'tool-type-2',
            title: 'Tool 2',
            usageControl: 'none', // Should be filtered out
          },
          {
            type: 'custom-tool',
            title: 'Custom Tool',
            schema: {
              function: {
                name: 'custom_function',
                description: 'A custom function',
                parameters: { type: 'object', properties: {} },
              },
            },
            usageControl: 'force',
          },
        ],
      }

      const result = paramsFunction(params)

      // Verify that transformed tools contains only the tools not set to 'none'
      expect(result.tools.length).toBe(2)

      // Verify the tool titles (custom identifiers that we can check)
      const toolIds = result.tools.map((tool: any) => tool.name)
      expect(toolIds).toContain('Tool 1')
      expect(toolIds).not.toContain('Tool 2')
      expect(toolIds).toContain('Custom Tool')
    })
  })

  describe('tools.config.tool function', () => {
    const toolFunction = AgentBlock.tools.config?.tool

    it('records the provider sim-auto falls back to, since it has none of its own', () => {
      expect(toolFunction?.({ model: 'sim-auto' })).toBe('anthropic')
    })

    it('falls back to the same provider when no model is set', () => {
      expect(toolFunction?.({})).toBe('anthropic')
    })

    it('records the default provider for a model reference, not its written namespace', () => {
      expect(toolFunction?.({ model: 'openrouter/<variable.x>' })).toBe('anthropic')
    })
  })
})
