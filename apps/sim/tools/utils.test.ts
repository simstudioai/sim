import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { prepareToolRequest } from '@/tools/request-transport'
import { transformTable } from '@/tools/shared/table'
import type { ToolConfig } from '@/tools/types'
import { createParamSchema, validateRequiredParametersAfterMerge } from '@/tools/utils'

describe('transformTable', () => {
  it.concurrent('should skip rows without Key or Value properties', () => {
    const table: any = [
      { id: '1', cells: { Key: 'name', Value: 'John Doe' } },
      { id: '2', cells: { Key: 'age' } }, // Missing Value
      { id: '3', cells: { Value: true } }, // Missing Key
      { id: '4', cells: {} }, // Empty cells
    ]

    const result = transformTable(table)

    expect(result).toEqual({
      name: 'John Doe',
    })
  })

  it.concurrent('should handle Value=0 and Value=false correctly', () => {
    const table = [
      { id: '1', cells: { Key: 'count', Value: 0 } },
      { id: '2', cells: { Key: 'enabled', Value: false } },
    ]

    const result = transformTable(table)

    expect(result).toEqual({
      count: 0,
      enabled: false,
    })
  })

  it.concurrent('should parse JSON string inputs and transform rows', () => {
    const table = [
      { id: '1', cells: { Key: 'city', Value: 'SF' } },
      { id: '2', cells: { Key: 'temp', Value: 64 } },
    ]
    const result = transformTable(JSON.stringify(table))

    expect(result).toEqual({
      city: 'SF',
      temp: 64,
    })
  })

  it.concurrent('should parse JSON string object inputs', () => {
    const result = transformTable(JSON.stringify({ a: 1, b: 'two' }))

    expect(result).toEqual({ a: 1, b: 'two' })
  })
})

describe('prepareToolRequest', () => {
  let mockTool: ToolConfig

  beforeEach(() => {
    mockTool = {
      id: 'test-tool',
      name: 'Test Tool',
      description: 'A test tool',
      version: '1.0.0',
      effect: 'write',
      params: {},
      request: {
        url: 'https://api.example.com',
        method: 'GET',
        headers: vi.fn().mockReturnValue({
          'Content-Type': 'application/json',
        }),
        body: vi.fn().mockReturnValue({ data: 'test-data' }),
      },
    }
  })

  it.concurrent('should handle preformatted content types', () => {
    // Set Content-Type to a preformatted type
    mockTool.request.headers = vi.fn().mockReturnValue({
      'Content-Type': 'application/x-www-form-urlencoded',
    })

    // Return a preformatted body
    mockTool.request.body = vi.fn().mockReturnValue('key1=value1&key2=value2')

    const params = { method: 'POST' }
    const result = prepareToolRequest(mockTool, params)

    expect(result.body).toBe('key1=value1&key2=value2')
  })

  it.concurrent('should omit proxyUrl when blank, whitespace, or absent', () => {
    expect(prepareToolRequest(mockTool, {}).proxyUrl).toBeUndefined()
    expect(prepareToolRequest(mockTool, { proxyUrl: '' }).proxyUrl).toBeUndefined()
    expect(prepareToolRequest(mockTool, { proxyUrl: '   ' }).proxyUrl).toBeUndefined()
  })

  it('marks custom headers containing resolved environment secrets as sensitive', () => {
    mockTool.request.headers = (params) => ({ 'X-Provider-Credential': params.headers.value })
    mockTool.request.redirectPolicy = () => ({
      mode: 'legacy',
      sendCredentialsOnCrossOriginRedirect: false,
    })
    const params = { headers: { value: 'resolved-secret' } }
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'PROVIDER_SECRET',
        plaintext: 'resolved-secret',
        encryptedValue: 'encrypted-secret',
      },
    ])
    registry.recordResolvedAtInputPath('PROVIDER_SECRET', 'resolved-secret', ['headers', 'value'])
    registry.recordResolvedInputProjection(
      ['headers', 'value'],
      'resolved-secret',
      '{{PROVIDER_SECRET}}'
    )

    expect(prepareToolRequest(mockTool, params, registry).redirectPolicy).toEqual({
      mode: 'legacy',
      sendCredentialsOnCrossOriginRedirect: false,
      sensitiveHeaders: ['x-provider-credential'],
    })
  })
})

describe('validateRequiredParametersAfterMerge', () => {
  let mockTool: ToolConfig

  beforeEach(() => {
    mockTool = {
      id: 'test-tool',
      name: 'Test Tool',
      description: 'A test tool',
      version: '1.0.0',
      effect: 'write',
      params: {
        required1: {
          type: 'string',
          required: true,
          visibility: 'user-or-llm',
        },
        required2: {
          type: 'number',
          required: true,
          visibility: 'user-or-llm',
        },
        optional: {
          type: 'boolean',
        },
      },
      request: {
        url: 'https://api.example.com',
        method: 'GET',
        headers: () => ({}),
      },
    }
  })

  it.concurrent('should throw error for missing required parameters', () => {
    expect(() => {
      validateRequiredParametersAfterMerge('test-tool', mockTool, {
        required1: 'value',
        // required2 is missing
      })
    }).toThrow('Required2 is required for Test Tool')
  })

  it.concurrent('should not throw error when all required parameters are provided', () => {
    expect(() => {
      validateRequiredParametersAfterMerge('test-tool', mockTool, {
        required1: 'value',
        required2: 42,
      })
    }).not.toThrow()
  })

  it.concurrent('should handle null and empty string values as missing', () => {
    expect(() => {
      validateRequiredParametersAfterMerge('test-tool', mockTool, {
        required1: null,
        required2: '',
      })
    }).toThrow('Required1 is required for Test Tool')
  })

  it.concurrent(
    'should not validate user-only parameters (they should be validated earlier)',
    () => {
      const toolWithUserOnlyParam = {
        ...mockTool,
        params: {
          ...mockTool.params,
          apiKey: {
            type: 'string' as const,
            required: true,
            visibility: 'user-only' as const, // This should NOT be validated here
          },
        },
      }

      // Should NOT throw for missing user-only params - they're validated at serialization
      expect(() => {
        validateRequiredParametersAfterMerge('test-tool', toolWithUserOnlyParam, {
          required1: 'value',
          required2: 42,
          // apiKey missing but it's user-only, so not validated here
        })
      }).not.toThrow()
    }
  )
})

describe('createParamSchema', () => {
  it.concurrent('should create parameter schema from custom tool schema', () => {
    const customTool = {
      id: 'test-tool',
      title: 'Test Tool',
      schema: {
        function: {
          name: 'testFunc',
          description: 'A test function',
          parameters: {
            type: 'object',
            properties: {
              required1: { type: 'string', description: 'Required param' },
              optional1: { type: 'number', description: 'Optional param' },
            },
            required: ['required1'],
          },
        },
      },
    }

    const result = createParamSchema(customTool)

    expect(result).toEqual({
      required1: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Required param',
      },
      optional1: {
        type: 'number',
        required: false,
        visibility: 'user-only',
        description: 'Optional param',
      },
    })
  })
})
