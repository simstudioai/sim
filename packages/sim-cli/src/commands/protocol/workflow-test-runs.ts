/**
 * The `--run` test runs of a workflow source write: each `--run [<trigger>=]<input>` read before
 * anything is saved, then run in turn against the saved draft through the trigger it names, so a
 * workflow with an API and a webhook trigger tests both paths in one apply.
 */
import { parseWorkflowLock } from '@sim/workflow-code'
import type { OperationClient } from '../../runtime/called-operations'
import { shellWord } from './source-ui'
import { type DraftTest, readRunInput, type TestRun, testRunDraft } from './workflow-run-follow'

/** One `--run` as written, and what it asks for. */
export interface RunRequest {
  /** The value as typed, `''` for a bare `--run`: what a next command repeats. */
  raw: string
  /** The trigger it enters through: its const, block key or id. Unset: the workflow's only one. */
  trigger?: string
  /** The input as `--input` takes it (JSON, or `@file`); unset: none. */
  input?: string
}

/**
 * A `--run` test as a write's result shows it: the trigger it named, then the run, and
 * `rateLimited` when it was still rate limited after the client's resends, so it never started.
 */
export type NamedTestRun = TestRun & { trigger?: string; rateLimited?: true }

/**
 * A run's `--run` value as a command writes it, from its `raw` and the trigger it names: a
 * workspace apply puts the workflow's key in front.
 */
type RunFlag = (run: Pick<RunRequest, 'raw' | 'trigger'>) => string

/** A `--run` run in turn: its result, why it did not complete, and the `--run` to repeat next. */
export interface RunOutcome extends DraftTest {
  run: NamedTestRun
  /** The `--run` the next command repeats: a trigger the refusal pointed at, else `raw` (as `flag` writes it). */
  next: string
}

/** How an input starts: a JSON object, array or string, or `@file`. */
const INPUT_START = /^\s*[{["@]/

/** Whether `raw` parses as JSON: a number or `true`, `false`, `null` is input too. */
function isJson(raw: string): boolean {
  try {
    JSON.parse(raw)
    return true
  } catch {
    return false
  }
}

/** The server's refusal of a run that names no trigger where the workflow has several. */
const SEVERAL_TRIGGERS = /multiple runnable triggers/

/** The server's refusal of a run through a block that is no runnable trigger. */
const NOT_A_TRIGGER = /is not a runnable trigger/

/**
 * `--run [<trigger>=]<input>`: `<trigger>` alone runs it without input, a bare `--run` too. JSON or
 * `@file` is the input; anything else names a trigger (its const, block key or id) before the
 * first `=`, so a block key of any characters (`shopwebhook~2`) or a UUID id is named as written.
 */
function parseRun(raw: string): RunRequest {
  if (raw === '') return { raw }
  if (INPUT_START.test(raw) || isJson(raw)) return { raw, input: raw }
  const at = raw.indexOf('=')
  const trigger = at === -1 ? raw : raw.slice(0, at)
  const input = at === -1 ? '' : raw.slice(at + 1)
  return input === '' ? { raw, trigger } : { raw, trigger, input }
}

/**
 * Each `--run` value parsed, its input read as `--input` reads it (JSON, or `@file`) and checked
 * to parse, so a bad one is refused before anything is saved rather than after.
 */
export async function readRuns(values: readonly string[] | undefined): Promise<RunRequest[]> {
  return Promise.all(
    (values ?? []).map(async (value) => {
      const run = parseRun(value)
      if (run.input === undefined) return run
      const label = run.trigger === undefined ? '--run' : `--run ${run.trigger}`
      return {
        ...run,
        input: await readRunInput(run.input, `${label}: its input is not JSON. Nothing was saved.`),
      }
    })
  )
}

/** The `--run` flags of `values` as a next command writes them. */
export function runFlags(values: readonly string[] | undefined): string {
  return (values ?? [])
    .map((value) => (value === '' ? ' --run' : ` --run ${shellWord(value)}`))
    .join('')
}

/** A block of the saved lock by the names a `--run` may give it: its const, key and id. */
interface LockBlock {
  id: string
  ident: string
  key: string
}

/** Each block of the saved lock by the names a `--run` may give it. */
function lockBlocks(lock: unknown): LockBlock[] {
  const blocks = parseWorkflowLock(lock).lock?.blocks ?? {}
  return Object.entries(blocks).map(([key, block]) => ({ id: block.id, ident: block.ident, key }))
}

/** The id of the block `name` is in the saved lock, or `name` itself for the server to judge. */
function triggerId(blocks: readonly LockBlock[], name: string): string {
  const match =
    blocks.find((block) => block.ident === name) ??
    blocks.find((block) => block.key === name || block.id === name)
  return match?.id ?? name
}

/**
 * The id of the trigger block `name` (its const, block key or id) is in the saved `lock`, so two
 * names of one block compare equal; a name the lock does not hold comes back as written.
 */
export function lockTriggerId(lock: unknown, name: string): string {
  return triggerId(lockBlocks(lock), name)
}

/** The consts of the triggers a refusal lists by id, in its order, but the block `refusedId`. */
function listedTriggers(
  message: string,
  blocks: readonly LockBlock[],
  refusedId: string | undefined
): string[] {
  return blocks
    .filter((block) => block.id !== refusedId && message.includes(block.id))
    .sort((a, b) => message.indexOf(a.id) - message.indexOf(b.id))
    .map((block) => block.ident)
}

/**
 * A refused run's failure in `--run` terms: the server names triggers by id and asks for
 * `run.entry.blockId`, which a `--run` writes as `<const>=<input>`. Returns the failure and the
 * `--run` value a next command repeats: its input through the first listed trigger.
 */
function triggerRefusal(
  request: RunRequest,
  message: string,
  blocks: readonly LockBlock[],
  refusedId: string | undefined,
  flag: RunFlag
): { failure: string; next: string } | undefined {
  const triggers = listedTriggers(message, blocks, refusedId)
  if (triggers.length === 0) return undefined
  if (request.trigger === undefined && SEVERAL_TRIGGERS.test(message)) {
    const [first, ...others] = triggers
    const next = flag({
      trigger: first,
      raw: request.raw === '' ? first : `${first}=${request.raw}`,
    })
    return {
      failure: `the workflow has more than one trigger (${triggers.join(', ')}), so name the one each --run enters through: --run ${shellWord(next)}${others.length > 0 ? ` (or ${others.map((other) => flag({ trigger: other, raw: `${other}=<its input>` })).join(', ')})` : ''}`,
      next,
    }
  }
  if (request.trigger !== undefined && NOT_A_TRIGGER.test(message)) {
    return {
      failure: `${request.trigger} is not a trigger of this workflow; name one of ${triggers.join(', ')} before = in --run`,
      next: flag({
        trigger: triggers[0],
        raw: `${triggers[0]}${request.raw.slice(request.trigger.length)}`,
      }),
    }
  }
  return undefined
}

/**
 * Runs each `--run` in turn against the saved draft of `workflowId`, through the trigger it names
 * (found in the saved `lock`, so a trigger the write just added is found too). Every run is made,
 * whatever an earlier one did, so one apply reports both a happy and a failure path. `onRun`
 * gets each run as it ends, so a later run that cannot be sent still leaves the earlier reported.
 */
export async function runTests(
  client: OperationClient<'executeWorkflow'>,
  args: {
    dir: string
    workflowId: string
    workspaceId: string
    lock: unknown
    runs: readonly RunRequest[]
    onRun?: (run: NamedTestRun) => void
    /** How this command writes a run's `--run` value; unset: its `raw`. */
    flag?: RunFlag
  }
): Promise<RunOutcome[]> {
  const flag = args.flag ?? ((run: Pick<RunRequest, 'raw'>) => run.raw)
  const blocks = lockBlocks(args.lock)
  const outcomes: RunOutcome[] = []
  for (const request of args.runs) {
    const entryId = request.trigger === undefined ? undefined : triggerId(blocks, request.trigger)
    const test = await testRunDraft(
      client,
      args.dir,
      args.workflowId,
      request.input,
      args.workspaceId,
      entryId
    )
    const run: NamedTestRun = {
      ...(request.trigger === undefined ? {} : { trigger: request.trigger }),
      ...test.run,
      ...(test.rateLimited ? { rateLimited: true as const } : {}),
    }
    const refusal = test.refused
      ? triggerRefusal(request, String(test.run.error), blocks, entryId, flag)
      : undefined
    const outcome: RunOutcome = refusal
      ? {
          ...test,
          run: { ...run, error: refusal.failure },
          failure: `the server refused it before it started: ${refusal.failure}`,
          next: refusal.next,
        }
      : { ...test, run, next: flag(request) }
    outcomes.push(outcome)
    args.onRun?.(outcome.run)
  }
  return outcomes
}

/** How a run is named among several: its trigger, else its place (`#2`). */
export function runLabel(run: NamedTestRun, index: number): string {
  return run.trigger ?? `#${index + 1}`
}
