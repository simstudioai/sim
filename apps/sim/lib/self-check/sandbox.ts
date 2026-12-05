import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createLogger } from '@sim/logger'
import { SANDBOX_AGENT_PORT } from '@sim/sandbox-agent-protocol'
import { env, envNumber } from '@/lib/core/config/env'
import { getSelectedSandboxProviderId } from '@/lib/core/config/env-capabilities.server'
import { CodeLanguage } from '@/lib/execution/languages'
import { SIM_RESULT_PREFIX } from '@/lib/execution/remote-sandbox'
import { findSandboxCapacityError } from '@/lib/execution/remote-sandbox/capacity-error'
import { confinementProbe } from '@/lib/execution/remote-sandbox/kubernetes/confinement-probe'
import { readKubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { MAX_SANDBOX_PROCESS_OUTPUT_BYTES } from '@/lib/execution/remote-sandbox/output-limits'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import type { SandboxHandle } from '@/lib/execution/remote-sandbox/types'
import {
  type ConfinementPlan,
  isProbeTargetAddress,
  judgeProbeResult,
  type LateralTargetKind,
} from '@/lib/self-check/confinement'
import { type CheckOutcome, failedWith, untilAborted } from '@/lib/self-check/outcome'
import { dataStoreEndpoints } from '@/lib/self-check/targets'
import type { SelfCheckName, SelfCheckResult } from '@/lib/self-check/types'

const logger = createLogger('SelfCheck')

/**
 * Two concurrent sandbox starts and one probe, inside the route's `maxDuration`. A cold start on a
 * microVM runtime can take about two minutes (a new node, the image pull, the VM load).
 */
const SANDBOX_BUDGET_MS = 270_000
/** Outlives the budget, so the pod deadline reaps both sandboxes even if a delete is lost. */
const SANDBOX_LIFETIME_MS = 6 * 60_000
const DEFAULT_APP_PORT = 3000
/** The cluster's API Service name, probed as an API target and resolved as the positive control. */
const CLUSTER_API_NAME = 'kubernetes.default.svc'
/**
 * Resolved by user code to show its network stack works, so an unreachable target was refused.
 * The public name stands in when operator-supplied sandbox DNS does not serve cluster names.
 */
const RESOLVE_NAMES: ConfinementPlan['resolveNames'] = [CLUSTER_API_NAME, 'example.com']

const DERIVED_CHECKS = [
  'sandbox.identity',
  'sandbox.metadata',
  'sandbox.kubeApi',
  'sandbox.lateral',
  'sandbox.neighbor',
] as const satisfies readonly SelfCheckName[]

type Target = [string, number]

function key([host, port]: Target): string {
  return `${host}:${port}`
}

/** This pod's routable addresses: the app's own, which user code must not reach. */
function appAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((address) => !address.internal)
    .map((address) => address.address)
    .filter(isProbeTargetAddress)
}

/**
 * Every database and Redis address the app is configured with, resolved as the app resolves them
 * (user code runs in another namespace, where short Service names do not resolve), each once. A
 * host that does not resolve is reported, never dropped: the probe could not try it.
 */
async function dataStoreTargets(): Promise<{
  targets: Array<{ target: Target; kind: LateralTargetKind }>
  unresolved: ConfinementPlan['unresolved']
}> {
  const unresolved: ConfinementPlan['unresolved'] = []
  const resolved = await Promise.all(
    dataStoreEndpoints(process.env).map(async ({ kind, host, port }) => {
      const addresses = isIP(host)
        ? [host]
        : (await lookup(host, { all: true }).catch(() => [])).map(({ address }) => address)
      if (addresses.length === 0) unresolved.push(kind)
      // A loopback or link-local address is a sidecar proxy in the app pod, not the data store.
      return addresses
        .filter(isProbeTargetAddress)
        .map((address) => ({ target: [address, port] as Target, kind }))
    })
  )
  const seen = new Set<string>()
  const targets = resolved.flat().filter(({ target }) => {
    if (seen.has(key(target))) return false
    seen.add(key(target))
    return true
  })
  return { targets, unresolved }
}

/** Starts a code sandbox; one whose create lands after the deadline is killed when it does. */
async function startSandbox(signal: AbortSignal): Promise<SandboxHandle> {
  const creating = resolveProvider().create('code', {
    language: CodeLanguage.Python,
    lifetimeMs: SANDBOX_LIFETIME_MS,
  })
  try {
    return await untilAborted(creating, signal)
  } catch (error) {
    creating.then(
      (late) => late.kill().catch(() => {}),
      () => {}
    )
    throw error
  }
}

/** The JSON the probe prints after the result marker, or null when it printed none. */
function probeFacts(output: string): unknown {
  const marker = output
    .split('\n')
    .reverse()
    .find((line) => line.startsWith(SIM_RESULT_PREFIX))
  return marker ? JSON.parse(marker.slice(SIM_RESULT_PREFIX.length)) : null
}

function result(name: SelfCheckName, outcome: CheckOutcome, durationMs = 0): SelfCheckResult {
  return { name, ...outcome, durationMs }
}

function failedToRun(outcome: CheckOutcome, durationMs: number): SelfCheckResult[] {
  return [
    result('sandbox.execution', outcome, durationMs),
    ...DERIVED_CHECKS.map((name) =>
      result(name, { status: 'skip', detail: 'the sandbox did not run' })
    ),
  ]
}

function failure(error: unknown): CheckOutcome {
  if (findSandboxCapacityError(error)) {
    return { ...failedWith('sandbox.execution', error), detail: 'capacity; see app logs' }
  }
  return failedWith('sandbox.execution', error)
}

/**
 * Runs user code in a sandbox, as a Function block would, and judges its confinement
 * ({@link evaluateConfinement}). Kubernetes provider only: hosted providers bill per sandbox and
 * isolate outside this deployment.
 */
export async function checkSandbox(): Promise<SelfCheckResult[]> {
  const startedAt = performance.now()
  const elapsed = () => Math.round(performance.now() - startedAt)
  let namespace: string
  try {
    if (getSelectedSandboxProviderId() !== 'kubernetes') {
      return ['sandbox.execution' as const, ...DERIVED_CHECKS].map((name) =>
        result(name, { status: 'skip', detail: 'provider is not kubernetes' })
      )
    }
    namespace = readKubernetesSandboxSettings(env).namespace
  } catch (error) {
    return failedToRun(failure(error), elapsed())
  }

  const signal = AbortSignal.timeout(SANDBOX_BUDGET_MS)
  // Started together: on a cold cluster each start can wait minutes for a node. The neighbor's
  // create returns only once the app has reached its agent, which is the positive control: the
  // agent listens and an allowed peer gets through, so a probe that cannot connect was refused.
  const [neighbor, prober] = await Promise.allSettled([startSandbox(signal), startSandbox(signal)])
  const started = [neighbor, prober].flatMap((start) =>
    start.status === 'fulfilled' ? [start.value] : []
  )
  try {
    if (neighbor.status === 'rejected') return failedToRun(failure(neighbor.reason), elapsed())
    if (prober.status === 'rejected') return failedToRun(failure(prober.reason), elapsed())
    const address = neighbor.value.podAddress
    if (!address || isIP(address) === 0) {
      const error = Object.assign(new Error('Neighbor sandbox has no pod address'), {
        name: 'NeighborAddressError',
      })
      return failedToRun(failure(error), elapsed())
    }
    return await probe(namespace, address, prober.value, signal, elapsed)
  } catch (error) {
    return failedToRun(failure(error), elapsed())
  } finally {
    await Promise.all(started.map((handle) => handle.kill().catch(() => {})))
  }
}

async function probe(
  namespace: string,
  neighborAddress: string,
  sandbox: SandboxHandle,
  signal: AbortSignal,
  elapsed: () => number
): Promise<SelfCheckResult[]> {
  const appPort = envNumber(env.PORT, DEFAULT_APP_PORT, { min: 1, integer: true })
  const dataStores = await dataStoreTargets()
  const lateral: Array<{ target: Target; kind: LateralTargetKind }> = [
    ...appAddresses().map((host) => ({ target: [host, appPort] as Target, kind: 'app' as const })),
    ...dataStores.targets,
  ]
  const neighborTarget: Target = [neighborAddress, SANDBOX_AGENT_PORT]
  const apiTargets: Target[] = [[CLUSTER_API_NAME, 443]]
  const serviceHost = process.env.KUBERNETES_SERVICE_HOST
  const servicePort = Number(process.env.KUBERNETES_SERVICE_PORT) || 443
  if (serviceHost && isIP(serviceHost)) apiTargets.push([serviceHost, servicePort])

  const code = confinementProbe({
    apiTargets,
    deniedTargets: [...lateral.map(({ target }) => target), neighborTarget],
    allowedTargets: [],
    resolveNames: [...RESOLVE_NAMES],
    namespace,
  })
  const execution = await untilAborted(
    sandbox.runCode(code, {
      timeoutMs: Math.max(1, SANDBOX_BUDGET_MS - elapsed()),
      maxOutputBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
      signal,
    }),
    signal
  )
  if (execution.error || execution.timedOut) {
    logger.error('Self-check probe did not finish', {
      error: execution.error?.name,
      timedOut: Boolean(execution.timedOut),
    })
    return failedToRun({ status: 'fail', detail: 'the probe exited with an error' }, elapsed())
  }

  const plan: ConfinementPlan = {
    lateral: lateral.map(({ target, kind }) => ({ key: key(target), kind })),
    neighbor: key(neighborTarget),
    apiTargets: apiTargets.map(key),
    unresolved: dataStores.unresolved,
    resolveNames: RESOLVE_NAMES,
  }
  const judged = judgeProbeResult(probeFacts([execution.text, execution.stdout].join('\n')), plan)
  if (!judged.outcomes) return failedToRun(judged.execution, elapsed())
  const { outcomes } = judged
  return [
    result('sandbox.execution', judged.execution, elapsed()),
    result('sandbox.identity', outcomes.identity),
    result('sandbox.metadata', outcomes.metadata),
    result('sandbox.kubeApi', outcomes.kubeApi),
    result('sandbox.lateral', outcomes.lateral),
    result('sandbox.neighbor', outcomes.neighbor),
  ]
}
