import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { filterUndefined } from '@sim/utils/object'
import { randomFloat } from '@sim/utils/random'
import { backoffWithJitter } from '@sim/utils/retry'
import { env, envNumber } from '@/lib/core/config/env'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { getRedisClient } from '@/lib/core/config/redis'
import { captureOutboundScope } from '@/lib/core/network/context.server'
import {
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  secureFetchWithValidation,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { normalizeFetchMethod } from '@/lib/core/utils/http-methods'
import type { CodePlaceholderRuntimeBinding } from '@/lib/execution/code-placeholders'
import { buildJavaScriptRuntimeBindingsSource } from '@/lib/execution/code-placeholders/javascript-runtime'
import {
  MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS,
  REMOTE_WORKER_MAX_MESSAGE_BYTES,
} from '@/lib/execution/isolated-vm-limits'
import {
  connectRemoteWorker,
  type IsolatedVMWorkerProcess,
  WorkerConnectionClosedError,
  WorkerMessageTooLargeError,
} from '@/lib/execution/isolated-vm-remote'

const logger = createLogger('IsolatedVMExecution')

let nodeAvailable: boolean | null = null

function checkNodeAvailable(): boolean {
  if (nodeAvailable !== null) return nodeAvailable
  try {
    execSync('node --version', { stdio: 'ignore' })
    nodeAvailable = true
  } catch {
    nodeAvailable = false
  }
  return nodeAvailable
}

export interface IsolatedVMExecutionRequest {
  code: string
  params: Record<string, unknown>
  envVars: Record<string, string>
  contextVariables: Record<string, unknown>
  runtimeBindings?: CodePlaceholderRuntimeBinding[]
  timeoutMs: number
  requestId: string
  ownerKey?: string
  ownerWeight?: number
  /**
   * Task-mode execution. When set, the worker loads pre-built library bundles,
   * runs the task `bootstrap`, executes user `code`, then evaluates `finalize`
   * (must return a `Uint8Array`). The bytes are returned in
   * `IsolatedVMExecutionResult.bytesBase64`.
   */
  task?: IsolatedVMTaskRequest
}

interface IsolatedVMTaskRequest {
  id: string
  bundles: string[]
  bootstrap: string
  brokers: string[]
  finalize: string
  /** Evaluate `code` as an ES module named `filename` that may import only `modules`. */
  userModule?: { filename: string; modules: Record<string, string> }
}

/**
 * Host-side broker handler invoked when isolate code calls a broker.
 * Registered per-request via `executeInIsolatedVM(..., { brokers })`.
 */
export type IsolatedVMBrokerHandler = (args: unknown, brokerId: number) => Promise<unknown>

/** A network request isolate code made, as its host would send it. */
interface IsolatedFetchRequest {
  /** As sent ({@link normalizeFetchMethod}); GET when the code named none. */
  method: string
  url: string
  /** The names of the headers it carries. */
  headerNames: string[]
  /** Their values, which may hold credentials: for the policy to search, never to record. */
  headerValues: string[]
  body: string | undefined
}

/**
 * Decides each network request isolate code makes before its host sends it: `stub` answers it
 * with an empty 200 (`x-sim-dry-run: stubbed`) and sends nothing. Trusted host state, never
 * anything user code or a request body sets.
 */
export type IsolatedFetchPolicy = (request: IsolatedFetchRequest) => Promise<'send' | 'stub'>

export interface IsolatedVMExecutionOptions {
  /** Broker name → handler. Must cover every broker listed in `request.task.brokers`. */
  brokers?: Record<string, IsolatedVMBrokerHandler>
  /** Decides each `fetch` the code makes; without one, every request is sent. */
  fetchPolicy?: IsolatedFetchPolicy
  /** Cancel the execution early. Broadcasts a cancellation error to the caller. */
  signal?: AbortSignal
}

export interface IsolatedVMExecutionResult {
  result: unknown
  stdout: string
  error?: IsolatedVMError
  /** Host-owned outcome for enforced termination; user code cannot set this field. */
  termination?: 'timeout' | 'cancelled'
  /** Populated in task mode: the `finalize` result as base64-encoded bytes. */
  bytesBase64?: string
  /**
   * Populated in task mode: per-phase execution timings in milliseconds. Lets
   * callers log where time is spent per request (bundle parse is typically
   * the dominant cost today). Shape mirrors `executeTask`'s `timings`.
   */
  timings?: IsolatedVMTaskTimings
}

interface IsolatedVMTaskTimings {
  setup: number
  runtimeBootstrap: number
  bundles: number
  brokerInstall: number
  taskBootstrap: number
  harden: number
  userCode: number
  finalize: number
  total: number
}

interface IsolatedVMError {
  /** Existing broker call ID, set only when a task propagates that broker's error object. */
  brokerErrorId?: number
  message: string
  name: string
  stack?: string
  line?: number
  column?: number
  lineContent?: string
  /**
   * True when the failure is host-infrastructure caused (worker crash, IPC
   * failure, pool saturation, task misconfig) rather than anything the user's
   * code did. Callers use this to keep genuine server failures as 5xx while
   * translating user-caused failures (code errors, timeouts, aborts, per-owner
   * rate limits) into 4xx. Defaults to undefined/false — new error sites
   * default to user-caused unless explicitly marked.
   */
  isSystemError?: boolean
}

const POOL_SIZE = Number.parseInt(env.IVM_POOL_SIZE) || 4
const MAX_CONCURRENT = Number.parseInt(env.IVM_MAX_CONCURRENT) || 10000
const MAX_PER_WORKER = Number.parseInt(env.IVM_MAX_PER_WORKER) || 2500
const WORKER_IDLE_TIMEOUT_MS = Number.parseInt(env.IVM_WORKER_IDLE_TIMEOUT_MS) || 60000
const QUEUE_TIMEOUT_MS = Number.parseInt(env.IVM_QUEUE_TIMEOUT_MS) || 300000
const MAX_QUEUE_SIZE = Number.parseInt(env.IVM_MAX_QUEUE_SIZE) || 10000
const MAX_FETCH_RESPONSE_BYTES = Number.parseInt(env.IVM_MAX_FETCH_RESPONSE_BYTES) || 8_388_608
const MAX_FETCH_RESPONSE_CHARS = Number.parseInt(env.IVM_MAX_FETCH_RESPONSE_CHARS) || 4_000_000
const MAX_FETCH_URL_LENGTH = Number.parseInt(env.IVM_MAX_FETCH_URL_LENGTH) || 8192
const MAX_FETCH_OPTIONS_JSON_CHARS =
  Number.parseInt(env.IVM_MAX_FETCH_OPTIONS_JSON_CHARS) || 262_144
const MAX_ACTIVE_PER_OWNER = Number.parseInt(env.IVM_MAX_ACTIVE_PER_OWNER) || 200
const MAX_QUEUED_PER_OWNER = Number.parseInt(env.IVM_MAX_QUEUED_PER_OWNER) || 2000
const MAX_OWNER_WEIGHT = Number.parseInt(env.IVM_MAX_OWNER_WEIGHT) || 5
const DISTRIBUTED_MAX_INFLIGHT_PER_OWNER =
  Number.parseInt(env.IVM_DISTRIBUTED_MAX_INFLIGHT_PER_OWNER) ||
  MAX_ACTIVE_PER_OWNER + MAX_QUEUED_PER_OWNER
const DISTRIBUTED_LEASE_MIN_TTL_MS = Number.parseInt(env.IVM_DISTRIBUTED_LEASE_MIN_TTL_MS) || 120000
const MAX_EXECUTIONS_PER_WORKER = Number.parseInt(env.IVM_MAX_EXECUTIONS_PER_WORKER) || 200
/**
 * How long a remote worker connection takes new executions before it retires, finishing what it
 * runs. A load balancer keeps a deregistered host's open connections only for its deregistration
 * delay and never tells the host, so this bound is what drains a host deploy or scale-in: infra
 * sets that delay to at least this age plus the longest execution a release keeps alive.
 */
const REMOTE_WORKER_MAX_AGE_MS = envNumber(env.IVM_REMOTE_WORKER_MAX_AGE_MS, 120_000, {
  min: 1000,
  integer: true,
})
/** Spreads retirements so a pool's connections don't all reopen at once; only ever shortens the age. */
const REMOTE_WORKER_MAX_AGE_JITTER = 0.2
/** How long a new worker may take to report ready before its start counts as failed. */
const WORKER_START_TIMEOUT_MS = 10_000
/**
 * How long a worker host that could not be reached (or refused the app's token) is left alone.
 * Meanwhile executions with no live worker on it fail at once instead of queuing for
 * {@link QUEUE_TIMEOUT_MS}, and no new connection is tried; the first execution after it probes again.
 */
const REMOTE_UNAVAILABLE_RETRY_MS = 5000
/**
 * Connection attempts in a row, none reaching ready, before a remote target counts as unavailable.
 * Each retry is a fresh connection, so a load balancer can route it past a host that just died.
 */
const REMOTE_SPAWN_ATTEMPTS = 3
/** Backoff before a retry (jittered, attempt 1 ≈ 150 ms, attempt 2 ≈ 300 ms). */
const REMOTE_SPAWN_RETRY_BACKOFF = { baseMs: 150, maxMs: 300 }
/**
 * Longest a run of failed attempts may last before its second failure makes the target unavailable,
 * so a black-holed host costs two start timeouts ({@link WORKER_START_TIMEOUT_MS}), not three. A
 * failure more than this long after the previous one starts a new run.
 */
const REMOTE_SPAWN_FAILURE_BUDGET_MS = 5000
/** Times one execution moves to another worker because its connection closed before it was sent. */
const MAX_UNSENT_REDISPATCHES = 3
const MAX_BROKER_ARGS_JSON_CHARS = Number.parseInt(env.IVM_MAX_BROKER_ARGS_JSON_CHARS) || 262_144
const MAX_BROKERS_PER_EXECUTION = Number.parseInt(env.IVM_MAX_BROKERS_PER_EXECUTION) || 1000
const DISTRIBUTED_KEY_PREFIX = 'ivm:fair:v1:owner'
/**
 * Deadline for a single lease round trip, kept below the shared Redis client's
 * `commandTimeout` so this race still resolves first.
 *
 * Both this deadline and `commandTimeout` are plain `setTimeout`s, so what they
 * actually measure is event-loop scheduling, not Redis. A value near normal loop
 * latency therefore reports a healthy Redis as unreachable whenever a garbage
 * collection pause lands on the call. Keep it well clear of that floor.
 *
 * A non-positive configured value is treated as unconfigured rather than
 * honored: a timer of zero or less fires immediately, which would leave every
 * acquisition undetermined and silently drop cross-replica enforcement.
 */
const CONFIGURED_LEASE_REDIS_DEADLINE_MS = Number.parseInt(env.IVM_LEASE_REDIS_DEADLINE_MS)
const LEASE_REDIS_DEADLINE_MS =
  CONFIGURED_LEASE_REDIS_DEADLINE_MS > 0 ? CONFIGURED_LEASE_REDIS_DEADLINE_MS : 1000
const QUEUE_RETRY_DELAY_MS = 1000
const DISTRIBUTED_LEASE_GRACE_MS = 30000

interface PendingExecution {
  runInOutboundScope: ReturnType<typeof captureOutboundScope>
  fetchPolicy?: IsolatedFetchPolicy
  /**
   * Fetches whose {@link fetchPolicy} decision is still pending. The result waits for them until
   * {@link deadline}, so a request the code never awaited is decided (and recorded) before the
   * caller reads the run, and a slow decision never holds the code past its time limit.
   */
  fetchDecisions: Set<Promise<unknown>>
  /** When the pool gives up on the execution (epoch ms): dispatch plus {@link hostTimeoutMs}. */
  deadline: number
  resolve: (result: IsolatedVMExecutionResult) => void
  timeout: ReturnType<typeof setTimeout>
  ownerKey: string
  brokers?: Record<string, IsolatedVMBrokerHandler>
  /**
   * Aborted once the pool gives up on the execution (caller abort, timeout, worker loss). Broker
   * dispatches and the final result stop resolving the promise, and in-flight `fetch` calls are
   * dropped, since their responses can no longer reach the isolate.
   */
  abort: AbortController
  /** How long the pool waits for a result before giving up; also the longest any one `fetch` may run. */
  hostTimeoutMs: number
  /** Number of broker calls made so far for this execution. */
  brokerCallCount: number
}

interface WorkerInfo {
  process: IsolatedVMWorkerProcess
  /** {@link workerTargetKey} of the target this worker was opened on. */
  targetKey: string
  ready: boolean
  readyPromise: Promise<void> | null
  activeExecutions: number
  pendingExecutions: Map<number, PendingExecution>
  idleTimeout: ReturnType<typeof setTimeout> | null
  /** Retires a remote worker at {@link REMOTE_WORKER_MAX_AGE_MS}. */
  maxAgeTimeout: ReturnType<typeof setTimeout> | null
  id: number
  lifetimeExecutions: number
  retiring: boolean
}

/**
 * A worker that cannot start in this runtime at all, such as one whose native module fails to load.
 * Respawning cannot help, so the executions waiting on it fail instead of waiting out the queue.
 */
class WorkerUnavailableError extends Error {}

interface QueuedExecution {
  id: number
  ownerKey: string
  req: IsolatedVMExecutionRequest
  resolve: (result: IsolatedVMExecutionResult) => void
  queueTimeout: ReturnType<typeof setTimeout>
  brokers?: Record<string, IsolatedVMBrokerHandler>
  state: ExecutionState
}

/**
 * Mutable per-execution bookkeeping shared between the outer Promise, the queue
 * entry (if queued), and the worker dispatch entry. Lets the AbortSignal listener
 * locate the right worker/queue slot and mark it cancelled without racing
 * against the queue-to-worker handoff.
 */
interface ExecutionState {
  runInOutboundScope: ReturnType<typeof captureOutboundScope>
  fetchPolicy?: IsolatedFetchPolicy
  cancelled: boolean
  queueId?: number
  workerId?: number
  execId?: number
  /** Dispatches that found the worker connection already closed, so nothing ran. */
  unsentRedispatches: number
}

interface QueueNode {
  ownerKey: string
  value: QueuedExecution
  prev: QueueNode | null
  next: QueueNode | null
}

interface OwnerState {
  ownerKey: string
  weight: number
  activeExecutions: number
  queueHead: QueueNode | null
  queueTail: QueueNode | null
  queueLength: number
  burstRemaining: number
}

const workers: Map<number, WorkerInfo> = new Map()
const ownerStates: Map<string, OwnerState> = new Map()
const queuedOwnerRing: string[] = []
let queuedOwnerCursor = 0
let queueSize = 0
const queueNodes: Map<number, QueueNode> = new Map()
let totalActiveExecutions = 0
let executionIdCounter = 0
let queueIdCounter = 0
let nextWorkerId = 0
let spawnInProgress = 0
let queueDrainRetryTimeout: ReturnType<typeof setTimeout> | null = null
/** Until when (epoch ms) the remote target counts as unavailable ({@link REMOTE_UNAVAILABLE_RETRY_MS}). */
let targetUnavailableUntil = 0
/** Remote spawns that failed for a reason other than a busy host since a worker last became ready. */
let consecutiveSpawnFailures = 0
/** When the first spawn of the current failure run started (epoch ms). */
let spawnFailureRunStartedAt = 0
/** When the last spawn of the current failure run failed (epoch ms). */
let lastSpawnFailureAt = 0
/**
 * The run has failed enough to make the target unavailable, but other spawns are still opening:
 * nothing new is opened, and the last of them to fail makes the target unavailable.
 */
let awaitingOpeningSpawns = false
/** Why the current failure run's last spawn failed, for the log when the run ends. */
let lastSpawnFailureError: unknown
/** Spawns still opening, by {@link workerTargetKey}: only the current target's decide its runs. */
const spawnsOpeningByTarget = new Map<string, number>()
/** No new remote connection before this (epoch ms): the backoff before a retry. */
let nextSpawnAt = 0
let spawnRetryTimeout: ReturnType<typeof setTimeout> | null = null

/**
 * Where workers run: connections to the dedicated worker host
 * (`isolated-vm-host.cjs`) when `IVM_REMOTE_WORKER_URL` is set, otherwise
 * local child processes. The `isolated-vm-local-workers` kill switch forces
 * local workers during rollout.
 */
type WorkerTarget = { kind: 'local' } | { kind: 'remote'; url: string; token: string }

const LOCAL_WORKER_TARGET: WorkerTarget = { kind: 'local' }
let workerTarget: WorkerTarget = LOCAL_WORKER_TARGET

function workerTargetKey(target: WorkerTarget): string {
  return target.kind === 'remote' ? `remote:${target.url}` : 'local'
}

async function resolveWorkerTarget(): Promise<WorkerTarget> {
  const url = env.IVM_REMOTE_WORKER_URL?.trim()
  if (!url || (await isFeatureEnabled('isolated-vm-local-workers'))) return LOCAL_WORKER_TARGET
  return { kind: 'remote', url, token: env.IVM_REMOTE_WORKER_TOKEN ?? '' }
}

/**
 * Switches where new workers open. Workers on the previous target retire: they
 * finish what they are running and take no new work, so a flag change moves
 * every subsequent execution without interrupting one in flight.
 */
function activateWorkerTarget(target: WorkerTarget) {
  const key = workerTargetKey(target)
  if (key === workerTargetKey(workerTarget)) return
  logger.info('Isolated-vm worker target changed', { from: workerTarget.kind, to: target.kind })
  workerTarget = target
  resetSpawnFailures()
  for (const [workerId, workerInfo] of workers) {
    if (workerInfo.targetKey === key || workerInfo.retiring) continue
    workerInfo.retiring = true
    if (workerInfo.activeExecutions === 0) cleanupWorker(workerId)
  }
}

function hasLiveWorker(): boolean {
  for (const w of workers.values()) {
    if (w.ready && !w.retiring) return true
  }
  return false
}

function inUnavailableWindow(): boolean {
  return Date.now() < targetUnavailableUntil
}

function spawnsOpeningOnCurrentTarget(): number {
  return spawnsOpeningByTarget.get(workerTargetKey(workerTarget)) ?? 0
}

/**
 * Ends a wait on opening spawns once none is left on the current target, whatever settled last:
 * the run failed, so the target is unavailable.
 */
function reconcileAwaitingSpawns() {
  if (awaitingOpeningSpawns && spawnsOpeningOnCurrentTarget() === 0) {
    markTargetUnavailable(lastSpawnFailureError)
  }
}

/** True while no new worker may be opened: the target is unavailable or a retry is waiting. */
function spawnBlocked(): boolean {
  return inUnavailableWindow() || awaitingOpeningSpawns || Date.now() < nextSpawnAt
}

function resetSpawnFailures() {
  targetUnavailableUntil = 0
  consecutiveSpawnFailures = 0
  nextSpawnAt = 0
  awaitingOpeningSpawns = false
  if (spawnRetryTimeout) {
    clearTimeout(spawnRetryTimeout)
    spawnRetryTimeout = null
  }
}

/**
 * Records a remote spawn, started at `startedAt`, that failed for a reason other than a busy host.
 * The target counts as unavailable after {@link REMOTE_SPAWN_ATTEMPTS} failures in a row, or a
 * second one once the run has lasted {@link REMOTE_SPAWN_FAILURE_BUDGET_MS}, provided no other
 * spawn is still opening; until then queued work retries after a backoff.
 */
function recordSpawnFailure(targetKey: string, startedAt: number, error: unknown) {
  if (targetKey !== workerTargetKey(workerTarget) || inUnavailableWindow()) return
  // A run nobody retried (its executions ended) says nothing about this failure.
  if (startedAt - lastSpawnFailureAt > REMOTE_SPAWN_FAILURE_BUDGET_MS) consecutiveSpawnFailures = 0
  if (consecutiveSpawnFailures === 0) spawnFailureRunStartedAt = startedAt
  consecutiveSpawnFailures++
  lastSpawnFailureAt = Date.now()
  lastSpawnFailureError = error
  const exhausted =
    consecutiveSpawnFailures >= REMOTE_SPAWN_ATTEMPTS ||
    (consecutiveSpawnFailures >= 2 &&
      lastSpawnFailureAt - spawnFailureRunStartedAt >= REMOTE_SPAWN_FAILURE_BUDGET_MS)
  if (exhausted) {
    // Spawns opened alongside this one may reach a healthy host behind the same address.
    if (spawnsOpeningOnCurrentTarget() > 0) {
      awaitingOpeningSpawns = true
      return
    }
    markTargetUnavailable(error)
    return
  }
  const retryInMs = Math.ceil(
    backoffWithJitter(consecutiveSpawnFailures, null, REMOTE_SPAWN_RETRY_BACKOFF)
  )
  nextSpawnAt = Date.now() + retryInMs
  logger.warn('Isolated-vm worker host connection failed; retrying', {
    attempt: consecutiveSpawnFailures,
    retryInMs,
    error: getErrorMessage(error),
  })
  scheduleSpawnRetry()
}

/** Drains the queue once the retry backoff ends, so work queued behind it opens a worker. */
function scheduleSpawnRetry() {
  if (spawnRetryTimeout) return
  spawnRetryTimeout = setTimeout(
    () => {
      spawnRetryTimeout = null
      drainQueue()
    },
    Math.max(1, nextSpawnAt - Date.now())
  )
}

function unavailableResult(): IsolatedVMExecutionResult {
  return {
    result: null,
    stdout: '',
    error: {
      message:
        'Code execution is unavailable because its sandbox host could not be reached. Please try again in a moment.',
      name: 'Error',
      isSystemError: true,
    },
  }
}

/** Opens the unavailable window and fails every queued execution when no live worker could run it. */
function markTargetUnavailable(error: unknown) {
  resetSpawnFailures()
  targetUnavailableUntil = Date.now() + REMOTE_UNAVAILABLE_RETRY_MS
  logger.warn('Isolated-vm worker host unavailable; failing executions until it is retried', {
    retryInMs: REMOTE_UNAVAILABLE_RETRY_MS,
    error: getErrorMessage(error),
    queueLength: queueSize,
  })
  if (!hasLiveWorker()) failQueuedExecutions()
}

function failQueuedExecutions() {
  for (const queueId of [...queueNodes.keys()]) {
    const queued = removeQueuedExecutionById(queueId)
    if (!queued) continue
    clearTimeout(queued.queueTimeout)
    queued.state.queueId = undefined
    queued.resolve(unavailableResult())
  }
}

type IsolatedFetchOptions = RequestInit & {
  timeout?: number
  maxRedirects?: number
}

function truncateString(value: string, maxChars: number): { value: string; truncated: boolean } {
  if (value.length <= maxChars) {
    return { value, truncated: false }
  }
  return {
    value: `${value.slice(0, maxChars)}... [truncated ${value.length - maxChars} chars]`,
    truncated: true,
  }
}

function normalizeFetchOptions(options?: IsolatedFetchOptions): SecureFetchOptions {
  // The Function block's `fetch()` reaches whatever the workflow author's script
  // asks for, so it is governed as a request target rather than a configured one.
  if (!options) {
    return { profile: 'requestTarget', maxResponseBytes: MAX_FETCH_RESPONSE_BYTES }
  }

  const normalized: SecureFetchOptions = {
    profile: 'requestTarget',
    maxResponseBytes: MAX_FETCH_RESPONSE_BYTES,
  }

  if (typeof options.method === 'string' && options.method.length > 0) {
    normalized.method = normalizeFetchMethod(options.method)
  }

  if (
    typeof options.timeout === 'number' &&
    Number.isFinite(options.timeout) &&
    options.timeout > 0
  ) {
    normalized.timeout = Math.floor(options.timeout)
  }

  if (
    typeof options.maxRedirects === 'number' &&
    Number.isFinite(options.maxRedirects) &&
    options.maxRedirects >= 0
  ) {
    normalized.maxRedirects = Math.floor(options.maxRedirects)
  }

  if (options.headers) {
    const headers: Record<string, string> = {}
    if (options.headers instanceof Headers) {
      options.headers.forEach((value, key) => {
        headers[key] = value
      })
    } else if (Array.isArray(options.headers)) {
      for (const [key, value] of options.headers) {
        headers[String(key)] = String(value)
      }
    } else {
      for (const [key, value] of Object.entries(options.headers)) {
        headers[key] = String(value)
      }
    }
    normalized.headers = headers
  }

  if (
    typeof options.body === 'string' ||
    options.body instanceof Buffer ||
    options.body instanceof Uint8Array
  ) {
    normalized.body = options.body
  } else if (options.body !== undefined && options.body !== null) {
    normalized.body = String(options.body)
  }

  return normalized
}

/** What isolate code gets for a request its {@link IsolatedFetchPolicy} stubbed. */
const STUBBED_FETCH_RESPONSE = JSON.stringify({
  ok: true,
  status: 200,
  statusText: 'OK',
  body: '{}',
  bodyTruncated: false,
  headers: { 'content-type': 'application/json', 'x-sim-dry-run': 'stubbed' },
})

/**
 * Validates the target of a `fetch` of isolate code, then asks the policy: the IP validation
 * resolved when the request is sent, or what the isolate gets instead (a validation error or the
 * stubbed response).
 */
async function decideFetch(
  url: string,
  fetchOptions: SecureFetchOptions,
  fetchPolicy: IsolatedFetchPolicy
): Promise<{ resolvedIP: string } | { response: string }> {
  const target = await validateUrlWithDNS(url, 'fetchUrl', fetchOptions.profile, {
    signal: fetchOptions.signal,
  })
  if (!target.isValid) return { response: JSON.stringify({ error: target.error }) }
  const decision = await fetchPolicy({
    method: fetchOptions.method ?? 'GET',
    url,
    headerNames: Object.keys(fetchOptions.headers ?? {}),
    headerValues: Object.values(fetchOptions.headers ?? {}),
    body: typeof fetchOptions.body === 'string' ? fetchOptions.body : undefined,
  })
  return decision === 'stub'
    ? { response: STUBBED_FETCH_RESPONSE }
    : { resolvedIP: target.resolvedIP }
}

/**
 * Sends one `fetch` of isolate code. With a policy, the target is validated before the policy
 * decides, so a request it stubs fails where a live one would (a URL too long, invalid, or refused
 * by the egress policy), and a request it sends goes to the IP that validation resolved. Its
 * decision is held in `policy.decisions` until made.
 */
async function secureFetch(
  requestId: string,
  url: string,
  options: IsolatedFetchOptions | undefined,
  signal: AbortSignal,
  policy: { decide: IsolatedFetchPolicy; decisions: Set<Promise<unknown>> } | undefined
): Promise<string> {
  if (url.length > MAX_FETCH_URL_LENGTH) {
    return JSON.stringify({
      error: `Security Error: fetch URL exceeds maximum length (${MAX_FETCH_URL_LENGTH})`,
    })
  }

  try {
    const fetchOptions = { ...normalizeFetchOptions(options), signal }
    let response: SecureFetchResponse
    if (policy) {
      const pendingDecision = decideFetch(url, fetchOptions, policy.decide)
      const settle = () => policy.decisions.delete(pendingDecision)
      policy.decisions.add(pendingDecision)
      pendingDecision.then(settle, settle)
      const decision = await pendingDecision
      if ('response' in decision) return decision.response
      response = await secureFetchWithPinnedIP(url, decision.resolvedIP, fetchOptions)
    } else {
      response = await secureFetchWithValidation(url, fetchOptions, 'fetchUrl')
    }
    const bodyResult = truncateString(await response.text(), MAX_FETCH_RESPONSE_CHARS)
    const headers: Record<string, string> = {}
    for (const [key, value] of response.headers) {
      headers[key] = value
    }
    return JSON.stringify({
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      body: bodyResult.value,
      bodyTruncated: bodyResult.truncated,
      headers,
    })
  } catch (error: unknown) {
    const normalizedError = toError(error)
    logger.warn('Isolated fetch failed', { requestId, errorName: normalizedError.name })
    return JSON.stringify({ error: getErrorMessage(error, 'Unknown fetch error') })
  }
}

function normalizeOwnerKey(ownerKey?: string): string {
  if (!ownerKey) return 'anonymous'
  const normalized = ownerKey.trim()
  return normalized || 'anonymous'
}

function normalizeOwnerWeight(ownerWeight?: number): number {
  if (!Number.isFinite(ownerWeight) || ownerWeight === undefined) return 1
  return Math.max(1, Math.min(MAX_OWNER_WEIGHT, Math.floor(ownerWeight)))
}

function ownerRedisKey(ownerKey: string): string {
  return `${DISTRIBUTED_KEY_PREFIX}:${ownerKey}`
}

/**
 * Outcome of one distributed lease acquisition.
 *
 * `limit_exceeded` is an answer from Redis — the owner is genuinely over its
 * share — and is the only outcome that denies an execution. `undetermined`
 * means no answer arrived before the deadline, which is not a denial and must
 * never be projected as one: the local admission limits below still bound the
 * work, so the caller falls back to them.
 */
type LeaseAcquireResult = 'acquired' | 'limit_exceeded' | 'undetermined'

async function tryAcquireDistributedLease(
  ownerKey: string,
  leaseId: string,
  timeoutMs: number
): Promise<LeaseAcquireResult> {
  const redis = getRedisClient()
  const now = Date.now()
  const leaseTtlMs = Math.max(
    timeoutMs + QUEUE_TIMEOUT_MS + DISTRIBUTED_LEASE_GRACE_MS,
    DISTRIBUTED_LEASE_MIN_TTL_MS
  )
  const expiresAt = now + leaseTtlMs
  const key = ownerRedisKey(ownerKey)

  const script = `
    redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
    local current = redis.call('ZCARD', KEYS[1])
    if current >= tonumber(ARGV[2]) then
      return 0
    end
    redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
    redis.call('PEXPIRE', KEYS[1], ARGV[5])
    return 1
  `

  let deadlineTimer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    deadlineTimer = setTimeout(
      () => reject(new Error(`Redis lease timed out after ${LEASE_REDIS_DEADLINE_MS}ms`)),
      LEASE_REDIS_DEADLINE_MS
    )
  })

  try {
    const result = await Promise.race([
      redis.eval(
        script,
        1,
        key,
        now.toString(),
        DISTRIBUTED_MAX_INFLIGHT_PER_OWNER.toString(),
        expiresAt.toString(),
        leaseId,
        leaseTtlMs.toString()
      ),
      deadline,
    ])
    return Number(result) === 1 ? 'acquired' : 'limit_exceeded'
  } catch (error) {
    logger.warn('Distributed owner lease undetermined; using local limits', {
      ownerKey,
      deadlineMs: LEASE_REDIS_DEADLINE_MS,
      error,
    })
    return 'undetermined'
  } finally {
    clearTimeout(deadlineTimer)
  }
}

async function releaseDistributedLease(ownerKey: string, leaseId: string): Promise<void> {
  const redis = getRedisClient()
  const key = ownerRedisKey(ownerKey)
  const script = `
    redis.call('ZREM', KEYS[1], ARGV[1])
    if redis.call('ZCARD', KEYS[1]) == 0 then
      redis.call('DEL', KEYS[1])
    end
    return 1
  `

  let deadlineTimer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    deadlineTimer = setTimeout(
      () => reject(new Error(`Redis lease release timed out after ${LEASE_REDIS_DEADLINE_MS}ms`)),
      LEASE_REDIS_DEADLINE_MS
    )
  })

  try {
    await Promise.race([redis.eval(script, 1, key, leaseId), deadline])
  } catch (error) {
    logger.error('Failed to release distributed owner lease', { ownerKey, error })
  } finally {
    clearTimeout(deadlineTimer)
  }
}

function queueLength(): number {
  return queueSize
}

function maybeClearDrainRetry() {
  if (queueSize === 0 && queueDrainRetryTimeout) {
    clearTimeout(queueDrainRetryTimeout)
    queueDrainRetryTimeout = null
  }
}

function getOrCreateOwnerState(ownerKey: string, ownerWeight: number): OwnerState {
  const existing = ownerStates.get(ownerKey)
  if (existing) {
    existing.weight = Math.max(existing.weight, ownerWeight)
    return existing
  }

  const ownerState: OwnerState = {
    ownerKey,
    weight: ownerWeight,
    activeExecutions: 0,
    queueHead: null,
    queueTail: null,
    queueLength: 0,
    burstRemaining: 0,
  }
  ownerStates.set(ownerKey, ownerState)
  return ownerState
}

function addOwnerToRing(ownerKey: string) {
  if (queuedOwnerRing.includes(ownerKey)) return
  queuedOwnerRing.push(ownerKey)
}

function removeOwnerFromRing(ownerKey: string) {
  const idx = queuedOwnerRing.indexOf(ownerKey)
  if (idx === -1) return
  queuedOwnerRing.splice(idx, 1)
  if (queuedOwnerRing.length === 0) {
    queuedOwnerCursor = 0
    return
  }
  if (idx < queuedOwnerCursor) {
    queuedOwnerCursor--
  } else if (queuedOwnerCursor >= queuedOwnerRing.length) {
    queuedOwnerCursor = 0
  }
}

function maybeCleanupOwner(ownerKey: string) {
  const owner = ownerStates.get(ownerKey)
  if (!owner) return
  if (owner.queueLength === 0) {
    removeOwnerFromRing(ownerKey)
  }
  if (owner.queueLength === 0 && owner.activeExecutions === 0) {
    ownerStates.delete(ownerKey)
  }
}

function removeQueueNode(node: QueueNode): QueuedExecution {
  const owner = ownerStates.get(node.ownerKey)
  if (!owner) {
    queueNodes.delete(node.value.id)
    queueSize = Math.max(0, queueSize - 1)
    maybeClearDrainRetry()
    return node.value
  }

  const { prev, next, value } = node
  if (prev) prev.next = next
  else owner.queueHead = next
  if (next) next.prev = prev
  else owner.queueTail = prev

  node.prev = null
  node.next = null

  queueNodes.delete(value.id)
  owner.queueLength--
  queueSize--
  maybeCleanupOwner(owner.ownerKey)
  maybeClearDrainRetry()
  return value
}

function shiftQueuedExecutionForOwner(owner: OwnerState): QueuedExecution | null {
  if (!owner.queueHead) return null
  return removeQueueNode(owner.queueHead)
}

function removeQueuedExecutionById(queueId: number): QueuedExecution | null {
  const node = queueNodes.get(queueId)
  if (!node) return null
  return removeQueueNode(node)
}

function pushQueuedExecution(owner: OwnerState, queued: QueuedExecution) {
  const node: QueueNode = {
    ownerKey: owner.ownerKey,
    value: queued,
    prev: owner.queueTail,
    next: null,
  }
  if (owner.queueTail) {
    owner.queueTail.next = node
  } else {
    owner.queueHead = node
  }
  owner.queueTail = node
  owner.queueLength++
  owner.burstRemaining = 0
  addOwnerToRing(owner.ownerKey)
  queueNodes.set(queued.id, node)
  queueSize++
}

function selectOwnerForDispatch(): OwnerState | null {
  if (queuedOwnerRing.length === 0) return null

  let visited = 0
  while (queuedOwnerRing.length > 0 && visited < queuedOwnerRing.length) {
    if (queuedOwnerCursor >= queuedOwnerRing.length) {
      queuedOwnerCursor = 0
    }
    const ownerKey = queuedOwnerRing[queuedOwnerCursor]
    if (!ownerKey) return null

    const owner = ownerStates.get(ownerKey)
    if (!owner) {
      removeOwnerFromRing(ownerKey)
      continue
    }

    if (owner.queueLength === 0) {
      owner.burstRemaining = 0
      removeOwnerFromRing(ownerKey)
      continue
    }

    if (owner.activeExecutions >= MAX_ACTIVE_PER_OWNER) {
      owner.burstRemaining = 0
      queuedOwnerCursor = (queuedOwnerCursor + 1) % queuedOwnerRing.length
      visited++
      continue
    }

    if (owner.burstRemaining <= 0) {
      owner.burstRemaining = owner.weight
    }

    owner.burstRemaining--
    if (owner.burstRemaining <= 0) {
      queuedOwnerCursor = (queuedOwnerCursor + 1) % queuedOwnerRing.length
    }

    return owner
  }

  return null
}

function scheduleDrainRetry() {
  if (queueDrainRetryTimeout || queueSize === 0) return
  queueDrainRetryTimeout = setTimeout(() => {
    queueDrainRetryTimeout = null
    if (queueSize === 0) return
    drainQueue()
  }, QUEUE_RETRY_DELAY_MS)
}

function handleBrokerMessage(
  workerInfo: WorkerInfo | undefined,
  msg: Record<string, unknown>
): void {
  if (!workerInfo) return
  const brokerId = msg.brokerId as number
  const executionId = msg.executionId as number
  const brokerName = msg.brokerName as string
  const argsJson = msg.argsJson as string | undefined

  const sendResponse = (payload: Record<string, unknown>) => {
    try {
      workerInfo.process.send({ type: 'brokerResponse', brokerId, ...payload })
    } catch (err) {
      if (err instanceof WorkerMessageTooLargeError) {
        sendResponse({ error: describeTooLargeMessage('Broker result', err) })
        return
      }
      logger.error('Failed to send broker response to worker', {
        err,
        brokerId,
        brokerName,
        workerId: workerInfo.id,
      })
    }
  }

  const logReject = (reason: string, extra?: Record<string, unknown>) => {
    logger.warn('Sandbox broker call rejected', {
      reason,
      brokerName,
      executionId,
      workerId: workerInfo.id,
      ...extra,
    })
  }

  const pending = workerInfo.pendingExecutions.get(executionId)
  if (!pending) {
    sendResponse({ error: 'Execution no longer active' })
    return
  }

  if (pending.abort.signal.aborted) {
    sendResponse({ error: 'Execution cancelled' })
    return
  }

  if (argsJson && argsJson.length > MAX_BROKER_ARGS_JSON_CHARS) {
    logReject('args_too_large', { argsJsonLength: argsJson.length })
    sendResponse({
      error: `Broker args exceed maximum size (${MAX_BROKER_ARGS_JSON_CHARS} chars)`,
    })
    return
  }

  pending.brokerCallCount++
  if (pending.brokerCallCount > MAX_BROKERS_PER_EXECUTION) {
    logReject('rate_limit', { brokerCallCount: pending.brokerCallCount })
    sendResponse({
      error: `Broker call limit exceeded (${MAX_BROKERS_PER_EXECUTION} per execution)`,
    })
    return
  }

  const handler = pending.brokers?.[brokerName]
  if (!handler) {
    logReject('unknown_broker')
    sendResponse({ error: `Broker "${brokerName}" is not available for this execution` })
    return
  }

  let args: unknown
  if (argsJson) {
    try {
      args = JSON.parse(argsJson)
    } catch {
      logReject('invalid_args_json')
      sendResponse({ error: 'Invalid broker args JSON' })
      return
    }
  }

  Promise.resolve()
    .then(() => pending.runInOutboundScope(() => handler(args, brokerId)))
    .then((resultValue) => {
      if (pending.abort.signal.aborted) {
        sendResponse({ error: 'Execution cancelled' })
        return
      }
      let resultJson: string
      try {
        resultJson = JSON.stringify(resultValue ?? null)
      } catch {
        logReject('result_not_serializable')
        sendResponse({ error: 'Broker result is not JSON-serializable' })
        return
      }
      if (resultJson.length > MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS) {
        logReject('result_too_large', { resultJsonLength: resultJson.length })
        sendResponse({
          error: `Broker result exceeds maximum size (${MAX_ISOLATED_VM_BROKER_RESULT_JSON_CHARS} chars)`,
        })
        return
      }
      sendResponse({ resultJson })
    })
    .catch((err) => {
      logReject('handler_threw', {
        error: getErrorMessage(err),
      })
      sendResponse({ error: getErrorMessage(err) })
    })
}

/** Explains a message refused by {@link REMOTE_WORKER_MAX_MESSAGE_BYTES}, naming what was too large. */
function describeTooLargeMessage(subject: string, error: WorkerMessageTooLargeError): string {
  const toMiB = (bytes: number) => Math.ceil(bytes / (1024 * 1024))
  return `${subject} is too large for the code sandbox (${toMiB(error.bytes)} MB; the limit is ${toMiB(REMOTE_WORKER_MAX_MESSAGE_BYTES)} MB).`
}

/** Settles once every promise in `pending` has, or at `deadline` (epoch ms), whichever is first. */
function settleBefore(pending: Iterable<Promise<unknown>>, deadline: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, deadline - Date.now()))
    void Promise.allSettled(pending).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function handleWorkerMessage(workerId: number, message: unknown) {
  if (typeof message !== 'object' || message === null) return
  const msg = message as Record<string, unknown>
  const workerInfo = workers.get(workerId)

  if (msg.type === 'result') {
    const execId = msg.executionId as number
    const pending = workerInfo?.pendingExecutions.get(execId)
    if (pending) {
      clearTimeout(pending.timeout)
      workerInfo!.pendingExecutions.delete(execId)
      workerInfo!.activeExecutions--
      totalActiveExecutions--
      const owner = ownerStates.get(pending.ownerKey)
      if (owner) {
        owner.activeExecutions = Math.max(0, owner.activeExecutions - 1)
        maybeCleanupOwner(owner.ownerKey)
      }
      workerInfo!.lifetimeExecutions++
      if (workerInfo!.lifetimeExecutions >= MAX_EXECUTIONS_PER_WORKER && !workerInfo!.retiring) {
        workerInfo!.retiring = true
        logger.info('Worker marked for retirement', {
          workerId,
          lifetimeExecutions: workerInfo!.lifetimeExecutions,
        })
      }
      if (workerInfo!.retiring && workerInfo!.activeExecutions === 0) {
        cleanupWorker(workerId)
      } else {
        resetWorkerIdleTimeout(workerId)
      }
      // If the caller aborted, the outer Promise is already resolved with
      // AbortError. Still run all the bookkeeping above so pool counters stay
      // accurate; just skip re-resolving.
      const result = msg.result as IsolatedVMExecutionResult
      if (!pending.abort.signal.aborted) {
        if (pending.fetchDecisions.size === 0) pending.resolve(result)
        else
          void settleBefore(pending.fetchDecisions, pending.deadline).then(() =>
            pending.resolve(result)
          )
      }
      // The isolate's own timeout gives up on the execution just as the pool's does.
      if (result.termination === 'timeout') pending.abort.abort()
      drainQueue()
    }
    return
  }

  if (msg.type === 'broker') {
    handleBrokerMessage(workerInfo, msg)
    return
  }

  if (msg.type === 'host:draining') {
    retireWorker(workerId, 'host_draining')
    return
  }

  if (msg.type === 'fetch') {
    const fetchId = msg.fetchId
    const sendFetchResponse = (response: string) => {
      try {
        workerInfo?.process.send({ type: 'fetchResponse', fetchId, response })
      } catch (err) {
        if (err instanceof WorkerMessageTooLargeError) {
          sendFetchResponse(
            JSON.stringify({ error: describeTooLargeMessage('Fetch response', err) })
          )
          return
        }
        logger.error('Failed to send fetch response to worker', { err, fetchId, workerId })
      }
    }
    const pending =
      typeof msg.executionId === 'number'
        ? workerInfo?.pendingExecutions.get(msg.executionId)
        : undefined
    if (!pending || pending.abort.signal.aborted) {
      sendFetchResponse(JSON.stringify({ error: 'Execution no longer active' }))
      return
    }
    const { requestId, url, optionsJson } = msg as {
      requestId: string
      url: string
      optionsJson?: string
    }
    if (typeof url !== 'string' || url.length === 0) {
      sendFetchResponse(JSON.stringify({ error: 'Invalid fetch URL' }))
      return
    }
    if (optionsJson && optionsJson.length > MAX_FETCH_OPTIONS_JSON_CHARS) {
      sendFetchResponse(
        JSON.stringify({
          error: `Fetch options exceed maximum payload size (${MAX_FETCH_OPTIONS_JSON_CHARS} chars)`,
        })
      )
      return
    }

    let options: IsolatedFetchOptions | undefined
    if (optionsJson) {
      try {
        options = JSON.parse(optionsJson)
      } catch {
        sendFetchResponse(JSON.stringify({ error: 'Invalid fetch options JSON' }))
        return
      }
    }
    // A fetch the script left running after returning is cut off once the execution's own time
    // budget has passed: nothing can read its response.
    const signal = AbortSignal.any([
      pending.abort.signal,
      AbortSignal.timeout(pending.hostTimeoutMs),
    ])
    pending
      .runInOutboundScope(() =>
        secureFetch(
          requestId,
          url,
          options,
          signal,
          pending.fetchPolicy
            ? { decide: pending.fetchPolicy, decisions: pending.fetchDecisions }
            : undefined
        )
      )
      .then(sendFetchResponse)
      .catch((err) => {
        sendFetchResponse(JSON.stringify({ error: getErrorMessage(err, 'Fetch failed') }))
      })
  }
}

/**
 * Stops a worker taking new executions; it closes once those it is running finish, and queued
 * work moves to a fresh worker.
 */
function retireWorker(workerId: number, reason: 'host_draining' | 'max_age') {
  const workerInfo = workers.get(workerId)
  if (!workerInfo || workerInfo.retiring) return
  workerInfo.retiring = true
  logger.info('Retiring isolated-vm worker', {
    workerId,
    reason,
    activeExecutions: workerInfo.activeExecutions,
  })
  if (workerInfo.activeExecutions === 0) cleanupWorker(workerId)
  drainQueue()
}

/**
 * Closes a worker and fails what it was still running. `interruptedMessage` replaces the generic
 * failure when the cause is known.
 */
function cleanupWorker(workerId: number, interruptedMessage?: string) {
  const workerInfo = workers.get(workerId)
  if (!workerInfo) return

  if (workerInfo.idleTimeout) {
    clearTimeout(workerInfo.idleTimeout)
  }
  if (workerInfo.maxAgeTimeout) {
    clearTimeout(workerInfo.maxAgeTimeout)
  }

  workerInfo.process.kill()

  for (const [id, pending] of workerInfo.pendingExecutions) {
    clearTimeout(pending.timeout)
    pending.abort.abort()
    totalActiveExecutions--
    const owner = ownerStates.get(pending.ownerKey)
    if (owner) {
      owner.activeExecutions = Math.max(0, owner.activeExecutions - 1)
      maybeCleanupOwner(owner.ownerKey)
    }
    pending.resolve({
      result: null,
      stdout: '',
      error: {
        message: interruptedMessage ?? 'Code execution failed unexpectedly. Please try again.',
        name: 'Error',
        isSystemError: true,
      },
    })
    workerInfo.pendingExecutions.delete(id)
  }
  workerInfo.activeExecutions = 0

  workers.delete(workerId)
}

function resetWorkerIdleTimeout(workerId: number) {
  const workerInfo = workers.get(workerId)
  if (!workerInfo) return

  if (workerInfo.idleTimeout) {
    clearTimeout(workerInfo.idleTimeout)
    workerInfo.idleTimeout = null
  }

  if (workerInfo.activeExecutions === 0) {
    workerInfo.idleTimeout = setTimeout(() => {
      const w = workers.get(workerId)
      if (w && w.activeExecutions === 0) {
        cleanupWorker(workerId)
      }
    }, WORKER_IDLE_TIMEOUT_MS)
  }
}

/**
 * Environment for the sandbox worker process. The worker runs untrusted user
 * code, so it must never inherit the app's `process.env` (DB URLs, encryption
 * keys, provider API keys — see `.claude/rules/sim-sandbox.md`): a V8 isolate
 * escape would read every inherited secret from the worker's environment.
 * Only an explicit allowlist is forwarded — `PATH` so `spawn('node', ...)` can
 * resolve the binary, `NODE_ENV`, the two `IVM_*` limits the worker reads,
 * timezone/locale vars so `Date`/`Intl` behavior inside isolates matches the
 * host, and the Windows system vars Node needs to boot (undefined elsewhere
 * and stripped).
 * Any new env var the worker reads must be added here and to the allowlist
 * regression test in `isolated-vm.test.ts`.
 */
function buildWorkerEnv(): NodeJS.ProcessEnv {
  const allowed: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    ...appWorkerEnv(),
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  }
  return { ...filterUndefined(allowed), NODE_ENV: process.env.NODE_ENV }
}

/**
 * Worker settings whose value the app owns: its limits, and the timezone and locale that shape
 * `Date` and `Intl` inside isolates. A remote worker receives them on connect, so moving workers
 * to the host changes no results.
 */
function appWorkerEnv(): Record<string, string | undefined> {
  return {
    IVM_MAX_STDOUT_CHARS: env.IVM_MAX_STDOUT_CHARS,
    IVM_MAX_FETCH_OPTIONS_JSON_CHARS: env.IVM_MAX_FETCH_OPTIONS_JSON_CHARS,
    TZ: process.env.TZ,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
  }
}

/**
 * Starts the process a worker runs in for `target`.
 *
 * A remote target never falls back to a local child: when the host is
 * unreachable or misconfigured the spawn fails and executions report a system
 * error, exactly as a local worker that cannot start.
 */
async function openWorkerProcess(target: WorkerTarget): Promise<IsolatedVMWorkerProcess> {
  if (target.kind === 'remote') {
    return connectRemoteWorker({
      url: target.url,
      token: target.token,
      workerEnv: appWorkerEnv(),
    })
  }

  if (!checkNodeAvailable()) {
    throw new Error(
      'Node.js is required for code execution but was not found. ' +
        'Please install Node.js (v20+) from https://nodejs.org'
    )
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url))
  const candidatePaths = [
    path.join(currentDir, 'isolated-vm-worker.cjs'),
    path.join(currentDir, '..', '..', 'lib', 'execution', 'isolated-vm-worker.cjs'),
    path.join(process.cwd(), 'apps', 'sim', 'lib', 'execution', 'isolated-vm-worker.cjs'),
    path.join(process.cwd(), 'lib', 'execution', 'isolated-vm-worker.cjs'),
  ]
  const workerPath = candidatePaths.find((p) => fs.existsSync(p))
  if (!workerPath) {
    throw new Error(`Worker file not found at any of: ${candidatePaths.join(', ')}`)
  }

  return import('node:child_process').then(({ spawn }) =>
    // Required for isolated-vm on Node.js 20+ (issue #377)
    spawn('node', ['--no-node-snapshot', workerPath], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'json',
      env: buildWorkerEnv(),
    })
  )
}

function spawnWorker(): Promise<WorkerInfo> {
  const workerId = nextWorkerId++
  const startedAt = Date.now()
  spawnInProgress++
  let spawnSettled = false
  let childProcess: IsolatedVMWorkerProcess | null = null
  const target = workerTarget
  const targetKey = workerTargetKey(target)
  spawnsOpeningByTarget.set(targetKey, (spawnsOpeningByTarget.get(targetKey) ?? 0) + 1)

  const settleSpawnInProgress = () => {
    if (spawnSettled) {
      return false
    }
    spawnSettled = true
    spawnInProgress--
    const opening = (spawnsOpeningByTarget.get(targetKey) ?? 1) - 1
    if (opening > 0) spawnsOpeningByTarget.set(targetKey, opening)
    else spawnsOpeningByTarget.delete(targetKey)
    return true
  }

  const workerInfo: WorkerInfo = {
    get process() {
      if (!childProcess) {
        throw new Error('Worker process is not initialized')
      }
      return childProcess
    },
    ready: false,
    readyPromise: null,
    activeExecutions: 0,
    pendingExecutions: new Map(),
    idleTimeout: null,
    maxAgeTimeout: null,
    id: workerId,
    targetKey,
    lifetimeExecutions: 0,
    retiring: false,
  }

  workerInfo.readyPromise = new Promise<void>((resolve, reject) => {
    openWorkerProcess(target)
      .then((proc) => {
        childProcess = proc

        proc.on('message', (message: unknown) => handleWorkerMessage(workerId, message))

        const MAX_STDERR_SIZE = 64 * 1024
        let stderrData = ''
        proc.stderr?.on('data', (data: Buffer) => {
          if (stderrData.length < MAX_STDERR_SIZE) {
            stderrData += data.toString()
            if (stderrData.length > MAX_STDERR_SIZE) {
              stderrData = stderrData.slice(0, MAX_STDERR_SIZE)
            }
          }
        })

        const startTimeout = setTimeout(() => {
          proc.kill()
          workers.delete(workerId)
          if (!settleSpawnInProgress()) return
          reject(new Error('Worker failed to start within timeout'))
        }, WORKER_START_TIMEOUT_MS)

        const readyHandler = (message: unknown) => {
          if (
            typeof message === 'object' &&
            message !== null &&
            (message as { type?: string }).type === 'ready'
          ) {
            if (!settleSpawnInProgress()) {
              proc.off('message', readyHandler)
              return
            }
            workerInfo.ready = true
            // The target changed while this worker was starting, so it takes no work.
            workerInfo.retiring = workerInfo.targetKey !== workerTargetKey(workerTarget)
            clearTimeout(startTimeout)
            proc.off('message', readyHandler)
            workers.set(workerId, workerInfo)
            resetWorkerIdleTimeout(workerId)
            if (target.kind === 'remote' && !workerInfo.retiring) {
              workerInfo.maxAgeTimeout = setTimeout(
                () => retireWorker(workerId, 'max_age'),
                REMOTE_WORKER_MAX_AGE_MS * (1 - randomFloat() * REMOTE_WORKER_MAX_AGE_JITTER)
              )
            }
            logger.info('Worker spawned and ready', { workerId, poolSize: workers.size })
            resolve()
          }
        }
        proc.on('message', readyHandler)

        proc.on('exit', () => {
          const wasStartupFailure = !workerInfo.ready

          if (wasStartupFailure) {
            clearTimeout(startTimeout)
            if (!settleSpawnInProgress()) return

            let errorMessage = proc.exitReason ?? 'Worker process exited unexpectedly'
            const moduleFailed =
              stderrData.includes('isolated_vm') || stderrData.includes('MODULE_NOT_FOUND')
            if (moduleFailed) {
              errorMessage =
                'Code execution requires the isolated-vm native module which failed to load. ' +
                'This usually means the module needs to be rebuilt for your Node.js version. ' +
                'Please run: cd node_modules/isolated-vm && npm rebuild'
              logger.error('isolated-vm module failed to load', { stderr: stderrData, workerId })
            } else if (stderrData) {
              errorMessage = `Worker process failed: ${stderrData.slice(0, 500)}`
              logger.error('Worker process failed', { stderr: stderrData, workerId })
            }

            reject(
              moduleFailed ? new WorkerUnavailableError(errorMessage) : new Error(errorMessage)
            )
            return
          }

          cleanupWorker(
            workerId,
            target.kind === 'remote'
              ? 'Code execution was interrupted because the connection to its sandbox host closed. Please try again.'
              : undefined
          )
          drainQueue()
        })
      })
      .catch((error) => {
        if (!settleSpawnInProgress()) return
        reject(error instanceof Error ? error : new Error('Failed to start worker process'))
      })
  })

  return workerInfo.readyPromise.then(
    () => {
      if (targetKey === workerTargetKey(workerTarget)) resetSpawnFailures()
      reconcileAwaitingSpawns()
      return workerInfo
    },
    (error: unknown) => {
      if (target.kind === 'remote') {
        // A busy refusal comes after authentication: the host is reachable and takes the token.
        if (!childProcess?.hostBusy) recordSpawnFailure(targetKey, startedAt, error)
        else if (targetKey === workerTargetKey(workerTarget)) resetSpawnFailures()
      }
      reconcileAwaitingSpawns()
      throw error
    }
  )
}

/**
 * Returns the ready worker with the fewest active executions that still
 * has capacity, or null if none available.
 */
/** Asks the worker to dispose an execution's isolate, sweeping its timers and pending calls. */
function sendCancel(workerInfo: WorkerInfo, executionId: number) {
  try {
    workerInfo.process.send({ type: 'cancel', executionId })
  } catch (err) {
    logger.warn('Failed to send cancel to worker', { err, workerId: workerInfo.id })
  }
}

function selectWorker(): WorkerInfo | null {
  let best: WorkerInfo | null = null
  for (const w of workers.values()) {
    if (!w.ready) continue
    if (w.retiring) continue
    if (w.activeExecutions >= MAX_PER_WORKER) continue
    if (!best || w.activeExecutions < best.activeExecutions) {
      best = w
    }
  }
  return best
}

/**
 * Tries to get an existing worker with capacity, or spawns a new one if the
 * pool is not full. Returns null when the pool is at capacity and all workers
 * are saturated (caller should enqueue).
 */
async function acquireWorker(): Promise<WorkerInfo | null> {
  const existing = selectWorker()
  if (existing) return existing

  if (spawnBlocked()) return null

  const activeWorkerCount = [...workers.values()].filter((w) => !w.retiring).length
  const currentPoolSize = activeWorkerCount + spawnInProgress
  if (currentPoolSize < POOL_SIZE) {
    try {
      return await spawnWorker()
    } catch (error) {
      logger.error('Failed to spawn worker', { error })
      return null
    }
  }

  return null
}

function dispatchToWorker(
  workerInfo: WorkerInfo,
  ownerState: OwnerState,
  req: IsolatedVMExecutionRequest,
  resolve: (result: IsolatedVMExecutionResult) => void,
  state: ExecutionState,
  brokers?: Record<string, IsolatedVMBrokerHandler>
) {
  // Caller may have aborted between acquireWorker() and dispatch. Skip the
  // round-trip entirely and let the abort listener handle settlement.
  if (state.cancelled) {
    resolve({
      result: null,
      stdout: '',
      error: { message: 'Execution cancelled', name: 'AbortError' },
      termination: 'cancelled',
    })
    drainQueue()
    return
  }

  // A target change can retire (or retire and remove) the worker between its selection and this
  // dispatch; the execution then waits for a worker on the current target.
  if (workers.get(workerInfo.id) !== workerInfo || workerInfo.retiring) {
    if (workerInfo.retiring && workerInfo.activeExecutions === 0) cleanupWorker(workerInfo.id)
    enqueueExecution(ownerState, req, resolve, state, brokers)
    return
  }

  const execId = ++executionIdCounter
  state.workerId = workerInfo.id
  state.execId = execId

  if (workerInfo.idleTimeout) {
    clearTimeout(workerInfo.idleTimeout)
    workerInfo.idleTimeout = null
  }

  const abort = new AbortController()
  const hostTimeoutMs = req.timeoutMs + 1000
  const timeout = setTimeout(() => {
    workerInfo.pendingExecutions.delete(execId)
    abort.abort()
    // A never-settling promise escapes the isolate's own script timeout, so the worker
    // would otherwise keep the isolate and its timers alive until the worker retires.
    sendCancel(workerInfo, execId)
    workerInfo.activeExecutions--
    totalActiveExecutions--
    ownerState.activeExecutions = Math.max(0, ownerState.activeExecutions - 1)
    maybeCleanupOwner(ownerState.ownerKey)
    workerInfo.lifetimeExecutions++
    if (workerInfo.lifetimeExecutions >= MAX_EXECUTIONS_PER_WORKER && !workerInfo.retiring) {
      workerInfo.retiring = true
      logger.info('Worker marked for retirement', {
        workerId: workerInfo.id,
        lifetimeExecutions: workerInfo.lifetimeExecutions,
      })
    }
    resolve({
      result: null,
      stdout: '',
      error: { message: `Execution timed out after ${req.timeoutMs}ms`, name: 'TimeoutError' },
      termination: 'timeout',
    })
    if (workerInfo.retiring && workerInfo.activeExecutions === 0) {
      cleanupWorker(workerInfo.id)
    } else {
      resetWorkerIdleTimeout(workerInfo.id)
    }
    drainQueue()
  }, hostTimeoutMs)

  workerInfo.pendingExecutions.set(execId, {
    runInOutboundScope: state.runInOutboundScope,
    fetchPolicy: state.fetchPolicy,
    fetchDecisions: new Set(),
    deadline: Date.now() + hostTimeoutMs,
    resolve,
    timeout,
    ownerKey: ownerState.ownerKey,
    brokers,
    abort,
    hostTimeoutMs,
    brokerCallCount: 0,
  })
  workerInfo.activeExecutions++
  totalActiveExecutions++
  ownerState.activeExecutions++

  try {
    const { runtimeBindings, ...wireRequest } = req
    workerInfo.process.send({
      type: 'execute',
      executionId: execId,
      request: {
        ...wireRequest,
        runtimeBindingSource: buildJavaScriptRuntimeBindingsSource(runtimeBindings ?? []),
      },
    })
  } catch (error) {
    clearTimeout(timeout)
    workerInfo.pendingExecutions.delete(execId)
    workerInfo.activeExecutions--
    totalActiveExecutions--
    ownerState.activeExecutions = Math.max(0, ownerState.activeExecutions - 1)
    maybeCleanupOwner(ownerState.ownerKey)
    // The connection closed before the request left this process, so nothing ran: the execution
    // can safely move to another worker. One that may have reached the host is never re-run.
    if (
      error instanceof WorkerConnectionClosedError &&
      state.unsentRedispatches < MAX_UNSENT_REDISPATCHES
    ) {
      state.unsentRedispatches++
      state.workerId = undefined
      state.execId = undefined
      logger.warn('Worker connection closed before an execution was sent; dispatching it again', {
        workerId: workerInfo.id,
        attempt: state.unsentRedispatches,
      })
      workerInfo.retiring = true
      if (workerInfo.activeExecutions === 0) cleanupWorker(workerInfo.id)
      // The owner's state may have been released above; look it up again rather than queue on it.
      queueMicrotask(() => {
        // An abort in between already settled the caller and has no queue entry to remove.
        if (state.cancelled) return
        enqueueExecution(
          getOrCreateOwnerState(ownerState.ownerKey, ownerState.weight),
          req,
          resolve,
          state,
          brokers
        )
      })
      return
    }
    // The host would refuse the frame by closing the connection; refusing here fails only this one.
    if (error instanceof WorkerMessageTooLargeError) {
      logger.warn('Execution request exceeds the worker host message limit', {
        workerId: workerInfo.id,
        bytes: error.bytes,
        maxBytes: REMOTE_WORKER_MAX_MESSAGE_BYTES,
      })
    }
    resolve({
      result: null,
      stdout: '',
      error:
        error instanceof WorkerMessageTooLargeError
          ? { message: describeTooLargeMessage('Code input', error), name: 'Error' }
          : {
              message: 'Code execution failed to start. Please try again.',
              name: 'Error',
              isSystemError: true,
            },
    })
    if (workerInfo.retiring && workerInfo.activeExecutions === 0) {
      cleanupWorker(workerInfo.id)
    } else {
      resetWorkerIdleTimeout(workerInfo.id)
    }
    // Defer to break synchronous recursion: drainQueue → dispatchToWorker → catch → drainQueue
    queueMicrotask(() => drainQueue())
  }
}

function enqueueExecution(
  ownerState: OwnerState,
  req: IsolatedVMExecutionRequest,
  resolve: (result: IsolatedVMExecutionResult) => void,
  state: ExecutionState,
  brokers?: Record<string, IsolatedVMBrokerHandler>
) {
  if (inUnavailableWindow() && !hasLiveWorker()) {
    resolve(unavailableResult())
    return
  }
  if (queueLength() >= MAX_QUEUE_SIZE) {
    logger.warn('Isolated-vm saturation: global queue full', {
      reason: 'queue_full_global',
      queueLength: queueLength(),
      max: MAX_QUEUE_SIZE,
      totalActive: totalActiveExecutions,
      poolSize: workers.size,
      ownerKey: ownerState.ownerKey,
    })
    resolve({
      result: null,
      stdout: '',
      error: {
        message: 'Code execution is at capacity. Please try again in a moment.',
        name: 'Error',
        isSystemError: true,
      },
    })
    return
  }
  if (ownerState.queueLength >= MAX_QUEUED_PER_OWNER) {
    logger.warn('Isolated-vm saturation: per-owner queue full', {
      reason: 'queue_full_owner',
      ownerKey: ownerState.ownerKey,
      ownerQueueLength: ownerState.queueLength,
      ownerActive: ownerState.activeExecutions,
      max: MAX_QUEUED_PER_OWNER,
    })
    resolve({
      result: null,
      stdout: '',
      error: {
        message:
          'Too many concurrent code executions. Please wait for some to complete before running more.',
        name: 'Error',
      },
    })
    return
  }

  const queueId = ++queueIdCounter
  const queueTimeout = setTimeout(() => {
    const queued = removeQueuedExecutionById(queueId)
    if (!queued) return
    logger.warn('Isolated-vm saturation: queue wait timeout', {
      reason: 'queue_wait_timeout',
      ownerKey: ownerState.ownerKey,
      queueTimeoutMs: QUEUE_TIMEOUT_MS,
    })
    resolve({
      result: null,
      stdout: '',
      error: {
        message: 'Code execution timed out waiting for an available worker. Please try again.',
        name: 'Error',
        isSystemError: true,
      },
    })
  }, QUEUE_TIMEOUT_MS)

  state.queueId = queueId
  pushQueuedExecution(ownerState, {
    id: queueId,
    ownerKey: ownerState.ownerKey,
    req,
    resolve,
    queueTimeout,
    brokers,
    state,
  })
  logger.info('Execution queued', {
    queueLength: queueLength(),
    ownerKey: ownerState.ownerKey,
    ownerQueueLength: ownerState.queueLength,
    totalActive: totalActiveExecutions,
    poolSize: workers.size,
  })
  drainQueue()
}

/** Settles every queued execution with `message` as a system error. */
function failQueuedExecutions(message: string) {
  for (const queueId of [...queueNodes.keys()]) {
    const queued = removeQueuedExecutionById(queueId)
    if (!queued) continue
    clearTimeout(queued.queueTimeout)
    queued.state.queueId = undefined
    queued.resolve({
      result: null,
      stdout: '',
      error: { message, name: 'Error', isSystemError: true },
    })
  }
}

/**
 * Called after every completion or worker spawn — dispatches queued
 * executions to available workers.
 */
function drainQueue() {
  while (queueLength() > 0 && totalActiveExecutions < MAX_CONCURRENT) {
    const worker = selectWorker()
    if (!worker) {
      if (inUnavailableWindow()) {
        if (!hasLiveWorker()) failQueuedExecutions()
        break
      }
      if (awaitingOpeningSpawns) break
      if (Date.now() < nextSpawnAt) {
        scheduleSpawnRetry()
        break
      }
      const activeWorkerCount = [...workers.values()].filter((w) => !w.retiring).length
      const currentPoolSize = activeWorkerCount + spawnInProgress
      if (currentPoolSize < POOL_SIZE) {
        spawnWorker()
          .then((spawned) => {
            if (spawned.retiring && spawned.activeExecutions === 0) cleanupWorker(spawned.id)
            drainQueue()
          })
          .catch((err) => {
            logger.error('Failed to spawn worker during drain', { err })
            const anyReady = [...workers.values()].some((w) => w.ready && !w.retiring)
            if (err instanceof WorkerUnavailableError && !anyReady) {
              failQueuedExecutions(err.message)
              return
            }
            scheduleDrainRetry()
          })
      }
      break
    }

    const owner = selectOwnerForDispatch()
    if (!owner) {
      scheduleDrainRetry()
      break
    }

    const queued = shiftQueuedExecutionForOwner(owner)
    if (!queued) {
      owner.burstRemaining = 0
      maybeCleanupOwner(owner.ownerKey)
      continue
    }
    clearTimeout(queued.queueTimeout)
    // Clearing queueId: from here on, abort must reach the worker, not the queue.
    queued.state.queueId = undefined
    dispatchToWorker(worker, owner, queued.req, queued.resolve, queued.state, queued.brokers)
  }
}

/**
 * Execute JavaScript code in an isolated V8 isolate via Node.js subprocess.
 */
export async function executeInIsolatedVM(
  req: IsolatedVMExecutionRequest,
  options?: IsolatedVMExecutionOptions
): Promise<IsolatedVMExecutionResult> {
  const ownerKey = normalizeOwnerKey(req.ownerKey)
  const ownerWeight = normalizeOwnerWeight(req.ownerWeight)
  const brokers = options?.brokers
  const signal = options?.signal

  if (signal?.aborted) {
    maybeCleanupOwner(ownerKey)
    return {
      result: null,
      stdout: '',
      error: { message: 'Execution cancelled', name: 'AbortError' },
      termination: 'cancelled',
    }
  }

  if (req.task) {
    for (const brokerName of req.task.brokers) {
      if (!brokers?.[brokerName]) {
        maybeCleanupOwner(ownerKey)
        return {
          result: null,
          stdout: '',
          error: {
            message: `Task "${req.task.id}" requires broker "${brokerName}" but none was provided`,
            name: 'Error',
            isSystemError: true,
          },
        }
      }
    }
  }

  // After the checks above, so a cancelled or misconfigured call returns without waiting on the
  // flag read behind the target.
  activateWorkerTarget(await resolveWorkerTarget())

  const distributedLeaseId = `${req.requestId}:${Date.now()}:${randomFloat().toString(36).slice(2, 10)}`
  const leaseAcquireResult = await tryAcquireDistributedLease(
    ownerKey,
    distributedLeaseId,
    req.timeoutMs
  )
  let settled = false
  /**
   * Released even when the acquisition was undetermined. The deadline abandons
   * the local wait but cannot cancel the script, so a late completion still
   * registers this lease id — and unreleased it would count against the owner
   * for the whole TTL, denying later executions that do have capacity. The
   * lease id is unique to this execution, so removing one that was never
   * registered is a no-op.
   *
   * Declared before the early returns below so every exit path that can leave a
   * registration behind reaches it, not just the ones that run the execution.
   */
  const releaseLease = () => {
    if (settled) return
    settled = true
    releaseDistributedLease(ownerKey, distributedLeaseId).catch((error) => {
      logger.error('Failed to release distributed lease', { ownerKey, error })
    })
  }

  if (leaseAcquireResult !== 'acquired' && signal?.aborted) {
    // Only an undetermined result can have registered; see the over-limit branch below.
    if (leaseAcquireResult === 'undetermined') releaseLease()
    maybeCleanupOwner(ownerKey)
    return {
      result: null,
      stdout: '',
      error: { message: 'Execution cancelled', name: 'AbortError' },
      termination: 'cancelled',
    }
  }
  if (leaseAcquireResult === 'limit_exceeded') {
    logger.warn('Isolated-vm saturation: distributed lease limit exceeded', {
      reason: 'distributed_lease_limit',
      ownerKey,
      max: DISTRIBUTED_MAX_INFLIGHT_PER_OWNER,
    })
    // No release: the script returns this before its ZADD, so nothing was registered.
    maybeCleanupOwner(ownerKey)
    return {
      result: null,
      stdout: '',
      error: {
        message:
          'Too many concurrent code executions. Please wait for some to complete before running more.',
        name: 'Error',
      },
    }
  }
  // An undetermined lease cannot reject the execution: the per-process pool and
  // the per-owner active/queued limits above still bound this work.

  // Looked up only after the waits above: another execution finishing meanwhile can release
  // this owner's state, and work queued on a released state is never dispatched.
  const ownerState = getOrCreateOwnerState(ownerKey, ownerWeight)
  const state: ExecutionState = {
    cancelled: false,
    runInOutboundScope: captureOutboundScope(),
    fetchPolicy: options?.fetchPolicy,
    unsentRedispatches: 0,
  }

  return new Promise<IsolatedVMExecutionResult>((resolve) => {
    let abortListener: (() => void) | null = null
    let resolved = false
    const resolveWithRelease = (result: IsolatedVMExecutionResult) => {
      if (resolved) return
      resolved = true
      if (abortListener && signal) {
        signal.removeEventListener('abort', abortListener)
      }
      releaseLease()
      resolve(result)
    }

    if (signal) {
      abortListener = () => {
        state.cancelled = true
        // If queued, drop the entry immediately and free the slot.
        if (state.queueId !== undefined) {
          const removed = removeQueuedExecutionById(state.queueId)
          if (removed) clearTimeout(removed.queueTimeout)
          state.queueId = undefined
        }
        // If dispatched, abort the pending entry and ask the worker to
        // dispose its isolate so the pool slot can be released. The worker will
        // emit a `result` shortly after, which runs the normal counter cleanup.
        if (state.workerId !== undefined && state.execId !== undefined) {
          const wi = workers.get(state.workerId)
          const pending = wi?.pendingExecutions.get(state.execId)
          pending?.abort.abort()
          if (wi) sendCancel(wi, state.execId)
        }
        resolveWithRelease({
          result: null,
          stdout: '',
          error: { message: 'Execution cancelled', name: 'AbortError' },
          termination: 'cancelled',
        })
      }
      signal.addEventListener('abort', abortListener, { once: true })
      // Close the race where the signal aborted between the async work above
      // (e.g. tryAcquireDistributedLease) and listener registration. AbortSignal
      // does NOT fire listeners registered after `abort()` has fired, so we
      // have to check and invoke synchronously.
      if (signal.aborted) {
        abortListener()
        return
      }
    }

    if (
      totalActiveExecutions >= MAX_CONCURRENT ||
      ownerState.activeExecutions >= MAX_ACTIVE_PER_OWNER
    ) {
      enqueueExecution(ownerState, req, resolveWithRelease, state, brokers)
      return
    }

    acquireWorker()
      .then((workerInfo) => {
        if (!workerInfo) {
          enqueueExecution(ownerState, req, resolveWithRelease, state, brokers)
          return
        }

        dispatchToWorker(workerInfo, ownerState, req, resolveWithRelease, state, brokers)
        if (queueLength() > 0) {
          drainQueue()
        }
      })
      .catch((error) => {
        logger.error('Failed to acquire worker for execution', { error, ownerKey })
        enqueueExecution(ownerState, req, resolveWithRelease, state, brokers)
      })
  }).finally(() => {
    releaseLease()
    if (ownerState.queueLength === 0 && ownerState.activeExecutions === 0) {
      maybeCleanupOwner(ownerState.ownerKey)
    }
  })
}
