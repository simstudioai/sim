import type { DeploymentSettingKeyFor } from '@sim/deployment-config/deployment-settings'
import { getRedisConfigurationError } from '@sim/deployment-config/env-capabilities'
import { isHexEncryptionKey } from '@sim/security/encryption'
import { isFalsyEnv, isTruthyEnv } from '@sim/utils/coerce'
import { isSimHostedHostname } from '@sim/utils/site'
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
  /**
   * The app's key, which opens workflow secrets sealed at rest (`@sim/db/sealed-json`): every
   * workflow read opens them. A supplied key must be 64 hex characters; a missing one is allowed
   * only with `ENCRYPT_WORKFLOW_SECRETS` turned off.
   */
  ENCRYPTION_KEY: z.string().optional(),
  /** Comma-separated public origins admitted besides NEXT_PUBLIC_APP_URL, shared with the app. */
  TRUSTED_ORIGINS: z.string().optional(),
} satisfies Record<DeploymentSettingKeyFor<'realtime'>, z.ZodType>

const EnvSchema = z
  .object({
    ...deploymentSettings,
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** `false` turns workflow secret sealing off, as on the app; see `ENCRYPTION_KEY`. */
    ENCRYPT_WORKFLOW_SECRETS: z.string().optional(),
    DATABASE_URL_REALTIME: z.string().url().optional(),
    DATABASE_REPLICA_URL_REALTIME: z.string().url().optional(),
    /** Deprecated name for TRUSTED_ORIGINS; both are read. */
    ALLOWED_ORIGINS: z.string().optional(),
    PORT: z.coerce.number().int().positive().default(3002),
    SIM_DB_ROLE: z.enum(['web', 'trigger', 'realtime']).optional(),
    DISABLE_AUTH: z.string().optional().transform(isTruthyEnv),
    /** TLS server name for a `rediss://` REDIS_URL that targets an IP address, as the app uses. */
    REDIS_TLS_SERVERNAME: z.string().optional(),
    /** Local-development stand-in for a sim.ai hostname, as the app reads it; ignored in production. */
    NEXT_PUBLIC_FORCE_HOSTED: z.string().optional().transform(isTruthyEnv),
  })
  .superRefine((values, ctx) => {
    const redisError = getRedisConfigurationError(values)
    if (redisError) ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: redisError })
    const keyIssue =
      values.ENCRYPTION_KEY !== undefined && !isHexEncryptionKey(values.ENCRYPTION_KEY)
        ? "ENCRYPTION_KEY must be the app's 64-hex-character key"
        : values.ENCRYPTION_KEY === undefined && !isFalsyEnv(values.ENCRYPT_WORKFLOW_SECRETS)
          ? "ENCRYPTION_KEY is required: realtime opens workflow secrets sealed with the app's key (ENCRYPT_WORKFLOW_SECRETS=false opts out of sealing; values already sealed still need the key)"
          : null
    if (keyIssue) ctx.addIssue({ code: 'custom', path: ['ENCRYPTION_KEY'], message: keyIssue })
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

const isHosted =
  (!isProd && env.NEXT_PUBLIC_FORCE_HOSTED) ||
  isSimHostedHostname(new URL(env.NEXT_PUBLIC_APP_URL).hostname)

export const isAuthDisabled = env.DISABLE_AUTH === true && !isHosted

/** `NEXT_PUBLIC_APP_URL` without trailing slashes, the form the app uses and browsers send as `Origin`. */
export function getBaseUrl(): string {
  return stripTrailingSlashes(env.NEXT_PUBLIC_APP_URL.trim())
}
