import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'

/**
 * Runs the Kubernetes sandbox live suite (`lib/execution/remote-sandbox/kubernetes.live.test.ts`)
 * against an existing cluster, such as EKS Auto Mode with the Nitro `isolated-sandbox`
 * RuntimeClass. It makes no cloud calls and handles no credentials: it uses whatever the current
 * kubectl context grants, refuses to start unless `--context` names that context, checks the
 * cluster is set up for sandboxes, then hands over to Vitest. The suite writes its JSON report to
 * `SANDBOX_K8S_E2E_REPORT_PATH`.
 *
 * Usage:
 *   kubectl config use-context <context>
 *   SANDBOX_K8S_E2E_REPORT_PATH=/tmp/sandbox-k8s-report.json \
 *     bun run apps/sim/scripts/test-sandbox-kubernetes-e2e.ts --context <context>
 *
 * Before running it on EKS:
 * - Install the Helm chart's sandbox resources (namespace, RBAC, NetworkPolicies), and run this
 *   with a context bound to the app's service account so the suite proves that RBAC is enough.
 *   The suite also inspects nodes and pod specs, which that account may not read: point
 *   `SANDBOX_K8S_E2E_ADMIN_KUBECONFIG` at credentials that can, as the CI workflow does.
 * - Run it from inside the cluster VPC (a bastion or a pod): like the app, the provider talks to
 *   each sandbox's agent at its pod IP, and the sandbox NetworkPolicy must admit this machine on
 *   port 49983.
 * - Set `SANDBOX_K8S_NETWORK_GATE`: `enforce` from a pod the sandbox policy admits as the app, `off`
 *   from a bastion or node, whose traffic proves nothing about pod policy.
 * - Optionally create the guard fixture the suite checks against (skipped when absent):
 *   `kubectl apply -f -` of a RuntimeClass named `sim-e2e-runc` with `handler: runc`. Its
 *   trusted-handler check starts a pod under that class, which the chart's admission policy
 *   refuses, so install the sandbox resources with
 *   `sandbox.kubernetes.admissionPolicy.enabled=false` for this run.
 * - Set `SANDBOX_K8S_E2E_DENIED_TARGETS` to the Sim app Service and database endpoints
 *   (`host:port,...`) that user code must not reach. `SANDBOX_K8S_E2E_HOST_ADDRESS` enables the
 *   URL-mount and stand-in-app checks only when sandbox pods can reach this machine.
 *
 * Provider settings default to `SANDBOX_PROVIDER=kubernetes`, `SANDBOX_K8S_NAMESPACE=sim-sandboxes`
 * and `SANDBOX_K8S_RUNTIME_CLASS=isolated-sandbox`; every other `SANDBOX_K8S_*` variable passes
 * through unchanged.
 */
const logger = createLogger('SandboxKubernetesE2E')
const execFileAsync = promisify(execFile)
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SUITE = 'lib/execution/remote-sandbox/kubernetes.live.test.ts'
const SHARED_KERNEL_HANDLERS = new Set(['', 'runc', 'crun'])

async function kubectl(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('kubectl', args, { maxBuffer: 8 * 1024 * 1024 })
  return stdout.trim()
}

/** The verdict of a SelfSubjectAccessReview, as the API server returns it. */
interface AccessReviewStatus {
  allowed: boolean
  denied?: boolean
  reason?: string
  evaluationError?: string
}

/**
 * Whether the current identity may `verb` pods (or their `subresource`) in `namespace`, from a
 * SelfSubjectAccessReview: `kubectl auth can-i` misreports subresources on some kubectl versions
 * (1.37 answered yes to `create pods/exec` for an identity the API server denies it to). Schema
 * validation is off because kubectl's first lists CRDs, which the app's account cannot do.
 */
async function reviewAccess(
  verb: string,
  namespace: string,
  subresource?: string
): Promise<AccessReviewStatus> {
  const review = JSON.stringify({
    apiVersion: 'authorization.k8s.io/v1',
    kind: 'SelfSubjectAccessReview',
    spec: {
      resourceAttributes: {
        namespace,
        verb,
        resource: 'pods',
        ...(subresource && { subresource }),
      },
    },
  })
  const pending = execFileAsync('kubectl', ['create', '--validate=false', '-f', '-', '-o', 'json'])
  pending.child.stdin?.end(review)
  const { stdout } = await pending
  const status: Partial<AccessReviewStatus> | undefined = JSON.parse(stdout).status
  if (typeof status?.allowed !== 'boolean') {
    throw new Error(`The access review for ${verb} pods returned no verdict: ${stdout}`)
  }
  return { ...status, allowed: status.allowed }
}

function requestedContext(): string {
  const index = process.argv.indexOf('--context')
  const value = index === -1 ? undefined : process.argv[index + 1]
  if (!value) {
    throw new Error('Pass --context <name> naming the current kubectl context')
  }
  return value
}

async function preflight(environment: NodeJS.ProcessEnv): Promise<void> {
  const reportPath = environment.SANDBOX_K8S_E2E_REPORT_PATH
  if (!reportPath) throw new Error('Set SANDBOX_K8S_E2E_REPORT_PATH to where the report goes')

  if (!environment.SANDBOX_K8S_NETWORK_GATE) {
    throw new Error('Set SANDBOX_K8S_NETWORK_GATE to enforce, ingress, or off')
  }

  const expected = requestedContext()
  const current = await kubectl(['config', 'current-context'])
  if (current !== expected) {
    throw new Error(`The current kubectl context is "${current}", not "${expected}"`)
  }

  const namespace = environment.SANDBOX_K8S_NAMESPACE ?? ''
  const runtimeClass = environment.SANDBOX_K8S_RUNTIME_CLASS ?? ''
  const handler = await kubectl([
    'get',
    'runtimeclass',
    runtimeClass,
    '-o',
    'jsonpath={.handler}',
  ]).catch((error: unknown) => {
    throw new Error(`RuntimeClass ${runtimeClass} is not readable: ${getErrorMessage(error)}`)
  })
  if (SHARED_KERNEL_HANDLERS.has(handler)) {
    throw new Error(`RuntimeClass ${runtimeClass} uses handler "${handler}", a shared kernel`)
  }

  const create = await reviewAccess('create', namespace)
  if (!create.allowed) {
    throw new Error(
      `The current identity cannot create pods in ${namespace}: ${JSON.stringify(create)}`
    )
  }
  for (const verb of ['create', 'get']) {
    const exec = await reviewAccess(verb, namespace, 'exec')
    if (exec.allowed) {
      throw new Error(
        `The current identity can exec into sandboxes in ${namespace} (${verb} pods/exec: ${JSON.stringify(exec)}); run with the app service account, which cannot`
      )
    }
  }

  logger.info('Cluster ready for the sandbox suite', {
    context: current,
    namespace,
    runtimeClass,
    handler,
    reportPath,
  })
}

function runSuite(environment: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('bunx', ['vitest', 'run', '--mode', 'live', SUITE], {
      cwd: APP_ROOT,
      env: environment,
      stdio: 'inherit',
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

async function main(): Promise<void> {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    SANDBOX_K8S_E2E: '1',
    SANDBOX_PROVIDER: process.env.SANDBOX_PROVIDER || 'kubernetes',
    SANDBOX_K8S_NAMESPACE: process.env.SANDBOX_K8S_NAMESPACE || 'sim-sandboxes',
    SANDBOX_K8S_RUNTIME_CLASS: process.env.SANDBOX_K8S_RUNTIME_CLASS || 'isolated-sandbox',
  }
  await preflight(environment)
  const exitCode = await runSuite(environment)
  logger.info('Sandbox suite finished', {
    exitCode,
    reportPath: environment.SANDBOX_K8S_E2E_REPORT_PATH,
  })
  process.exitCode = exitCode
}

main().catch((error: unknown) => {
  logger.error('Sandbox suite did not run', { error: getErrorMessage(error) })
  process.exitCode = 1
})
