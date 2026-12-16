#!/usr/bin/env bun

/**
 * Ratchets the defaults that optional fields of update operations start with down to zero.
 *
 * An optional field nobody set stays unset, so an update leaves the provider's value alone
 * (`resolveDeclaredDefault`). A field that declares a default on an update operation is the
 * exception: a new block, an API-built block and an Agent tool row all start with it, and unless
 * the block's mapper drops it, every run writes it over whatever the provider holds. Some of these
 * defaults are wanted (a request flag, a required companion); each one should be a decision, not
 * an accident.
 *
 * Listed: every optional, visible action field on an operation whose operation or tool id names an
 * update (`update`, `edit`, `patch`, `modify`, `upsert`, `set`, `put`, `move`, `toggle`, `replace`,
 * `archive`) and neither names a create, whose tool writes,
 * holding a declared default (`value()`, or a dropdown's or switch's `defaultValue`) or a
 * `fillWhenShown` for that operation.
 * An empty default (`''`, "keep current") is not listed.
 *
 * - An entry not in the baseline fails: scope the default to create operations with `defaultFor`,
 *   or drop it. If the default is right, add the entry to the baseline by hand, so the review sees
 *   it.
 * - A baseline entry that is gone fails until the baseline is rewritten, so the list only shrinks.
 *
 * Regenerate after removing defaults: `bun run apps/sim/scripts/check-update-defaults.ts --update`
 * (it refuses to add entries).
 *
 * Run: `bun run check:update-defaults`
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.LOG_LEVEL ??= 'ERROR'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const BASELINE = path.join(ROOT, 'scripts/check-update-defaults.baseline.json')
const UPDATE_OPERATION =
  /(^|_)(update|edit|patch|modify|upsert|set|put|move|toggle|replace|archive)(_|$)/i
/** `create_project_update` posts a new status update: it creates, whatever its name says. */
const CREATE_OPERATION = /(^|_)create(_|$)/i

const { evaluateSubBlockCondition } = await import('@sim/workflow-code/catalog/canonical-index')
const { resolveOperationIds } = await import('@/lib/catalog/projection/block-summary')
const { resolveDropdownFill } = await import('@/lib/workflows/subblocks/defaults')
const { isSubBlockRequired } = await import('@/lib/workflows/tool-input/param-visibility')
const { getAllBlocks } = await import('@/blocks/registry')
const { getToolIdForOperation } = await import('@/tools/params')
const { getTool } = await import('@/tools/utils')

type Block = ReturnType<typeof getAllBlocks>[number]

/** Blocks whose tool is the model provider, resolved per run rather than from the registry. */
const MODEL_BLOCKS = new Set(['agent', 'evaluator', 'router', 'router_v2'])

/** Operations whose configured tool resolves to no registered tool, so they would go unchecked. */
const unresolved: string[] = []

function isUpdateOperation(block: Block, operation: string): boolean {
  if (!block.tools?.access?.length) return false
  let toolId: string | undefined
  try {
    toolId = getToolIdForOperation(block.type, operation, block)
  } catch {}
  const tool = toolId ? getTool(toolId) : undefined
  if (!toolId || !tool) {
    if (!MODEL_BLOCKS.has(block.type)) unresolved.push(`${block.type}/${operation}`)
    return false
  }
  if (tool.effect !== 'write') return false
  const ids = [operation, toolId]
  return ids.some((id) => UPDATE_OPERATION.test(id)) && !ids.some((id) => CREATE_OPERATION.test(id))
}

function collect(): string[] {
  const entries = new Set<string>()
  for (const block of getAllBlocks()) {
    for (const operation of resolveOperationIds(block)) {
      if (!isUpdateOperation(block, operation)) continue
      const values = { operation }
      for (const subBlock of block.subBlocks) {
        if (subBlock.id === 'operation' || subBlock.hidden || subBlock.readOnly) continue
        if (subBlock.mode === 'trigger' || subBlock.mode === 'trigger-advanced') continue
        if (!evaluateSubBlockCondition(subBlock.condition, values)) continue
        if (isSubBlockRequired(subBlock.required, values)) continue
        // With no first option offered, this is the declared default or the editor's fill.
        const value = resolveDropdownFill(subBlock, values, undefined)
        if (value === undefined || value === null || value === '') continue
        entries.add(`${block.type}/${operation}/${subBlock.id}=${JSON.stringify(value)}`)
      }
    }
  }
  return [...entries].sort()
}

if (import.meta.main) {
  const current = collect()
  if (unresolved.length > 0) {
    console.error(
      `✗ ${unresolved.length} operation(s) resolve to no registered tool, so they went unchecked:`
    )
    for (const operation of unresolved) console.error(`  ${operation}`)
    process.exit(1)
  }
  const update = process.argv.includes('--update')
  if (!existsSync(BASELINE) && !(update && process.argv.includes('--init'))) {
    console.error(
      `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; create one only with --update --init.`
    )
    process.exit(1)
  }
  const baseline: string[] = existsSync(BASELINE)
    ? JSON.parse(readFileSync(BASELINE, 'utf8'))
    : current
  const known = new Set(baseline)
  const now = new Set(current)
  const added = current.filter((entry) => !known.has(entry))
  const removed = baseline.filter((entry) => !now.has(entry))

  if (update) {
    if (added.length > 0) {
      console.error(`✗ Refused to add ${added.length} entries to the baseline; scope them instead:`)
      for (const entry of added) console.error(`  ${entry}`)
      process.exit(1)
    }
    writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`)
    console.log(`Wrote ${current.length} update defaults to ${path.relative(ROOT, BASELINE)}`)
    process.exit(0)
  }

  if (added.length > 0) {
    console.error('✗ Optional fields of update operations start with a value nobody chose:')
    for (const entry of added) console.error(`  ${entry}`)
    console.error(
      "Scope the default to create operations with `defaultFor` (and `dependsOn: ['operation']`), " +
        'or drop it. A default an update must send goes in the baseline by hand, for review.'
    )
  }
  if (removed.length > 0) {
    console.error('✗ Update defaults removed; shrink the baseline:')
    for (const entry of removed) console.error(`  ${entry}`)
    console.error('Run: bun run apps/sim/scripts/check-update-defaults.ts --update')
  }
  if (added.length > 0 || removed.length > 0) process.exit(1)
  console.log(`✓ Update defaults match the baseline (${current.length})`)
}
