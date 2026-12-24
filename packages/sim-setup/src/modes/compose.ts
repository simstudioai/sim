import { spawnSync } from 'node:child_process'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import { isLoopbackHostname } from '@sim/security/hostnames'
import { isLoopbackIp } from '@sim/security/ssrf'
import { EMAIL_SETUP, STORAGE_SETUP } from '../capability-config'
import { promptCapabilitySetup, stageCapabilitySetupTransition } from '../capability-setup'
import { ensureProductionComposeFile } from '../compose-asset'
import {
  choosePostgresPassword,
  composeFileRequiresPostgresPassword,
  composeProjectName,
  postgresUser,
  reportPostgresPasswordChoice,
} from '../compose-database'
import {
  composeFileArgs,
  composeFileEnvValue,
  composeFileSet,
  type ComposeProjectRecord,
  legacyComposeProjectName,
  listComposeProjects,
  standaloneComposeProjectName,
} from '../compose-project'
import { SETUP_CONTEXT } from '../context'
import type { Detection } from '../detect'
import { ensureDocker } from '../docker'
import { readEnvFile, reconcileEnvValues, rejectEmptyExports, ROOT } from '../env-files'
import { SetupError } from '../errors'
import { ensurePortsFree } from '../ports'
import { httpHealth, waitFor } from '../probes'
import * as p from '../prompter'
import { fetchLatestRelease } from '../release'
import {
  chatFlagValues,
  collectSecrets,
  mothershipOverride,
  promptCopilotKey,
  promptKnowledgeEmbeddings,
  promptLlmKeys,
  promptSecurity,
  promptSignInProviders,
  promptUnlocks,
} from '../steps'
import { glyph, theme } from '../theme'
import { APP_URL, configuredAppUrl, parsePublicUrl, signupUrl } from '../urls'

const REQUIRED_PORTS = [3000, 3002] as const
const SIGNUP_DOCS =
  'https://docs.sim.ai/platform/self-hosting/authentication#controlling-who-can-sign-up'

/**
 * Returns the active Compose project already associated with this exact
 * configuration file, with every file it was started with.
 */
function activeComposeProject(composeFile: string): ComposeProjectRecord | null {
  const target = path.resolve(composeFile)
  return (
    listComposeProjects().find((project) =>
      project.files.some((file) => path.resolve(file) === target)
    ) ?? null
  )
}

/** Builds a Compose command pinned to the selected standalone project when one is present. */
function composeArgs(
  composeFiles: readonly string[],
  project: string | undefined,
  ...args: string[]
): string[] {
  return ['compose', ...(project ? ['-p', project] : []), ...composeFileArgs(composeFiles), ...args]
}

/** Formats the pinned Compose prefix used in copyable diagnostics. */
function composeCommand(composeFiles: readonly string[], project: string | undefined): string {
  return ['docker', ...composeArgs(composeFiles, project)].join(' ')
}

/**
 * The public origin to write as `NEXT_PUBLIC_APP_URL`, or `null` to remove it
 * so Compose falls back to http://localhost:3000. A `--url` flag wins; Custom
 * setup asks; Quick keeps whatever is configured (`undefined`).
 */
async function resolvePublicUrl(
  flagUrl: string | undefined,
  quick: boolean,
  existing: string | undefined
): Promise<string | null | undefined> {
  if (flagUrl) return flagUrl
  if (quick) return undefined
  const answer = await p.text({
    message: `Public URL (blank = ${APP_URL})`,
    placeholder: 'https://sim.example.com',
    initialValue: existing ?? '',
    defaultValue: '',
    validate: (value) => {
      if (!value?.trim()) return undefined
      const parsed = parsePublicUrl(value)
      return 'error' in parsed ? parsed.error : undefined
    },
  })
  if (!answer.trim()) return null
  const parsed = parsePublicUrl(answer)
  if ('error' in parsed) throw new SetupError(parsed.error)
  return parsed.url
}

/**
 * How only this machine reaches `url`: `'local'` for localhost or 127.0.0.1, where setup's health
 * checks probe, `'other'` for any other loopback address, and `null` when other machines can.
 */
function loopbackKind(url: string): 'local' | 'other' | null {
  const parsed = parsePublicUrl(url)
  if ('error' in parsed) return null
  const host = new URL(parsed.url).hostname
  if (host === 'localhost' || host === '127.0.0.1') return 'local'
  return isLoopbackHostname(host) || (isIPv4(host) && isLoopbackIp(host)) ? 'other' : null
}

const PUBLISH_KEYS = ['SIM_APP_PUBLISH', 'SIM_REALTIME_PUBLISH'] as const
const LOOPBACK_PUBLISH = {
  SIM_APP_PUBLISH: '127.0.0.1:3000',
  SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
}

/**
 * Where a new install publishes its ports: on 127.0.0.1 only for a localhost URL, which no other
 * machine can sign in through anyway, or for a public URL a reverse proxy on this host serves.
 * Any other loopback URL, such as 127.0.0.5 or [::1], keeps Docker's default, which answers on it. A publish
 * setting exported in the shell, which Compose reads first, is kept instead. For a public URL it
 * also says sign-up is open: nothing it could set limits sign-up before the first account exists.
 */
export async function newInstallPublishing(appUrl: string): Promise<Record<string, string>> {
  rejectEmptyExports(PUBLISH_KEYS)
  const exported = Object.fromEntries(
    PUBLISH_KEYS.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : []))
  )
  const loopback = loopbackKind(appUrl)
  if (loopback === 'local') return { ...LOOPBACK_PUBLISH, ...exported }
  if (loopback === 'other') return exported
  p.log.warn(
    `Anyone who can reach ${appUrl} can create an account. Once yours exists, set REGISTRATION_MODE=closed in .env and run npx sim-setup restart: ${SIGNUP_DOCS}`
  )
  const proxied = await p.confirm({
    message: `Does a reverse proxy on this machine serve ${appUrl}? (publishes Sim on 127.0.0.1 only)`,
    initialValue: appUrl.startsWith('https:'),
  })
  return proxied ? { ...LOOPBACK_PUBLISH, ...exported } : exported
}

/**
 * Host ports this compose project currently publishes. Read from the containers
 * rather than assumed from the file, because what matters is what is bound right
 * now — a project with only db/redis up publishes neither app port, so those
 * still need the conflict check.
 */
function composePublishedPorts(
  composeFiles: readonly string[],
  project: string | undefined
): Set<number> {
  const ids = spawnSync('docker', composeArgs(composeFiles, project, 'ps', '-q'), {
    cwd: ROOT,
    encoding: 'utf8',
  })
  const containers = ids.status === 0 ? ids.stdout.split('\n').filter(Boolean) : []
  if (containers.length === 0) return new Set()

  const inspect = spawnSync(
    'docker',
    [
      'inspect',
      ...containers,
      '--format',
      '{{range $port, $bindings := .HostConfig.PortBindings}}{{range $bindings}}{{.HostPort}} {{end}}{{end}}',
    ],
    { encoding: 'utf8' }
  )
  if (inspect.status !== 0) return new Set()
  const published = new Set<number>()
  for (const token of inspect.stdout.split(/\s+/)) {
    const port = Number(token)
    if (Number.isInteger(port) && port > 0) published.add(port)
  }
  return published
}

/**
 * Compose publishes 3000 and 3002 — resolve conflicts before touching docker,
 * instead of letting `docker compose up` die halfway through startup. Aborting
 * is fatal here: compose can't come up while the ports are held.
 */
async function ensureComposePortsFree(
  composeFiles: readonly string[],
  project: string | undefined
): Promise<void> {
  // A port this stack already publishes is not a conflict — `docker compose up
  // -d` reconciles its own containers, and reporting the install's own realtime
  // container as a blocker (offering to kill Docker's listener) is never right.
  // Skip only the ports this project actually publishes: leftover db/redis
  // containers must not wave through a foreign process sitting on 3000, which
  // would otherwise surface as a raw compose bind error instead of the prompt.
  const ours = composePublishedPorts(composeFiles, project)
  const toCheck = REQUIRED_PORTS.filter((port) => !ours.has(port))
  if (toCheck.length < REQUIRED_PORTS.length) {
    const skipped = REQUIRED_PORTS.filter((port) => ours.has(port))
    p.log.step(`Existing Sim containers hold :${skipped.join(', :')} — compose will reconcile them`)
  }
  if (toCheck.length === 0) return
  const busy = await ensurePortsFree(toCheck)
  if (busy.length === 0) return
  throw new SetupError(`ports ${busy.map((port) => `:${port}`).join('/')} are in use`, [
    `free the ports, then re-run: ${theme.command('npx sim-setup')}`,
    `see what holds them: ${theme.command(`lsof -nP -iTCP:${busy.join(',')} -sTCP:LISTEN`)}`,
    `stop a container publishing them: ${theme.command('docker ps')}`,
    `compose files in play: ${composeFiles.join(', ')}`,
  ])
}

/** Runs the Compose wizard and returns the public origin the install is configured for. */
export async function runComposeMode(
  detection: Detection,
  quick: boolean,
  flagUrl?: string
): Promise<string> {
  await ensureDocker(true)
  const variant =
    SETUP_CONTEXT.kind === 'standalone' || quick
      ? 'prod'
      : await p.select({
          message: 'Which images?',
          options: [
            {
              value: 'prod',
              label: 'Published images',
              hint: 'pulls ghcr.io/simstudioai/* — fastest',
            },
            {
              value: 'local',
              label: 'Build from source',
              hint: 'builds docker/*.Dockerfile — for testing local changes',
            },
          ],
          initialValue: 'prod',
        })
  const composeFile =
    variant === 'prod' ? ensureProductionComposeFile() : path.join(ROOT, 'docker-compose.local.yml')

  const root = readEnvFile('root')
  const values = collectSecrets(root)
  const remove = new Set<string>()
  const configuredComposeProject = root.vars.get('COMPOSE_PROJECT_NAME')
  const recordedProject = activeComposeProject(composeFile)
  const activeProject = SETUP_CONTEXT.kind === 'standalone' ? recordedProject : null
  const { files: composeFiles, warnings: composeFileWarnings } = composeFileSet({
    baseFile: composeFile,
    dir: ROOT,
    recordedFiles: recordedProject?.files,
  })
  for (const warning of composeFileWarnings) p.log.warn(warning)
  if (!root.vars.get('COMPOSE_FILE')) {
    values.COMPOSE_FILE = composeFileEnvValue(
      composeFiles,
      ROOT,
      root.vars.get('COMPOSE_PATH_SEPARATOR') || undefined
    )
    p.log.step(
      `Saving COMPOSE_FILE=${values.COMPOSE_FILE} so plain docker compose uses these files`
    )
  }
  if (
    configuredComposeProject &&
    activeProject &&
    configuredComposeProject !== activeProject.name
  ) {
    throw new SetupError(
      `COMPOSE_PROJECT_NAME is ${configuredComposeProject}, but ${composeFile} is running as project ${activeProject.name}.`,
      ['stop the active project or restore its name in .env before running setup again']
    )
  }
  const composeProject =
    SETUP_CONTEXT.kind === 'standalone'
      ? (configuredComposeProject ??
        activeProject?.name ??
        (SETUP_CONTEXT.existing
          ? legacyComposeProjectName(ROOT)
          : standaloneComposeProjectName(ROOT)))
      : undefined
  if (composeProject && !configuredComposeProject) {
    values.COMPOSE_PROJECT_NAME = composeProject
  }
  const postgresPassword = composeFileRequiresPostgresPassword(composeFile)
    ? choosePostgresPassword(
        root.vars.get('POSTGRES_PASSWORD'),
        composeProject ?? composeProjectName(composeFile, ROOT)
      )
    : null
  if (postgresPassword) values.POSTGRES_PASSWORD = postgresPassword.value
  // Before the key is minted: a half-set override mints against one environment
  // and validates against the other, and warning afterwards is too late — the
  // bad key is already stored, and the next run offers to keep it.
  Object.assign(values, mothershipOverride())
  const copilotKey = await promptCopilotKey(root.vars.get('COPILOT_API_KEY'))
  if (copilotKey) values.COPILOT_API_KEY = copilotKey
  Object.assign(values, chatFlagValues(copilotKey, root.vars.get('COPILOT_API_KEY')))
  Object.assign(values, await promptLlmKeys(detection, !quick, 'compose'))
  const publicUrl = await resolvePublicUrl(flagUrl, quick, root.vars.get('NEXT_PUBLIC_APP_URL'))
  if (publicUrl) values.NEXT_PUBLIC_APP_URL = publicUrl
  else if (publicUrl === null) remove.add('NEXT_PUBLIC_APP_URL')
  const appUrl = publicUrl === undefined ? configuredAppUrl(root.vars) : (publicUrl ?? APP_URL)
  // Only a new install, so an existing one keeps the ports it publishes. Compose runs a URL exported
  // in the shell over the one in .env, so that is the address the listeners must serve.
  if (variant === 'prod' && !root.exists) {
    Object.assign(values, await newInstallPublishing(process.env.NEXT_PUBLIC_APP_URL || appUrl))
  }
  const stagedVars = new Map(root.vars)
  for (const [key, value] of Object.entries(values)) stagedVars.set(key, value)
  const embeddings = await promptKnowledgeEmbeddings(stagedVars, { deployment: 'compose' })
  if (embeddings) {
    stageCapabilitySetupTransition(stagedVars, values, remove, embeddings)
  }
  if (!quick) {
    const storage = await promptCapabilitySetup(STORAGE_SETUP, stagedVars, {
      deployment: 'compose',
    })
    stageCapabilitySetupTransition(stagedVars, values, remove, storage)
    stageCapabilitySetupTransition(
      stagedVars,
      values,
      remove,
      await promptSignInProviders(stagedVars, appUrl)
    )
    const email = await promptCapabilitySetup(EMAIL_SETUP, stagedVars, {
      deployment: 'compose',
    })
    stageCapabilitySetupTransition(stagedVars, values, remove, email)
    // Compose's app and realtime share this .env, so realtime's DISABLE_AUTH is the same key.
    const security = await promptSecurity(root.vars)
    stageCapabilitySetupTransition(stagedVars, values, remove, security.sim)
    stageCapabilitySetupTransition(stagedVars, values, remove, await promptUnlocks(root.vars))
  }
  // Only a new install: pinning an existing one that tracks latest could jump it past a release
  // it must stop at, which `update` checks for.
  if (variant === 'prod' && !root.exists) {
    // Compose runs a SIM_VERSION exported in the shell, so that is the release to pin.
    rejectEmptyExports(['SIM_VERSION'])
    const release = process.env.SIM_VERSION || (await fetchLatestRelease())
    if (release) {
      values.SIM_VERSION = release
      p.log.step(
        `Pinned SIM_VERSION=${release}; to upgrade, change SIM_VERSION in .env and run npx sim-setup update`
      )
    } else {
      p.log.warn(
        'Could not look up the newest release on GitHub, so the images track latest. Set SIM_VERSION in .env to pin one.'
      )
    }
  }
  if (!root.vars.get('LOG_LEVEL')) {
    values.LOG_LEVEL = 'INFO'
    p.log.step(
      'Set LOG_LEVEL=INFO (production containers default to ERROR, which hides startup problems)'
    )
  }
  for (const key of Object.keys(values)) remove.delete(key)
  reconcileEnvValues('root', [...remove], values)
  p.log.step('Wrote .env (compose reads it for variable substitution)')
  if (postgresPassword) {
    reportPostgresPasswordChoice(postgresPassword, {
      compose: composeCommand(composeFiles, composeProject),
      user: postgresUser(root.vars.get('POSTGRES_USER')),
      envPath: root.path,
    })
  }

  const validation = spawnSync('docker', composeArgs(composeFiles, composeProject, 'config'), {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (validation.status !== 0) {
    throw new SetupError(
      `docker compose config failed: ${validation.stderr.trim() || validation.stdout.trim()}`
    )
  }

  await ensureComposePortsFree(composeFiles, composeProject)

  const command = composeCommand(composeFiles, composeProject)
  p.log.step(`Running ${command} up -d`)
  const result = spawnSync('docker', composeArgs(composeFiles, composeProject, 'up', '-d'), {
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    throw new SetupError(`docker compose exited with ${result.status}.`, [
      `inspect what failed: ${theme.command(`${command} logs --tail 50`)}`,
      `container status: ${theme.command(`${command} ps`)}`,
      `clean slate: ${theme.command(`${command} down`)} then re-run the wizard`,
    ])
  }

  const spin = p.spinner()
  spin.start('Waiting for Sim to come up (first run pulls images and migrates)…')
  const appHealthy = await waitFor(() => httpHealth(`${APP_URL}/api/health`), 300_000, 3000)
  const realtimeHealthy =
    appHealthy && (await waitFor(() => httpHealth('http://localhost:3002/health'), 60_000, 2000))
  if (!appHealthy || !realtimeHealthy) {
    spin.stop(`${glyph.fail} services did not become healthy`)
    throw new SetupError(
      `${!appHealthy ? 'the app (:3000)' : 'realtime (:3002)'} never answered its health check.`,
      [
        `follow the logs: ${theme.command(`${command} logs -f`)}`,
        `first boots on slow disks can exceed the wait — if containers are still starting, just wait and open ${signupUrl(appUrl)}`,
      ]
    )
  }
  spin.stop('App and realtime are healthy')
  return appUrl
}
