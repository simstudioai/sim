import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { SANDBOX_AGENT_PORT } from '@sim/sandbox-agent-protocol'
import { env, envNumber } from '@/lib/core/config/env'
import { getSelectedSandboxProviderId } from '@/lib/core/config/env-capabilities.server'
import { CodeLanguage } from '@/lib/execution/languages'
import { executeInSandbox } from '@/lib/execution/remote-sandbox'
import { findSandboxCapacityError } from '@/lib/execution/remote-sandbox/capacity-error'
import { confinementProbe } from '@/lib/execution/remote-sandbox/kubernetes/confinement-probe'
import { readKubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import type { SandboxHandle } from '@/lib/execution/remote-sandbox/types'
import {
  type ConfinementPlan,
  isProbeTargetAddress,
  judgeProbeResult,
  type LateralTargetKind,
} from '@/lib/self-check/confinement'
import { type CheckOutcome, errorCode } from '@/lib/self-check/outcome'
import { DATABASE_URL_NAMES, dataStoreEndpoints } from '@/lib/self-check/targets'
import type { SelfCheckName, SelfCheckResult } from '@/lib/self-check/types'

/** Two sandbox starts and one probe, inside the route's `maxDuration`. */
const SANDBOX_BUDGET_MS = 150_000
/** Outlives the budget, so the pod deadline reaps the neighbor even if its delete is lost. */
const NEIGHBOR_LIFETIME_MS = 4 * 60_000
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

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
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
 * (user code runs in another namespace, where short Service names do not resolve), each once.
 */
async function dataStoreTargets(): Promise<Array<{ target: Target; kind: LateralTargetKind }>> {
  const endpoints = dataStoreEndpoints({
    ...Object.fromEntries(DATABASE_URL_NAMES.map((name) => [name, env[name]])),
    REDIS_URL: env.REDIS_URL,
  })
  const resolved = await Promise.all(
    endpoints.map(async ({ kind, host, port }) => {
      const addresses = isIP(host)
        ? [host]
        : (await lookup(host, { all: true }).catch(() => [])).map(({ address }) => address)
      // A loopback or link-local address is a sidecar proxy in the app pod, not the data store.
      return addresses
        .filter(isProbeTargetAddress)
        .map((address) => ({ target: [address, port] as Target, kind }))
    })
  )
  const seen = new Set<string>()
  return resolved.flat().filter(({ target }) => {
    if (seen.has(key(target))) return false
    seen.add(key(target))
    return true
  })
}

/**
 * Starts a sibling sandbox and takes its pod address. Its create returns only once the app has
 * reached its agent, which is the positive control: the agent listens and an allowed peer gets
 * through, so a probe that cannot connect was refused by policy.
 */
async function startNeighbor(
  signal: AbortSignal
): Promise<{ handle: SandboxHandle; address: string }> {
  const creating = resolveProvider().create('code', {
    language: CodeLanguage.Python,
    lifetimeMs: NEIGHBOR_LIFETIME_MS,
  })
  let handle: SandboxHandle
  try {
    handle = await untilAborted(creating, signal)
  } catch (error) {
    // A create still running at the deadline leaves a pod behind once it lands.
    creating.then(
      (late) => late.kill().catch(() => {}),
      () => {}
    )
    throw error
  }
  const address = handle.podAddress
  if (!address || isIP(address) === 0) {
    await handle.kill().catch(() => {})
    throw Object.assign(new Error('Neighbor sandbox has no pod address'), {
      name: 'NeighborAddressError',
    })
  }
  return { handle, address }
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
  if (findSandboxCapacityError(error)) return { status: 'fail', detail: 'capacity' }
  return { status: 'fail', detail: `error: ${errorCode(error)}` }
}

/**
 * Runs user code in a sandbox, as a Function block would, and checks it is confined: the sandbox
 * user, no metadata credentials, no authorized Kubernetes API, and no reach into the app, its
 * private data stores, or a sibling sandbox. Only for the Kubernetes provider: the hosted
 * providers bill each sandbox and isolate them outside this deployment's control.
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
  let neighbor: { handle: SandboxHandle; address: string }
  try {
    neighbor = await startNeighbor(signal)
  } catch (error) {
    return failedToRun(failure(error), elapsed())
  }

  try {
    return await probe(namespace, neighbor.address, signal, elapsed)
  } catch (error) {
    return failedToRun(failure(error), elapsed())
  } finally {
    await neighbor.handle.kill().catch(() => {})
  }
}

async function probe(
  namespace: string,
  neighborAddress: string,
  signal: AbortSignal,
  elapsed: () => number
): Promise<SelfCheckResult[]> {
  const appPort = envNumber(env.PORT, DEFAULT_APP_PORT, { min: 1, integer: true })
  const lateral: Array<{ target: Target; kind: LateralTargetKind }> = [
    ...appAddresses().map((host) => ({ target: [host, appPort] as Target, kind: 'app' as const })),
    ...(await dataStoreTargets()),
  ]
  const neighborTarget: Target = [neighborAddress, SANDBOX_AGENT_PORT]
  const apiTargets: Target[] = [[CLUSTER_API_NAME, 443]]
  const serviceHost = process.env.KUBERNETES_SERVICE_HOST
  const servicePort = Number(process.env.KUBERNETES_SERVICE_PORT) || 443
  if (serviceHost && isIP(serviceHost)) apiTargets.push([serviceHost, servicePort])

  const execution = await executeInSandbox({
    code: confinementProbe({
      apiTargets,
      deniedTargets: [...lateral.map(({ target }) => target), neighborTarget],
      allowedTargets: [],
      resolveNames: [...RESOLVE_NAMES],
      namespace,
    }),
    language: CodeLanguage.Python,
    timeoutMs: Math.max(1, SANDBOX_BUDGET_MS - elapsed()),
    signal,
  })
  if (execution.error) {
    return failedToRun({ status: 'fail', detail: 'the probe exited with an error' }, elapsed())
  }

  const plan: ConfinementPlan = {
    lateral: lateral.map(({ target, kind }) => ({ key: key(target), kind })),
    neighbor: key(neighborTarget),
    apiTargets: apiTargets.map(key),
    resolveNames: RESOLVE_NAMES,
  }
  const judged = judgeProbeResult(execution.result, plan)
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
