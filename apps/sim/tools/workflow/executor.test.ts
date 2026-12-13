import { describe, expect, it } from 'vitest'
import { workflowExecutorTool } from '@/tools/workflow/executor'

describe('workflowExecutorTool', () => {
  describe('operation.secretProvenance', () => {
    const selectProvenance = workflowExecutorTool.operation.secretProvenance?.request

    it('owns its fail-closed response provenance policy in the tool config', () => {
      expect(workflowExecutorTool.operation.secretProvenance?.response).toEqual({
        incomplete: 'reject',
      })
    })

    it.each([
      {
        name: 'object input',
        inputMapping: { token: 'secret-value' },
        expected: { token: 'secret-value' },
      },
      {
        name: 'JSON input',
        inputMapping: '{"token":"secret-value"}',
        expected: { token: 'secret-value' },
      },
      {
        name: 'invalid JSON input',
        inputMapping: 'not valid JSON',
        expected: {},
      },
      {
        name: 'missing input',
        inputMapping: undefined,
        expected: {},
      },
    ])(
      'selects the inputMapping root and preserves $name body normalization',
      ({ inputMapping, expected }) => {
        const params = { workflowId: 'test-workflow-id', inputMapping }

        expect(selectProvenance?.(params)).toEqual([
          { key: 'input', inputPaths: [['inputMapping']] },
        ])
        expect(workflowExecutorTool.operation.input(params)).toMatchObject({ input: expected })
      }
    )
  })

  describe('operation.input', () => {
    const buildBody = workflowExecutorTool.operation.input

    it.concurrent('should pass through object inputMapping unchanged (LLM-provided args)', () => {
      const params = {
        workflowId: 'test-workflow-id',
        inputMapping: { firstName: 'John', lastName: 'Doe', age: 30 },
      }

      const result = buildBody(params)

      expect(result).toEqual({
        input: { firstName: 'John', lastName: 'Doe', age: 30 },
        triggerType: 'workflow',
        useDraftState: true,
      })
    })

    it.concurrent('should use deployed state when isDeployedContext is true', () => {
      const params = {
        workflowId: 'test-workflow-id',
        inputMapping: { name: 'Test' },
        _context: { isDeployedContext: true },
      }

      const result = buildBody(params)

      expect(result).toEqual({
        input: { name: 'Test' },
        triggerType: 'workflow',
        useDraftState: false,
      })
    })

    it.concurrent('should declare parentWorkspaceId when the context has a workspace', () => {
      const params = {
        workflowId: 'test-workflow-id',
        inputMapping: { name: 'Test' },
        _context: { workspaceId: 'workspace-parent' },
      }

      const result = buildBody(params)

      expect(result).toEqual({
        input: { name: 'Test' },
        triggerType: 'workflow',
        useDraftState: true,
        parentWorkspaceId: 'workspace-parent',
      })
    })

    it.concurrent('should parse JSON string inputMapping (UI-provided via tool-input)', () => {
      const params = {
        workflowId: 'test-workflow-id',
        inputMapping: '{"firstName": "John", "lastName": "Doe"}',
      }

      const result = buildBody(params)

      expect(result).toEqual({
        input: { firstName: 'John', lastName: 'Doe' },
        triggerType: 'workflow',
        useDraftState: true,
      })
    })

    it.concurrent('should not modify object with string values that look like JSON', () => {
      const params = {
        workflowId: 'test-workflow-id',
        inputMapping: { data: '{"nested": "json"}' },
      }

      const result = buildBody(params)

      expect(result).toEqual({
        input: { data: '{"nested": "json"}' },
        triggerType: 'workflow',
        useDraftState: true,
      })
    })
  })

  describe('transformResponse', () => {
    const transformResponse = workflowExecutorTool.transformResponse!

    function mockResponse(body: any, status = 200): Response {
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as unknown as Response
    }

    it.concurrent('should parse standard format failure', async () => {
      const body = {
        success: false,
        executionId: '550e8400-e29b-41d4-a716-446655440000',
        output: {},
        error: 'Something went wrong',
      }

      const result = await transformResponse(mockResponse(body))

      expect(result.success).toBe(false)
      expect(result.error).toBe('Something went wrong')
    })

    it.concurrent('should default success to false when missing', async () => {
      const body = { output: { data: 'test' } }

      const result = await transformResponse(mockResponse(body))

      expect(result.success).toBe(false)
      expect(result.output).toEqual({ data: 'test' })
    })
  })
})
