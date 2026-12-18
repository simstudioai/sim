import { existsSync, readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import {
  deploymentSettingKeys,
  isGeneratedSetting,
  requiredDeploymentSettingKeys,
} from '@sim/deployment-config/deployment-settings'
import {
  ASYNC_JOBS_CAPABILITY,
  EMAIL_CAPABILITY,
  EnvCapabilityConfigurationError,
  getRedisConfigurationError,
  hasEnvCapabilityValue,
  inspectCapability,
  inspectOAuthClientCapability,
  OAUTH_CLIENT_CAPABILITIES,
  OCR_CAPABILITY,
  requireCapability,
  SANDBOX_CAPABILITY,
  STORAGE_CAPABILITY,
} from '@sim/deployment-config/env-capabilities'
import { REGISTRATION_MODES, resolveRegistrationMode } from '@sim/deployment-config/registration'
import { isLoopbackHostname } from '@sim/security/hostnames'
import { isTruthyEnv } from '@sim/utils/coerce'
import { toRecordOrNull } from '@sim/utils/object'
import { isSimHostedHostname } from '@sim/utils/site'
import { getSetupCommand } from './capability-config'
import { composeFileRequiresPostgresPassword } from './compose-database'
import { listComposeProjects } from './compose-project'
import { SETUP_CONTEXT } from './context'
import { portOpen } from './detect'
import {
  type EnvFile,
  type EnvTarget,
  envValueRefusal,
  generateSecret,
  HEX_SECRET_KEYS,
  holdsReference,
  isPlaceholder,
  isSecretKey,
  isShortSecret,
  isUsableSecret,
  ROOT,
  readEnvFile,
  reconcileEnvValues,
  SHARED_KEYS,
  secretRequirement,
  settingValueProblem,
  writeEnvValues,
} from './env-files'
import { httpHealth, pgProbe, redisPing, selfCheckReport } from './probes'
import { INERT_BROWSER_FLAGS, LOGIN_PROVIDERS } from './twins'

/**
 * Whether `key` holds the same thing in both files. Parsed values hide the one
 * difference that matters for `$`: `${VAR}` expands while `"\${VAR}"` does not.
 */
function sameEnvValue(a: EnvFile, b: EnvFile, key: string): boolean {
  if (a.vars.get(key) !== b.vars.get(key)) return false
  if (!holdsReference(a, key) && !holdsReference(b, key)) return true
  return a.verbatim.get(key) === b.verbatim.get(key)
}

/**
 * Why doctor cannot copy `key` out of `file` for the user, or `undefined` when it can. A copied
 * reference can resolve differently in another file, and copied as a literal it stops expanding.
 */
function mirrorBlocker(file: EnvFile, key: string, value: string): string | undefined {
  if (holdsReference(file, key)) {
    return 'it contains a $ reference, so copy it and the variables it uses by hand'
  }
  const refusal = envValueRefusal(value)
  return refusal && `${refusal}, so copy it by hand`
}

export type CheckGroup = 'files' | 'schema' | 'consistency' | 'coherence' | 'live'
type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip'

export interface Finding {
  group: CheckGroup
  status: CheckStatus
  message: string
  fix?: string
  autofix?: () => void
}

/**
 * Which env-file topology this install uses. Compose mode writes a single root
 * `.env` (that's what `docker-compose.*.yml` reads via `env_file`), dev mode
 * writes the three per-app files. Checking for the wrong one reports a healthy
 * install as broken, so the layout is derived and every check consults it.
 */
type EnvLayout = 'split' | 'root' | 'none'

export interface CheckContext {
  env: Record<EnvTarget, EnvFile>
  layout: EnvLayout
  /** The file holding app configuration for this layout — what coherence reads. */
  primary: EnvFile
  live: boolean
  /**
   * The production Compose file, when this root-layout install runs it. Only
   * that file requires `POSTGRES_PASSWORD` and runs the cron service.
   */
  composeFile?: string
}

/** Split wins when both exist: the per-app files are what a dev run actually loads. */
function detectLayout(env: Record<EnvTarget, EnvFile>): EnvLayout {
  if (env.sim.exists || env.realtime.exists || env.db.exists) return 'split'
  return env.root.exists ? 'root' : 'none'
}

/** Targets whose files this layout expects to exist. */
function layoutTargets(layout: EnvLayout): EnvTarget[] {
  if (layout === 'split') return ['sim', 'realtime', 'db']
  return layout === 'root' ? ['root'] : []
}

export function loadCheckContext(live: boolean): CheckContext {
  const env = {
    sim: readEnvFile('sim'),
    realtime: readEnvFile('realtime'),
    db: readEnvFile('db'),
    root: readEnvFile('root'),
  }
  const layout = detectLayout(env)
  const composeFile = layout === 'root' ? productionComposeFileInUse() : undefined
  return {
    env,
    layout,
    primary: layout === 'root' ? env.root : env.sim,
    live,
    ...(composeFile ? { composeFile } : {}),
  }
}

/**
 * The production Compose file when this install runs it. A standalone install
 * only ever runs that file; a source checkout always has it on disk but may run
 * `docker-compose.local.yml` instead, so there it counts only when Docker
 * recorded it for a project.
 */
function productionComposeFileInUse(): string | undefined {
  const file = path.join(ROOT, 'docker-compose.prod.yml')
  if (!existsSync(file)) return undefined
  if (SETUP_CONTEXT.kind === 'standalone') return file
  const target = path.resolve(file)
  const recorded = listComposeProjects().some((project) =>
    project.files.some((entry) => path.resolve(entry) === target)
  )
  return recorded ? file : undefined
}

export const REQUIRED_APP_KEYS = requiredDeploymentSettingKeys('app')

/** Required secrets only the production Compose file requires in `.env`; the local file does not. */
const LOCAL_COMPOSE_DEFAULTED_KEYS: ReadonlySet<string> = new Set([
  'API_ENCRYPTION_KEY',
  'CRON_SECRET',
])

const REQUIRED_KEYS: Partial<Record<EnvTarget, readonly string[]>> = {
  sim: REQUIRED_APP_KEYS,
  realtime: requiredDeploymentSettingKeys('realtime'),
  db: requiredDeploymentSettingKeys('db'),
  // Compose's single root .env only carries the secrets that have no safe
  // interpolation default in docker-compose.*.yml. DATABASE_URL and
  // NEXT_PUBLIC_APP_URL are supplied by `${VAR:-default}` there, so requiring
  // them here would fail a healthy compose install that never wrote them.
  root: deploymentSettingKeys(
    (setting) =>
      setting.required &&
      isGeneratedSetting(setting) &&
      !LOCAL_COMPOSE_DEFAULTED_KEYS.has(setting.key)
  ),
}

/** Required keys for `target`, including those only the production Compose file needs. */
function requiredKeys(ctx: CheckContext, target: EnvTarget): readonly string[] {
  const keys = REQUIRED_KEYS[target] ?? []
  return target === 'root' && ctx.composeFile ? [...keys, ...LOCAL_COMPOSE_DEFAULTED_KEYS] : keys
}

/** How to apply a missing key once doctor generates it, when recreating containers matters. */
function missingKeyFollowUp(ctx: CheckContext, key: string): string | undefined {
  if (!LOCAL_COMPOSE_DEFAULTED_KEYS.has(key) || !ctx.composeFile) return undefined
  const containers =
    key === 'CRON_SECRET' && /^ {2}cron:/m.test(readFileSync(ctx.composeFile, 'utf8'))
      ? 'the app and cron containers'
      : 'the app container'
  return `doctor --fix generates it; then run npx sim-setup restart to recreate ${containers}`
}

function rel(file: EnvFile): string {
  return `${file.target === 'root' ? '' : file.target === 'db' ? 'packages/db/' : `apps/${file.target}/`}.env`
}

function checkFiles(ctx: CheckContext): Finding[] {
  if (ctx.layout === 'none') {
    return [
      {
        group: 'files',
        status: 'fail',
        message: 'no env files found',
        fix: 'run: npx sim-setup',
      },
    ]
  }
  const findings: Finding[] = []
  for (const target of layoutTargets(ctx.layout)) {
    const file = ctx.env[target]
    if (file.exists) {
      findings.push({
        group: 'files',
        status: 'pass',
        message: `${rel(file)} exists`,
      })
      continue
    }
    const canSeed = target !== 'sim' && ctx.env.sim.exists
    findings.push({
      group: 'files',
      status: 'fail',
      message: `${rel(file)} is missing`,
      fix: canSeed
        ? `run doctor --fix to seed it from ${target === 'db' ? 'packages/db' : `apps/${target}`}/.env.example + apps/sim/.env`
        : 'run: npx sim-setup',
      autofix: canSeed
        ? () => {
            const keys = target === 'db' ? ['DATABASE_URL'] : [...SHARED_KEYS]
            const values: Record<string, string> = {}
            for (const key of keys) {
              const value = ctx.env.sim.vars.get(key)
              // Skip placeholders so seeding never copies an .env.example stub
              // into the new file (matches autofixForMissing).
              if (value && !isPlaceholder(value) && !mirrorBlocker(ctx.env.sim, key, value)) {
                values[key] = value
              }
            }
            writeEnvValues(target, values)
          }
        : undefined,
    })
  }
  return findings
}

function autofixForMissing(
  ctx: CheckContext,
  target: EnvTarget,
  key: string
): (() => void) | undefined {
  const simValue = ctx.env.sim.vars.get(key)
  if (
    target !== 'sim' &&
    (SHARED_KEYS as readonly string[]).includes(key) &&
    simValue &&
    !isPlaceholder(simValue)
  ) {
    // A generated secret would differ from the app's, so a value doctor can't copy gets no fix.
    if (mirrorBlocker(ctx.env.sim, key, simValue)) return undefined
    return () => writeEnvValues(target, { [key]: simValue })
  }
  if (isSecretKey(key)) {
    return () => writeEnvValues(target, { [key]: generateSecret() })
  }
  return undefined
}

/** Whether a database URL still carries the `.env.example` placeholder password. */
function hasPlaceholderPassword(dsn: string): boolean {
  try {
    return isPlaceholder(new URL(dsn).password)
  } catch {
    return false
  }
}

/**
 * An encryption key `.env` need not hold, such as `API_ENCRYPTION_KEY` for the local Compose file,
 * is still rejected by the app when it is set but malformed, so a set value gets the same check. It may be a damaged
 * copy of the key existing data was encrypted with, so doctor reports it rather than replacing it.
 */
function checkOptionalHexKeys(
  file: EnvFile,
  required: readonly string[],
  production: boolean
): Finding[] {
  const findings: Finding[] = []
  for (const key of HEX_SECRET_KEYS) {
    const value = file.vars.get(key)
    if (required.includes(key) || !value || holdsReference(file, key)) continue
    if (isUsableSecret(key, value)) continue
    if (isPlaceholder(value)) {
      findings.push({
        group: 'schema',
        status: production ? 'fail' : 'warn',
        message: `${rel(file)}: ${key} still has the .env.example placeholder`,
        fix: 'doctor --fix sets a real value',
        autofix: () => writeEnvValues(file.target, { [key]: generateSecret() }),
      })
      continue
    }
    findings.push({
      group: 'schema',
      status: 'fail',
      message: `${rel(file)}: ${key} ${secretRequirement(key)}`,
      fix: `restore the key existing data was encrypted with, or, if there is none, set it to the output of \`openssl rand -hex 32\``,
    })
  }
  return findings
}

function checkSchema(ctx: CheckContext): Finding[] {
  const findings: Finding[] = []
  const production = process.env.NODE_ENV === 'production'
  for (const target of layoutTargets(ctx.layout)) {
    const file = ctx.env[target]
    if (!file.exists) continue
    const missing: string[] = []
    for (const key of requiredKeys(ctx, target)) {
      const value = file.vars.get(key)
      if (!value) {
        missing.push(key)
        findings.push({
          group: 'schema',
          status: 'fail',
          message: `${rel(file)}: ${key} is missing or empty`,
          fix:
            missingKeyFollowUp(ctx, key) ??
            (isSecretKey(key) ? 'doctor --fix generates it' : `set ${key} in ${rel(file)}`),
          autofix: autofixForMissing(ctx, target, key),
        })
        continue
      }
      if (holdsReference(file, key)) {
        findings.push({
          group: 'schema',
          status: 'skip',
          message: `${rel(file)}: ${key} is written as a reference; not checked`,
        })
        continue
      }
      const problem = settingValueProblem(key, value, file.vars)
      if (problem?.reason === 'placeholder') {
        // Same fix as a missing key: a shared secret is mirrored from the app, never regenerated.
        const autofix = isSecretKey(key) ? autofixForMissing(ctx, target, key) : undefined
        findings.push({
          group: 'schema',
          status: production ? 'fail' : 'warn',
          message: `${rel(file)}: ${key} still has the .env.example placeholder`,
          fix: autofix
            ? 'doctor --fix sets a real value'
            : `replace the placeholder in ${rel(file)}`,
          autofix,
        })
      } else if (problem?.reason === 'invalid secret') {
        findings.push({
          group: 'schema',
          status: 'fail',
          message: `${rel(file)}: ${key} ${secretRequirement(key)}`,
          fix: 'generate a new one with `openssl rand -hex 32` (rotating it invalidates existing sessions/encrypted data)',
        })
      } else if (problem?.reason === 'invalid URL') {
        findings.push({
          group: 'schema',
          status: 'fail',
          message: `${rel(file)}: ${key} is not a valid URL (${value})`,
          fix: `correct ${key} in ${rel(file)}`,
        })
      } else if (problem?.reason === 'invalid Redis configuration') {
        findings.push({
          group: 'schema',
          status: 'fail',
          message: `${rel(file)}: ${problem.detail}`,
          fix: `correct the Redis settings in ${rel(file)}`,
        })
      } else if (isShortSecret(key, value)) {
        findings.push({
          group: 'schema',
          status: 'warn',
          message: `${rel(file)}: ${key} is shorter than 32 characters; the app accepts it, but it is easier to guess`,
          fix: 'replace it with the output of `openssl rand -hex 32`',
        })
      }
    }
    if (target === 'sim' || target === 'root') {
      findings.push(...checkOptionalHexKeys(file, requiredKeys(ctx, target), production))
    }
    if (target === 'root') findings.push(...checkPostgresPassword(ctx))
    if (missing.length === 0 && findings.every((f) => !f.message.startsWith(rel(file)))) {
      findings.push({
        group: 'schema',
        status: 'pass',
        message: `${rel(file)}: required keys valid`,
      })
    }
  }
  return findings
}

/**
 * The production Compose file refuses to start without `POSTGRES_PASSWORD`. It
 * must match the password the data volume was created with, so doctor never
 * invents one: `sim-setup start` picks the right value for the volume.
 */
function checkPostgresPassword(ctx: CheckContext): Finding[] {
  if (!ctx.composeFile || !composeFileRequiresPostgresPassword(ctx.composeFile)) return []
  if (ctx.env.root.vars.get('POSTGRES_PASSWORD') || process.env.POSTGRES_PASSWORD) return []
  return [
    {
      group: 'schema',
      status: 'fail',
      message: `.env: POSTGRES_PASSWORD is missing — ${path.basename(ctx.composeFile)} will not start without it`,
      fix: 'run: npx sim-setup start (it writes the password matching your database volume)',
    },
  ]
}

/**
 * The browser finds realtime from `NEXT_PUBLIC_SOCKET_URL`, else from the page
 * origin when that origin is not loopback (`getSocketUrl` in the app). A page
 * served straight from the app's :3000 then looks for realtime on :3000, where
 * nothing answers; a proxied origin works when the proxy routes `/socket.io`.
 */
function checkSocketUrl(vars: ReadonlyMap<string, string>): Finding[] {
  const appUrl = vars.get('NEXT_PUBLIC_APP_URL')
  // The browser trims the override and ignores it when blank, as getSocketUrl does.
  if (!appUrl || vars.get('NEXT_PUBLIC_SOCKET_URL')?.trim()) return []
  let origin: URL
  try {
    origin = new URL(appUrl)
  } catch {
    return []
  }
  if (isLoopbackHostname(origin.hostname) || origin.port !== '3000') return []
  return [
    {
      group: 'coherence',
      status: 'warn',
      message:
        'NEXT_PUBLIC_APP_URL serves the app directly on :3000 but NEXT_PUBLIC_SOCKET_URL is unset — the browser looks for realtime on :3000 instead of :3002',
      fix: `set NEXT_PUBLIC_SOCKET_URL=${origin.protocol}//${origin.hostname}:3002, or serve Sim behind a reverse proxy that routes /socket.io to realtime :3002`,
    },
  ]
}

function checkConsistency(ctx: CheckContext): Finding[] {
  // Consistency is about the same key agreeing across files; a single root
  // file has nothing to disagree with.
  if (ctx.layout !== 'split') {
    return ctx.layout === 'root'
      ? [
          {
            group: 'consistency',
            status: 'skip',
            message: 'single .env — nothing to mirror',
          },
        ]
      : []
  }
  const findings: Finding[] = []
  const { sim, realtime, db } = ctx.env
  if (sim.exists && realtime.exists) {
    for (const key of SHARED_KEYS) {
      const simValue = sim.vars.get(key)
      const realtimeValue = realtime.vars.get(key)
      // The app's own placeholder is fixed by the schema check; mirroring it would copy it.
      if (!simValue || !realtimeValue || isPlaceholder(simValue)) continue
      if (!sameEnvValue(sim, realtime, key)) {
        const blocker = mirrorBlocker(sim, key, simValue)
        findings.push({
          group: 'consistency',
          status: 'fail',
          message: `${key} differs between apps/sim/.env and apps/realtime/.env`,
          fix: blocker
            ? `mirror the apps/sim/.env value: ${blocker}`
            : 'doctor --fix mirrors the apps/sim/.env value',
          autofix: blocker ? undefined : () => writeEnvValues('realtime', { [key]: simValue }),
        })
      }
    }
  }
  if (sim.exists && db.exists) {
    const simDsn = sim.vars.get('DATABASE_URL')
    const dbDsn = db.vars.get('DATABASE_URL')
    if (simDsn && dbDsn && !sameEnvValue(sim, db, 'DATABASE_URL')) {
      const blocker = hasPlaceholderPassword(simDsn)
        ? 'its password is still the .env.example placeholder, so set the real one first'
        : mirrorBlocker(sim, 'DATABASE_URL', simDsn)
      findings.push({
        group: 'consistency',
        status: 'fail',
        message:
          'DATABASE_URL differs between apps/sim/.env and packages/db/.env — migrations would hit a different database',
        fix: blocker
          ? `mirror the apps/sim/.env value: ${blocker}`
          : 'doctor --fix mirrors the apps/sim/.env value',
        autofix: blocker ? undefined : () => writeEnvValues('db', { DATABASE_URL: simDsn }),
      })
    }
  }
  if (findings.length === 0) {
    findings.push({
      group: 'consistency',
      status: 'pass',
      message: 'shared env subset is in sync across files',
    })
  }
  return findings
}

function checkCoherence(ctx: CheckContext): Finding[] {
  const findings: Finding[] = []
  const sim = ctx.primary
  if (!sim.exists) return findings
  const capabilityChecks = [
    {
      command: getSetupCommand(ASYNC_JOBS_CAPABILITY.id),
      resolve: () => requireCapability(ASYNC_JOBS_CAPABILITY, sim.vars),
    },
    {
      command: getSetupCommand(SANDBOX_CAPABILITY.id),
      resolve: () => {
        const inspection = inspectCapability(SANDBOX_CAPABILITY, sim.vars)
        if (inspection.error) throw inspection.error
        return inspection
      },
    },
    {
      command: getSetupCommand(OCR_CAPABILITY.id),
      resolve: () => requireCapability(OCR_CAPABILITY, sim.vars),
    },
  ]
  for (const check of capabilityChecks) {
    try {
      check.resolve()
    } catch (error) {
      if (!(error instanceof EnvCapabilityConfigurationError)) throw error
      findings.push({
        group: 'coherence',
        status: 'fail',
        message: error.message,
        fix: check.command,
      })
    }
  }
  const appUrl = sim.vars.get('NEXT_PUBLIC_APP_URL')
  if (appUrl) {
    try {
      const host = new URL(appUrl).hostname
      if (isSimHostedHostname(host)) {
        findings.push({
          group: 'coherence',
          status: 'warn',
          message: `NEXT_PUBLIC_APP_URL points at ${host} — this flips isHosted=true and disables self-host overrides`,
          fix: 'use your own domain or http://localhost:3000',
        })
      }
    } catch {
      // schema group already reports the invalid URL
    }
  }
  try {
    const storage = requireCapability(STORAGE_CAPABILITY, sim.vars)
    if (storage.providerId === 's3' && !sim.vars.get('S3_EXECUTION_FILES_BUCKET_NAME')?.trim()) {
      findings.push({
        group: 'coherence',
        status: 'warn',
        message:
          'S3_EXECUTION_FILES_BUCKET_NAME is unset, so workflow execution files go to a bucket named sim-execution-files; on AWS that name belongs to another account, and elsewhere it must already exist',
        fix: 'set S3_EXECUTION_FILES_BUCKET_NAME to a second bucket of yours',
      })
    }
  } catch (error) {
    if (!(error instanceof EnvCapabilityConfigurationError)) throw error
    findings.push({
      group: 'coherence',
      status: 'fail',
      message: error.message,
      fix: getSetupCommand(STORAGE_CAPABILITY.id),
    })
  }
  findings.push(...checkRegistrationMode(sim))

  for (const { server, client } of INERT_BROWSER_FLAGS) {
    const clientValue = sim.vars.get(client)
    if (clientValue === undefined) continue
    const needsServer =
      server !== undefined && isTruthyEnv(clientValue) && sim.vars.get(server) === undefined
    findings.push({
      group: 'coherence',
      status: 'warn',
      message: `${client} is set but no longer does anything — the browser reads this from the server`,
      fix: needsServer ? `set ${server}=${clientValue} and remove ${client}` : `remove ${client}`,
    })
  }

  const disableAuth = sim.vars.get('DISABLE_AUTH')
  if (
    isTruthyEnv(disableAuth) &&
    ctx.env.realtime.exists &&
    !isTruthyEnv(ctx.env.realtime.vars.get('DISABLE_AUTH'))
  ) {
    findings.push({
      group: 'coherence',
      status: 'fail',
      message:
        'DISABLE_AUTH is on in apps/sim/.env but not apps/realtime/.env — realtime still enforces auth, so the canvas breaks silently',
      fix: 'doctor --fix mirrors it into apps/realtime/.env',
      autofix: () => writeEnvValues('realtime', { DISABLE_AUTH: disableAuth as string }),
    })
  }
  if (
    !isTruthyEnv(disableAuth) &&
    ctx.env.realtime.exists &&
    isTruthyEnv(ctx.env.realtime.vars.get('DISABLE_AUTH'))
  ) {
    findings.push({
      group: 'coherence',
      status: 'fail',
      message:
        'DISABLE_AUTH is on in apps/realtime/.env but not apps/sim/.env — realtime admits anonymous sockets to an app that requires sign-in',
      fix: 'doctor --fix removes it from apps/realtime/.env',
      autofix: () => reconcileEnvValues('realtime', ['DISABLE_AUTH'], {}),
    })
  }

  const email = inspectCapability(EMAIL_CAPABILITY, sim.vars)
  const emailConfigured = email.configured
  if (email.error) {
    findings.push({
      group: 'coherence',
      status: 'fail',
      message: email.error.message,
      fix: getSetupCommand(EMAIL_CAPABILITY.id),
    })
  }
  if (isTruthyEnv(sim.vars.get('EMAIL_VERIFICATION_ENABLED')) && !emailConfigured) {
    findings.push({
      group: 'coherence',
      status: 'fail',
      message:
        'EMAIL_VERIFICATION_ENABLED is on but no mail provider is configured — the app must bypass verification to avoid locking out new users',
      fix: `${getSetupCommand(EMAIL_CAPABILITY.id)}, or turn verification off`,
    })
  }

  for (const [providerId, fields] of Object.entries(OAUTH_CLIENT_CAPABILITIES)) {
    const oauth = inspectOAuthClientCapability(providerId, sim.vars)
    const configured = fields.some((key) => hasEnvCapabilityValue(sim.vars, key))
    const message =
      oauth.unavailableReason && configured
        ? oauth.unavailableReason
        : oauth.state === 'partial' || oauth.state === 'invalid'
          ? `${providerId} OAuth is partially configured — missing ${oauth.missingFields.join(', ')}`
          : null
    if (!message) continue
    findings.push({ group: 'coherence', status: 'fail', message, fix: oauth.setupCommand })
  }

  const featureRules: Array<{
    flag: string
    needs: string[]
    label: string
  }> = [
    {
      flag: 'BILLING_ENABLED',
      needs: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      label: 'billing',
    },
  ]
  for (const rule of featureRules) {
    if (!isTruthyEnv(sim.vars.get(rule.flag))) continue
    const missing = rule.needs.filter((key) => !sim.vars.get(key)?.trim())
    if (missing.length > 0) {
      findings.push({
        group: 'coherence',
        status: 'fail',
        message: `${rule.flag} is on but ${missing.join(', ')} is not set — ${rule.label} will fail at runtime`,
        fix: `set ${missing.join(', ')} or remove ${rule.flag}`,
      })
    }
  }
  if (
    Boolean(sim.vars.get('TURNSTILE_SECRET_KEY')) !==
    Boolean(sim.vars.get('NEXT_PUBLIC_TURNSTILE_SITE_KEY'))
  ) {
    findings.push({
      group: 'coherence',
      status: 'fail',
      message:
        'Turnstile is half-configured — TURNSTILE_SECRET_KEY and NEXT_PUBLIC_TURNSTILE_SITE_KEY must both be set',
      fix: 'set the missing Turnstile var or remove both',
    })
  }
  // A login provider whose credentials are an OAuth client capability was reported above.
  const capabilityFields = new Set<string>(Object.values(OAUTH_CLIENT_CAPABILITIES).flat())
  for (const provider of LOGIN_PROVIDERS) {
    if (capabilityFields.has(provider.idKey)) continue
    if (Boolean(sim.vars.get(provider.idKey)) !== Boolean(sim.vars.get(provider.secretKey))) {
      findings.push({
        group: 'coherence',
        status: 'fail',
        message: `${provider.label} login is half-configured — ${provider.idKey} and ${provider.secretKey} must both be set`,
        fix: 'set the missing credential or remove both',
      })
    }
  }

  findings.push(...checkSocketUrl(sim.vars))

  if (findings.length === 0) {
    findings.push({
      group: 'coherence',
      status: 'pass',
      message: 'no conflicting settings',
    })
  }
  return findings
}

/**
 * Validates `REGISTRATION_MODE` and points the variables it replaced at their
 * equivalent, using the same resolver the app runs so doctor and the server
 * cannot disagree about what a file means.
 */
function checkRegistrationMode(sim: EnvFile): Finding[] {
  const { mode, warnings } = resolveRegistrationMode((name) => sim.vars.get(name))
  const findings: Finding[] = []
  for (const warning of warnings) {
    if (warning.code === 'invalid-mode') {
      findings.push({
        group: 'coherence',
        status: 'fail',
        message: `REGISTRATION_MODE="${warning.details.value}" is not a recognized value — the app closes self-serve registration until it is corrected`,
        fix: `set REGISTRATION_MODE to one of ${REGISTRATION_MODES.join(', ')}`,
      })
    } else if (warning.code === 'deprecated-variables') {
      const names = warning.details.variables.join(', ')
      findings.push({
        group: 'coherence',
        status: 'warn',
        message: `deprecated registration variables are set (${names}) — REGISTRATION_MODE replaces them`,
        fix: `set REGISTRATION_MODE=${mode} and remove ${names}`,
      })
    } else {
      findings.push({
        group: 'coherence',
        status: 'warn',
        message: `REGISTRATION_MODE=${warning.details.configured} resolves to ${mode} because deprecated registration variables are more restrictive`,
        fix: `set REGISTRATION_MODE=${mode} and remove the deprecated variables, or remove them to keep ${warning.details.configured}`,
      })
    }
  }
  return findings
}

/** How to apply pending migrations: Compose runs them in its `migrations` service. */
function migrateFix(compose: boolean): string {
  return compose
    ? 'the migrations service applies them: run npx sim-setup start, then npx sim-setup logs if it fails'
    : 'cd packages/db && bun run db:migrate'
}

async function checkDatabase(
  sim: EnvFile,
  compose: boolean,
  { judgeMigrations }: { judgeMigrations: boolean }
): Promise<Finding[]> {
  const findings: Finding[] = []
  const dsn = sim.vars.get('DATABASE_URL')
  // A Compose install's DATABASE_URL comes from the service definition, not the root .env.
  if (!dsn && sim.target === 'root') {
    return [{ group: 'live', status: 'skip', message: 'database: DATABASE_URL is set by Compose' }]
  }
  if (holdsReference(sim, 'DATABASE_URL')) {
    return [
      {
        group: 'live',
        status: 'skip',
        message: 'database: DATABASE_URL is written as a reference; not probed',
      },
    ]
  }
  const dsnPassword = (() => {
    try {
      return dsn ? new URL(dsn).password : null
    } catch {
      return null
    }
  })()
  if (dsn && dsnPassword !== null && !isPlaceholder(dsnPassword)) {
    const probe = await pgProbe(dsn)
    if (!probe.ok) {
      findings.push({
        group: 'live',
        status: 'fail',
        message: `database unreachable: ${probe.error}`,
        fix: 'start Postgres (npx sim-setup can manage a pgvector container) or fix DATABASE_URL',
      })
    } else {
      findings.push({
        group: 'live',
        status: 'pass',
        message: 'database reachable',
      })
      if (!probe.pgvectorAvailable) {
        findings.push({
          group: 'live',
          status: 'fail',
          message: 'pgvector extension is not available on this Postgres',
          fix: 'use the pgvector/pgvector:pg17 image or install the extension',
        })
      }
      if (judgeMigrations) {
        const { applied, journal } = probe.migrations ?? {
          applied: null,
          journal: null,
        }
        if (applied === null) {
          findings.push({
            group: 'live',
            status: 'fail',
            message: 'migrations have never run on this database',
            fix: migrateFix(compose),
          })
        } else if (journal !== null && applied < journal) {
          findings.push({
            group: 'live',
            status: 'warn',
            message: `database has ${applied}/${journal} migrations applied`,
            fix: migrateFix(compose),
          })
        } else {
          findings.push({
            group: 'live',
            status: 'pass',
            message:
              journal === null
                ? `database has ${applied} migrations applied`
                : `migrations up to date (${applied})`,
          })
        }
      }
    }
  } else {
    findings.push({
      group: 'live',
      status: 'skip',
      message: 'database: DATABASE_URL not usable yet',
    })
  }

  return findings
}

async function checkRedis(sim: EnvFile): Promise<Finding[]> {
  // With no env file yet the files check already reports it; a Redis failure would only repeat it.
  if (!sim.exists) {
    return [{ group: 'live', status: 'skip', message: 'redis: no env file yet' }]
  }
  const redisUrl = sim.vars.get('REDIS_URL')
  // A Compose install's REDIS_URL comes from the service definition, not the root .env.
  if (!redisUrl && sim.target === 'root') {
    return [{ group: 'live', status: 'skip', message: 'redis: REDIS_URL is set by Compose' }]
  }
  if (holdsReference(sim, 'REDIS_URL')) {
    return [
      {
        group: 'live',
        status: 'skip',
        message: 'redis: REDIS_URL is written as a reference; not probed',
      },
    ]
  }
  if (!redisUrl || getRedisConfigurationError(sim.vars)) {
    return [
      {
        group: 'live',
        status: 'fail',
        message: 'redis: REDIS_URL is missing or invalid',
        fix: 'set REDIS_URL to a reachable redis:// or rediss:// URL (npx sim-setup can manage a Redis container)',
      },
    ]
  }
  const ping = await redisPing(redisUrl)
  return [
    ping.ok
      ? { group: 'live', status: 'pass', message: 'redis reachable' }
      : {
          group: 'live',
          status: 'fail',
          message: `redis unreachable: ${ping.error}`,
          fix: 'start Redis (npx sim-setup can manage a Redis container) or fix REDIS_URL',
        },
  ]
}

/** Whether a `SIM_*_PUBLISH` value binds one specific non-loopback address, which `portOpen` cannot see. */
function publishesElsewhere(publish: string | undefined): boolean {
  const host = publish?.trim().split(':').slice(0, -1).join(':')
  return Boolean(host) && host !== '0.0.0.0' && host !== '127.0.0.1'
}

async function checkService(
  label: string,
  port: number,
  url: string,
  compose: boolean,
  publish?: string
): Promise<Finding[]> {
  if (!(await portOpen(port))) {
    const message = `${label}: not running on :${port}`
    return [
      compose && !publishesElsewhere(publish)
        ? { group: 'live', status: 'fail', message, fix: 'npx sim-setup start' }
        : { group: 'live', status: 'skip', message },
    ]
  }
  if (await httpHealth(url)) {
    return [
      {
        group: 'live',
        status: 'pass',
        message: `${label} healthy on :${port}`,
      },
    ]
  }
  return [
    {
      group: 'live',
      status: 'fail',
      message: `${label}: something is on :${port} but ${url} is not answering`,
      fix: compose
        ? `check the ${label} container logs: npx sim-setup logs`
        : 'check the dev server logs',
    },
  ]
}

/** The Docker bridge address Compose's `host-gateway` points at when the host does not report one. */
const DEFAULT_DOCKER_BRIDGE = '172.17.0.1'

/** The host's `docker0` IPv4 address, which `host.docker.internal` resolves to on Linux. */
function dockerBridgeAddress(): string {
  const bridge = networkInterfaces().docker0?.find((entry) => entry.family === 'IPv4')
  return bridge?.address ?? DEFAULT_DOCKER_BRIDGE
}

/**
 * Where doctor, running on the host, probes the Ollama a Compose app reaches
 * through `host.docker.internal` — a name the host itself usually cannot
 * resolve. Ollama may listen on loopback (Docker Desktop forwards to it) or,
 * as the setup advice recommends on Linux, only on the Docker bridge address.
 */
function hostOllamaUrls(ollamaUrl: string, compose: boolean): string[] {
  if (!compose) return [ollamaUrl]
  try {
    const url = new URL(ollamaUrl)
    if (url.hostname !== 'host.docker.internal') return [ollamaUrl]
    return ['localhost', dockerBridgeAddress()].map((host) => {
      url.hostname = host
      return url.toString()
    })
  } catch {
    return [ollamaUrl]
  }
}

/**
 * The Compose service a compose install's `OLLAMA_URL` names, such as `ollama`
 * from the bundled overlay. A single-label host other than `localhost` resolves
 * only on the Compose network, so the host cannot probe it.
 */
function composeServiceHost(ollamaUrl: string, compose: boolean): string | null {
  if (!compose) return null
  try {
    const { hostname } = new URL(ollamaUrl)
    return /^[a-z0-9_-]+$/i.test(hostname) && !isLoopbackHostname(hostname) ? hostname : null
  } catch {
    return null
  }
}

async function checkOllama(sim: EnvFile, compose: boolean): Promise<Finding[]> {
  const ollamaUrl = sim.vars.get('OLLAMA_URL')
  if (!ollamaUrl) return []
  const service = composeServiceHost(ollamaUrl, compose)
  if (service) {
    return [
      {
        group: 'live',
        status: 'skip',
        message: `ollama: OLLAMA_URL names the Compose service "${service}", reachable only inside the stack`,
      },
    ]
  }
  let reachable = false
  for (const probeUrl of hostOllamaUrls(ollamaUrl, compose)) {
    if (await httpHealth(`${probeUrl.replace(/\/$/, '')}/api/tags`)) {
      reachable = true
      break
    }
  }
  return [
    reachable
      ? { group: 'live', status: 'pass', message: 'ollama reachable' }
      : {
          group: 'live',
          status: 'warn',
          message: 'OLLAMA_URL is set but Ollama is not answering',
          fix: 'start Ollama or remove OLLAMA_URL',
        },
  ]
}

interface SelfCheckEntry {
  name: string
  status: string
  detail: string
}

/** The `checks` of a self-check report, or `null` when the body is not one. */
function readSelfChecks(body: unknown): SelfCheckEntry[] | null {
  const checks = toRecordOrNull(body)?.checks
  if (!Array.isArray(checks)) return null
  return checks.flatMap((entry) => {
    const check = toRecordOrNull(entry)
    return check &&
      typeof check.name === 'string' &&
      typeof check.status === 'string' &&
      typeof check.detail === 'string'
      ? [{ name: check.name, status: check.status, detail: check.detail }]
      : []
  })
}

interface SelfCheckOutcome {
  findings: Finding[]
  /** Checks the app ran, whose host probe would only repeat them from a worse vantage point. */
  covered: Set<string>
}

function selfCheckUnavailable(finding: Finding): SelfCheckOutcome {
  return { findings: [finding], covered: new Set() }
}

/**
 * The app's own self-check: the database, migrations, Redis and realtime as the app reaches them.
 * Doctor's probes see them from the host, which on Compose cannot reach the database. Sandboxes are
 * left out, because that check starts one.
 */
async function checkSelfCheck(ctx: CheckContext): Promise<SelfCheckOutcome> {
  const cronSecret = ctx.primary.vars.get('CRON_SECRET')
  if (!cronSecret || isPlaceholder(cronSecret)) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'skip',
      message: 'self-check: CRON_SECRET is not set',
    })
  }
  if (holdsReference(ctx.primary, 'CRON_SECRET')) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'skip',
      message: 'self-check: CRON_SECRET is written as a reference, so doctor cannot send it',
    })
  }
  if (!(await portOpen(3000))) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'skip',
      message: 'self-check: the app is not running',
    })
  }
  const report = await selfCheckReport(cronSecret)
  if (!report) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'warn',
      message: 'self-check: the app did not answer',
      fix: 'check the app logs',
    })
  }
  if (report.status === 401) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'warn',
      message: 'self-check: the app rejected CRON_SECRET',
      fix:
        ctx.layout === 'root'
          ? 'the running app has a different CRON_SECRET: npx sim-setup restart recreates it with the current value'
          : 'the running app has a different CRON_SECRET: restart it so it reads the current value',
    })
  }
  if (report.status === 404) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'skip',
      message: 'self-check: the running app predates it',
    })
  }
  const checks = readSelfChecks(report.body)
  if (!checks) {
    return selfCheckUnavailable({
      group: 'live',
      status: 'warn',
      message: `self-check: unexpected response (HTTP ${report.status})`,
    })
  }
  const covered = new Set(
    checks.filter((check) => check.status === 'pass').map((check) => check.name)
  )
  const problems: Finding[] = checks.flatMap((check) =>
    check.status === 'fail' || check.status === 'warn'
      ? [
          {
            group: 'live',
            status: check.status,
            message: `self-check ${check.name}: ${check.detail}`,
          },
        ]
      : []
  )
  if (problems.length > 0) return { findings: problems, covered }
  const passed = checks.filter((check) => check.status === 'pass').map((check) => check.name)
  return {
    findings: [
      { group: 'live', status: 'pass', message: `self-check passed (${passed.join(', ')})` },
    ],
    covered,
  }
}

/**
 * The app's self-check is the authority on migrations and Redis when it passes
 * them, so the host probe skips what it passed; a failing check keeps its host
 * probe for the fix. A database URL in the env file is always probed from the
 * host for pgvector, which the self-check does not test; Compose sets its own
 * and keeps the database off the host. The app and realtime are always probed
 * on their host ports, which browsers use while the app reaches realtime
 * internally. Independent probes run concurrently, and results are concatenated
 * in a fixed order so the report stays deterministic regardless of which probe
 * settles first.
 */
async function checkLive(ctx: CheckContext): Promise<Finding[]> {
  const sim = ctx.primary
  const compose = ctx.layout === 'root'
  const [selfCheck, app, ollama] = await Promise.all([
    checkSelfCheck(ctx),
    checkService(
      'app',
      3000,
      'http://localhost:3000/api/health',
      compose,
      sim.vars.get('SIM_APP_PUBLISH')
    ),
    checkOllama(sim, compose),
  ])
  const { covered } = selfCheck
  const [database, redis, realtime] = await Promise.all([
    checkDatabase(sim, compose, { judgeMigrations: !covered.has('migrations') }),
    covered.has('redis') ? [] : checkRedis(sim),
    checkService(
      'realtime',
      3002,
      'http://localhost:3002/health',
      compose,
      sim.vars.get('SIM_REALTIME_PUBLISH')
    ),
  ])
  return [...database, ...redis, ...app, ...realtime, ...ollama, ...selfCheck.findings]
}

export async function runChecks(ctx: CheckContext, groups?: CheckGroup[]): Promise<Finding[]> {
  const findings: Finding[] = [
    ...checkFiles(ctx),
    ...checkSchema(ctx),
    ...checkConsistency(ctx),
    ...checkCoherence(ctx),
  ]
  if (ctx.live) findings.push(...(await checkLive(ctx)))
  return groups ? findings.filter((f) => groups.includes(f.group)) : findings
}
