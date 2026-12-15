/**
 * A write must send exactly the fields its author set. The editor fills an unset dropdown with
 * its first option and keeps values typed for other operations, and all of them reach the tool.
 */
import { describe, expect, it } from 'vitest'
import { BambooHRBlock } from '@/blocks/blocks/bamboohr'
import type { SubBlockConfig } from '@/blocks/types'
import { buildBlockToolParamsTransform, prepareToolExecution } from '@/providers/utils'
import {
  bamboohrAddApplicationCommentTool,
  bamboohrAddTimeOffRequestCommentTool,
  bamboohrApproveTimeOffRequestTool,
  bamboohrCancelTimeOffRequestTool,
  bamboohrCreateEmployeeTool,
  bamboohrCreateTableRowTool,
  bamboohrCreateTimeOffRequestTool,
  bamboohrDeleteTableRowTool,
  bamboohrDenyTimeOffRequestTool,
  bamboohrUpdateApplicationStatusTool,
  bamboohrUpdateEmployeeTool,
  bamboohrUpdateTableRowTool,
  bamboohrUpdateTimeOffRequestTool,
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
  {
    tool: bamboohrCreateTimeOffRequestTool,
    args: {
      employeeId: '12',
      categoryId: '3',
      startDate: '2026-04-01',
      endDate: '2026-04-02',
      amount: 16,
    },
    body: {
      employeeId: 12,
      categoryId: 3,
      startDate: '2026-04-01',
      endDate: '2026-04-02',
      amount: 16,
    },
  },
  {
    tool: bamboohrApproveTimeOffRequestTool,
    args: { timeOffRequestId: '5' },
    body: {},
  },
  {
    tool: bamboohrDenyTimeOffRequestTool,
    args: { timeOffRequestId: '5', managerNote: 'Overlaps the launch' },
    body: { managerNote: 'Overlaps the launch' },
  },
  {
    tool: bamboohrCancelTimeOffRequestTool,
    args: { timeOffRequestId: '5' },
    body: undefined,
  },
  {
    tool: bamboohrUpdateApplicationStatusTool,
    args: { applicationId: '8', statusId: '2' },
    body: { status: 2 },
  },
  {
    tool: bamboohrUpdateTimeOffRequestTool,
    args: { timeOffRequestId: '5', employeeNote: 'Back on Friday' },
    body: { employeeNote: 'Back on Friday' },
  },
  {
    tool: bamboohrAddTimeOffRequestCommentTool,
    args: { timeOffRequestId: '5', comment: 'Covered by Sam' },
    body: { comment: 'Covered by Sam' },
  },
  {
    tool: bamboohrAddApplicationCommentTool,
    args: { applicationId: '8', comment: 'Strong portfolio' },
    body: { type: 'comment', comment: 'Strong portfolio' },
  },
  {
    tool: bamboohrDeleteTableRowTool,
    args: { employeeId: '12', table: 'jobInfo', rowId: '3' },
    body: undefined,
  },
] as const

type Params = Record<string, unknown>

function showsFor(subBlock: SubBlockConfig, operation: string): boolean {
  const condition = subBlock.condition
  if (!condition || typeof condition === 'function' || condition.field !== 'operation') return false
  const values = Array.isArray(condition.value) ? condition.value : [condition.value]
  return values.includes(operation)
}

/**
 * What the editor stores in a field its author never set: the first option of a dropdown the
 * operation shows, and whatever was typed while another operation was selected.
 */
function editorFields(operation: string): Params {
  return Object.fromEntries(
    BambooHRBlock.subBlocks.flatMap((subBlock): [string, unknown][] => {
      if (subBlock.type === 'dropdown') {
        const options = typeof subBlock.options === 'function' ? [] : (subBlock.options ?? [])
        const seeded = subBlock.value?.({}) ?? options[0]
        return [[subBlock.id, typeof seeded === 'object' ? seeded.id : seeded]]
      }
      if (showsFor(subBlock, operation)) return []
      return [[subBlock.id, subBlock.type === 'switch' ? true : '7']]
    })
  )
}

function sentBody(tool: (typeof WRITES)[number]['tool'], params: Params): unknown {
  const build: unknown = tool.request.body
  if (typeof build !== 'function') return undefined
  return build({ ...params, accessToken: 'token', domain: 'acme' })
}

function sentUrl(tool: (typeof WRITES)[number]['tool'], params: Params): unknown {
  const build: unknown = tool.request.url
  if (typeof build !== 'function') throw new Error(`${tool.id} has no URL builder`)
  return build({ ...params, accessToken: 'token', domain: 'acme' })
}

describe.each(WRITES)('$tool.id sends only what its author set ($args)', ({ tool, args, body }) => {
  it('from the editor', () => {
    const stored: Params = { ...editorFields(tool.id), ...args, operation: tool.id }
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
})
