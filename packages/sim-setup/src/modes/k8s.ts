import { spawn, spawnSync } from 'node:child_process'
import {
  type DeploymentSetting,
  deploymentSettingKeys,
  isGeneratedSetting,
} from '@sim/deployment-config/deployment-settings'
import { isHexEncryptionKey } from '@sim/security/encryption'
import { getErrorMessage } from '@sim/utils/errors'
import { KNOWLEDGE_EMBEDDINGS_SETUP } from '../capability-config'
import { getCapabilitySetupFields, stageCapabilitySetupTransition } from '../capability-setup'
import type { Detection } from '../detect'
import { ensureDocker } from '../docker'
import { generateSecret, ROOT } from '../env-files'
import { SetupError } from '../errors'
import { waitFor } from '../probes'
import * as p from '../prompter'
import {
  chatFlagValues,
  mothershipOverride,
  promptCopilotKey,
  promptKnowledgeEmbeddings,
} from '../steps'
import { glyph, theme } from '../theme'
import { APP_URL, signupUrl } from '../urls'

const RELEASE = 'sim-dev'
const NAMESPACE = 'sim-dev'
const LOCAL_CONTEXT_PREFIXES = ['kind-', 'docker-desktop', 'minikube', 'orbstack']

/**
 * `input` is piped on stdin rather than passed as arguments — argv is readable
 * by any process on the machine, so secrets must never travel that way.
 */
function run(command: string, args: string[], failMessage: string, input?: string): string {
  // `helm upgrade --install ./helm/sim` uses chart paths relative to the repo
  // root, so pin cwd regardless of where the wizard was invoked from.
  const result = spawnSync(command, args, { encoding: 'utf8', input, cwd: ROOT })
  if (result.status !== 0) {
    throw new Error(`${failMessage}: ${result.stderr.trim() || result.stdout.trim()}`)
  }
  return result.stdout
}

function isLocalContext(context: string): boolean {
  return LOCAL_CONTEXT_PREFIXES.some((prefix) => context === prefix || context.startsWith(prefix))
}

const LOCAL_SERVER_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '0.0.0.0',
  '::1',
  'kubernetes.docker.internal',
  'host.docker.internal',
])

/** True when a context's API server is a loopback/host address — i.e. a local cluster. */
export function isLocalKubeContext(context: string): boolean {
  const server = contextServerHost(context)
  return server !== null && LOCAL_SERVER_HOSTS.has(server)
}

/**
 * Liveness probe — a kubeconfig entry can outlive a stopped or deleted cluster
 * (kind clusters are Docker containers that don't restart on their own), so a
 * context looking local is no guarantee its API server answers.
 */
function clusterReachable(context: string): boolean {
  return (
    spawnSync('kubectl', ['cluster-info', '--context', context, '--request-timeout=5s'], {
      stdio: 'ignore',
    }).status === 0
  )
}

/** The API server host a context points at, or null if kubectl can't resolve it. */
function contextServerHost(context: string): string | null {
  const result = spawnSync(
    'kubectl',
    [
      'config',
      'view',
      '--minify',
      '--context',
      context,
      '-o',
      'jsonpath={.clusters[0].cluster.server}',
    ],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) return null
  try {
    return new URL(result.stdout.trim()).hostname
  } catch {
    return null
  }
}

/**
 * POSIX-quote a value for a copyable shell hint. A kube-context passes only a
 * prefix check, so it can still contain whitespace or shell metacharacters that
 * would break the `--context` argument (or run embedded syntax) when copied.
 * Ordinary context names stay bare; only unsafe ones get single-quoted.
 */
function shq(value: string): string {
  if (/^[A-Za-z0-9._/-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

async function ensureLocalContext(detection: Detection): Promise<string> {
  if (!detection.binaries.helm || !detection.binaries.kubectl) {
    throw new SetupError('kubernetes mode needs kubectl and helm on PATH.', [
      `install them: ${theme.command('brew install kubectl helm')}`,
    ])
  }
  const context = detection.kubeContext
  if (context && isLocalContext(context)) {
    // The name is only a hint — a remote cluster can be named like a local one
    // (e.g. "kind-prod"). Verify the API server is a loopback/host address before
    // defaulting to "yes", so generated secrets can't silently ship to a remote
    // cluster on a blind Enter.
    const server = contextServerHost(context)
    if (server && LOCAL_SERVER_HOSTS.has(server)) {
      if (!clusterReachable(context)) {
        // The context is local but its cluster isn't answering — stopped or
        // deleted. Don't offer it (helm would just fail); fall through to the
        // kind path, which starts a stopped "sim" cluster or creates one.
        p.log.warn(
          `Context "${context}" points at a local cluster that isn't responding — it looks stopped or deleted. The wizard will start or recreate a kind cluster instead.`
        )
      } else {
        const useIt = await p.confirm({
          message: `Use current kube context "${context}"?`,
          initialValue: true,
        })
        if (useIt) return context
      }
    } else {
      p.log.warn(
        `Context "${context}" is named like a local cluster, but its API server${server ? ` (${server})` : ''} does not look local. Continuing would deploy the generated secrets there.`
      )
      const useIt = await p.confirm({
        message: `Deploy to "${context}" anyway?`,
        initialValue: false,
      })
      if (useIt) return context
    }
  } else if (context) {
    p.log.warn(
      `Current context "${context}" does not look like a local cluster. Deploying to remote clusters is not supported by the wizard yet — switch to a kind/docker-desktop context, or drive helm directly (see helm/sim/examples/values-production.yaml).`
    )
  }
  if (!detection.binaries.kind) {
    throw new SetupError('no local cluster available.', [
      `install kind: ${theme.command('brew install kind')} — the wizard creates the cluster for you`,
      'or enable Kubernetes in Docker Desktop settings, then re-run',
    ])
  }
  await ensureDocker(true)
  const clusters = run('kind', ['get', 'clusters'], 'kind get clusters failed')
    .trim()
    .split('\n')
    .filter(Boolean)
  if (clusters.includes('sim')) {
    run('kind', ['export', 'kubeconfig', '--name', 'sim'], 'kind export kubeconfig failed')
    if (clusterReachable('kind-sim')) {
      p.log.step('Reusing existing kind cluster "sim"')
    } else {
      // The cluster exists in kind but isn't answering — its node containers are
      // stopped (a Docker/machine restart). Start them and wait for the API.
      const spin = p.spinner()
      spin.start('kind cluster "sim" is stopped — starting it…')
      const nodes = run('kind', ['get', 'nodes', '--name', 'sim'], 'kind get nodes failed')
        .trim()
        .split('\n')
        .filter(Boolean)
      for (const node of nodes) spawnSync('docker', ['start', node], { stdio: 'ignore' })
      const up = await waitFor(() => Promise.resolve(clusterReachable('kind-sim')), 60_000, 2000)
      if (!up) {
        spin.stop(`${glyph.fail} kind cluster "sim" would not start`)
        throw new SetupError('the kind cluster "sim" exists but will not come up.', [
          `inspect it: ${theme.command('docker ps -a --filter name=sim-control-plane')}`,
          `recreate it: ${theme.command('kind delete cluster --name sim')}, then re-run ${theme.command('npx sim-setup')}`,
        ])
      }
      spin.stop('kind cluster "sim" started')
    }
  } else {
    const spin = p.spinner()
    spin.start('Creating kind cluster "sim"…')
    run('kind', ['create', 'cluster', '--name', 'sim'], 'kind create cluster failed')
    spin.stop('kind cluster "sim" ready')
  }
  return 'kind-sim'
}

interface PodProgress {
  ready: number
  total: number
  detail: string
}

/**
 * One-line summary of what the cluster is doing, for the install spinner. Only
 * long-running workloads count — the chart's CronJobs spawn short-lived pods
 * that finish as Completed, and counting those makes "ready" jitter downward
 * for reasons that have nothing to do with the install.
 */
function podProgress(context: string): PodProgress | null {
  const result = spawnSync(
    'kubectl',
    [
      'get',
      'pods',
      '--context',
      context,
      '-n',
      NAMESPACE,
      '-o',
      'jsonpath={range .items[*]}{.status.phase}{"\\t"}{.metadata.ownerReferences[0].kind}{"\\t"}{range .status.containerStatuses[*]}{.ready},{.state.waiting.reason}{" "}{end}{"\\n"}{end}',
    ],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) return null
  const rows = result.stdout.split('\n').filter(Boolean)
  if (rows.length === 0) return null

  let ready = 0
  let total = 0
  let pulling = 0
  let crashing = 0
  for (const row of rows) {
    const [, ownerKind = '', containers = ''] = row.split('\t')
    if (ownerKind === 'Job') continue
    total++
    if (containers.includes('true,')) ready++
    if (containers.includes('ContainerCreating') || containers.includes('PodInitializing'))
      pulling++
    if (containers.includes('CrashLoopBackOff') || containers.includes('ImagePullBackOff'))
      crashing++
  }
  if (total === 0) return null
  const notes: string[] = []
  if (pulling > 0) notes.push(`${pulling} starting`)
  // Restarts while Postgres comes up are normal on a cold cluster; say so rather
  // than let a silent spinner imply nothing is happening.
  if (crashing > 0) notes.push(`${crashing} restarting`)
  return { ready, total, detail: notes.join(' · ') }
}

/**
 * `helm --wait` blocks for minutes with no output, so a slow image pull is
 * indistinguishable from a wedged install — the reason the old spinner was
 * unsatisfying. Run helm asynchronously and poll the cluster so the spinner
 * reports what is actually happening.
 */
async function helmInstall(
  args: string[],
  input: string,
  context: string,
  spin: ReturnType<typeof p.spinner>
): Promise<void> {
  const child = spawn('helm', args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin.write(input)
  child.stdin.end()

  let stderr = ''
  let stdout = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })

  const ticker = setInterval(() => {
    const progress = podProgress(context)
    if (!progress) return
    const suffix = progress.detail ? ` · ${progress.detail}` : ''
    spin.message(`${progress.ready}/${progress.total} pods ready${suffix}`)
  }, 3000)

  const code = await new Promise<number>((resolve) => {
    child.once('close', (status) => resolve(status ?? 1))
  })
  clearInterval(ticker)

  if (code !== 0) {
    throw new Error(`helm upgrade --install failed: ${stderr.trim() || stdout.trim()}`)
  }
}

interface ImageValues {
  image?: { tag?: string; digest?: string }
}

interface ReleaseValues {
  app?: ImageValues & { env?: Record<string, string> }
  realtime?: ImageValues
  migrations?: ImageValues
  postgresql?: { auth?: { password?: string } }
}

/**
 * `--set` flags pinning the app, realtime, and migrations images. A checkout's chart carries a
 * deliberately stale appVersion, so without them the release would run old images. A digest or
 * tag the existing release already pins is kept (a digest overrides any tag in the chart).
 * An unpinned realtime or migrations image follows the app's pinned tag, so the three stay on one
 * release. `latest` is pulled on every start, or nodes would keep the image they cached and never
 * see a newer build. Tags go through `--set-string` so a numeric-looking tag stays a string.
 */
export function imageTagArgs(values: ReleaseValues | null): string[] {
  const appTag = values?.app?.image?.tag
  const releaseTag = appTag && appTag !== 'latest' ? appTag : 'latest'
  return (['app', 'realtime', 'migrations'] as const).flatMap((component) => {
    const image = values?.[component]?.image
    if (image?.digest) {
      const args = ['--set-string', `${component}.image.digest=${image.digest}`]
      return image.tag ? [...args, '--set-string', `${component}.image.tag=${image.tag}`] : args
    }
    const pinned = image?.tag
    const tag = pinned && pinned !== 'latest' ? pinned : releaseTag
    const args = ['--set-string', `${component}.image.tag=${tag}`]
    return tag === 'latest' ? [...args, '--set', `${component}.image.pullPolicy=Always`] : args
  })
}

function existingReleaseValues(context: string): ReleaseValues | null {
  const scope = ['--kube-context', context, '-n', NAMESPACE]
  const status = spawnSync('helm', ['status', RELEASE, ...scope], { stdio: 'ignore' })
  if (status.status !== 0) return null
  return JSON.parse(
    run('helm', ['get', 'values', RELEASE, ...scope, '-o', 'json'], 'helm get values failed')
  ) as ReleaseValues
}

const generatedAppSetting = (setting: DeploymentSetting) =>
  isGeneratedSetting(setting) && setting.services.includes('app')

/**
 * Generated secrets the app refuses to start without. They are reused as a set, together with the
 * database password: regenerating only some of them invalidates sessions and stored credentials
 * encrypted under the originals.
 */
const REQUIRED_SECRET_KEYS = deploymentSettingKeys(
  (setting) => generatedAppSetting(setting) && setting.required
)

/** Optional generated secrets: each is kept when the release has it and generated when not. */
const OPTIONAL_SECRET_KEYS = deploymentSettingKeys(
  (setting) => generatedAppSetting(setting) && !setting.required
)

const HEX_KEY_KEYS = new Set<string>(deploymentSettingKeys((setting) => setting.kind === 'hexKey'))

/**
 * The secrets the release is installed with: the existing release's where it has them, generated
 * otherwise. Throws when a kept encryption key is not the 64 hex characters the chart accepts,
 * since replacing it would leave the data encrypted under it unreadable.
 */
export function releaseSecrets(values: ReleaseValues | null): {
  secrets: Record<string, string>
  reused: boolean
} {
  const env = values?.app?.env ?? {}
  const password = values?.postgresql?.auth?.password
  const reused = Boolean(password) && REQUIRED_SECRET_KEYS.every((key) => env[key])
  const secrets: Record<string, string> = {}
  for (const key of REQUIRED_SECRET_KEYS) {
    secrets[key] = reused ? env[key] : generateSecret()
  }
  for (const key of OPTIONAL_SECRET_KEYS) secrets[key] = env[key] || generateSecret()
  secrets.POSTGRES_PASSWORD = reused && password ? password : generateSecret().slice(0, 24)

  for (const [key, value] of Object.entries(secrets)) {
    if (!HEX_KEY_KEYS.has(key) || value !== env[key] || isHexEncryptionKey(value)) continue
    throw new SetupError(
      `The existing ${RELEASE} release's ${key} is not 64 hex characters, so the chart would reject it.`,
      [
        `set app.env.${key} to its 64-hex-character form (openssl rand -hex 32 makes a new one, but data encrypted under the old key becomes unreadable)`,
        `or start over with ${theme.command('npx sim-setup reset')}, which uninstalls the release`,
      ]
    )
  }
  return { secrets, reused }
}

/**
 * Values document piped to helm on stdin instead of `--set`. `JSON.stringify`
 * quotes and escapes each value — JSON is a subset of YAML, so a secret
 * containing `#`, `:`, or a leading `*` can neither break the document nor be
 * reinterpreted as YAML syntax.
 */
function secretValues(secrets: Record<string, string>): string {
  const { POSTGRES_PASSWORD, ...appEnv } = secrets
  const env = Object.entries(appEnv)
    .map(([key, value]) => `    ${key}: ${JSON.stringify(value)}`)
    .join('\n')
  return `app:\n  env:\n${env}\npostgresql:\n  auth:\n    password: ${JSON.stringify(POSTGRES_PASSWORD)}\n`
}

export async function runK8sMode(detection: Detection): Promise<void> {
  // Pin every subsequent call to the context we validated: the ambient context
  // can change between detection and deploy, which would send generated
  // credentials to an unintended cluster.
  const context = await ensureLocalContext(detection)

  const releaseValues = existingReleaseValues(context)
  const { secrets, reused } = releaseSecrets(releaseValues)
  if (reused) p.log.step('Reusing secrets from the existing release')

  // Before the key is minted: a half-set override mints against one environment
  // and validates against the other, and warning afterwards is too late — the
  // bad key is already deployed.
  const overrides = mothershipOverride()
  const copilotKey = await promptCopilotKey(releaseValues?.app?.env?.COPILOT_API_KEY)

  // `helm upgrade` without `--reuse-values` keeps only what this document
  // carries, so a key the user chose to keep has to be re-supplied here.
  const appEnv: Record<string, string> = {
    ...secrets,
    ...overrides,
    ...(copilotKey ? { COPILOT_API_KEY: copilotKey } : {}),
    ...chatFlagValues(copilotKey),
  }
  const stagedVars = new Map(Object.entries(releaseValues?.app?.env ?? {}))
  for (const [key, value] of Object.entries(appEnv)) stagedVars.set(key, value)
  for (const key of getCapabilitySetupFields(KNOWLEDGE_EMBEDDINGS_SETUP)) {
    const existing = stagedVars.get(key)
    if (existing) appEnv[key] = existing
  }
  const remove = new Set<string>()
  const embeddings = await promptKnowledgeEmbeddings(stagedVars, { deployment: 'kubernetes' })
  if (embeddings) {
    stageCapabilitySetupTransition(stagedVars, appEnv, remove, embeddings)
  }

  const spin = p.spinner()
  spin.start('helm upgrade --install (first run pulls images — this can take several minutes)…')
  try {
    await helmInstall(
      [
        'upgrade',
        '--install',
        RELEASE,
        './helm/sim',
        '--kube-context',
        context,
        '--namespace',
        NAMESPACE,
        '--create-namespace',
        '--values',
        './helm/sim/examples/values-development.yaml',
        '--values',
        '-',
        ...imageTagArgs(releaseValues),
        '--wait',
        '--timeout',
        '15m',
      ],
      secretValues(appEnv),
      context,
      spin
    )
  } catch (error) {
    spin.stop(`${glyph.fail} helm install failed`)
    throw new SetupError(getErrorMessage(error), [
      `pod status: ${theme.command(`kubectl --context ${shq(context)} -n ${NAMESPACE} get pods`)}`,
      `stuck pods: ${theme.command(`kubectl --context ${shq(context)} -n ${NAMESPACE} describe pod <name> | tail -20`)}`,
      'ImagePullBackOff on ghcr.io/simstudioai/* usually means the image tag was never published — check app.image.tag against ghcr',
    ])
  }
  spin.stop('Release deployed, all pods ready')

  const testSpin = p.spinner()
  testSpin.start('Running helm test…')
  const test = spawnSync(
    'helm',
    ['test', RELEASE, '--kube-context', context, '-n', NAMESPACE, '--timeout', '10m'],
    {
      encoding: 'utf8',
      cwd: ROOT,
    }
  )
  if (test.status !== 0) {
    testSpin.stop(`${glyph.fail} helm test failed`)
    throw new SetupError(`helm test failed:\n${test.stdout}${test.stderr}`, [
      `pod status: ${theme.command(`kubectl --context ${shq(context)} -n ${NAMESPACE} get pods`)}`,
      `app logs: ${theme.command(`kubectl --context ${shq(context)} -n ${NAMESPACE} logs deploy/${RELEASE}-app --tail 50`)}`,
    ])
  }
  testSpin.stop('helm test passed')

  p.note(
    [
      `open ${signupUrl()} (needs both forwards below)`,
      `pods:      kubectl --context ${shq(context)} -n ${NAMESPACE} get pods`,
      `app logs:  kubectl --context ${shq(context)} -n ${NAMESPACE} logs deploy/${RELEASE}-app --tail 50`,
      // Both, always: the app alone loads but the editor's socket has nothing to
      // reach, which is the reconnect failure this change set exists to fix.
      ...forwardCommands(context).map(
        (command, index) => `${index === 0 ? 'forward:  ' : '          '} ${command}`
      ),
      `tear down: helm uninstall ${RELEASE} --kube-context ${shq(context)} -n ${NAMESPACE}`,
    ].join('\n'),
    'Reach your cluster'
  )

  await offerPortForward(context)
}

/**
 * Both forwards, in the order a user should run them. Kept in one place so the
 * printed instructions and what the wizard actually runs cannot drift — the app
 * alone leaves the editor's socket dead.
 */
export function forwardCommands(context: string): string[] {
  const scope = `kubectl --context ${shq(context)} -n ${NAMESPACE} port-forward`
  return [`${scope} svc/${RELEASE}-app 3000:3000`, `${scope} svc/${RELEASE}-realtime 3002:3002`]
}

/**
 * The services are ClusterIP, so a healthy release is still unreachable from the
 * host — "Sim is ready" with nothing on :3000 is the least satisfying way to end
 * a setup. Offer the forward the same way dev mode offers to start the server,
 * and run it in the foreground so Ctrl-C ends it.
 *
 * Realtime needs its own forward (one resource per invocation) or the editor's
 * socket fails; it runs as a child in this process group, so the terminal's
 * Ctrl-C reaches it too, and it is killed explicitly once the app forward exits.
 */
async function offerPortForward(context: string): Promise<void> {
  const forward = await p.confirm({
    message: `Port-forward now so you can open ${signupUrl()}?`,
    initialValue: true,
  })
  if (!forward) {
    p.log.info(
      theme.muted(
        `Skipped — run both forwards when you want to reach it (the second keeps the editor's socket alive):\n${forwardCommands(
          context
        )
          .map((command) => `  ${command}`)
          .join('\n')}`
      )
    )
    return
  }

  const scope = ['--context', context, '-n', NAMESPACE]
  const realtime = spawn(
    'kubectl',
    [...scope, 'port-forward', `svc/${RELEASE}-realtime`, '3002:3002'],
    // stderr is kept so a failure can be explained; a silently dead second
    // forward looks exactly like a working setup until the editor won't connect.
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  let realtimeError = ''
  realtime.stderr?.on('data', (chunk) => {
    realtimeError += chunk
  })
  // Only an exit we did not ask for is a problem — the kill below also fires this.
  let stopping = false
  realtime.once('exit', (code) => {
    if (stopping || code === 0) return
    p.log.warn(
      `The realtime forward (:3002) stopped — the editor's socket will not connect. ${
        realtimeError.trim() || `Check that :3002 is free and svc/${RELEASE}-realtime exists.`
      }`
    )
  })

  p.log.step(`Forwarding ${APP_URL} (app) and :3002 (realtime) — Ctrl-C to stop`)
  spawnSync('kubectl', [...scope, 'port-forward', `svc/${RELEASE}-app`, '3000:3000'], {
    stdio: 'inherit',
  })
  stopping = true
  realtime.kill()
}
