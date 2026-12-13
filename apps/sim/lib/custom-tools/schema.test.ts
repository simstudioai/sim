import { describe, expect, it } from 'vitest'
import { assertValidCustomToolDeclaration } from '@/lib/custom-tools/schema'

function declaration(overrides: {
  name?: string
  parametersType?: string
}): Record<string, unknown> {
  return {
    type: 'function',
    function: {
      name: overrides.name ?? 'lookup_order',
      description: 'Look an order up',
      parameters: {
        type: overrides.parametersType ?? 'object',
        properties: { id: { type: 'string' } },
      },
    },
  }
}

describe('assertValidCustomToolDeclaration', () => {
  it.each(['has spaces!', 'ünïcode', 'dots.in.name', 'a'.repeat(65)])(
    'refuses the unusable function name %j',
    (name) => {
      expect(() => assertValidCustomToolDeclaration(declaration({ name }))).toThrow(
        /function\.name/
      )
    }
  )
})
