/**
 * A write must send exactly the fields its author set. The editor fills an unset dropdown with
 * its first option and keeps values typed for other operations, and all of them reach the tool.
 */
import { describe, expect, it } from 'vitest'
import { BambooHRBlock } from '@/blocks/blocks/bamboohr'
import type { SubBlockConfig } from '@/blocks/types'
import { buildBlockToolParamsTransform, prepareToolExecution } from '@/providers/utils'
import {
  bamboohrCreateEmployeeTool,
  bamboohrCreateTableRowTool,
  bamboohrUpdateEmployeeTool,
  bamboohrUpdateTableRowTool,
} from '@/tools/bamboohr'

const VALUES = { workEmail: 'ana@acme.test', department: null }

const WRITES = [
  {
    tool: bamboohrUpdateEmployeeTool,
    args: { employeeId: '12', values: VALUES },
    body: VALUES,
  },
  {
    tool: bamboohrCreateTableRowTool,
    args: { employeeId: '12', table: 'jobInfo', values: VALUES },
    body: VALUES,
  },
  {
    tool: bamboohrUpdateTableRowTool,
    args: { employeeId: '12', table: 'jobInfo', rowId: '3', values: VALUES },
    body: VALUES,
  },
  {
    tool: bamboohrCreateEmployeeTool,
    args: { firstName: 'Ana', lastName: 'Diaz', values: VALUES },
    body: { ...VALUES, firstName: 'Ana', lastName: 'Diaz' },
  },
  {
    tool: bamboohrCreateEmployeeTool,
    args: { firstName: 'Ana', lastName: 'Diaz' },
    body: { firstName: 'Ana', lastName: 'Diaz' },
  },
] as const

type Params = Record<string, unknown>

/** What the editor stores in a field its author never set, or set for another operation. */
function editorValue(subBlock: SubBlockConfig): unknown {
  if (subBlock.type === 'dropdown') {
    const options = typeof subBlock.options === 'function' ? [] : (subBlock.options ?? [])
    const seeded = subBlock.value?.({}) ?? options[0]
    return typeof seeded === 'object' ? seeded.id : seeded
  }
  if (subBlock.type === 'switch') return true
  return '7'
}

const EDITOR_FIELDS: Params = Object.fromEntries(
  BambooHRBlock.subBlocks.map((subBlock) => [subBlock.id, editorValue(subBlock)])
)

function sentBody(tool: (typeof WRITES)[number]['tool'], params: Params): unknown {
  const build: unknown = tool.request.body
  if (typeof build !== 'function') throw new Error(`${tool.id} has no request body`)
  return build({ ...params, accessToken: 'token', domain: 'acme' })
}

function sentUrl(tool: (typeof WRITES)[number]['tool'], params: Params): unknown {
  const build: unknown = tool.request.url
  if (typeof build !== 'function') throw new Error(`${tool.id} has no URL builder`)
  return build({ ...params, accessToken: 'token', domain: 'acme' })
}

describe.each(WRITES)('$tool.id sends only what its author set ($args)', ({ tool, args, body }) => {
  it('from the editor', () => {
    const stored: Params = { ...EDITOR_FIELDS, values: undefined, ...args, operation: tool.id }
    const inputs = 'values' in args ? { ...stored, values: JSON.stringify(args.values) } : stored
    const mapped = BambooHRBlock.tools.config?.params?.(inputs) ?? {}
    const params = { ...inputs, ...mapped }
    expect(sentBody(tool, params)).toEqual(body)
    expect(sentUrl(tool, params)).toBe(sentUrl(tool, args))
  })

  it('from an agent', () => {
    const { paramsTransform } = buildBlockToolParamsTransform({
      operation: tool.id,
      blockSubBlocks: BambooHRBlock.subBlocks,
      blockParamsFn: BambooHRBlock.tools.config?.params,
      blockInputDefs: BambooHRBlock.inputs,
      toolParams: tool.params,
      canonicalGroups: [],
      scopedCanonicalModes: undefined,
    })
    const { toolParams } = prepareToolExecution(
      { id: tool.id, params: { userStatus: 'enabled', changeType: 'deleted' }, paramsTransform },
      args,
      {},
      'call-1'
    )
    expect(toolParams).toMatchObject(args)
    expect(sentBody(tool, toolParams)).toEqual(body)
  })

  it('from the API', () => {
    expect(sentBody(tool, args)).toEqual(body)
  })
})
