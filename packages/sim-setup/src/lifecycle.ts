import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { toRecordOrNull } from '@sim/utils/object'
import { directoryOverride, type LifecycleCommand } from './arguments'
import {
  adoptUnmanagedComposeFile,
  ensureProductionComposeFile,
  hasUnmanagedComposeFile,
  OVERLAY_DOCS,
} from './compose-asset'
import {
  choosePostgresPassword,
  composeFileRequiresPostgresPassword,
  postgresUser,
  reportPostgresPasswordChoice,
} from './compose-database'
import {
  composeFileArgs,
  composeFileEnvValue,
  composeFileSet,
  legacyComposeProjectName,
  listComposeProjects,
} from './compose-project'
import { resolveSetupContextAtRoot, SETUP_CONTEXT } from './context'
import { DB_CONTAINER, type Detection, REDIS_CONTAINER, runDetection } from './detect'
import {
  archiveEnvFile,
  archiveFile,
  generateSecret,
  LATE_REQUIRED_SECRET_KEYS,
  parseEnv,
  ROOT,
  upsertEnv,
  writeEnvFile,
} from './env-files'
import { SetupError } from './errors'
import { executableExists } from './executables'
import {
  forwardCommands,
  isLocalKubeContext,
  NAMESPACE as K8S_NAMESPACE,
  RELEASE as K8S_RELEASE,
  shq,
} from './modes/k8s'
import { httpHealth } from './probes'
import * as p from './prompter'
import {
  fetchLatestRelease,
  isOlderRelease,
  isReleaseTag,
  REQUIRED_STOPS,
  skippedStops,
} from './release'
import { glyph, theme } from './theme'
import { APP_URL, configuredAppUrl, signupUrl } from './urls'

const REALTIME_HEALTH = 'http://localhost:3002/health'
const UPGRADE_NOTES_DOCS =
  'https://docs.sim.ai/platform/self-hosting/upgrades#configuration-changes'
const ROLLBACK_DOCS = 'https://docs.sim.ai/platform/self-hosting/upgrades#rolling-back'
const POSTGRES_VOLUME = 'sim-postgres-data'
const COMPOSE_FILES = ['docker-compose.prod.yml', 'docker-compose.local.yml'] as const

/** Is the Docker daemon reachable? Distinguishes "nothing installed" from "can't see". */
function dockerReachable(): boolean {
  return spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
}

/** Non-throwing docker probe; returns trimmed stdout or null on any failure. */
function dockerText(args: string[], cwd: string = ROOT): string | null {
  const result = spawnSync('docker', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

/** A service's container state, or `'unknown'` when the Docker query itself failed. */
export type ServiceState = { state: 'running' | 'stopped' } | null | 'unknown'

/**
 * Reduces `docker ps --format '{{.State}}'` output for one Compose service to the
 * same shape `runDetection` uses for standalone containers. A scaled service can
 * have several replicas; any running replica counts as running. `null` means the
 * query failed, which is not the same as "no containers", so it maps to `'unknown'`.
 */
export function composeServiceState(stateOutput: string | null): ServiceState {
  if (stateOutput === null) return 'unknown'
  const states = stateOutput
    .split('\n')
    .map((state) => state.trim())
    .filter(Boolean)
  if (states.length === 0) return null
  return { state: states.includes('running') ? 'running' : 'stopped' }
}

/**
 * Compose names containers `<project>-<service>-<n>`, so the standalone
 * `sim-postgres` / `sim-redis` name lookup never sees them. Find the service by
 * the labels Compose stamps on every container instead.
 */
function composeServiceQuery(project: string, service: 'db' | 'redis'): string[] {
  return [
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
    '--format',
    '{{.State}}',
  ]
}

export interface ServiceRow {
  label: string
  state: ServiceState
}

/**
 * Container rows for `status`. Standalone `sim-postgres` / `sim-redis` belong to
 * the dev install; each Compose stack runs its own `db` / `redis` services, which
 * are looked up by label through `query` (Docker by default, a fake in tests).
 */
export function serviceStatusRows(
  installs: Install[],
  standalone: { db: ServiceState; redis: ServiceState },
  query: (args: string[]) => string | null = (args) => dockerText(args)
): ServiceRow[] {
  const rows: ServiceRow[] = []
  const stacks = installs.filter((install): install is ComposeInstall => install.kind === 'compose')
  if (stacks.length === 0 || installs.some((install) => install.kind === 'dev')) {
    rows.push(
      { label: `postgres (${DB_CONTAINER})`, state: standalone.db },
      { label: `redis (${REDIS_CONTAINER})`, state: standalone.redis }
    )
  }
  for (const stack of stacks) {
    const scope = stacks.length > 1 ? `${stack.project} ` : ''
    rows.push(
      {
        label: `${scope}postgres (compose db)`,
        state: composeServiceState(query(composeServiceQuery(stack.project, 'db'))),
      },
      {
        label: `${scope}redis (compose redis)`,
        state: composeServiceState(query(composeServiceQuery(stack.project, 'redis'))),
      }
    )
  }
  return rows
}

/** Docker command whose output the user should see (up, logs); returns exit code. */
function dockerInherit(args: string[], cwd: string = ROOT): number {
  return spawnSync('docker', args, { cwd, stdio: 'inherit' }).status ?? 1
}

/** Docker command that must succeed; throws a SetupError with stderr on failure. */
function dockerRun(args: string[], failMessage: string, cwd: string = ROOT): void {
  const result = spawnSync('docker', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new SetupError(`${failMessage}: ${result.stderr.trim() || result.stdout.trim()}`)
  }
}

export interface ComposeInstall {
  kind: 'compose'
  /** Absolute path to the Sim compose file Docker recorded for the project. */
  file: string
  /** Directory the stack was brought up from — every compose op runs here. */
  dir: string
  project: string
  /** Every file Docker recorded for the project, overlays included, in `-f` order. */
  recordedFiles?: string[]
}
interface DevInstall {
  kind: 'dev'
  postgres: boolean
  redis: boolean
}
interface K8sInstall {
  kind: 'k8s'
  context: string
  /** False when the context's API server is outside the local allowlist — flagged before destructive ops. */
  local: boolean
}
export type Install = ComposeInstall | DevInstall | K8sInstall

/**
 * Markers that a compose file is actually Sim's: the published app image
 * (docker-compose.prod.yml) or the app Dockerfile this repo builds
 * (docker-compose.local.yml).
 */
const SIM_COMPOSE_MARKERS = ['ghcr.io/simstudioai/simstudio', 'docker/app.Dockerfile'] as const

/**
 * `docker-compose.prod.yml` is a common filename, so the name alone cannot say a
 * project is ours — and `reset` runs `compose down -v`, which would destroy
 * an unrelated stack's volumes. Read the file Docker recorded for the project and
 * require a Sim marker inside it. The old ROOT-scoped `-f` probe was implicitly
 * safe because it could only ever see the local project; discovering projects
 * globally means identifying them by content instead.
 */
function isSimComposeFile(file: string): boolean {
  if (!(COMPOSE_FILES as readonly string[]).includes(path.basename(file))) return false
  try {
    const contents = readFileSync(file, 'utf8')
    return SIM_COMPOSE_MARKERS.some((marker) => contents.includes(marker))
  } catch {
    // Unreadable or deleted since the stack started — better to not manage it
    // than to guess from the filename.
    return false
  }
}

/**
 * Ask Docker which compose projects exist rather than guessing from the working
 * directory. Compose derives a project name from the directory it was started
 * in, so probing `-f <file> ps` only ever finds a stack when you happen to stand
 * in the checkout that launched it — a globally linked `sim` would never see one
 * — and it reports the same stack once per candidate file, since both files map
 * to the same directory-derived project. `compose ls` records the real project
 * and the exact config file, so one running stack yields exactly one install
 * wherever it was started from.
 */
function composeInstalls(): ComposeInstall[] {
  const installs: ComposeInstall[] = []
  for (const project of listComposeProjects()) {
    const file = project.files.find(isSimComposeFile)
    if (!file) continue
    installs.push({
      kind: 'compose',
      file,
      dir: path.dirname(file),
      project: project.name,
      recordedFiles: project.files,
    })
  }
  return installs
}

/** Restores a setup-managed Compose target from disk even when `down` removed every container. */
export function composeInstallFromDirectory(
  root: string,
  activeInstalls: readonly ComposeInstall[]
): ComposeInstall | null {
  const file = path.join(root, 'docker-compose.prod.yml')
  if (!isSimComposeFile(file)) return null
  if (activeInstalls.some((install) => path.resolve(install.file) === path.resolve(file)))
    return null

  const envFile = path.join(root, '.env')
  const configuredProject = existsSync(envFile)
    ? parseEnv(readFileSync(envFile, 'utf8')).get('COMPOSE_PROJECT_NAME')
    : undefined
  return {
    kind: 'compose',
    file,
    dir: root,
    project: configuredProject || legacyComposeProjectName(root),
  }
}

/** Installs whose file-set warnings were already shown, so each prints once per run. */
const warnedInstalls = new WeakSet<ComposeInstall>()

/** The Compose files an op on `install` applies, overlays included. */
function installComposeFiles(install: ComposeInstall): string[] {
  const { files, warnings } = composeFileSet({
    baseFile: install.file,
    dir: install.dir,
    recordedFiles: install.recordedFiles,
  })
  if (!warnedInstalls.has(install)) {
    warnedInstalls.add(install)
    for (const warning of warnings) p.log.warn(warning)
  }
  return files
}

/**
 * Saves the install's Compose files as `COMPOSE_FILE` in its `.env`, so plain
 * `docker compose` commands in its directory use them, and so overlays survive
 * `docker compose down`, which erases the record of which files a project ran
 * with. A `COMPOSE_FILE` the operator already set is left alone.
 */
function persistComposeFiles(install: ComposeInstall, files: readonly string[]): void {
  const envPath = path.join(install.dir, '.env')
  const content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
  const vars = parseEnv(content)
  if (vars.get('COMPOSE_FILE')) return
  const value = composeFileEnvValue(
    files,
    install.dir,
    vars.get('COMPOSE_PATH_SEPARATOR') || undefined
  )
  writeEnvFile(envPath, upsertEnv(content, 'COMPOSE_FILE', value))
  p.log.step(`Saved COMPOSE_FILE=${value} in ${envPath} so plain docker compose uses these files`)
}

/**
 * Compose args for an op on a detected install. `-p` is not optional: without it
 * Compose re-derives the project from the working directory, and that name is
 * frequently NOT the one `compose ls` reported — a directory is lowercased and
 * stripped of dots (`Sim.Demo` becomes `simdemo`), and an explicit `-p` or
 * COMPOSE_PROJECT_NAME at creation time diverges outright. Acting on a
 * re-derived name means `stop`/`down`/`reset` can target a different project
 * than the one named in the confirm — and `reset` runs `down -v`. Pinning the
 * recorded name makes the op hit exactly what was detected; cwd stays because
 * the file's own relative paths (build contexts, env_file) resolve against it.
 */
function composeArgs(install: ComposeInstall, ...verb: string[]): string[] {
  return [
    'compose',
    '-p',
    install.project,
    ...composeFileArgs(installComposeFiles(install)),
    ...verb,
  ]
}

/**
 * Gives a Compose install the `POSTGRES_PASSWORD` its file requires before the
 * stack is brought up, matching whatever its data volume was created with.
 */
function ensureComposePostgresPassword(install: ComposeInstall): void {
  if (!composeFileRequiresPostgresPassword(install.file)) return
  const envPath = path.join(install.dir, '.env')
  const content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
  const vars = parseEnv(content)
  const choice = choosePostgresPassword(vars.get('POSTGRES_PASSWORD'), install.project)
  if (!choice) return
  writeEnvFile(envPath, upsertEnv(content, 'POSTGRES_PASSWORD', choice.value))
  reportPostgresPasswordChoice(choice, {
    compose: ['docker', ...composeArgs(install)].join(' '),
    user: postgresUser(vars.get('POSTGRES_USER')),
    envPath,
  })
}

/**
 * Generates each late-required secret the install's Compose file requires (`${KEY:?…}`) but its
 * `.env` lacks, so an install created before they were required starts instead of failing. Never
 * replaces a value, and skips one exported in the shell, which Compose reads first; refuses an
 * empty export, which Compose would read as missing.
 */
function ensureComposeSecrets(install: ComposeInstall): void {
  const compose = readFileSync(install.file, 'utf8')
  const envPath = path.join(install.dir, '.env')
  let content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
  const vars = parseEnv(content)
  const required = LATE_REQUIRED_SECRET_KEYS.filter((key) => compose.includes(`\${${key}:?`))
  const emptyExport = required.find((key) => process.env[key] === '')
  if (emptyExport) {
    throw new SetupError(
      `${emptyExport} is exported but empty in this shell, and Compose reads it over .env.`,
      [`run ${theme.command(`unset ${emptyExport}`)}, then try again`]
    )
  }
  const generated = required.filter((key) => !vars.get(key) && !process.env[key])
  if (generated.length === 0) return
  for (const key of generated) content = upsertEnv(content, key, generateSecret())
  writeEnvFile(envPath, content)
  p.log.step(`Generated ${generated.join(', ')} in ${envPath}, which this Compose file requires`)
}

/** Dev mode owns the split env files and, usually, the managed Postgres/Redis. */
function devInstall(detection: Detection): DevInstall | null {
  const postgres = detection.dbContainer?.managed ?? false
  const redis = detection.redisContainer?.managed ?? false
  const splitEnv = detection.envFiles.sim || detection.envFiles.realtime || detection.envFiles.db
  if (!postgres && !redis && !splitEnv) return null
  return { kind: 'dev', postgres, redis }
}

/**
 * Detection is factual: a release either exists on the current context or it
 * doesn't. Setup lets the user explicitly confirm a context whose API server is
 * outside the local allowlist, so gating detection on locality would strand that
 * release — `status`/`start`/`stop`/`down`/`reset` would all claim there is no
 * Kubernetes install. Instead the locality is recorded and surfaced: every
 * destructive path names the target (and flags a non-local one) before acting.
 */
function k8sInstall(detection: Detection): K8sInstall | null {
  const context = detection.kubeContext
  if (!context) return null
  const status = spawnSync(
    'helm',
    ['status', K8S_RELEASE, '--kube-context', context, '-n', K8S_NAMESPACE],
    { stdio: 'ignore' }
  )
  if (status.status !== 0) return null
  return { kind: 'k8s', context, local: isLocalKubeContext(context) }
}

function detectInstalls(detection: Detection): Install[] {
  const compose = composeInstalls()
  if (SETUP_CONTEXT.kind === 'standalone' && SETUP_CONTEXT.existing) {
    const fromDirectory = composeInstallFromDirectory(SETUP_CONTEXT.root, compose)
    if (fromDirectory) compose.push(fromDirectory)
  }
  const installs: Install[] = [...compose]
  const dev = devInstall(detection)
  if (dev) installs.push(dev)
  const k8s = k8sInstall(detection)
  if (k8s) installs.push(k8s)
  return installs
}

/** Limits an explicit standalone `--dir` command to that installation. */
function scopeInstallsToInvocation(installs: Install[]): Install[] {
  if (SETUP_CONTEXT.kind !== 'standalone' || directoryOverride(process.argv.slice(2)) === null) {
    return installs
  }
  return installs.filter(
    (install) => install.kind === 'compose' && path.resolve(install.dir) === SETUP_CONTEXT.root
  )
}

function describeInstall(install: Install): string {
  if (install.kind === 'compose')
    return `Docker Compose (project ${install.project} in ${install.dir})`
  if (install.kind === 'dev') return 'Local dev (managed PostgreSQL/Redis)'
  // Naming a non-local cluster is the guard against acting on the wrong one after
  // an ambient context switch — every destructive confirm renders this string.
  const scope = install.local ? '' : ' — NOT a verified-local cluster'
  return `Kubernetes (context ${install.context}${scope})`
}

/** One install → use it; several → let the user pick; none → null. */
async function resolveInstall(installs: Install[]): Promise<Install | null> {
  if (installs.length <= 1) return installs[0] ?? null
  p.requireTerminal('Choosing between several installs', [
    ...installs.map((install) => `found: ${describeInstall(install)}`),
    `pass ${theme.command('--dir <path>')} to pick a Docker Compose install`,
  ])
  const choice = await p.select({
    message: 'Multiple installs detected — which one?',
    options: installs.map((install, index) => ({
      value: String(index),
      label: describeInstall(install),
    })),
    initialValue: '0',
  })
  return installs[Number(choice)]
}

function managedNames(install: DevInstall): string[] {
  const names: string[] = []
  if (install.postgres) names.push(DB_CONTAINER)
  if (install.redis) names.push(REDIS_CONTAINER)
  return names
}

/**
 * Reuses the wizard's forward commands rather than restating them — reaching a
 * ClusterIP release needs both, and an app-only hint here would leave the
 * editor's socket dead exactly the way the setup path used to.
 */
function k8sReachHints(context: string): string {
  return [
    ...forwardCommands(context),
    `kubectl --context ${shq(context)} -n ${K8S_NAMESPACE} get pods`,
  ].join('\n')
}

/** Where an operator opens a Compose install: its configured public URL, not the probe origin. */
function composeSignupUrl(install: ComposeInstall): string {
  const envPath = path.join(install.dir, '.env')
  const vars = existsSync(envPath)
    ? parseEnv(readFileSync(envPath, 'utf8'))
    : new Map<string, string>()
  return signupUrl(configuredAppUrl(vars))
}

async function start(
  install: Install,
  yes: boolean,
  command: 'start' | 'restart' = 'start'
): Promise<void> {
  if (install.kind === 'compose') {
    if (!(await confirmUploadsCopied(install, appContainer(install), yes, command))) {
      p.log.info(`${command === 'start' ? 'Start' : 'Restart'} cancelled.`)
      return
    }
    ensureComposePostgresPassword(install)
    ensureComposeSecrets(install)
    persistComposeFiles(install, installComposeFiles(install))
    const spin = p.spinner()
    spin.start('Starting containers…')
    dockerRun(composeArgs(install, 'up', '-d'), 'docker compose up failed', install.dir)
    spin.stop('Containers up')
    p.note(
      [
        `open ${composeSignupUrl(install)}`,
        'follow logs:  npx sim-setup logs',
        'stop:         npx sim-setup stop',
      ].join('\n'),
      'Running'
    )
    return
  }
  if (install.kind === 'dev') {
    const names = managedNames(install)
    for (const name of names) dockerRun(['start', name], `docker start ${name} failed`)
    if (names.length) p.log.step(`Started ${names.join(', ')}`)
    p.note(
      ['start the dev server:  bun run dev:full', 'stop DB/Redis:         npx sim-setup stop'].join(
        '\n'
      ),
      'Ready'
    )
    return
  }
  p.note(k8sReachHints(install.context), 'Kubernetes is managed with kubectl')
}

function stop(install: Install): void {
  if (install.kind === 'compose') {
    const spin = p.spinner()
    spin.start('Stopping containers…')
    dockerRun(composeArgs(install, 'stop'), 'docker compose stop failed', install.dir)
    spin.stop('Containers stopped (data kept)')
    p.note(
      ['start again:  npx sim-setup start', 'remove:       npx sim-setup down'].join('\n'),
      'Stopped'
    )
    return
  }
  if (install.kind === 'dev') {
    const names = managedNames(install)
    for (const name of names) dockerRun(['stop', name], `docker stop ${name} failed`)
    if (names.length) p.log.step(`Stopped ${names.join(', ')}`)
    p.note(
      'The dev server runs in the foreground — stop it with Ctrl-C in its terminal.',
      'Dev server'
    )
    return
  }
  const c = shq(install.context)
  p.note(
    [
      `scale down:  kubectl --context ${c} -n ${K8S_NAMESPACE} scale deploy --all --replicas=0`,
      `scale up:    kubectl --context ${c} -n ${K8S_NAMESPACE} scale deploy --all --replicas=1`,
      'tear down:   npx sim-setup down',
    ].join('\n'),
    'Kubernetes'
  )
}

async function restart(install: Install, yes: boolean): Promise<void> {
  // `compose restart` keeps each container's old environment; `up -d`, as `start` runs it,
  // recreates the containers whose settings changed in `.env`.
  if (install.kind === 'compose') {
    await start(install, yes, 'restart')
    return
  }
  if (install.kind === 'dev') {
    const names = managedNames(install)
    for (const name of names) dockerRun(['restart', name], `docker restart ${name} failed`)
    if (names.length) p.log.step(`Restarted ${names.join(', ')}`)
    p.note('Restart the dev server manually (Ctrl-C, then bun run dev:full).', 'Dev server')
    return
  }
  p.note(k8sReachHints(install.context), 'Kubernetes is managed with kubectl')
}

type ComposeUpdateMode = 'pull' | 'build'

/** Resolves how a setup-managed Compose install obtains its next image. */
function getComposeUpdateMode(file: string): ComposeUpdateMode {
  const name = path.basename(file)
  if (name === 'docker-compose.prod.yml') return 'pull'
  if (name === 'docker-compose.local.yml') return 'build'
  throw new Error(`Unsupported Sim Compose file: ${file}`)
}

/**
 * Refreshes a published install's managed Compose file before applying an update. A manually
 * installed file is backed up and replaced, after confirmation (`yes` confirms up front); returns
 * null when the operator declines.
 */
export async function refreshComposeFileForUpdate(
  file: string,
  dir: string,
  yes: boolean
): Promise<string | null> {
  if (getComposeUpdateMode(file) === 'build') return file
  const context = resolveSetupContextAtRoot(dir)
  if (hasUnmanagedComposeFile(context)) {
    p.note(
      [
        `${file} was not installed by sim-setup and differs from this version.`,
        'Updating moves it to a timestamped backup beside it and installs the current file.',
        `Re-apply any edits of your own as a Compose overlay: ${OVERLAY_DOCS}`,
      ].join('\n'),
      'Manually installed Compose file'
    )
    if (!yes) {
      if (!process.stdin.isTTY) {
        throw new SetupError(`${file} was not installed by sim-setup.`, [
          `re-run ${theme.command('npx sim-setup update --yes')} to back it up and replace it`,
        ])
      }
      const confirmed = await p.confirm({
        message: 'Back up and replace this Compose file?',
        initialValue: false,
      })
      if (!confirmed) return null
    }
    const backup = adoptUnmanagedComposeFile(context)
    p.log.step(`Backed up your Compose file to ${backup}`)
  }
  return ensureProductionComposeFile(context)
}

/** Where the app keeps local uploads inside its container. */
const UPLOADS_PATH = '/app/apps/sim/uploads'

/**
 * Whether recreating the app container would discard uploads: it holds files
 * in its own filesystem at the uploads path, with no volume mounted there, as
 * on installs that predate the `sim_uploads` volume. `mountsJson` is the
 * container's `{{json .Mounts}}`, and `filesystemChanges` its `docker diff`,
 * which works on stopped containers and never lists files on a mounted volume.
 * Unreadable mounts say nothing about the container; an unreadable diff on an
 * unmounted path is treated as at risk, since the files cannot be ruled out.
 */
export function uploadsLostOnRecreate(
  mountsJson: string | null,
  filesystemChanges: string | null
): boolean {
  if (mountsJson === null) return false
  let mounts: unknown
  try {
    mounts = JSON.parse(mountsJson)
  } catch {
    return false
  }
  if (!Array.isArray(mounts)) return false
  if (mounts.some((mount) => toRecordOrNull(mount)?.Destination === UPLOADS_PATH)) return false
  if (filesystemChanges === null) return true
  return filesystemChanges
    .split('\n')
    .some((line) => /^[AC] /.test(line) && line.slice(2).startsWith(`${UPLOADS_PATH}/`))
}

/** The app container of `install`, running or stopped, or `undefined` when there is none. */
function appContainer(install: ComposeInstall): string | undefined {
  return dockerText([
    'ps',
    '-a',
    '-q',
    '--filter',
    `label=com.docker.compose.project=${install.project}`,
    '--filter',
    'label=com.docker.compose.service=simstudio',
  ])?.split('\n')[0]
}

/** Inspects the app container, running or stopped, for uploads an update would discard. */
function inContainerUploadsAtRisk(container: string | undefined): boolean {
  if (!container) return false
  return uploadsLostOnRecreate(
    dockerText(['inspect', '--format', '{{json .Mounts}}', container]),
    dockerText(['diff', container])
  )
}

/**
 * Stops an update that would discard in-container uploads until the operator
 * has copied them out, printing the copy commands. Returns whether to continue.
 */
async function confirmUploadsCopied(
  install: ComposeInstall,
  container: string | undefined,
  yes: boolean,
  command: 'start' | 'restart' | 'update'
): Promise<boolean> {
  if (!inContainerUploadsAtRisk(container)) return true
  const compose = ['docker', ...composeArgs(install)].join(' ')
  p.note(
    [
      'This app container stores uploads in its own filesystem, and recreating it to apply',
      'a change discards them. Copy them out first:',
      `  ${compose} cp simstudio:${UPLOADS_PATH} ./uploads-backup`,
      'then, once the new container runs:',
      `  ${compose} cp ./uploads-backup/. simstudio:${UPLOADS_PATH}`,
      `  ${compose} exec -u 0 simstudio chown -R nextjs:nodejs ${UPLOADS_PATH}`,
    ].join('\n'),
    'Uploads inside the app container'
  )
  if (yes) return true
  if (!process.stdin.isTTY) {
    throw new SetupError(`${command} would discard uploads stored inside the app container.`, [
      `copy them out as shown above, then re-run ${theme.command(`npx sim-setup ${command} --yes`)}`,
    ])
  }
  return p.confirm({
    message: 'Have you copied the uploads out? Continuing discards the ones in the container.',
    initialValue: false,
  })
}

/** The release `container` runs, or `null` for `latest` or no container. */
function runningRelease(container: string | undefined): string | null {
  if (!container) return null
  const image = dockerText(['inspect', '--format', '{{.Config.Image}}', container]) ?? ''
  const tag = image.slice(image.lastIndexOf(':') + 1)
  return isReleaseTag(tag) ? tag : null
}

/**
 * The release a published install updates to: its `SIM_VERSION` when pinned, else the newest
 * release, which `pin` names so it is written before pulling. Refuses an upgrade that skips a
 * required stop, and confirms pinning when the running release is unknown. `null` when the
 * operator declines.
 */
export async function chooseUpdateRelease(
  envPath: string,
  running: string | null,
  yes: boolean
): Promise<{ target: string | null; pin: boolean } | null> {
  const written = existsSync(envPath)
    ? parseEnv(readFileSync(envPath, 'utf8')).get('SIM_VERSION')
    : undefined
  // Compose reads a SIM_VERSION exported in the shell over the one in `.env`.
  const exported = process.env.SIM_VERSION
  if (exported && written && exported !== written) {
    p.log.warn(
      `SIM_VERSION=${exported} in your shell overrides SIM_VERSION=${written} in ${envPath}`
    )
  }
  const pinned = exported || written
  const target = pinned && pinned !== 'latest' ? pinned : await fetchLatestRelease()
  if (!target) {
    if (running) {
      throw new SetupError(
        `Could not look up which release latest is, so the update from ${running} cannot be checked against the releases it must stop at.`,
        [`set SIM_VERSION in ${envPath} to a release tag, then try again`]
      )
    }
    p.log.warn('Could not look up the newest release on GitHub, so this update pulls latest.')
    return { target: null, pin: false }
  }
  if (running && isOlderRelease(target, running)) {
    throw new SetupError(
      `SIM_VERSION ${target} is older than the running ${running}, whose migrations it cannot undo.`,
      [
        `set SIM_VERSION=${running} or newer in ${envPath}`,
        `to go back, restore the backup taken before the upgrade: ${ROLLBACK_DOCS}`,
      ]
    )
  }
  const skipped = running ? skippedStops(running, target) : []
  if (skipped.length > 0) {
    throw new SetupError(
      `Updating from ${running} straight to ${target} skips ${skipped.join(' and ')}, which every install must run first.`,
      [
        `set SIM_VERSION=${skipped[0]} in ${envPath}, run ${theme.command('npx sim-setup update')}, then repeat for each later release up to ${target}`,
        `why: ${UPGRADE_NOTES_DOCS}`,
      ]
    )
  }
  if (pinned) return { target: pinned, pin: false }
  if (!running) {
    p.note(
      [
        'This install runs latest, so sim-setup cannot tell which release it is on.',
        `Updating pins SIM_VERSION=${target}. If it runs a release older than one of`,
        `${REQUIRED_STOPS.join(', ')}, cancel, then set SIM_VERSION to each of those it is`,
        `older than in turn and run update for each: ${UPGRADE_NOTES_DOCS}`,
      ].join('\n'),
      'Pinning the release'
    )
    if (!yes) {
      if (!process.stdin.isTTY) {
        throw new SetupError(
          `update would pin SIM_VERSION=${target} on an install running latest.`,
          [`re-run ${theme.command('npx sim-setup update --yes')} to pin it and update`]
        )
      }
      const confirmed = await p.confirm({
        message: `Pin SIM_VERSION=${target} and update?`,
        initialValue: true,
      })
      if (!confirmed) return null
    }
  }
  return { target, pin: true }
}

async function update(install: Install, yes: boolean): Promise<void> {
  if (install.kind === 'dev') {
    throw new SetupError('update is only available for Docker Compose installs.', [
      'update the source checkout with git, run bun install, then restart bun run dev:full',
    ])
  }
  if (install.kind === 'k8s') {
    throw new SetupError('update does not upgrade Kubernetes releases.', [
      'upgrade the release with helm after reviewing the chart and release notes',
    ])
  }

  const mode = getComposeUpdateMode(install.file)
  const envPath = path.join(install.dir, '.env')
  const container = appContainer(install)
  const release =
    mode === 'pull' ? await chooseUpdateRelease(envPath, runningRelease(container), yes) : null
  if (mode === 'pull' && !release) {
    p.log.info('Update cancelled.')
    return
  }
  if (!(await confirmUploadsCopied(install, container, yes, 'update'))) {
    p.log.info('Update cancelled.')
    return
  }
  if (mode === 'pull') {
    const previous = path.resolve(install.file)
    const refreshed = await refreshComposeFileForUpdate(install.file, install.dir, yes)
    if (!refreshed) {
      p.log.info('Update cancelled.')
      return
    }
    install.file = refreshed
    install.recordedFiles = install.recordedFiles?.map((file) =>
      path.resolve(file) === previous ? install.file : file
    )
  }
  if (release?.pin && release.target) {
    const content = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
    writeEnvFile(envPath, upsertEnv(content, 'SIM_VERSION', release.target))
    p.log.step(`Pinned SIM_VERSION=${release.target} in ${envPath}`)
  }
  ensureComposePostgresPassword(install)
  ensureComposeSecrets(install)
  const files = installComposeFiles(install)
  p.log.step(`Applying ${files.join(', ')}`)
  persistComposeFiles(install, files)
  const spin = p.spinner()
  if (mode === 'pull') {
    spin.start('Pulling configured Sim images…')
    dockerRun(composeArgs(install, 'pull'), 'docker compose pull failed', install.dir)
  } else {
    spin.start('Rebuilding Sim images with current base images…')
    dockerRun(composeArgs(install, 'build', '--pull'), 'docker compose build failed', install.dir)
  }
  spin.message('Applying updated images and running migrations…')
  dockerRun(composeArgs(install, 'up', '-d'), 'docker compose up failed', install.dir)
  spin.stop('Sim updated (data volumes kept)')
  p.note(
    [
      `version: ${theme.command(release?.target ?? (mode === 'pull' ? 'latest' : 'built from source'))}`,
      `check:   ${theme.command('npx sim-setup status')}`,
      `logs:    ${theme.command('npx sim-setup logs')}`,
    ].join('\n'),
    'Update complete'
  )
}

/** Streams logs; returns the log command's exit code (0 for a dev install, which only prints hints). */
function showLogs(install: Install): number {
  if (install.kind === 'compose') {
    return dockerInherit(composeArgs(install, 'logs', '-f', '--tail', '100'), install.dir)
  }
  if (install.kind === 'dev') {
    const names = managedNames(install)
    p.note(
      [
        'the dev server logs stream in its own terminal (bun run dev:full)',
        ...names.map((name) => `container:  docker logs -f ${name}`),
      ].join('\n'),
      'Logs'
    )
    return 0
  }
  return (
    spawnSync(
      'kubectl',
      [
        '--context',
        install.context,
        '-n',
        K8S_NAMESPACE,
        'logs',
        '-f',
        `deploy/${K8S_RELEASE}-app`,
      ],
      { stdio: 'inherit' }
    ).status ?? 1
  )
}

async function down(install: Install, yes: boolean): Promise<void> {
  if (!yes) {
    p.requireTerminal('Confirming down', [
      `re-run ${theme.command('npx sim-setup down --yes')} to remove the containers`,
    ])
  }
  const ok =
    yes ||
    (await p.confirm({
      message: `Remove ${describeInstall(install)} containers? Data volumes are kept.`,
      initialValue: false,
    }))
  if (!ok) {
    p.log.info('Left it running.')
    return
  }
  if (yes) p.log.step(`Removing ${describeInstall(install)} containers (--yes)`)
  if (install.kind === 'compose') {
    persistComposeFiles(install, installComposeFiles(install))
    dockerRun(composeArgs(install, 'down'), 'docker compose down failed', install.dir)
    p.log.step('Containers removed (volumes kept)')
    return
  }
  if (install.kind === 'dev') {
    const names = managedNames(install)
    if (names.length) {
      dockerRun(['rm', '-f', ...names], 'docker rm failed')
      p.log.step(`Removed ${names.join(', ')} (PostgreSQL volume ${POSTGRES_VOLUME} kept)`)
    } else {
      p.log.info('No managed containers to remove.')
    }
    return
  }
  const result = spawnSync(
    'helm',
    ['uninstall', K8S_RELEASE, '--kube-context', install.context, '-n', K8S_NAMESPACE],
    { stdio: 'inherit' }
  )
  if (result.status !== 0) throw new SetupError('helm uninstall failed')
  p.log.step(`Uninstalled ${K8S_RELEASE}`)
}

async function reset(install: Install | null, yes: boolean): Promise<void> {
  // Name the exact target: k8s acts on the ambient context, so spelling out which
  // cluster (or compose file / dev containers) is about to be wiped keeps a reset
  // from silently hitting the wrong same-named install after a context switch.
  const target = install ? ` ${describeInstall(install)} will be removed.` : ''
  // With the daemon down nothing managed is visible, so a reset would archive the
  // env files while the volumes they unlock survive.
  if (install?.kind !== 'k8s' && executableExists('docker') && !dockerReachable()) {
    // With no install detected, a Kubernetes install whose context isn't current looks the same.
    const hints = [`start Docker, then re-run ${theme.command('npx sim-setup reset')}`]
    if (!install) {
      hints.push(`if Sim runs on Kubernetes, switch kubectl to its cluster's context and re-run`)
    }
    throw new SetupError(
      "Docker isn't reachable, so the managed containers and volumes can't be removed. Your env files were left in place.",
      hints
    )
  }
  if (!yes) {
    p.requireTerminal('Confirming reset', [
      `re-run ${theme.command('npx sim-setup reset --yes')} to archive .env and delete the data volumes`,
    ])
  }
  const ok =
    yes ||
    (await p.confirm({
      message: theme.error(
        `Reset archives your .env files and wipes managed data (volumes).${target} Continue?`
      ),
      initialValue: false,
    }))
  if (!ok) {
    p.log.info('Reset cancelled.')
    return
  }
  if (yes) p.log.step(`Resetting (--yes):${target || ' no install detected.'}`)
  // Tear down before archiving: Compose reads the required secrets from `.env`
  // even for `down`, and a failed teardown should leave the config in place.
  if (install?.kind === 'compose') {
    // Only the base file: an overlay's volumes (an Ollama model cache, say) are
    // not Sim's data to wipe. Its containers go as orphans; its volumes stay.
    dockerRun(
      ['compose', '-p', install.project, '-f', install.file, 'down', '-v', '--remove-orphans'],
      'docker compose down -v failed',
      install.dir
    )
    p.log.step('Containers and volumes removed')
  } else if (install?.kind === 'dev') {
    const names = managedNames(install)
    if (names.length) dockerRun(['rm', '-f', ...names], 'docker rm failed')
    // A volume that never existed is already reset; only one that survives is a failure.
    const removal = spawnSync('docker', ['volume', 'rm', POSTGRES_VOLUME], { encoding: 'utf8' })
    if (
      removal.status !== 0 &&
      spawnSync('docker', ['volume', 'inspect', POSTGRES_VOLUME], { stdio: 'ignore' }).status === 0
    ) {
      throw new SetupError(
        `could not remove the ${POSTGRES_VOLUME} volume: ${removal.stderr.trim()}`
      )
    }
    p.log.step('Managed containers and PostgreSQL volume removed')
  } else if (install?.kind === 'k8s') {
    const uninstall = spawnSync(
      'helm',
      ['uninstall', K8S_RELEASE, '--kube-context', install.context, '-n', K8S_NAMESPACE],
      { stdio: 'inherit' }
    )
    if (uninstall.status !== 0) {
      throw new SetupError(
        `helm uninstall failed — the ${K8S_RELEASE} release is still running and your env files were left in place.`,
        [
          `retry: ${theme.command(`helm uninstall ${K8S_RELEASE} --kube-context ${shq(install.context)} -n ${K8S_NAMESPACE}`)}`,
          `check the release: ${theme.command(`helm status ${K8S_RELEASE} --kube-context ${shq(install.context)} -n ${K8S_NAMESPACE}`)}`,
        ]
      )
    }
    p.log.step(`Uninstalled ${K8S_RELEASE}`)
  }
  if (install?.kind === 'compose') {
    const backup = archiveFile(path.join(install.dir, '.env'))
    if (backup) p.log.step(`Archived ${backup}`)
  } else {
    for (const target of ['sim', 'realtime', 'db', 'root'] as const) {
      const backup = archiveEnvFile(target)
      if (backup) p.log.step(`Archived ${backup}`)
    }
  }
  p.note(`start fresh with ${theme.command('npx sim-setup')}`, 'Reset complete')
}

/** Prints what is installed and healthy; 1 when nothing is installed or a local install is unhealthy. */
async function status(): Promise<number> {
  const detection = await runDetection()
  const installs = scopeInstallsToInvocation(detectInstalls(detection))
  const docker = dockerReachable()
  console.log(`\n${theme.heading('◆ Sim status')}\n`)
  // Every container probe goes through Docker, so when the daemon is down the
  // honest answer is "unknown", not "absent" — and a compose stack is invisible
  // entirely. Saying "no install detected" there sends the user to re-run setup
  // for what is really a stopped Docker Desktop.
  if (!docker) {
    console.log(
      ` ${glyph.warn} Docker is not reachable — container and Compose state below is unknown.`
    )
    console.log(`   ${theme.muted('start Docker Desktop (or OrbStack), then re-run this.')}\n`)
  }
  if (installs.length === 0) {
    console.log(
      docker
        ? ` ${glyph.warn} No Sim install detected — run ${theme.command('npx sim-setup')}.`
        : ` ${glyph.warn} No install detected, but that may just be Docker being down.`
    )
    return 1
  }
  for (const install of installs) console.log(` ${glyph.pass} ${describeInstall(install)}`)
  const containerState = (state: ServiceState) => {
    if (!docker) return 'unknown (docker down)'
    if (state === 'unknown') return 'unknown (docker query failed)'
    return state ? state.state : 'absent'
  }
  console.log()
  const rows = serviceStatusRows(installs, {
    db: detection.dbContainer,
    redis: detection.redisContainer,
  })
  const width = Math.max(...rows.map((row) => row.label.length)) + 3
  for (const row of rows)
    console.log(` ${`${row.label}:`.padEnd(width)}${containerState(row.state)}`)
  const [app, realtime] = await Promise.all([
    httpHealth(`${APP_URL}/api/health`),
    httpHealth(REALTIME_HEALTH),
  ])
  console.log()
  console.log(` app (:3000)       ${app ? glyph.pass : glyph.fail}`)
  console.log(` realtime (:3002)  ${realtime ? glyph.pass : glyph.fail}`)
  // A Kubernetes release answers on these ports only while port-forwarding, so they say nothing
  // about its health; only a local install's health decides the exit code.
  const local = installs.some((install) => install.kind !== 'k8s')
  if (!local) {
    console.log(
      `   ${theme.muted('Kubernetes answers here only while port-forwarding; check pods with kubectl.')}`
    )
  }
  return !local || (app && realtime) ? 0 : 1
}

/** Runs a lifecycle command and returns the process exit code. */
export async function runLifecycle(
  command: LifecycleCommand,
  { yes = false }: { yes?: boolean } = {}
): Promise<number> {
  if (command === 'status') return status()

  const installs = scopeInstallsToInvocation(detectInstalls(await runDetection()))

  // Reset stays useful with nothing running — it still archives stray .env files.
  if (command === 'reset') {
    await reset(await resolveInstall(installs), yes)
    return 0
  }

  const install = await resolveInstall(installs)
  if (!install) {
    p.log.warn(`No Sim install detected. Run ${theme.command('npx sim-setup')} first.`)
    return 1
  }
  switch (command) {
    case 'start':
      await start(install, yes)
      break
    case 'stop':
      stop(install)
      break
    case 'restart':
      await restart(install, yes)
      break
    case 'update':
      await update(install, yes)
      break
    case 'logs':
      return showLogs(install)
    case 'down':
      await down(install, yes)
      break
  }
  return 0
}
