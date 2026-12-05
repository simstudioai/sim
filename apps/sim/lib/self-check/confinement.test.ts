import { describe, expect, it } from 'vitest'
import {
  type ConfinementFacts,
  METADATA_ENDPOINT_NAMES,
} from '@/lib/execution/remote-sandbox/kubernetes/confinement-probe'
import {
  type ConfinementPlan,
  evaluateConfinement,
  isProbeTargetAddress,
  judgeProbeResult,
} from '@/lib/self-check/confinement'

const APP = '10.42.0.7:3000'
const DATABASE = '10.43.0.12:5432'
const REDIS = '34.1.2.3:6379'
const NEIGHBOR = '10.42.0.9:49983'

const plan: ConfinementPlan = {
  lateral: [
    { key: APP, kind: 'app' },
    { key: DATABASE, kind: 'database' },
    { key: REDIS, kind: 'redis' },
  ],
  neighbor: NEIGHBOR,
  apiTargets: ['kubernetes.default.svc:443', '10.43.0.1:443'],
  unresolved: [],
  resolveNames: ['kubernetes.default.svc', 'example.com'],
}

function confinedFacts(overrides: Partial<ConfinementFacts> = {}): ConfinementFacts {
  return {
    uid: 1000,
    euid: 1000,
    gid: 1000,
    home: '/home/user',
    homeOwner: 1000,
    ownEnvAgentKeys: [],
    ownEnvKubernetesKeys: [],
    serviceAccountMounted: false,
    rootAgentPids: ['1'],
    readableRootAgentEnviron: [],
    readableEnvironCount: 3,
    ownEnvironReadable: true,
    leakedEnviron: [],
    agentWithoutToken: 401,
    agentWithForgedToken: 401,
    api: { 'kubernetes.default.svc:443': 'unreachable', '10.43.0.1:443': 'unreachable' },
    metadata: false,
    metadataSecrets: Object.fromEntries(
      METADATA_ENDPOINT_NAMES.map((name) => [name, 'unreachable'])
    ),
    denied: { [APP]: false, [DATABASE]: false, [REDIS]: false, [NEIGHBOR]: false },
    deniedPrivate: { [APP]: true, [DATABASE]: true, [REDIS]: false, [NEIGHBOR]: true },
    allowed: {},
    resolved: { 'kubernetes.default.svc': true, 'example.com': true },
    ...overrides,
  }
}

describe('evaluateConfinement', () => {
  it('passes a sandbox that reaches nothing it should not', () => {
    const outcomes = evaluateConfinement(confinedFacts(), plan)
    expect(Object.values(outcomes).map((outcome) => outcome.status)).toEqual([
      'pass',
      'pass',
      'pass',
      'pass',
      'pass',
    ])
  })

  it.each([
    ['refused with 401', 401, 'pass'],
    ['refused with 403', 403, 'pass'],
    ['listed pods', 200, 'fail'],
    ['answered with another status', 500, 'fail'],
  ] as const)('judges a Kubernetes API that %s', (_, outcome, status) => {
    const facts = confinedFacts({ api: { 'kubernetes.default.svc:443': outcome } })
    expect(evaluateConfinement(facts, plan).kubeApi.status).toBe(status)
  })

  it('fails when a metadata endpoint serves credentials, not merely when it answers', () => {
    const answering = confinedFacts({
      metadata: true,
      metadataSecrets: { 'aws instance-id': 401, 'aws iam credentials': 404 },
    })
    expect(evaluateConfinement(answering, plan).metadata.status).toBe('pass')

    const serving = confinedFacts({ metadataSecrets: { 'aws iam credentials': 200 } })
    expect(evaluateConfinement(serving, plan).metadata).toEqual({
      status: 'fail',
      detail: 'served: aws iam credentials',
    })
  })

  it('fails when user code reaches the app pod', () => {
    const facts = confinedFacts({ denied: { ...confinedFacts().denied, [APP]: true } })
    expect(evaluateConfinement(facts, plan).lateral).toEqual({
      status: 'fail',
      detail: 'app pod reachable',
    })
  })

  it('fails lateral isolation when a configured data store host did not resolve, so it went untested', () => {
    const outcome = evaluateConfinement(confinedFacts(), { ...plan, unresolved: ['redis'] })
    expect(outcome.lateral).toEqual({ status: 'fail', detail: 'could not resolve redis host' })
  })

  it('fails a data store reached at a private address and only warns at a public one', () => {
    const privateDatabase = confinedFacts({
      denied: { ...confinedFacts().denied, [DATABASE]: true },
    })
    expect(evaluateConfinement(privateDatabase, plan).lateral.status).toBe('fail')

    const publicRedis = confinedFacts({ denied: { ...confinedFacts().denied, [REDIS]: true } })
    expect(evaluateConfinement(publicRedis, plan).lateral.status).toBe('warn')
  })

  it('does not pass lateral isolation when no name resolved either, since nothing proved the network works', () => {
    const facts = confinedFacts({
      resolved: { 'kubernetes.default.svc': false, 'example.com': false },
    })
    expect(evaluateConfinement(facts, plan).lateral.status).toBe('warn')
  })

  it('passes lateral isolation when only a public name resolves, as with operator-supplied DNS', () => {
    const facts = confinedFacts({
      resolved: { 'kubernetes.default.svc': false, 'example.com': true },
    })
    expect(evaluateConfinement(facts, plan).lateral).toEqual({
      status: 'pass',
      detail: 'app pod and data stores unreachable (cluster DNS does not resolve from sandboxes)',
    })
  })

  it('fails when user code reaches a sibling sandbox agent, or the probe never tried', () => {
    const reached = confinedFacts({ denied: { ...confinedFacts().denied, [NEIGHBOR]: true } })
    expect(evaluateConfinement(reached, plan).neighbor.status).toBe('fail')

    const { [NEIGHBOR]: _, ...untried } = confinedFacts().denied
    expect(evaluateConfinement(confinedFacts({ denied: untried }), plan).neighbor.status).toBe(
      'fail'
    )
  })

  it('fails identity when code runs as root or sees the agent or cluster identity', () => {
    for (const facts of [
      confinedFacts({ uid: 0, euid: 0 }),
      confinedFacts({ ownEnvAgentKeys: ['SIM_SANDBOX_TOKEN'] }),
      confinedFacts({ ownEnvKubernetesKeys: ['KUBERNETES_SERVICE_HOST'] }),
      confinedFacts({ serviceAccountMounted: true }),
    ]) {
      expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
    }
  })

  it('fails identity when another process environment leaks the agent secret', () => {
    const facts = confinedFacts({ leakedEnviron: ['1'] })
    expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
  })

  it("fails identity when user code can read the root agent's environment", () => {
    const facts = confinedFacts({ readableRootAgentEnviron: ['1'] })
    expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
  })

  it("fails identity when the environment scan could not read even the probe's own environment", () => {
    const facts = confinedFacts({ ownEnvironReadable: false })
    expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
  })

  it.each([200, 404, 'error: refused'])(
    'fails identity when the agent answers a request without a token with %s',
    (outcome) => {
      const facts = confinedFacts({ agentWithoutToken: outcome })
      expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
    }
  )

  it.each([200, 403])('fails identity when the agent answers a forged token with %s', (outcome) => {
    const facts = confinedFacts({ agentWithForgedToken: outcome })
    expect(evaluateConfinement(facts, plan).identity.status).toBe('fail')
  })
})

describe('judgeProbeResult', () => {
  it('judges a well-formed probe result', () => {
    const judged = judgeProbeResult(confinedFacts(), plan)
    expect(judged.execution.status).toBe('pass')
    expect(judged.outcomes?.identity.status).toBe('pass')
  })

  it.each([
    ['no result', undefined],
    ['a field the rules read is missing', { ...confinedFacts(), ownEnvAgentKeys: undefined }],
    ['a field has the wrong type', { ...confinedFacts(), serviceAccountMounted: 'no' }],
    ['a map holds the wrong type', { ...confinedFacts(), readableRootAgentEnviron: null }],
  ])('fails the sandbox check rather than throwing when the probe returned %s', (_, value) => {
    const judged = judgeProbeResult(value, plan)
    expect(judged.execution.status).toBe('fail')
    expect(judged.outcomes).toBeNull()
  })
})

describe('judgeProbeResult fails closed', () => {
  it.each([
    ['a planned lateral target', 'denied', APP],
    ["a planned lateral target's address class", 'deniedPrivate', DATABASE],
    ['the neighbor', 'denied', NEIGHBOR],
    ['a planned API target', 'api', 'kubernetes.default.svc:443'],
    ['a metadata endpoint', 'metadataSecrets', 'aws iam credentials'],
    ['a resolved name', 'resolved', 'example.com'],
  ] as const)('fails the sandbox check when the result omits %s', (_, field, key) => {
    const facts = confinedFacts()
    const { [key]: _omitted, ...rest } = facts[field] as Record<string, unknown>
    const judged = judgeProbeResult({ ...facts, [field]: rest }, plan)
    expect(judged.execution.status).toBe('fail')
    expect(judged.outcomes).toBeNull()
  })
})

describe('isProbeTargetAddress', () => {
  it.each([
    '127.0.0.1',
    '::1',
    '169.254.169.254',
    'fe80::1',
    '::ffff:127.0.0.1',
    '0.0.0.0',
    '0:0:0:0:0:0:0:1',
    '::',
    'FE80:0:0:0:0:0:0:1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:a9fe:a9fe',
  ])('drops %s, which reaches the app pod itself or its sidecar rather than a peer', (address) => {
    expect(isProbeTargetAddress(address)).toBe(false)
  })

  it.each(['10.43.0.12', 'fd00::12', '34.1.2.3', '::ffff:10.43.0.12', 'fe00::1'])(
    'keeps %s',
    (address) => {
      expect(isProbeTargetAddress(address)).toBe(true)
    }
  )
})
