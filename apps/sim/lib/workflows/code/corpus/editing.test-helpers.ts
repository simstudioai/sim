/**
 * The editing-fidelity harness: canvas (the editing engine's operations and the graph they store)
 * and workflow source stay in lockstep. `runFuzzTrials` starts from corpus workflows, applies
 * random sequences of real canvas edits (`canvas-ops.test-helpers.ts`), reads the stored graph as
 * source and applies it back unchanged, which must change nothing (P6 and P7 over edited graphs),
 * then makes one random edit to the source, which must change the stored graph by exactly that
 * edit and nothing else.
 *
 * Every trial is a seeded PRNG stream, so a failure names its seed and, shrunk by dropping canvas
 * edits one at a time while it still fails, its minimal edit sequence.
 *
 * `describeRegistrySlice` adds every registry block type through the editing engine with
 * non-default values in every subblock kind it has, and its source must apply back unchanged.
 *
 * Both split across test files (`editing-fuzz-<n>.corpus.test.ts`,
 * `editing-registry-<n>.corpus.test.ts`) so CI shards run them in parallel; together the fuzz
 * files run trials `0..EDITING_FUZZ_ITERATIONS-1` (default 1,500) exactly once, and the registry
 * files every block type once. In one file the two took 75-115 s on a loaded CI runner; locally
 * the registry sweep took about six times the fuzz's 40 s. `EDITING_FUZZ_SEED` moves the seeds and `EDITING_FUZZ_REPORT_PATH` writes
 * each slice's stats beside it as `<name>.fuzz-<n>.json` and `<name>.registry-<n>.json`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getErrorMessage } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import {
  type CanonicalBlock,
  type CanonicalWorkflow,
  executableInactiveParams,
  executableView,
  setOwn,
} from '@sim/workflow-code'
import { normalizeWorkflowBlockName } from '@sim/workflow-types/workflow'
import { describe, expect, it } from 'vitest'
import { registryCatalog as catalog } from '@/lib/workflows/code/catalog/registry-catalog.test-helpers'
import { DEFAULT_CORPUS_SEED } from '@/lib/workflows/code/corpus'
import {
  applyCanvasOp,
  CANVAS_OP_KINDS,
  type CanvasOp,
  canvasRegistry,
  editableSubBlocks,
  fillInputs,
  randomCanvasOp,
} from '@/lib/workflows/code/corpus/canvas-ops.test-helpers'
import { corpusSubjects } from '@/lib/workflows/code/corpus/fixtures.test-helpers'
import { findDifferences } from '@/lib/workflows/code/corpus/proof'
import { createSeededRandom, type SeededRandom } from '@/lib/workflows/code/corpus/random'
import {
  applySource,
  type GotSource,
  getSource,
  hintsOfLock,
  printFiles,
} from '@/lib/workflows/code/corpus/source-harness.test-helpers'
import { createMaterializeHooks } from '@/lib/workflows/code/materialize-hooks'
import type { EditWorkflowOperation } from '@/lib/workflows/editing/types'
import type { BlockConfig } from '@/blocks/types'
import type { BlockState, WorkflowState } from '@/stores/workflows/workflow/types'

/** Trials across every fuzz slice; a long local run sets `EDITING_FUZZ_ITERATIONS` higher. */
const ITERATIONS = Number(process.env.EDITING_FUZZ_ITERATIONS ?? 1_500)
const BASE_SEED = Number(process.env.EDITING_FUZZ_SEED ?? DEFAULT_CORPUS_SEED)
const REPORT_PATH = process.env.EDITING_FUZZ_REPORT_PATH
/** The fuzz test files (`editing-fuzz-<n>.corpus.test.ts`), so CI shards can run them apart. */
export const FUZZ_SLICES = 3
/** The registry block-type test files (`editing-registry-<n>.corpus.test.ts`), split the same way. */
export const REGISTRY_SLICES = 3
const MAX_EDITS_PER_TRIAL = 6
/** A slice stops collecting after this many failures; each one is already shrunk. */
const MAX_REPORTED_FAILURES = 10
/** A slice this long draws every canvas op kind, so it must apply each at least once. */
export const COVERAGE_MIN_TRIALS = 500

export const subjects = corpusSubjects().filter((subject) => !subject.unknownTypes)
const hooks = createMaterializeHooks()

export const EMPTY: WorkflowState = {
  blocks: {},
  edges: [],
  loops: {},
  parallels: {},
  variables: {},
}

export function replay(start: WorkflowState, ops: CanvasOp[]): WorkflowState {
  let state = start
  for (const op of ops) state = applyCanvasOp(state, op).state
  return state
}

export function engineOp(...operations: EditWorkflowOperation[]): CanvasOp {
  return { kind: 'connect', via: 'engine', operations }
}

function attempt(run: () => string | null): string | null {
  try {
    return run()
  } catch (error) {
    return `threw: ${getErrorMessage(error, String(error))}`
  }
}

function compileErrors(applied: ReturnType<typeof applySource>): string {
  return applied.compiled.diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => `${d.code} ${d.message}`)
    .join('; ')
}

/** Why `source get` → `source apply` of the unchanged files is not a no-op, or `null`. */
export function noopFailure(state: WorkflowState): string | null {
  const got = getSource(state, catalog)
  const applied = applySource(state, got, got.files, catalog)
  if (!applied.materialized) return `compile: ${compileErrors(applied)}`
  const differences = findDifferences(state, applied.materialized.state, 5)
  if (differences.length > 0) return `state: ${JSON.stringify(differences)}`
  if (!applied.noop) return 'diff: an unchanged source diffs as a change'
  return null
}

/** One source-level edit: the model it writes, and the stored paths it may and must change. */
export interface CodeEdit {
  kind:
    | 'set-param'
    | 'toggle-enabled'
    | 'rename'
    | 'delete-block'
    | 'remove-edge'
    | 'edit-variable'
    | 'add-block'
  target: CanonicalWorkflow
  /** Whether a path (RFC 6901, into the stored state) is one the edit may change. */
  allowed: (path: string) => boolean
  /** Path prefixes the edit must change. */
  required: string[]
  /** Config keys may change value but never appear or disappear. */
  rewritesOnly?: boolean
  /** For a rename, the key the edited block moves from and to. */
  renamed?: { from: string; to: string }
}

const CODE_EDIT_KINDS: ReadonlyArray<CodeEdit['kind']> = [
  'set-param',
  'toggle-enabled',
  'rename',
  'delete-block',
  'remove-edge',
  'edit-variable',
  'add-block',
]

/** Stored subblock values (`<old.x>` → `<new.x>` after a rename). */
const SUBBLOCK_VALUE = /^\/blocks\/[^/]+\/subBlocks\/[^/]+\/value(\/|$)/
/** A pair's stored mode. */
const CANONICAL_MODE = /^\/blocks\/[^/]+\/data\/canonicalModes(\/|$)/
/** A loop or parallel config, in `block.data` and the subflow maps. */
const SUBFLOW_CONFIG =
  /^\/(blocks\/[^/]+\/data\/(count|collection|whileCondition|doWhileCondition|batchSize)|loops\/[^/]+\/[^/]+|parallels\/[^/]+\/[^/]+)$/
/** Container membership in the subflow maps. */
const SUBFLOW_NODES = /^\/(loops|parallels)\/[^/]+\/nodes(\/|$)/
/** A whole block appearing or disappearing. */
const WHOLE_BLOCK = /^\/blocks\/[^/]+$/

function idOf(got: GotSource, key: string): string {
  const entry = got.lock.blocks[key]
  if (!entry) throw new Error(`no lock entry for ${key}`)
  return entry.id
}

/**
 * Active free-text params of a block that no other field's visibility or options read, so a new
 * value changes that one field and nothing it gates.
 */
function freeTextParams(block: CanonicalBlock): string[] {
  const config = canvasRegistry().byType.get(block.type)
  if (!config) return []
  const inactive = new Set(executableInactiveParams(block, catalog))
  const gates = new Set<string>()
  for (const subBlock of config.subBlocks) {
    const condition = subBlock.condition
    if (condition && typeof condition === 'object' && typeof condition.field === 'string') {
      gates.add(condition.field)
      if (condition.and && typeof condition.and.field === 'string') gates.add(condition.and.field)
    }
    const dependsOn = subBlock.dependsOn
    for (const dependency of Array.isArray(dependsOn) ? dependsOn : (dependsOn?.all ?? [])) {
      gates.add(dependency)
    }
  }
  return Object.entries(block.params)
    .filter(([id, param]) => {
      if (param.kind !== 'value' || typeof param.value !== 'string') return false
      if (inactive.has(id) || gates.has(id)) return false
      return config.subBlocks.some(
        (s) =>
          s.id === id &&
          !s.password &&
          !s.hidden &&
          !s.canonicalParamId &&
          (s.type === 'short-input' || s.type === 'long-input')
      )
    })
    .map(([id]) => id)
    .sort(compareStrings)
}

/** Every string inside `value` with `rewrite` applied. */
function mapStrings(value: unknown, rewrite: (text: string) => string): unknown {
  if (typeof value === 'string') return rewrite(value)
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, rewrite))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, mapStrings(member, rewrite)])
  ) as unknown
}

/**
 * Renames block `from` to `to` as an author would: its key and display name, the children and
 * edges that name it, and every reference to it (`<from.x>` → `<to.x>`), which is what the
 * printed file's interpolations compile to once the name changes.
 */
function rekey(workflow: CanonicalWorkflow, from: string, to: string, name: string): void {
  const rewrite = (text: string) => text.split(`<${from}.`).join(`<${to}.`)
  const blocks: CanonicalWorkflow['blocks'] = {}
  for (const [key, block] of Object.entries(workflow.blocks)) {
    const next: CanonicalBlock = {
      ...block,
      params: mapStrings(block.params, rewrite) as CanonicalBlock['params'],
      ...(block.branches && {
        branches: mapStrings(block.branches, rewrite) as CanonicalBlock['branches'],
      }),
      ...(block.subflow && {
        subflow: mapStrings(block.subflow, rewrite) as CanonicalBlock['subflow'],
      }),
      ...(key === from && { key: to, name }),
      ...(block.parent === from && { parent: to }),
    }
    setOwn(blocks, key === from ? to : key, next)
  }
  workflow.blocks = blocks
  workflow.edges = workflow.edges.map((edge) => ({
    ...edge,
    from: edge.from === from ? to : edge.from,
    to: edge.to === from ? to : edge.to,
  }))
}

/**
 * Renames block `from` in the source. Every stored reference to it is rewritten, and a pair whose
 * value held one is written through the member that takes text: whether a selector or typed text
 * produced a value is canvas state source keeps only for a plain id (DESIGN.md "Preserved state").
 */
export function renameEdit(got: GotSource, from: string, name: string): CodeEdit {
  const target: CanonicalWorkflow = structuredClone(got.lockless.workflow)
  const to = normalizeWorkflowBlockName(name)
  rekey(target, from, to, name)
  const at = `/blocks/${idOf(got, from)}/name`
  return {
    kind: 'rename',
    target,
    allowed: (p) =>
      p === at || SUBBLOCK_VALUE.test(p) || CANONICAL_MODE.test(p) || SUBFLOW_CONFIG.test(p),
    // A config value the rename rewrites changes in place; storage gains no other config key.
    rewritesOnly: true,
    required: [at],
    renamed: { from, to },
  }
}

/**
 * Deleting an `onError` line (or the block it wires) leaves a block's error port only where its
 * own stored flag sets it, as the file then compiles.
 */
function settleErrorPorts(state: WorkflowState, got: GotSource, target: CanonicalWorkflow): void {
  for (const [key, block] of Object.entries(target.blocks)) {
    if (!block.errorPort) continue
    const wired = target.edges.some((edge) => edge.from === key && edge.port.kind === 'error')
    const entry = got.lock.blocks[key]
    const flagged = entry ? state.blocks[entry.id]?.errorEnabled === true : false
    block.errorPort = wired || flagged
  }
}

/** One random edit of the model `got` printed, as an author would write it in the file. */
function randomCodeEdit(
  state: WorkflowState,
  got: GotSource,
  rng: SeededRandom,
  n: number
): CodeEdit | null {
  const base = got.lockless.workflow
  const target: CanonicalWorkflow = structuredClone(base)
  const keys = Object.keys(base.blocks).sort(compareStrings)
  const editable = keys.filter((key) => {
    const block = base.blocks[key]
    const parent = block.parent ? base.blocks[block.parent] : undefined
    return !block.subflow && !block.locked && !parent?.locked
  })
  // By design (DESIGN.md "Identity"): a legacy collision key (`name~2`) compiles only while its
  // base key is taken, so source never introduces one. Deleting or renaming the block holding the
  // base leaves the other's `meta.key` naming nothing (E_KEY_OVERRIDE) until the author drops it.
  const collisionBases = new Set(
    keys.flatMap((key) => (key.includes('~') ? [key.split('~')[0]] : []))
  )
  const removable = editable.filter((key) => !collisionBases.has(key))
  const kind = rng.pick(CODE_EDIT_KINDS)
  switch (kind) {
    case 'set-param': {
      const candidates = editable.flatMap((key) =>
        freeTextParams(base.blocks[key]).map((param) => [key, param] as const)
      )
      if (candidates.length === 0) return null
      const [key, param] = rng.pick(candidates)
      target.blocks[key].params[param] = { kind: 'value', value: `fidelity edit ${n}` }
      const id = idOf(got, key)
      const at = `/blocks/${id}/subBlocks/${param}/value`
      return {
        kind,
        target,
        allowed: (p) => p === at || p.startsWith(`/blocks/${id}/outputs`),
        required: [at],
      }
    }
    case 'toggle-enabled': {
      if (editable.length === 0) return null
      const key = rng.pick(editable)
      target.blocks[key].enabled = !base.blocks[key].enabled
      const at = `/blocks/${idOf(got, key)}/enabled`
      return { kind, target, allowed: (p) => p === at, required: [at] }
    }
    case 'rename': {
      if (removable.length === 0) return null
      return renameEdit(got, rng.pick(removable), `Renamed In Code ${n}`)
    }
    case 'delete-block': {
      const leaves = removable.filter((key) => !keys.some((k) => base.blocks[k].parent === key))
      if (leaves.length === 0) return null
      const key = rng.pick(leaves)
      delete target.blocks[key]
      target.edges = target.edges.filter((edge) => edge.from !== key && edge.to !== key)
      settleErrorPorts(state, got, target)
      const at = `/blocks/${idOf(got, key)}`
      return {
        kind,
        target,
        allowed: (p) => p === at || p.startsWith('/edges') || SUBFLOW_NODES.test(p),
        required: [at],
      }
    }
    case 'remove-edge': {
      if (base.edges.length === 0) return null
      const index = rng.int(0, base.edges.length - 1)
      target.edges = base.edges.filter((_, i) => i !== index)
      settleErrorPorts(state, got, target)
      return { kind, target, allowed: (p) => p.startsWith('/edges'), required: ['/edges'] }
    }
    case 'edit-variable': {
      const varKeys = Object.keys(base.variables).sort(compareStrings)
      if (varKeys.length === 0) return null
      const key = rng.pick(varKeys)
      target.variables[key] = { ...target.variables[key], type: 'plain', value: `fidelity ${n}` }
      const at = `/variables/${got.lock.variables[key]}`
      return { kind, target, allowed: (p) => p.startsWith(at), required: [`${at}/value`] }
    }
    case 'add-block': {
      const key = `fidelityadded${n}`
      target.blocks[key] = {
        key,
        name: `Fidelity Added ${n}`,
        type: 'function',
        parent: null,
        enabled: true,
        locked: false,
        triggerMode: false,
        advancedMode: false,
        errorPort: false,
        retry: null,
        params: { code: { kind: 'value', value: `return ${n}` } },
        modes: {},
      }
      return { kind, target, allowed: (p) => WHOLE_BLOCK.test(p), required: [] }
    }
  }
}

/** Why applying `edit` through source did not change the stored graph by exactly that edit. */
export function codeEditFailure(
  state: WorkflowState,
  got: GotSource,
  edit: CodeEdit
): string | null {
  const hints = hintsOfLock(got.lock)
  const renamedHint =
    edit.renamed && Object.hasOwn(hints.blocks, edit.renamed.from)
      ? hints.blocks[edit.renamed.from]
      : undefined
  if (edit.renamed && renamedHint) setOwn(hints.blocks, edit.renamed.to, renamedHint)
  const files = printFiles(edit.target, catalog, hints)
  const applied = applySource(state, got, files, catalog)
  if (!applied.materialized) return `compile: ${compileErrors(applied)}`
  const written = applied.materialized
  // What runs is exactly the edit: the written model's executable view is the edited model's.
  // (Materialize restores preserved state onto the compiled model, so only the views compare.)
  const added =
    edit.kind === 'add-block'
      ? Object.keys(edit.target.blocks).find((k) => !got.lock.blocks[k])
      : undefined
  const view = (workflow: CanonicalWorkflow) => {
    const projected = executableView(workflow, catalog)
    // A block added with no params runs with its type's defaults (DESIGN.md "Defaults").
    if (added) delete projected.blocks[added]
    return projected
  }
  const misread = findDifferences(view(edit.target), view(written.workflow), 5)
  if (misread.length > 0) return `runs differently than the edit: ${JSON.stringify(misread)}`
  const differences = findDifferences(state, written.state, 500)
  const stray = differences.filter(
    (d) =>
      !edit.allowed(d.path) ||
      (edit.rewritesOnly === true && SUBFLOW_CONFIG.test(d.path) && d.kind !== 'value')
  )
  if (stray.length > 0) return `changed beyond the edit: ${JSON.stringify(stray.slice(0, 5))}`
  const missing = edit.required.filter((at) => !differences.some((d) => d.path.startsWith(at)))
  if (missing.length > 0) return `edit not stored: ${missing.join(', ')}`
  const grew = Object.keys(written.state.blocks).length - Object.keys(state.blocks).length
  if (edit.kind === 'add-block' && grew !== 1) return `add-block stored ${grew} new blocks`
  return null
}

interface Trial {
  seed: number
  subjectId: string
  start: WorkflowState
  ops: CanvasOp[]
}

function generateTrial(
  seed: number,
  stats: FuzzStats
): { trial: Trial; state: WorkflowState; rng: SeededRandom } {
  const rng = createSeededRandom(seed)
  const subject = rng.pick(subjects)
  let state = subject.state
  const ops: CanvasOp[] = []
  const length = rng.int(1, MAX_EDITS_PER_TRIAL)
  for (let n = 0; n < length; n++) {
    const op = randomCanvasOp(state, rng)
    if (!op) continue
    const result = applyCanvasOp(state, op)
    stats.canvasEdits[op.kind] ??= { applied: 0, declined: 0 }
    stats.canvasEdits[op.kind][result.declined ? 'declined' : 'applied'] += 1
    ops.push(op)
    state = result.state
  }
  return { trial: { seed, subjectId: subject.id, start: subject.state, ops }, state, rng }
}

/**
 * The op list left after dropping ops one at a time while `fails` still holds: one-minimal, so
 * removing any single remaining op makes the failure go away.
 */
function shrink(start: WorkflowState, ops: CanvasOp[], fails: (state: WorkflowState) => boolean) {
  let current = ops
  for (let changed = true; changed; ) {
    changed = false
    for (let i = 0; i < current.length && !changed; i++) {
      const candidate = current.filter((_, j) => j !== i)
      if (attempt(() => (fails(replay(start, candidate)) ? 'fails' : null)) !== null) {
        current = candidate
        changed = true
      }
    }
  }
  return current
}

function describeFailure(trial: Trial, minimal: CanvasOp[], failure: string): string {
  return `seed ${trial.seed} (${trial.subjectId}): ${failure}\n  minimal canvas edits: ${JSON.stringify(minimal)}`
}

/** What one fuzz slice drew and applied, written to its report. */
interface FuzzStats {
  trials: number
  canvasEdits: Record<string, { applied: number; declined: number }>
  codeEdits: Record<string, number>
}

/**
 * Slice `index` of `total` items split into `slices` contiguous runs: the slices together cover
 * items `0..total-1` once each, in order, whatever the count.
 */
export function sliceRange(index: number, total: number, slices: number) {
  const start = Math.floor((index * total) / slices)
  const end = Math.floor(((index + 1) * total) / slices)
  return { start, count: end - start }
}

/** Fuzz slice `index` of `iterations` trials (default `EDITING_FUZZ_ITERATIONS`). */
export function fuzzSlice(index: number, iterations = ITERATIONS) {
  return sliceRange(index, iterations, FUZZ_SLICES)
}

/** Writes one slice's stats beside `EDITING_FUZZ_REPORT_PATH` as `<name>.<slice>.json`. */
function writeReport(slice: string, stats: unknown): void {
  if (!REPORT_PATH) return
  const report = REPORT_PATH.replace(/(\.json)?$/, `.${slice}.json`)
  mkdirSync(path.dirname(report), { recursive: true })
  writeFileSync(report, `${JSON.stringify(stats, null, 2)}\n`)
}

/**
 * Runs trials `start..start+count-1` (seeds `BASE_SEED + n`): each applies its edited workflow's
 * source back unchanged, then one random source edit, and a failure is shrunk and named by seed.
 */
function runFuzzTrials(start: number, count: number) {
  const stats: FuzzStats = { trials: 0, canvasEdits: {}, codeEdits: {} }
  const failures: string[] = []
  for (let i = start; i < start + count && failures.length < MAX_REPORTED_FAILURES; i++) {
    const { trial, state, rng } = generateTrial(BASE_SEED + i, stats)
    stats.trials += 1
    const noop = attempt(() => noopFailure(state))
    if (noop) {
      const minimal = shrink(trial.start, trial.ops, (s) => noopFailure(s) !== null)
      failures.push(describeFailure(trial, minimal, noop))
      continue
    }
    const got = getSource(state, catalog)
    const edit = randomCodeEdit(state, got, rng, i)
    if (!edit) continue
    stats.codeEdits[edit.kind] = (stats.codeEdits[edit.kind] ?? 0) + 1
    const failure = attempt(() => codeEditFailure(state, got, edit))
    if (failure) failures.push(describeFailure(trial, trial.ops, `${edit.kind}: ${failure}`))
  }
  const unexercised = CANVAS_OP_KINDS.filter((kind) => !stats.canvasEdits[kind]?.applied)
  return { failures, stats, unexercised }
}

/**
 * One fuzz slice as a suite. Each slice fails on any failing trial and, when it is
 * `COVERAGE_MIN_TRIALS` or longer, on a canvas op kind it never applied; with
 * `EDITING_FUZZ_REPORT_PATH` set it writes its stats beside that path as `<name>.fuzz-<n>.json`.
 */
export function describeFuzzSlice(index: number): void {
  const { start, count } = fuzzSlice(index)
  describe(`editing fidelity fuzz ${index + 1}/${FUZZ_SLICES} (${count} trials from seed ${BASE_SEED + start})`, () => {
    it(
      'applies the source of every edited workflow back unchanged, and one source edit exactly',
      () => {
        const { failures, stats, unexercised } = runFuzzTrials(start, count)
        writeReport(`fuzz-${index + 1}`, stats)
        expect(failures).toEqual([])
        if (count >= COVERAGE_MIN_TRIALS) expect(unexercised).toEqual([])
      },
      // About 27 ms per trial on a busy laptop (1,500 in 40 s), so 60 ms leaves room on CI.
      Math.max(120_000, count * 60)
    )
  })
}

/** What one registry slice added and covered, written to its report. */
interface RegistryStats {
  registry: number
  covered: number
  editedOnly: string[]
  notCovered: string[]
  subBlockKinds: { declared: number; covered: number; uncovered: string[] }
}

function operationsOf(config: BlockConfig): Array<string | undefined> {
  const operation = config.subBlocks.find((s) => s.id === 'operation' && s.type === 'dropdown')
  const options = operation && Array.isArray(operation.options) ? operation.options : []
  const ids = options.flatMap((option) => (typeof option.id === 'string' ? [option.id] : []))
  return ids.length > 0 ? ids : [undefined]
}

/** The subblock kinds a stored block holds a value in that differs from a fresh block's. */
function coveredKinds(config: BlockConfig, stored: BlockState, triggerSurface: boolean) {
  const fresh = hooks.initBlock({
    id: stored.id,
    type: config.type,
    name: stored.name,
    triggerMode: stored.triggerMode === true,
  }).subBlocks
  const values: Record<string, unknown> = {}
  for (const [id, subBlock] of Object.entries(stored.subBlocks)) values[id] = subBlock?.value
  const covered = new Set<string>()
  for (const subBlock of editableSubBlocks(config, values, triggerSurface)) {
    const value = values[subBlock.id]
    if (value === null || value === undefined || value === '') continue
    if (JSON.stringify(value) === JSON.stringify(fresh[subBlock.id]?.value)) continue
    covered.add(subBlock.type)
  }
  return covered
}

/**
 * One slice of the registry block types as a suite: each type in it is added through the editing
 * engine with non-default values in every subblock kind it has, and its source must apply back
 * unchanged. Every type stands alone (its own seeded values on the same base workflow), so the
 * `REGISTRY_SLICES` files together check exactly what one file did.
 */
export function describeRegistrySlice(index: number): void {
  const stats: RegistryStats = {
    registry: 0,
    covered: 0,
    editedOnly: [],
    notCovered: [],
    subBlockKinds: { declared: 0, covered: 0, uncovered: [] },
  }
  describe(`every registry block type through the editing engine ${index + 1}/${REGISTRY_SLICES}`, () => {
    it('adds each type with non-default values in every subblock kind it has, and applies its source back unchanged', () => {
      const startId = '00000000-0000-4000-8000-00000000000a'
      const base = replay(EMPTY, [
        engineOp({
          operation_type: 'add',
          block_id: startId,
          params: { type: 'start_trigger', name: 'Start' },
        }),
      ])
      const all = [...canvasRegistry().byType.values()]
      const { start, count } = sliceRange(index, all.length, REGISTRY_SLICES)
      const configs = all.slice(start, start + count)
      stats.registry = configs.length
      const failures: string[] = []
      for (const config of configs) {
        const rng = createSeededRandom(BASE_SEED)
        const surfaces =
          config.category === 'triggers'
            ? [true]
            : config.triggers?.enabled
              ? [false, true]
              : [false]
        const declared = new Set<string>()
        const covered = new Set<string>()
        let added = 0
        for (const triggerMode of surfaces) {
          const triggerSurface = triggerMode || config.category === 'triggers'
          for (const operation of operationsOf(config)) {
            const seed = operation === undefined ? {} : { operation }
            const inputs = fillInputs(config, rng, triggerSurface, seed)
            const kinds = editableSubBlocks(config, inputs, triggerSurface).map((s) => s.type)
            for (const kind of kinds) declared.add(kind)
            if (added > 0 && kinds.every((kind) => covered.has(kind))) continue
            const id = rng.uuid()
            const name = `Subject ${added + 1}`
            let state = replay(base, [
              engineOp({
                operation_type: 'add',
                block_id: id,
                params: {
                  type: config.type,
                  name,
                  ...(triggerMode && config.category !== 'triggers' && { triggerMode: true }),
                  inputs,
                },
              }),
            ])
            if (!state.blocks[id]) {
              // The engine adds no legacy type and no second single-instance block, but workflows
              // already store them and the engine still edits them: store the block as canvas
              // creation made it, then edit every field through the engine.
              const created = hooks.initBlock({ id, type: config.type, name, triggerMode })
              state = replay({ ...base, blocks: { ...base.blocks, [id]: created } }, [
                engineOp({ operation_type: 'edit', block_id: id, params: { inputs } }),
              ])
              stats.editedOnly.push(config.type)
            }
            const stored = state.blocks[id]
            if (!stored) continue
            added += 1
            for (const kind of coveredKinds(config, stored, triggerSurface)) covered.add(kind)
            const failure = attempt(() => noopFailure(state))
            if (failure) failures.push(`${config.type} (${operation ?? 'default'}): ${failure}`)
          }
        }
        if (added === 0) {
          stats.notCovered.push(config.type)
          continue
        }
        stats.covered += 1
        stats.subBlockKinds.declared += declared.size
        for (const kind of declared) {
          if (covered.has(kind)) stats.subBlockKinds.covered += 1
          else stats.subBlockKinds.uncovered.push(`${config.type}:${kind}`)
        }
      }
      expect(failures).toEqual([])
      expect(stats.covered).toBeGreaterThan(0)
    }, 300_000)

    it('writes the coverage report when a report path is set', () => {
      if (!REPORT_PATH) return
      writeReport(`registry-${index + 1}`, stats)
    })
  })
}
