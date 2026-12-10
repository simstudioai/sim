import type { DeploymentSettingKeyFor } from '@sim/deployment-config/deployment-settings'
import { isTruthyEnv } from '@sim/utils/coerce'
import { stripTrailingSlashes } from '@sim/utils/string'
import { z } from 'zod'

/** Every deployment setting realtime reads; the type fails when the registry gains or drops one. */
const deploymentSettings = {
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string({ error: 'REDIS_URL is required' }).url()
  ),
  BETTER_AUTH_SECRET: z.string().min(32),
  INTERNAL_API_SECRET: z.string().min(32),
  NEXT_PUBLIC_APP_URL: z.string().url(),
  /** Comma-separated public origins admitted besides NEXT_PUBLIC_APP_URL, shared with the app. */
  TRUSTED_ORIGINS: z.string().optional(),
} satisfies Record<DeploymentSettingKeyFor<'realtime'>, z.ZodType>

const EnvSchema = z.object({
  ...deploymentSettings,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL_REALTIME: z.string().url().optional(),
  DATABASE_REPLICA_URL_REALTIME: z.string().url().optional(),
  /** Deprecated name for TRUSTED_ORIGINS; both are read. */
  ALLOWED_ORIGINS: z.string().optional(),
  PORT: z.coerce.number().int().positive().default(3002),
  SIM_DB_ROLE: z.enum(['web', 'trigger', 'realtime']).optional(),
  DISABLE_AUTH: z.string().optional().transform(isTruthyEnv),
})

function parseEnv() {
  const parsed = EnvSchema.safeParse(process.env)
  if (!parsed.success) {
    const formatted = z.treeifyError(parsed.error)
    throw new Error(`Invalid realtime server environment: ${JSON.stringify(formatted, null, 2)}`)
  }
  return parsed.data
}

export const env = parseEnv()

export const isProd = env.NODE_ENV === 'production'

let appHostname = ''
try {
  appHostname = new URL(env.NEXT_PUBLIC_APP_URL).hostname
} catch {}
const isHosted = appHostname === 'sim.ai' || appHostname.endsWith('.sim.ai')

export const isAuthDisabled = env.DISABLE_AUTH === true && !isHosted

/** `NEXT_PUBLIC_APP_URL` without trailing slashes, the form the app uses and browsers send as `Origin`. */
export function getBaseUrl(): string {
  return stripTrailingSlashes(env.NEXT_PUBLIC_APP_URL.trim())
}
