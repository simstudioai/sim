import '@sim/testing/mocks/executor'

import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { executeBufferTool } from '@/lib/internal/buffer/execute-tool'
import { BufferBlock } from '@/blocks/blocks/buffer'
import { FlowBlock } from '@/blocks/blocks/flow'
import { HarmonicBlock } from '@/blocks/blocks/harmonic'
import { McpBlock } from '@/blocks/blocks/mcp'
import { getBlock } from '@/blocks/index'
import { GenericBlockHandler } from '@/executor/handlers/generic/handler'
import type { ExecutionContext } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import type { SerializedBlock } from '@/serializer/types'
import { executeTool } from '@/tools'
import bufferPostFixture from '@/tools/buffer/__fixtures__/post.json'
import { bufferCreatePostTool } from '@/tools/buffer/create_post'
import { bufferEditPostTool } from '@/tools/buffer/edit_post'
import type { BufferCreatePostParams, BufferEditPostParams } from '@/tools/buffer/types'
import { flowCreateBranchTool } from '@/tools/flow/create-branch'
import { flowListCommentsTool } from '@/tools/flow/list-comments'
import { flowListEntitiesTool } from '@/tools/flow/list-entities'
import { flowSetValueTool } from '@/tools/flow/set-value'
import type {
  FlowCreateBranchParams,
  FlowListCommentsParams,
  FlowListEntitiesParams,
  FlowSetValueParams,
  FlowUpdateCommentParams,
} from '@/tools/flow/types'
import { flowUpdateCommentTool } from '@/tools/flow/update-comment'
import { mcpRunOperationTool } from '@/tools/mcp/run-operation'
import type { ToolConfig } from '@/tools/types'
import { getTool } from '@/tools/utils'

const { mockNotifyDeprecatedModelUsed } = vi.hoisted(() => ({
  mockNotifyDeprecatedModelUsed: vi.fn(),
}))

vi.mock('@/lib/workflows/notifications/deprecated-model', () => ({
  notifyDeprecatedModelUsed: (...args: unknown[]) => mockNotifyDeprecatedModelUsed(...args),
}))

const mockGetBlock = vi.mocked(getBlock)
const mockGetTool = vi.mocked(getTool)
const mockExecuteTool = executeTool as Mock

describe('GenericBlockHandler', () => {
  let handler: GenericBlockHandler
  let mockBlock: SerializedBlock
  let mockContext: ExecutionContext
  let mockTool: ToolConfig

  beforeEach(() => {
    handler = new GenericBlockHandler()

    mockBlock = {
      id: 'generic-block-1',
      metadata: { id: 'custom-type', name: 'Test Generic Block' },
      position: { x: 40, y: 40 },
      config: { tool: 'some_custom_tool', params: { param1: 'value1' } },
      inputs: { param1: 'string' }, // Using ParamType strings
      outputs: {},
      enabled: true,
    }

    mockContext = {
      workflowId: 'test-workflow-id',
      blockStates: new Map(),
      blockLogs: [],
      metadata: { duration: 0 },
      environmentVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
      completedLoops: new Set(),
    }

    mockTool = {
      id: 'some_custom_tool',
      name: 'Some Custom Tool',
      description: 'Does something custom',
      version: '1.0',
      effect: 'write',
      params: { param1: { type: 'string' } },
      request: {
        url: 'https://example.com/api',
        method: 'POST',
        headers: () => ({ 'Content-Type': 'application/json' }),
        body: (params) => params,
      },
    }
    mockGetBlock.mockReturnValue(undefined)

    // Set up mockGetTool to return mockTool
    mockGetTool.mockImplementation((toolId) => {
      if (toolId === 'some_custom_tool') {
        return mockTool
      }
      return undefined
    })

    // Default mock implementations
    mockExecuteTool.mockResolvedValue({ success: true, output: { customResult: 'OK' } })
  })

  describe('deprecated model notice', () => {
    beforeEach(() => {
      mockNotifyDeprecatedModelUsed.mockReset().mockResolvedValue(undefined)
      mockGetTool.mockReturnValue(mockTool)
    })

    it('notifies when a block running a Sim model uses a deprecated one', async () => {
      mockBlock.config = { tool: 'llm_chat', params: {} }

      await handler.execute(mockContext, mockBlock, { model: 'claude-sonnet-4-0' })

      expect(mockNotifyDeprecatedModelUsed).toHaveBeenCalledWith({
        workflowId: 'test-workflow-id',
        model: 'claude-sonnet-4-0',
      })
    })

    it('stays silent when a third-party tool takes a model id it runs itself', async () => {
      mockBlock.config = { tool: 'modal_chat_completion', params: {} }

      await handler.execute(mockContext, mockBlock, { model: 'claude-sonnet-4-0' })

      expect(mockNotifyDeprecatedModelUsed).not.toHaveBeenCalled()
    })

    it('notifies for a Guardrails hallucination check, which runs the model', async () => {
      mockBlock.config = { tool: 'guardrails_validate', params: {} }

      await handler.execute(mockContext, mockBlock, {
        validationType: 'hallucination',
        model: 'claude-sonnet-4-0',
      })

      expect(mockNotifyDeprecatedModelUsed).toHaveBeenCalledWith({
        workflowId: 'test-workflow-id',
        model: 'claude-sonnet-4-0',
      })
    })

    it('stays silent for a Guardrails check that runs no model, despite a stale model value', async () => {
      mockBlock.config = { tool: 'guardrails_validate', params: {} }

      await handler.execute(mockContext, mockBlock, {
        validationType: 'pii',
        model: 'claude-sonnet-4-0',
      })

      expect(mockNotifyDeprecatedModelUsed).not.toHaveBeenCalled()
    })

    it('stays silent for a dry run or workflow test', async () => {
      mockBlock.config = { tool: 'llm_chat', params: {} }

      await handler.execute({ ...mockContext, sideEffects: {} } as ExecutionContext, mockBlock, {
        model: 'claude-sonnet-4-0',
      })

      expect(mockNotifyDeprecatedModelUsed).not.toHaveBeenCalled()
    })
  })

  describe('Flow field values', () => {
    const writes: unknown[] = []

    beforeEach(async () => {
      writes.length = 0
      mockGetBlock.mockReturnValue(FlowBlock)
      mockGetTool.mockReturnValue(flowSetValueTool)
      mockBlock.metadata = { id: 'flow', name: 'Flow' }
      mockBlock.config = { tool: 'flow_set_value', params: {} }
      const { validateRequiredParametersAfterMerge } =
        await vi.importActual<typeof import('@/tools/utils')>('@/tools/utils')
      mockExecuteTool.mockImplementation(async (toolId: string, params: FlowSetValueParams) => {
        validateRequiredParametersAfterMerge(toolId, flowSetValueTool, params)
        writes.push(await Response.json(flowSetValueTool.request.body?.(params)).json())
        return { success: true, output: {} }
      })
    })

    const values = ['123', 'true', '{"key":1}', '', null, 123, false, [1, '2'], { key: 1 }]
    it.each(values.map((value) => ({ value, encoded: JSON.stringify(value) })))(
      'preserves the JSON value $encoded on the provider wire',
      async ({ value, encoded }) => {
        await handler.execute(mockContext, mockBlock, {
          operation: 'set_value',
          projectId: 'project',
          entityId: 'entity',
          fieldKey: 'name',
          value: encoded,
        })
        expect(writes).toEqual([{ key: 'name', value }])
      }
    )

    it.each([undefined, '', '{"broken":', 'unquoted text'])(
      'rejects omitted or malformed JSON before sending a field write (%s)',
      async (value) => {
        await expect(
          handler.execute(mockContext, mockBlock, {
            operation: 'set_value',
            projectId: 'project',
            entityId: 'entity',
            fieldKey: 'name',
            value,
          })
        ).rejects.toThrow()
        expect(writes).toEqual([])
      }
    )

    it('rejects a whitespace-only field key before sending a write', async () => {
      await expect(
        handler.execute(mockContext, mockBlock, {
          operation: 'set_value',
          projectId: 'project',
          entityId: 'entity',
          fieldKey: ' \t ',
          value: '"updated"',
        })
      ).rejects.toThrow('Field key is required')
      expect(writes).toEqual([])
    })
  })

  describe('Flow list limits', () => {
    const requests: string[] = []

    beforeEach(() => {
      requests.length = 0
      mockGetBlock.mockReturnValue(FlowBlock)
      mockGetTool.mockReturnValue(flowListEntitiesTool)
      mockExecuteTool.mockImplementation(
        async (_toolId: string, params: FlowListEntitiesParams) => {
          const url = flowListEntitiesTool.request.url
          requests.push(typeof url === 'function' ? url(params) : url)
          return { success: true, output: {} }
        }
      )
      mockBlock.metadata = { id: 'flow', name: 'Flow' }
      mockBlock.config = { tool: 'flow_list_entities', params: {} }
    })

    it.each([
      { limit: null, expected: '50' },
      { limit: '', expected: '50' },
      { limit: '  ', expected: '50' },
      { limit: '25', expected: '25' },
    ])('sends page size $expected when the Limit input is $limit', async ({ limit, expected }) => {
      await handler.execute(mockContext, mockBlock, {
        operation: 'list_entities',
        domain: 'https://api.example.com',
        projectId: 'project',
        limit,
      })
      expect(requests.map((url) => new URL(url).searchParams.get('limit'))).toEqual([expected])
    })

    it('rejects an explicit zero instead of silently replacing it with the default', async () => {
      await expect(
        handler.execute(mockContext, mockBlock, {
          operation: 'list_entities',
          domain: 'https://api.example.com',
          projectId: 'project',
          limit: '0',
        })
      ).rejects.toThrow('Limit must be an integer between 1 and 1000')
      expect(requests).toEqual([])
    })
  })

  it.each([
    { selection: 'untouched', value: null, expected: undefined },
    { selection: 'cleared', value: '', expected: undefined },
    { selection: 'No', value: 'false', expected: false },
    { selection: 'Yes', value: true, expected: true },
  ])(
    'sends optional Flow booleans correctly for $selection dropdowns',
    async ({ value, expected }) => {
      const requests: { includeResolved: string | null; body: unknown }[] = []
      mockGetBlock.mockReturnValue(FlowBlock)
      mockBlock.metadata = { id: 'flow', name: 'Flow' }

      for (const tool of [flowListCommentsTool, flowUpdateCommentTool, flowCreateBranchTool]) {
        mockGetTool.mockReturnValue(tool)
        mockBlock.config = { tool: tool.id, params: {} }
        mockExecuteTool.mockImplementation(
          async (
            _toolId: string,
            params: FlowListCommentsParams & FlowUpdateCommentParams & FlowCreateBranchParams
          ) => {
            const url = tool.request.url
            requests.push({
              includeResolved: new URL(
                typeof url === 'function' ? url(params) : url
              ).searchParams.get('include_resolved'),
              body: await Response.json(tool.request.body?.(params) ?? null).json(),
            })
            return { success: true, output: {} }
          }
        )
        await handler.execute(mockContext, mockBlock, {
          operation: tool.id.replace('flow_', ''),
          domain: 'https://api.example.com',
          projectId: 'project',
          entityId: 'entity',
          commentId: 'comment',
          text: 'Updated comment',
          branchName: 'Pilot',
          includeResolved: value,
          resolved: value,
          isVariant: value,
        })
      }

      expect(requests).toEqual([
        { includeResolved: expected === undefined ? null : String(expected), body: null },
        {
          includeResolved: null,
          body:
            expected === undefined
              ? { text: 'Updated comment' }
              : { text: 'Updated comment', resolved: expected },
        },
        {
          includeResolved: null,
          body:
            expected === undefined ? { name: 'Pilot' } : { name: 'Pilot', is_variant: expected },
        },
      ])
    }
  )

  it.each([
    {
      selection: 'keep-current scheduling',
      optional: { mode: 'default', schedulingType: 'default', approvalChange: 'default' },
    },
    { selection: 'cleared structured editors', optional: { assets: '', metadata: '' } },
    {
      selection: 'untouched advanced fields',
      optional: { assets: null, metadata: null, mediaType: null },
    },
  ])('preserves existing Buffer state for a caption edit with $selection', async ({ optional }) => {
    mockGetBlock.mockReturnValue(BufferBlock)
    mockGetTool.mockReturnValue(bufferEditPostTool)
    const providerInputs: Record<string, unknown>[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body: { variables: { input: Record<string, unknown> } } = JSON.parse(String(init?.body))
      providerInputs.push(body.variables.input)
      return Response.json({
        data: { editPost: { __typename: 'PostActionSuccess', post: bufferPostFixture } },
      })
    })
    mockExecuteTool.mockImplementation(async (toolId: string, params: BufferEditPostParams) => {
      const response = await executeBufferTool({
        toolId,
        input: bufferEditPostTool.operation.input(params),
        headers: new Headers(),
        context: { workflowId: mockContext.workflowId, userId: 'user-1' },
        requestId: 'request-1',
      })
      if (!bufferEditPostTool.transformResponse) throw new Error('Missing response transformer')
      return bufferEditPostTool.transformResponse(response)
    })

    await handler.execute(
      mockContext,
      {
        ...mockBlock,
        metadata: { id: 'buffer', name: 'Buffer' },
        config: { tool: 'buffer_edit_post', params: {} },
      },
      {
        operation: 'edit_post',
        apiKey: 'buffer-key',
        postId: 'post-1',
        text: 'Updated caption',
        ...optional,
      }
    )

    expect(providerInputs).toEqual([{ id: 'post-1', text: 'Updated caption' }])
  })

  it.each([
    {
      operation: 'create_post',
      description: 'create defaults with untouched advanced fields',
      input: {
        channelId: 'channel-1',
        text: 'Caption',
        mode: 'addToQueue',
        schedulingType: null,
        mediaType: null,
        needsApproval: null,
      },
      expected: {
        channelId: 'channel-1',
        text: 'Caption',
        mode: 'addToQueue',
        schedulingType: 'automatic',
        assets: [],
        needsApproval: false,
      },
    },
    {
      operation: 'edit_post',
      description: 'media-only edit with an untouched caption',
      input: {
        postId: 'post-1',
        text: null,
        assets: [{ image: { url: 'https://example.com/image.png' } }],
      },
      expected: {
        id: 'post-1',
        assets: [{ image: { url: 'https://example.com/image.png' } }],
      },
    },
    {
      operation: 'edit_post',
      description: 'intentional caption clearing',
      input: { postId: 'post-1', text: null, clearText: true },
      expected: { id: 'post-1', text: null },
    },
  ])(
    'sends only requested Buffer changes: $description',
    async ({ operation, input, expected }) => {
      mockGetBlock.mockReturnValue(BufferBlock)
      const tool = operation === 'create_post' ? bufferCreatePostTool : bufferEditPostTool
      mockGetTool.mockReturnValue(tool)
      const providerInputs: Record<string, unknown>[] = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const body: { variables: { input: Record<string, unknown> } } = JSON.parse(
          String(init?.body)
        )
        providerInputs.push(body.variables.input)
        return Response.json({
          data: {
            [operation === 'create_post' ? 'createPost' : 'editPost']: {
              __typename: 'PostActionSuccess',
              post: bufferPostFixture,
            },
          },
        })
      })
      mockExecuteTool.mockImplementation(
        async (toolId: string, params: BufferCreatePostParams & BufferEditPostParams) => {
          const response = await executeBufferTool({
            toolId,
            input: tool.operation.input(params),
            headers: new Headers(),
            context: { workflowId: mockContext.workflowId, userId: 'user-1' },
            requestId: 'request-1',
          })
          if (!tool.transformResponse) throw new Error('Missing response transformer')
          return tool.transformResponse(response)
        }
      )
      await handler.execute(
        mockContext,
        {
          ...mockBlock,
          metadata: { id: 'buffer', name: 'Buffer' },
          config: { tool: tool.id, params: {} },
        },
        { operation, apiKey: 'buffer-key', ...input }
      )
      expect(providerInputs).toEqual([expected])
    }
  )

  it('executes the standalone stable MCP action after argument resolution with trusted block scope', async () => {
    mockGetBlock.mockReturnValue(McpBlock)
    mockGetTool.mockReturnValue(mcpRunOperationTool)
    mockExecuteTool.mockResolvedValue({
      success: true,
      output: { content: [{ type: 'text', text: 'done' }] },
    })
    const block: SerializedBlock = {
      ...mockBlock,
      metadata: { id: 'mcp', name: 'MCP' },
      config: { tool: 'mcp_run_operation', params: {} },
    }
    const result = await handler.execute(mockContext, block, {
      server: 'canonical-server',
      connection: 'mcp-cg-123456789012345678901',
      tool: 'read',
      arguments: '{"limit":2}',
    })
    expect(mockExecuteTool).toHaveBeenCalledWith(
      'mcp_run_operation',
      expect.objectContaining({
        server: 'canonical-server',
        connection: 'mcp-cg-123456789012345678901',
        tool: 'read',
        arguments: { limit: 2 },
      }),
      { executionContext: expect.objectContaining({ mcpBlockId: block.id }) }
    )
    expect(result).toEqual({ content: [{ type: 'text', text: 'done' }] })
  })

  /**
   * `table_insert_row` posts row data to an internal API and declares no `modelInput` — nothing on
   * that path reaches a model, and its provenance travels in the private bundle. Marking its
   * `secretProvenance` roots as required-to-project made a projection failure fatal for a tool with
   * no way to project, and the Table block's `parseJSON` throws once a placeholder stands where the
   * JSON object was. The whole run's registry latched, costing provenance for every later boundary
   * including the table write that prompted it.
   */
  it('keeps vouching when a bundle-only tool cannot project and its block params throw', async () => {
    mockTool.request.secretProvenance = {
      request: () => [{ key: '0', inputPaths: [['data', 'apiKey']] }],
      response: { incomplete: 'propagate' },
    } as never
    mockGetBlock.mockReturnValue({
      tools: {
        access: ['some_custom_tool'],
        config: {
          tool: () => 'some_custom_tool',
          params: (params: Record<string, unknown>) => {
            /**
             * Throws only on the projected copy. Real blocks reach this by validating or parsing a
             * field a placeholder now sits in — the Table block runs `parseJSON` over `data` — and
             * which shape breaks does not matter to the invariant under test.
             */
            if (typeof params.data === 'string' && params.data.includes('{{')) {
              throw new Error('cannot coerce a projected input')
            }
            return { data: params.data }
          },
        },
      },
      inputs: { data: { type: 'json', description: 'Row data' } },
    } as never)

    /** Valid JSON, so the block's first `params` call over the real inputs succeeds. */
    const rowJson = '{"apiKey":"x"}'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'ROW_SECRET', plaintext: rowJson, encryptedValue: 'encrypted-row-secret' },
    ])
    registry.recordResolvedAtInputPath('ROW_SECRET', rowJson, ['data'])
    registry.recordResolvedInputProjection(['data'], rowJson, '{{ROW_SECRET}}')
    mockContext.resolvedSecretTraceRegistry = registry

    await handler.execute(mockContext, mockBlock, { data: rowJson })

    expect(registry.isComplete()).toBe(true)
    expect(registry.getIncompletenessDiagnostics()).toBeUndefined()
  })

  it('traces each secret path without letting secret-valued controls change another path', async () => {
    mockTool.request.modelInput = {
      mode: 'private-provenance',
      inputPaths: () => [['input']],
    }
    mockGetBlock.mockReturnValue({
      tools: {
        access: ['some_custom_tool'],
        config: {
          tool: () => 'some_custom_tool',
          params: (params: Record<string, unknown>) =>
            params.operation === 'deep_research' ? { input: params.research_input } : {},
        },
      },
      inputs: {
        operation: { type: 'string', description: 'Operation' },
        research_input: { type: 'string', description: 'Research input' },
      },
    } as never)
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'OPERATION',
        plaintext: 'deep_research',
        encryptedValue: 'encrypted-operation',
      },
      { name: 'QUERY', plaintext: 'secret query', encryptedValue: 'encrypted-query' },
    ])
    registry.recordResolvedAtInputPath('OPERATION', 'deep_research', ['operation'])
    registry.recordResolvedInputProjection(['operation'], 'deep_research', '{{OPERATION}}')
    registry.recordResolvedAtInputPath('QUERY', 'secret query', ['research_input'])
    registry.recordResolvedInputProjection(['research_input'], 'secret query', '{{QUERY}}')
    mockContext.resolvedSecretTraceRegistry = registry

    await handler.execute(mockContext, mockBlock, {
      operation: 'deep_research',
      research_input: 'secret query',
    })

    expect(mockExecuteTool).toHaveBeenCalledWith(
      'some_custom_tool',
      expect.objectContaining({
        operation: 'deep_research',
        research_input: 'secret query',
        input: 'secret query',
      }),
      { executionContext: mockContext }
    )
    expect(registry.exportCommittedProvenanceForInputPaths([['input']])).toMatchObject({
      complete: true,
      entries: [{ name: 'QUERY', encryptedValue: 'encrypted-query' }],
    })
  })

  it('preserves a whole structured secret without changing the raw parsed value', async () => {
    mockTool.request.secretProvenance = {
      request: () => [{ key: 'data', inputPaths: [['data']] }],
    }
    mockGetBlock.mockReturnValue({
      tools: {
        access: ['some_custom_tool'],
        config: {
          tool: () => 'some_custom_tool',
          params: (params: Record<string, unknown>) => ({
            data: typeof params.data === 'string' ? JSON.parse(params.data) : params.data,
          }),
        },
      },
      inputs: {
        data: { type: 'json', description: 'Row data' },
      },
    } as never)
    const rawStructuredSecret = '{"nested":"value","url":"https://example.com/data","count":1}'
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'JSON_SECRET',
        plaintext: rawStructuredSecret,
        encryptedValue: 'encrypted-json',
      },
    ])
    registry.recordResolvedAtInputPath('JSON_SECRET', rawStructuredSecret, ['data'])
    registry.recordResolvedInputProjection(['data'], rawStructuredSecret, '{{JSON_SECRET}}')
    mockContext.resolvedSecretTraceRegistry = registry

    await handler.execute(mockContext, mockBlock, { data: rawStructuredSecret })

    expect(mockExecuteTool).toHaveBeenCalledWith(
      'some_custom_tool',
      expect.objectContaining({
        data: { nested: 'value', url: 'https://example.com/data', count: 1 },
      }),
      { executionContext: mockContext }
    )
    expect(registry.exportCommittedProvenanceForInputPaths([['data', 'nested']])).toMatchObject({
      complete: true,
      entries: [{ name: 'JSON_SECRET', encryptedValue: 'encrypted-json' }],
    })
    expect(registry.exportCommittedProvenanceForInputPaths([['data', 'count']])).toMatchObject({
      complete: true,
      entries: [{ name: 'JSON_SECRET', encryptedValue: 'encrypted-json' }],
    })
    expect(registry.exportCommittedProvenanceForInputPaths([['data', 'url']])).toMatchObject({
      complete: true,
      entries: [{ name: 'JSON_SECRET', encryptedValue: 'encrypted-json' }],
    })
  })

  it('preserves raw file execution while binding whole serialized descriptors to the file boundary', async () => {
    mockTool.params.audioFile = { type: 'file' }
    mockTool.params.audioUrl = { type: 'string' }
    mockTool.request.modelInput = {
      mode: 'private-provenance',
      inputPaths: () => [['audioUrl']],
    }
    mockGetBlock.mockReturnValue({
      tools: {
        access: ['some_custom_tool'],
        config: {
          tool: () => 'some_custom_tool',
          params: (params: Record<string, unknown>) => {
            const file =
              typeof params.audioFile === 'string' ? JSON.parse(params.audioFile) : params.audioFile
            if (!file || typeof file !== 'object' || !String(file.url).startsWith('https://')) {
              throw new Error('A valid HTTPS audio file is required')
            }
            return { audioUrl: String(file.url), audioFile: undefined }
          },
        },
      },
      inputs: {
        audioFile: { type: 'json', description: 'Audio file' },
      },
    } as never)
    const rawFile = '{"name":"audio.mp3","size":4,"url":"https://files.example/audio.mp3"}'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'FILE', plaintext: rawFile, encryptedValue: 'encrypted-file' },
    ])
    registry.recordResolvedAtInputPath('FILE', rawFile, ['audioFile'])
    registry.recordResolvedInputProjection(['audioFile'], rawFile, '{{FILE}}')
    mockContext.resolvedSecretTraceRegistry = registry

    await handler.execute(mockContext, mockBlock, { audioFile: rawFile })

    expect(mockExecuteTool).toHaveBeenCalledWith(
      'some_custom_tool',
      expect.objectContaining({
        audioFile: undefined,
        audioUrl: 'https://files.example/audio.mp3',
      }),
      { executionContext: mockContext }
    )
    expect(registry.isComplete()).toBe(true)
    expect(registry.exportCommittedProvenanceForInputPaths([['audioUrl']])).toMatchObject({
      complete: true,
      entries: [{ name: 'FILE', encryptedValue: 'encrypted-file' }],
    })
  })

  it('does not expose an invalid resolved Harmonic batch value in handler errors', async () => {
    const resolvedSecret = 'sk-live-invalid-json-secret'
    mockBlock.metadata = { id: 'harmonic', name: 'Harmonic' }
    mockGetBlock.mockReturnValue(HarmonicBlock)
    mockExecuteTool.mockResolvedValue({
      success: false,
      error: 'Harmonic "personUrns" must be a JSON array',
    })

    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'BATCH_IDENTIFIERS',
        plaintext: resolvedSecret,
        encryptedValue: 'encrypted-batch-identifiers',
      },
    ])
    registry.recordResolvedAtInputPath('BATCH_IDENTIFIERS', resolvedSecret, ['personUrns'])
    registry.recordResolvedInputProjection(['personUrns'], resolvedSecret, '{{BATCH_IDENTIFIERS}}')
    mockContext.resolvedSecretTraceRegistry = registry

    let thrown: unknown
    try {
      await handler.execute(mockContext, mockBlock, {
        operation: 'harmonic_batch_get_people',
        oauthCredential: 'credential-id',
        personUrns: resolvedSecret,
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toBe('Harmonic "personUrns" must be a JSON array')
    expect((thrown as Error).message).not.toContain(resolvedSecret)
    expect(mockExecuteTool).toHaveBeenCalledWith(
      'some_custom_tool',
      expect.objectContaining({ personUrns: resolvedSecret }),
      { executionContext: mockContext }
    )
  })
})
