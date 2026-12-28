import type { Logger } from '@sim/logger'
import { findDatabaseQueryError } from '@/lib/core/errors/database-query-error'
import { ExecutionScopeDeletedError } from '@/lib/core/errors/execution-scope-deleted'
import { isRetryableSetupError } from '@/lib/core/errors/retryable-infrastructure'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { HttpError } from '@/lib/core/utils/http-error'
import { isExplicitStopReason } from '@/lib/mothership/request/session/abort-reason'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'

/**
 * Who a failure is attributable to, which decides how loudly the server logs it. The user
 * sees every failure in full in the run log and trace spans regardless. When Sim set no status of
 * its own, it is also the fallback status a failed synchronous run answers the legacy execute API
 * with (422 for `user`, 424 for `third_party_client`), so attributing a failure is a public API
 * decision too.
 *
 * - `user`: the workflow author's input, configuration, or code, or a user stopping the run.
 *   Expected, logged at info.
 * - `third_party_client`: an external service rejected the request (4xx), usually because of
 *   the author's input or credentials. Logged at warn.
 * - `third_party_server`: an external service failed (5xx) or turned the request away for now (a
 *   408 or 429 that is not an exhausted quota). Not Sim's to fix, so warn. Sim's own in-process
 *   operations are attributed explicitly at their boundary; only a 408 or 429 they pass through
 *   lands here.
 * - `internal`: Sim's own fault, or a cause nothing attributed. Always logged at error.
 */
type FailureKind = 'user' | 'third_party_client' | 'third_party_server' | 'internal'

/** Same bound `readStatusCode` puts on its cause walk. */
const MAX_CAUSE_DEPTH = 8

/**
 * Side tables keyed by identity, not properties on the value: a thrown value may be frozen or
 * sealed, and identity keying adds nothing to a serialized error.
 *
 * `loggedCarriers` holds only values created during the propagation they describe (a flattened
 * tool failure's output, a block error, a handler's rebuilt error), never a raw thrown value: a
 * persistent fault can rethrow one object forever (a rejected dynamic `import()`, a memoized
 * rejected promise), and marking it would silence every later occurrence process-wide.
 * `loggedInExecution` scopes a raw value's mark to the executions that logged it, so concurrent
 * runs sharing one persistent rejection each log it once.
 */
const failureKinds = new WeakMap<object, FailureKind>()
const loggedCarriers = new WeakSet<object>()
const loggedInExecution = new WeakMap<object, Set<string>>()

/** Bounds the executions remembered per raw value, which a persistent fault shares across runs. */
const MAX_EXECUTIONS_PER_VALUE = 32

function isKeyable(value: unknown): value is object {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
}

/** The thrown value and each `cause` beneath it, outermost first. */
function causeChain(error: unknown): object[] {
  const chain: object[] = []
  let current = error
  while (isKeyable(current) && chain.length < MAX_CAUSE_DEPTH && !chain.includes(current)) {
    chain.push(current)
    current = 'cause' in current ? current.cause : undefined
  }
  return chain
}

/** Records who `error` is attributable to, overriding what its shape would imply. */
export function markFailureKind<T>(error: T, kind: FailureKind): T {
  if (isKeyable(error)) failureKinds.set(error, kind)
  return error
}

/**
 * Attributes `error` from its cause chain. A database or retryable setup failure is always
 * internal, and a user's explicit stop is always theirs. Then the outermost link with an explicit
 * mark, a {@link UserFailure}, revoked credential, or deleted run scope, a Sim `HttpError`
 * status, or an upstream `status` decides. Anything unattributed is internal.
 */
export function classifyFailure(error: unknown): FailureKind {
  if (findDatabaseQueryError(error)) return 'internal'
  const chain = causeChain(error)
  if (chain.some(isRetryableSetupError)) return 'internal'
  /** An aborted call rejects with the stop's reason string, bare or as a wrapper's `cause`. */
  if (
    isExplicitStopReason(error) ||
    chain.some((link) => 'cause' in link && isExplicitStopReason(link.cause))
  )
    return 'user'

  for (const link of chain) {
    const marked = failureKinds.get(link)
    if (marked) return marked
    /** Only the credential's owner reconnecting restores a revoked grant. */
    if (link instanceof UserFailure || link instanceof CredentialRevokedError) return 'user'
    /** The owner deleted the run's workspace or workflow; nothing is left for Sim to fix. */
    if (link instanceof ExecutionScopeDeletedError) return 'user'

    if (link instanceof HttpError) {
      return link.statusCode >= 400 && link.statusCode < 500 ? 'user' : 'internal'
    }

    const status = 'status' in link ? link.status : undefined
    if (typeof status === 'number' && status >= 400 && status < 600) {
      const transient =
        (status === 408 || status === 429) &&
        !chain.some((cause) => 'quotaExhausted' in cause && cause.quotaExhausted === true)
      return status >= 500 || transient ? 'third_party_server' : 'third_party_client'
    }
  }

  return 'internal'
}

/**
 * Records that the boundary owning a failure logged it, on a value created during this
 * propagation (see `loggedCarriers`). Never pass a raw thrown value.
 */
export function markFailureLogged(carrier: unknown): void {
  if (isKeyable(carrier)) loggedCarriers.add(carrier)
}

/**
 * Carries `source`'s marks onto `target`, a fresh error built at a boundary that drops `cause`:
 * the logged mark when `source` was logged, and `source`'s attribution unless `target` has its own.
 */
export function inheritFailureMarks<T>(target: T, source: unknown): T {
  if (!isKeyable(target)) return target
  if (wasFailureLogged(source)) loggedCarriers.add(target)
  if (!failureKinds.has(target)) failureKinds.set(target, classifyFailure(source))
  return target
}

/**
 * Carries a failed tool result's marks onto the error a handler rebuilds from it. `executeTool`
 * flattens a thrown failure into `{ success: false, output }`, logs it once, and marks `output`;
 * without this, the handler's fresh error looks unlogged and is logged again at error.
 */
export function adoptToolFailure<T>(error: T, result: { output?: unknown }): T {
  const output = result.output
  return isKeyable(output) && loggedCarriers.has(output)
    ? inheritFailureMarks(error, output)
    : error
}

/**
 * Whether a boundary already logged this failure: a logged carrier anywhere in the cause chain,
 * or, given `executionId`, a raw value that boundary logged during this same execution.
 */
function wasFailureLogged(error: unknown, executionId?: string): boolean {
  return causeChain(error).some(
    (link) =>
      loggedCarriers.has(link) ||
      (executionId !== undefined && loggedInExecution.get(link)?.has(executionId) === true)
  )
}

const LOG_LEVEL_BY_KIND = {
  user: 'info',
  third_party_client: 'warn',
  third_party_server: 'warn',
  internal: 'error',
} as const satisfies Record<FailureKind, 'info' | 'warn' | 'error'>

/** The level a failure is logged at: info for the user's, warn for a third party's, else error. */
export function failureLogLevel(error: unknown): 'info' | 'warn' | 'error' {
  return LOG_LEVEL_BY_KIND[classifyFailure(error)]
}

interface LogFailureOptions {
  /** Built only when the line is logged, so a skipped boundary does no projection work. */
  metadata?: Record<string, unknown> | (() => Record<string, unknown>)
  /**
   * Set at execution-level boundaries (engine, execution core, trigger surfaces): the raw value is
   * marked for this execution only, and the id is added to the line. Below that level the caller
   * marks the fresh carrier it throws with {@link markFailureLogged}.
   */
  executionId?: string
}

/**
 * Logs a failure at the severity its cause earns unless a boundary closer to the cause already
 * logged it. Returns the attribution it logged with, or `undefined` when it skipped.
 */
export function logFailureOnce(
  logger: Logger,
  message: string,
  error: unknown,
  { metadata, executionId }: LogFailureOptions = {}
): FailureKind | undefined {
  if (wasFailureLogged(error, executionId)) return undefined
  const failureKind = classifyFailure(error)
  const fields = typeof metadata === 'function' ? metadata() : metadata
  logger[LOG_LEVEL_BY_KIND[failureKind]](message, {
    ...(executionId ? { executionId } : {}),
    ...fields,
    failureKind,
  })
  /** An empty id (a request that failed before minting one) scopes nothing. */
  if (executionId && isKeyable(error)) {
    const executions = loggedInExecution.get(error) ?? new Set<string>()
    if (executions.size >= MAX_EXECUTIONS_PER_VALUE) {
      const oldest = executions.values().next().value
      if (oldest !== undefined) executions.delete(oldest)
    }
    executions.add(executionId)
    loggedInExecution.set(error, executions)
  }
  return failureKind
}
