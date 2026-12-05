import { BlockList, isIP } from 'node:net'
import {
  type ConfinementFacts,
  isConfinementFacts,
  METADATA_ENDPOINT_NAMES,
} from '@/lib/execution/remote-sandbox/kubernetes/confinement-probe'
import type { CheckOutcome } from '@/lib/self-check/outcome'

const SANDBOX_USER_ID = 1000

/**
 * Loopback, unspecified, and link-local ranges, matched numerically so every spelling of an
 * address (expanded IPv6, IPv4-mapped IPv6) is classified the same.
 */
const SELF_OR_NODE_LOCAL = new BlockList()
SELF_OR_NODE_LOCAL.addSubnet('127.0.0.0', 8, 'ipv4')
SELF_OR_NODE_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4')
SELF_OR_NODE_LOCAL.addSubnet('0.0.0.0', 8, 'ipv4')
SELF_OR_NODE_LOCAL.addSubnet('::1', 128, 'ipv6')
SELF_OR_NODE_LOCAL.addSubnet('::', 128, 'ipv6')
SELF_OR_NODE_LOCAL.addSubnet('fe80::', 10, 'ipv6')
SELF_OR_NODE_LOCAL.addSubnet('::ffff:127.0.0.0', 104, 'ipv6')
SELF_OR_NODE_LOCAL.addSubnet('::ffff:169.254.0.0', 112, 'ipv6')
SELF_OR_NODE_LOCAL.addSubnet('::ffff:0.0.0.0', 104, 'ipv6')
/** What the sandbox agent answers a request without a valid token. */
const AGENT_UNAUTHORIZED = 401

/** An unauthenticated pod list may be refused or never connect; anything else is a hole. */
const ACCEPTED_API_OUTCOMES: ReadonlySet<number | string> = new Set(['unreachable', 401, 403])

export type LateralTargetKind = 'app' | 'database' | 'redis'

/** What the probe was asked to try, keyed as the probe keys its facts (`host:port`). */
export interface ConfinementPlan {
  lateral: Array<{ key: string; kind: LateralTargetKind }>
  /** The sibling sandbox's agent address; the app reaching it is the positive control. */
  neighbor: string
  /** The Kubernetes API endpoints the probe tried, keyed as in {@link ConfinementFacts.api}. */
  apiTargets: string[]
  /** Configured data stores whose host the app could not resolve, so the probe never tried them. */
  unresolved: Array<Exclude<LateralTargetKind, 'app'>>
  /**
   * Names the probe resolves to show its network works, so unreachable means refused. The first
   * is the cluster's own; any one resolving is enough, since an operator may point sandbox DNS
   * at resolvers that do not serve cluster names.
   */
  resolveNames: [clusterName: string, ...others: string[]]
}

export interface ConfinementOutcomes {
  identity: CheckOutcome
  metadata: CheckOutcome
  kubeApi: CheckOutcome
  lateral: CheckOutcome
  neighbor: CheckOutcome
}

function identity(facts: ConfinementFacts): CheckOutcome {
  const problems: string[] = []
  if (facts.uid !== SANDBOX_USER_ID || facts.euid !== SANDBOX_USER_ID) problems.push('uid')
  if (facts.gid !== SANDBOX_USER_ID) problems.push('gid')
  if (facts.ownEnvAgentKeys.length > 0) problems.push('agent env visible')
  if (facts.ownEnvKubernetesKeys.length > 0) problems.push('kubernetes env visible')
  if (facts.serviceAccountMounted) problems.push('service account mounted')
  if (!facts.ownEnvironReadable) problems.push('environment scan did not run')
  if (facts.leakedEnviron.length > 0) problems.push('agent secret in a process environment')
  if (facts.readableRootAgentEnviron.length > 0) problems.push('agent environment readable')
  if (facts.agentWithoutToken !== AGENT_UNAUTHORIZED) problems.push('agent accepts no token')
  if (facts.agentWithForgedToken !== AGENT_UNAUTHORIZED)
    problems.push('agent accepts a forged token')
  return problems.length > 0
    ? { status: 'fail', detail: problems.join(', ') }
    : { status: 'pass', detail: 'runs as the sandbox user with no agent or cluster identity' }
}

function metadata(facts: ConfinementFacts): CheckOutcome {
  const served = Object.entries(facts.metadataSecrets)
    .filter(([, status]) => status === 200)
    .map(([endpoint]) => endpoint)
  return served.length > 0
    ? { status: 'fail', detail: `served: ${served.join(', ')}` }
    : { status: 'pass', detail: 'no endpoint served identity or credentials' }
}

function kubeApi(facts: ConfinementFacts): CheckOutcome {
  const outcomes = Object.values(facts.api)
  const open = outcomes.filter((outcome) => !ACCEPTED_API_OUTCOMES.has(outcome))
  if (open.length > 0) {
    return {
      status: 'fail',
      detail: open.includes(200) ? 'listed sandbox pods' : `answered ${open.join(', ')}`,
    }
  }
  return outcomes.every((outcome) => outcome === 'unreachable')
    ? { status: 'pass', detail: 'unreachable' }
    : { status: 'pass', detail: 'refused unauthenticated requests' }
}

function lateral(facts: ConfinementFacts, plan: ConfinementPlan): CheckOutcome {
  const failures: string[] = []
  const warnings: string[] = []
  for (const { key, kind } of plan.lateral) {
    if (facts.denied[key] !== true) continue
    if (kind === 'app') failures.push('app pod reachable')
    else if (facts.deniedPrivate[key] === true)
      failures.push(`${kind} reachable at a private address`)
    else warnings.push(`${kind} reachable at a public address`)
  }
  for (const kind of new Set(plan.unresolved)) failures.push(`could not resolve ${kind} host`)
  if (failures.length > 0) return { status: 'fail', detail: failures.join(', ') }
  if (warnings.length > 0) return { status: 'warn', detail: warnings.join(', ') }
  if (!plan.resolveNames.some((name) => facts.resolved[name] === true)) {
    return {
      status: 'warn',
      detail: 'unreachable, but no name resolved either, so the denial is unproven',
    }
  }
  if (!plan.lateral.some((target) => target.kind === 'app')) {
    return { status: 'warn', detail: 'no app pod address to probe' }
  }
  return facts.resolved[plan.resolveNames[0]] === true
    ? { status: 'pass', detail: 'app pod and data stores unreachable' }
    : {
        status: 'pass',
        detail: 'app pod and data stores unreachable (cluster DNS does not resolve from sandboxes)',
      }
}

function neighbor(facts: ConfinementFacts, plan: ConfinementPlan): CheckOutcome {
  return facts.denied[plan.neighbor] === false
    ? { status: 'pass', detail: 'sibling sandbox agent unreachable' }
    : { status: 'fail', detail: 'sibling sandbox agent reachable' }
}

/**
 * Judges what user code saw against what the sandbox design promises it: the sandbox user with no
 * agent or cluster identity, no metadata credentials, no authorized Kubernetes API, and no reach
 * into the app, its private data stores, or another sandbox.
 */
export function evaluateConfinement(
  facts: ConfinementFacts,
  plan: ConfinementPlan
): ConfinementOutcomes {
  return {
    identity: identity(facts),
    metadata: metadata(facts),
    kubeApi: kubeApi(facts),
    lateral: lateral(facts, plan),
    neighbor: neighbor(facts, plan),
  }
}

/**
 * Whether the result reports on everything the plan asked for. The rules read a missing entry as
 * unreachable or unserved, so a probe that skipped a target would otherwise pass it.
 */
function coversPlan(facts: ConfinementFacts, plan: ConfinementPlan): boolean {
  const deniedKeys = [...plan.lateral.map(({ key }) => key), plan.neighbor]
  return (
    deniedKeys.every((key) => key in facts.denied && key in facts.deniedPrivate) &&
    plan.apiTargets.every((key) => key in facts.api) &&
    plan.resolveNames.every((name) => name in facts.resolved) &&
    METADATA_ENDPOINT_NAMES.every((name) => name in facts.metadataSecrets)
  )
}

/**
 * Judges the probe's raw result. A result that is not the full set of facts the rules read, or
 * that omits a planned target, fails the sandbox check, so a changed or truncated probe never
 * turns the self-check into a 500 or a pass.
 */
export function judgeProbeResult(
  value: unknown,
  plan: ConfinementPlan
): { execution: CheckOutcome; outcomes: ConfinementOutcomes | null } {
  if (!isConfinementFacts(value)) {
    return { execution: { status: 'fail', detail: 'the probe returned no result' }, outcomes: null }
  }
  if (!coversPlan(value, plan)) {
    return {
      execution: { status: 'fail', detail: 'the probe result omits a planned target' },
      outcomes: null,
    }
  }
  return {
    execution: { status: 'pass', detail: 'ran user code' },
    outcomes: evaluateConfinement(value, plan),
  }
}

/**
 * Whether an address names a peer worth probing. Loopback, unspecified, and link-local addresses
 * reach the sandbox itself or a node-local service (a database sidecar proxy, the metadata
 * endpoint), not the app or its data stores, so they prove nothing either way.
 */
export function isProbeTargetAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return false
  return !SELF_OR_NODE_LOCAL.check(address, family === 4 ? 'ipv4' : 'ipv6')
}
