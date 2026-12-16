/**
 * A block made on the canvas, through the API or Copilot, or as an Agent tool row starts with the
 * same values, so the three surfaces cannot drift apart again: before, the canvas wrote a switch's
 * `defaultValue` the API builder skipped (every updated Spotify playlist went public), and a tool
 * row read `value()` without the row's operation.
 */
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')

import { resolveOperationIds } from '@/lib/catalog/projection/block-summary'
import { createBlockFromParams } from '@/lib/workflows/editing/builders'
import { resolveDeclaredDefault, resolveDropdownFill } from '@/lib/workflows/subblocks/defaults'
import { seedToolRowParams } from '@/lib/workflows/tool-input/seeds'
import { getAllBlocks } from '@/blocks/registry'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import { offersAutoModel } from '@/blocks/utils'
import { prepareBlockState } from '@/stores/workflows/prepare-block-state'
import { encodeToolParamValue } from '@/tools/param-shape'
import { getSubBlocksForToolInput, getToolIdForOperation } from '@/tools/params'

/** The dropdowns and switches every surface seeds by the same rule, one declaration per id. */
function comparedFields(block: BlockConfig): SubBlockConfig[] {
  const declarations = new Map<string, number>()
  for (const subBlock of block.subBlocks) {
    declarations.set(subBlock.id, (declarations.get(subBlock.id) ?? 0) + 1)
  }
  return block.subBlocks.filter(
    (subBlock) =>
      (subBlock.type === 'dropdown' || subBlock.type === 'switch') &&
      declarations.get(subBlock.id) === 1 &&
      !subBlock.hidden &&
      !subBlock.readOnly &&
      subBlock.valueScope !== 'viewer' &&
      subBlock.id !== 'model' &&
      !offersAutoModel(subBlock)
  )
}

/** Stored as `null` or absent: both mean unset. */
function stored(value: unknown): unknown {
  return value === undefined ? null : value
}

describe('a new block starts with the same values on every surface', () => {
  it('holds the same dropdown and switch values from the canvas and the API builder', () => {
    const mismatches: string[] = []
    for (const block of getAllBlocks()) {
      const canvas = prepareBlockState({
        id: 'block',
        type: block.type,
        name: block.name,
        position: { x: 0, y: 0 },
      })
      const api = createBlockFromParams('block', { type: block.type, name: block.name })
      for (const subBlock of comparedFields(block)) {
        const fromCanvas = stored(canvas.subBlocks[subBlock.id]?.value)
        const fromApi = stored(api.subBlocks[subBlock.id]?.value)
        if (JSON.stringify(fromCanvas) !== JSON.stringify(fromApi)) {
          mismatches.push(
            `${block.type}.${subBlock.id}: canvas ${JSON.stringify(fromCanvas)}, API ${JSON.stringify(fromApi)}`
          )
        }
      }
    }
    expect(mismatches).toEqual([])
  })

  it('seeds an Agent tool row with what the API builder writes for its operation', () => {
    const mismatches: string[] = []
    let rowsChecked = 0
    for (const block of getAllBlocks()) {
      if (!block.tools?.access?.length) continue
      const operations = resolveOperationIds(block)
      const fields = comparedFields(block)
      const withoutOperation = fields.map((subBlock) =>
        JSON.stringify(resolveDeclaredDefault(subBlock, {}))
      )
      // An operation decides a default only where some field's default reads it.
      const decisive = operations.filter((operation) =>
        fields.some(
          (subBlock, index) =>
            JSON.stringify(resolveDeclaredDefault(subBlock, { operation })) !==
            withoutOperation[index]
        )
      )
      for (const operation of new Set([operations[0], ...decisive])) {
        const toolId = getToolIdForOperation(block.type, operation, block)
        const rowFields = toolId
          ? getSubBlocksForToolInput(
              toolId,
              block.type,
              operation ? { operation } : undefined,
              {},
              block
            )
          : null
        if (!rowFields) continue
        rowsChecked++
        const row = seedToolRowParams(rowFields.subBlocks, operation)
        const api = createBlockFromParams('block', {
          type: block.type,
          name: block.name,
          ...(operation && { inputs: { operation } }),
        })
        const compared = new Set(fields.map((subBlock) => subBlock.id))
        for (const subBlock of rowFields.subBlocks) {
          // A row shows some tool params as plain inputs in place of the block's field.
          if (!compared.has(subBlock.id) || !['dropdown', 'switch'].includes(subBlock.type))
            continue
          const apiValue = api.subBlocks[subBlock.id]?.value
          const fromApi =
            apiValue === null || apiValue === undefined ? '' : encodeToolParamValue(apiValue)
          const fromRow = row[subBlock.id] ?? ''
          if (fromRow !== fromApi) {
            mismatches.push(
              `${block.type}/${operation}.${subBlock.id}: row ${JSON.stringify(fromRow)}, API ${JSON.stringify(fromApi)}`
            )
          }
        }
      }
    }
    expect(rowsChecked).toBeGreaterThan(300)
    expect(mismatches).toEqual([])
  })
})

describe('the editor fills an empty dropdown it shows', () => {
  const status: SubBlockConfig = {
    id: 'status',
    title: 'Status',
    type: 'dropdown',
    options: [
      { label: 'Open', id: 'open' },
      { label: 'Closed', id: 'closed' },
    ],
    required: { field: 'operation', value: 'create' },
  }

  it('with its fill ahead of a static defaultValue, as the editor always wrote it', () => {
    // Pi runs a missing thinking level with thinking off, which is what the editor writes on
    // expand; `defaultValue: 'medium'` is only what a new block starts with.
    const thinkingLevel = getAllBlocks()
      .find((block) => block.type === 'pi')
      ?.subBlocks.find((subBlock) => subBlock.id === 'thinkingLevel')
    if (!thinkingLevel) throw new Error('the registry has no Pi thinking level')
    expect(resolveDropdownFill(thinkingLevel, {}, 'none')).toBe('none')
  })

  it('with its first option only where the field is required', () => {
    expect(resolveDropdownFill(status, { operation: 'create' }, 'open')).toBe('open')
    expect(resolveDropdownFill(status, { operation: 'update' }, 'open')).toBeUndefined()
  })
})
