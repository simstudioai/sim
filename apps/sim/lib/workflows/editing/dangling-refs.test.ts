import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import type { Mock } from 'vitest'
import { describe, expect, it, vi } from 'vitest'
import { createMcpToolOutputSnapshot } from '@/lib/mcp/output-schema'
import { collectDanglingBlockOutputReferences } from '@/lib/workflows/editing/lint'
import { FunctionBlock } from '@/blocks/blocks/function'
import { McpBlock } from '@/blocks/blocks/mcp'
import { getAllBlocks, getBlock, getBlockByToolName, getBlockRegistry } from '@/blocks/registry'

const mockGetBlock = getBlock as Mock
const mockGetAllBlocks = getAllBlocks as Mock
const mockGetBlockRegistry = getBlockRegistry as Mock
const mockGetBlockByToolName = getBlockByToolName as Mock
const REAL_BLOCKS: Record<string, unknown> = { mcp: McpBlock, function: FunctionBlock }
mockGetBlock.mockImplementation((type: string) => REAL_BLOCKS[type] ?? MOCK_BLOCKS[type])
mockGetAllBlocks.mockImplementation(() => Object.values(MOCK_BLOCKS))
mockGetBlockRegistry.mockImplementation(() => MOCK_BLOCKS)
mockGetBlockByToolName.mockImplementation(() => undefined)

/**
 * Overrides the global registry stub (every type resolves to a block with no
 * outputs) with the handful of real output shapes the unknown-field pass reads.
 */
const MOCK_BLOCKS = vi.hoisted(
  () =>
    ({
      starter: { type: 'starter', category: 'triggers', subBlocks: [], outputs: {} },
      start_trigger: {
        type: 'start_trigger',
        category: 'triggers',
        subBlocks: [{ id: 'inputFormat', type: 'input-format' }],
        outputs: {},
        triggers: { enabled: true, available: ['chat', 'manual', 'api'] },
      },
      api: {
        type: 'api',
        category: 'blocks',
        subBlocks: [],
        outputs: {
          data: { type: 'json', description: 'Response data' },
          status: { type: 'number', description: 'HTTP status' },
          headers: { type: 'json', description: 'Response headers' },
        },
      },
      function: {
        type: 'function',
        category: 'blocks',
        subBlocks: [],
        outputs: {
          result: { type: 'json', description: 'Return value' },
          stdout: { type: 'string', description: 'Console output' },
          files: { type: 'file[]', description: 'Files written' },
        },
      },
      agent: {
        type: 'agent',
        category: 'blocks',
        subBlocks: [],
        outputs: {
          content: { type: 'string', description: 'Generated response content' },
          model: { type: 'string', description: 'Model used' },
          tokens: { type: 'json', description: 'Token usage' },
          toolCalls: { type: 'json', description: 'Tool calls made' },
        },
      },
      table: {
        type: 'table',
        category: 'blocks',
        subBlocks: [],
        outputs: { success: { type: 'boolean', description: 'Operation success' } },
      },
      slack: { type: 'slack', category: 'blocks', subBlocks: [], outputs: {} },
      workflow_input: { type: 'workflow_input', category: 'blocks', subBlocks: [], outputs: {} },
    }) as Record<string, unknown>
)

function graph(
  blocks: Record<
    string,
    {
      type?: string
      name?: string
      triggerMode?: boolean
      data?: { canonicalModes?: Record<string, 'basic' | 'advanced'>; parentId?: string }
      subBlocks?: Record<string, { value?: unknown }>
    }
  >
) {
  return { blocks } as Parameters<typeof collectDanglingBlockOutputReferences>[0]
}

describe('collectDanglingBlockOutputReferences', () => {
  it('flags a reference to a deleted block in an API body', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        b1: {
          type: 'api',
          name: 'PostBack',
          subBlocks: { body: { value: '{"spec": "<attachformspec.result>"}' } },
        },
      })
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      blockId: 'b1',
      field: 'body',
      kind: 'block-output',
      value: ['<attachformspec.result>'],
    })
  })

  it.each([
    ['one long word', (n: number) => `<${'a'.repeat(n)}>`],
    ['one long word and a bad path', (n: number) => `<${'a'.repeat(n)}.!>`],
    ['a long run of indices', (n: number) => `<api1.data${'[1]'.repeat(n)}x>`],
  ])('checks a reference made of %s in linear time', (_name, reference) => {
    expectLinearGrowth((n) => {
      const blocks = graph({
        a1: { type: 'api', name: 'API1' },
        b1: { type: 'api', name: 'PostBack', subBlocks: { body: { value: reference(n) } } },
      })
      return () => collectDanglingBlockOutputReferences(blocks)
    }, 10_000)
  })

  it('resolves heads by normalized block name, id, and special prefixes', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        b1: { type: 'starter', name: 'Start' },
        lp: { type: 'loop', name: 'Lp' },
        b2: {
          type: 'api',
          name: 'Call',
          data: { parentId: 'lp' },
          subBlocks: {
            url: { value: 'https://x.test/<start.input>' },
            body: { value: '<loop.index> and <b1.input> are fine' },
          },
        },
      })
    )
    expect(findings).toHaveLength(0)
  })

  it('flags iteration fields read from outside their container, by name or bare prefix', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        lp: {
          type: 'loop',
          name: 'Lp',
          subBlocks: { whileCondition: { value: '<loop.index> < 3' } },
        },
        fan: { type: 'parallel', name: 'Fan' },
        inner: {
          type: 'function',
          name: 'Inner',
          data: { parentId: 'fan' },
          subBlocks: {
            code: { value: 'return [<lp.results>, <fan.index>, <parallel.currentItem>]' },
          },
        },
        after: {
          type: 'function',
          name: 'After',
          subBlocks: { code: { value: 'return [<lp.index>, <loop.currentItem>, <lp.results>]' } },
        },
      })
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      blockId: 'after',
      field: 'code',
      value: ['<lp.index>', '<loop.currentItem>'],
    })
  })

  it('ignores non-reference angle text (Slack links, comparisons, bare tags)', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        b1: {
          type: 'slack',
          name: 'Notify',
          subBlocks: {
            text: { value: 'See <https://sim.ai|the docs> or <b>bold</b>, math a<b.c && d>e' },
          },
        },
      })
    )
    expect(findings).toHaveLength(0)
  })

  it('flags a deleted block referenced from function code', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        b1: {
          type: 'function',
          name: 'Fn',
          subBlocks: { code: { value: 'const rows = <deletedblock.rows>\nreturn rows' } },
        },
      })
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      blockId: 'b1',
      field: 'code',
      kind: 'block-output',
      value: ['<deletedblock.rows>'],
    })
  })

  it('walks nested values like inputMapping objects', () => {
    const findings = collectDanglingBlockOutputReferences(
      graph({
        b1: {
          type: 'workflow_input',
          name: 'Invoke',
          subBlocks: { inputMapping: { value: { lead: '<ghostblock.output.lead>' } } },
        },
      })
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]!.field).toBe('inputMapping')
  })

  describe('unknown output fields', () => {
    it('flags a path whose head resolves but whose first segment is not a declared output', () => {
      const findings = collectDanglingBlockOutputReferences(
        graph({
          b1: { type: 'function', name: 'Guard' },
          b2: {
            type: 'api',
            name: 'Call',
            subBlocks: { body: { value: '{"a": "<guard.reslt>", "b": "<guard.result.rows>"}' } },
          },
        })
      )
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({
        blockId: 'b2',
        field: 'body',
        kind: 'block-output',
        value: ['<guard.reslt>'],
      })
      expect(findings[0]!.reason).toMatch(
        /^unknown-field: "Guard" \(function\) has no output field "reslt"/
      )
      expect(findings[0]!.reason).toContain('Available fields: result, stdout, files')
    })

    it('accepts the implicit error output on every block', () => {
      const findings = collectDanglingBlockOutputReferences(
        graph({
          b1: { type: 'function', name: 'Guard' },
          b2: {
            type: 'function',
            name: 'Collector',
            subBlocks: {
              code: { value: 'return { failure: <guard.error>, out: <guard.result> }' },
            },
          },
        })
      )
      expect(findings).toHaveLength(0)
    })

    it("accepts a block's declared error outputs as it accepts error, and flags them elsewhere", () => {
      const findings = collectDanglingBlockOutputReferences(
        graph({
          b1: { type: 'function', name: 'Guard' },
          b2: { type: 'api', name: 'Call' },
          b3: {
            type: 'function',
            name: 'Collector',
            subBlocks: {
              code: { value: 'return [<guard.errorMessage>, <call.error>, <call.errorMessage>]' },
            },
          },
        })
      )
      expect(findings.map((finding) => finding.value)).toEqual([['<call.errorMessage>']])
    })

    it('flags a base output on an agent whose responseFormat replaces its outputs', () => {
      const responseFormat = JSON.stringify({
        type: 'object',
        properties: { title: { type: 'string' }, summary: { type: 'string' } },
      })
      const findings = collectDanglingBlockOutputReferences(
        graph({
          b1: {
            type: 'agent',
            name: 'AccessAgent',
            subBlocks: { responseFormat: { value: responseFormat } },
          },
          b2: {
            type: 'api',
            name: 'Post',
            subBlocks: { body: { value: '<accessagent.content> and <accessagent.title>' } },
          },
        })
      )
      expect(findings).toHaveLength(1)
      expect(findings[0]!.value).toEqual(['<accessagent.content>'])
      expect(findings[0]!.reason).toContain('Available fields: title, summary')
    })

    it('does not flag an agent whose responseFormat cannot be parsed', () => {
      const findings = collectDanglingBlockOutputReferences(
        graph({
          start: { type: 'starter', name: 'Start' },
          b1: {
            type: 'agent',
            name: 'Writer',
            subBlocks: { responseFormat: { value: '<start.schema>' } },
          },
          b2: { type: 'api', name: 'Post', subBlocks: { body: { value: '<writer.anything>' } } },
        })
      )
      expect(findings).toHaveLength(0)
    })

    it('does not flag dynamic-output blocks: triggers, subflow containers, tables, no-output types', () => {
      const findings = collectDanglingBlockOutputReferences(
        graph({
          start: {
            type: 'start_trigger',
            name: 'Start',
            subBlocks: { inputFormat: { value: [{ name: 'customerId', type: 'string' }] } },
          },
          loop1: { type: 'loop', name: 'Batch' },
          par1: { type: 'parallel', name: 'Fanout' },
          tbl: { type: 'table', name: 'Leads' },
          hook: { type: 'slack', name: 'Notify', triggerMode: true },
          plain: { type: 'slack', name: 'Post' },
          consumer: {
            type: 'api',
            name: 'Call',
            subBlocks: {
              body: {
                value:
                  '<start.customerId> <start.anything> <batch.results> <fanout.results> <leads.row> <notify.payload> <post.whatever>',
              },
            },
          },
        })
      )
      expect(findings).toHaveLength(0)
    })
  })
  describe('MCP structured replies', () => {
    const ON_CALL_SCHEMA = {
      type: 'object' as const,
      properties: {
        role: { type: 'string' },
        person: {
          type: 'object',
          properties: { id: { type: 'string' } },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    }

    function mcpGraph(
      reference: string,
      snapshot?: unknown,
      extra: { toolReference?: string; canonicalModes?: Record<string, 'basic' | 'advanced'> } = {}
    ) {
      return graph({
        oncall: {
          type: 'mcp',
          name: 'On call',
          ...(extra.canonicalModes ? { data: { canonicalModes: extra.canonicalModes } } : {}),
          subBlocks: {
            operation: { value: 'run' },
            serverSelector: { value: 'server-1' },
            toolSelector: { value: 'on_call' },
            ...(extra.toolReference ? { toolReference: { value: extra.toolReference } } : {}),
            ...(snapshot === undefined ? {} : { toolOutputSchema: { value: snapshot } }),
          },
        },
        fn: {
          type: 'function',
          name: 'Parse',
          subBlocks: { code: { value: `return ${reference}` } },
        },
      })
    }

    const declared = createMcpToolOutputSnapshot('server-1', 'on_call', ON_CALL_SCHEMA)

    it('accepts a path the declared output schema has', () => {
      expect(
        collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.person.id>', declared)
        )
      ).toEqual([])
      expect(collectDanglingBlockOutputReferences(mcpGraph('<oncall.content>', declared))).toEqual(
        []
      )
    })

    it('flags a structuredContent field the declared schema does not have, naming the declared ones', () => {
      const [finding, ...rest] = collectDanglingBlockOutputReferences(
        mcpGraph('<oncall.structuredContent.onCall>', declared)
      )
      expect(rest).toEqual([])
      expect(finding).toMatchObject({ blockId: 'fn', value: ['<oncall.structuredContent.onCall>'] })
      expect(finding?.reason).toMatch(
        /^unknown-field: "On call" \(mcp\) has no output field "structuredContent.onCall"/
      )
      expect(finding?.reason).toContain('structuredContent.role, structuredContent.person')
    })

    it('flags a nested field under a declared object', () => {
      const [finding] = collectDanglingBlockOutputReferences(
        mcpGraph('<oncall.structuredContent.person.email>', declared)
      )
      expect(finding?.reason).toContain('"structuredContent.person.email"')
      expect(finding?.reason).toContain('structuredContent.person.id')
    })

    it('reads the operation from the saved mode, not a dormant member', () => {
      expect(
        collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.role>', declared, {
            toolReference: 'add_note',
            canonicalModes: { tool: 'basic' },
          })
        )
      ).toEqual([])
    })

    it('checks repeated array indices the way the run resolves them', () => {
      const grid = createMcpToolOutputSnapshot('server-1', 'on_call', {
        type: 'object',
        properties: {
          rows: {
            type: 'array',
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: { type: 'string' } },
                additionalProperties: false,
              },
            },
          },
        },
      })
      expect(
        collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.rows[0][1].id>', grid)
        )
      ).toEqual([])
      const [finding] = collectDanglingBlockOutputReferences(
        mcpGraph('<oncall.structuredContent.rows[0][1].nope>', grid)
      )
      expect(finding?.reason).toContain('Declared fields: structuredContent.rows.id')
    })

    it('accepts an undeclared field of an object the schema leaves open', () => {
      const open = createMcpToolOutputSnapshot('server-1', 'on_call', {
        type: 'object',
        properties: {
          role: { type: 'string' },
          person: { type: 'object', properties: { id: { type: 'string' } } },
        },
        additionalProperties: false,
      })
      expect(
        collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.person.email>', open)
        )
      ).toEqual([])
    })

    it('accepts a path inside the elements of an array that declares no items', () => {
      const untypedItems = createMcpToolOutputSnapshot('server-1', 'on_call', {
        type: 'object',
        properties: { rows: { type: 'array' } },
        additionalProperties: false,
      })
      expect(
        collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.rows.0.id>', untypedItems)
        )
      ).toEqual([])
    })

    it('keeps flagging structuredContent when the operation declares no schema', () => {
      for (const snapshot of [
        undefined,
        createMcpToolOutputSnapshot('server-1', 'on_call', undefined),
      ]) {
        const [finding] = collectDanglingBlockOutputReferences(
          mcpGraph('<oncall.structuredContent.role>', snapshot)
        )
        expect(finding?.reason).toMatch(/has no output field "structuredContent"/)
      }
    })
  })
})
