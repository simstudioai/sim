import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { truncate } from '@sim/utils/string'
import { EMAIL_SETUP, JOBS_SETUP, STORAGE_SETUP } from '../capability-config'
import {
  type EnvCapabilitySetupTransition,
  promptCapabilitySetup,
  stageCapabilitySetupTransition,
} from '../capability-setup'
import { resolveDatabase } from '../db'
import { type Detection, exposedManagedContainers, LOOPBACK_HOST } from '../detect'
import {
  ROOT,
  readEnvFile,
  reconcileEnvValues,
  SECRET_KEYS,
  SHARED_KEYS,
  writeEnvValues,
} from '../env-files'
import { SetupError } from '../errors'
import { pgProbe } from '../probes'
import * as p from '../prompter'
import { ensureRedis, resolveRedis } from '../redis'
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
import { APP_URL } from '../urls'

/**
 * A migrate failure on a never-migrated database means setup failed — abort.
 * On a database that already has applied migrations (a live but drifted dev
 * DB), the failure is surfaced and the user decides whether to continue.
 */
async function runMigrations(dsn: string): Promise<void> {
  const spin = p.spinner()
  spin.start('Running database migrations…')
  const result = spawnSync('bun', ['run', 'db:migrate'], {
    cwd: path.join(ROOT, 'packages/db'),
    encoding: 'utf8',
  })
  if (result.status === 0) {
    spin.stop('Migrations applied')
    return
  }
  spin.stop(`${glyph.fail} migrations failed`)
  const error = truncate(`${result.stdout}\n${result.stderr}`.trim(), 2000)
  const probe = await pgProbe(dsn)
  const applied = probe.ok ? (probe.migrations?.applied ?? 0) : 0
  if (applied === 0) {
    throw new SetupError(`db:migrate failed on a fresh database:\n${error}`, [
      `run it by hand to see the full output: ${theme.command('cd packages/db && bun run db:migrate')}`,
      'check DATABASE_URL points at the database you expect',
    ])
  }
  p.log.warn(
    `db:migrate failed, but this database already has ${applied} applied migrations — it may have schema drift (e.g. built with db:push).`
  )
  p.log.info(theme.muted(truncate(error, 600)))
  const proceed = await p.confirm({
    message: 'Continue setup without migrating? (doctor will keep flagging the drift)',
    initialValue: true,
  })
  if (!proceed) throw new Error(`aborted: db:migrate failed:\n${error}`)
}

export async function runDevMode(
  detection: Detection,
  quick: boolean
): Promise<{ startNow: boolean; script: string }> {
  const exposed = exposedManagedContainers(detection)
  if (exposed.length > 0) {
    p.log.warn(
      `${exposed.join(' and ')} ${exposed.length > 1 ? 'publish their ports' : 'publishes its port'} on every network interface (created by an earlier sim-setup). To keep ${exposed.length > 1 ? 'them' : 'it'} on ${LOOPBACK_HOST}, stop the app, run ${theme.command('npx sim-setup down')} (data is kept), then re-run ${theme.command('npx sim-setup')}.`
    )
  }
  const sim = readEnvFile('sim')
  const dsn = await resolveDatabase(detection, sim.vars.get('DATABASE_URL'))
  const secrets = collectSecrets(sim)

  const base: Record<string, string> = {
    DATABASE_URL: dsn,
    NEXT_PUBLIC_APP_URL: APP_URL,
    ...secrets,
  }
  writeEnvValues('sim', base)
  writeEnvValues(
    'realtime',
    Object.fromEntries(SHARED_KEYS.filter((key) => key in base).map((key) => [key, base[key]]))
  )
  writeEnvValues('db', { DATABASE_URL: dsn })
  p.log.step('Wrote apps/sim/.env, apps/realtime/.env, packages/db/.env (shared subset mirrored)')
  const notMirrored = SECRET_KEYS.filter((key) => SHARED_KEYS.includes(key) && !(key in base))
  if (notMirrored.length > 0) {
    p.log.warn(
      `Copy ${notMirrored.join(', ')}, and the variables it uses, from apps/sim/.env to apps/realtime/.env by hand.`
    )
  }
  await runMigrations(dsn)

  const simAfter = readEnvFile('sim')
  const values: Record<string, string> = {}
  const remove = new Set<string>()
  let realtimeAuth: EnvCapabilitySetupTransition | null = null
  // Before the key is minted: a half-set override mints against one environment
  // and validates against the other, and warning afterwards is too late — the
  // bad key is already stored, and the next run offers to keep it.
  Object.assign(values, mothershipOverride())
  const copilotKey = await promptCopilotKey(simAfter.vars.get('COPILOT_API_KEY'))
  if (copilotKey) values.COPILOT_API_KEY = copilotKey
  Object.assign(values, chatFlagValues(copilotKey, simAfter.vars.get('COPILOT_API_KEY')))
  Object.assign(values, await promptLlmKeys(detection, !quick, 'development'))

  // Redis is required: quick adopts or starts one with no questions, custom
  // walks the where-should-it-live ladder.
  const redisUrl = quick
    ? await ensureRedis(detection, simAfter.vars.get('REDIS_URL'))
    : await resolveRedis(detection, simAfter.vars.get('REDIS_URL'))
  values.REDIS_URL = redisUrl
  writeEnvValues('realtime', { REDIS_URL: redisUrl })

  const stagedVars = new Map(simAfter.vars)
  for (const [key, value] of Object.entries(values)) stagedVars.set(key, value)
  const embeddings = await promptKnowledgeEmbeddings(stagedVars, { deployment: 'development' })
  if (embeddings) {
    stageCapabilitySetupTransition(stagedVars, values, remove, embeddings)
  }

  if (!quick) {
    for (const setup of [JOBS_SETUP, STORAGE_SETUP, EMAIL_SETUP] as const) {
      const transition = await promptCapabilitySetup(setup, stagedVars, {
        deployment: 'development',
      })
      stageCapabilitySetupTransition(stagedVars, values, remove, transition)
    }
    stageCapabilitySetupTransition(
      stagedVars,
      values,
      remove,
      await promptSignInProviders(stagedVars, APP_URL)
    )
    const security = await promptSecurity(simAfter.vars)
    stageCapabilitySetupTransition(stagedVars, values, remove, security.sim)
    realtimeAuth = security.realtime
    stageCapabilitySetupTransition(stagedVars, values, remove, await promptUnlocks(simAfter.vars))
  }
  for (const key of Object.keys(values)) remove.delete(key)
  // Realtime must never be looser than the app: it turns auth back on before the app's file is
  // written, and off only after it, so a run stopped between the two writes stays safe.
  const realtimeTightens = realtimeAuth?.remove.includes('DISABLE_AUTH') ?? false
  if (realtimeAuth && realtimeTightens) {
    reconcileEnvValues('realtime', realtimeAuth.remove, realtimeAuth.values)
  }
  if (remove.size > 0 || Object.keys(values).length > 0) {
    reconcileEnvValues('sim', [...remove], values)
  }
  if (realtimeAuth && !realtimeTightens) {
    reconcileEnvValues('realtime', realtimeAuth.remove, realtimeAuth.values)
  }

  let script = 'dev:full'
  if (detection.specs.hostMemGb < 16) {
    script = await p.select({
      message: `Low RAM detected (${detection.specs.hostMemGb}GB) — which dev server?`,
      options: [
        {
          value: 'dev:full:capped',
          label: 'Capped heap (recommended)',
          hint: 'caps Node at 4GB — every integration still available',
        },
        {
          value: 'dev:full',
          label: 'Uncapped',
          hint: 'lets the dev server take what it needs (~4GB typical)',
        },
      ],
      initialValue: 'dev:full:capped',
    })
  }
  return {
    startNow: await p.confirm({
      message: `Start Sim now? (bun run ${script})`,
      initialValue: true,
    }),
    script,
  }
}
