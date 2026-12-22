/**
 * The settings a self-hosted deployment supplies itself: its database, Redis, public URL and
 * secrets. Setup derives its required, shared and generated key lists from here, realtime's
 * schema is typed against it, and `check:deployment-settings` holds the `.env` examples, the
 * production Compose file, the Helm schema and the docs to it.
 *
 * Data only, with no imports, so realtime and the published setup CLI can load it.
 */

type DeploymentSettingKind =
  /** An `http(s)` or `postgresql` URL. */
  | 'url'
  /** A `redis://` or `rediss://` URL, validated by the Redis capability. */
  | 'redisUrl'
  /** A random secret of at least 32 characters. */
  | 'secret'
  /** A 32-byte AES key written as 64 hex characters. */
  | 'hexKey'
  /** A comma-separated list. */
  | 'list'

/** The services that read a setting, by their setup env file. */
export type DeploymentSettingService = 'app' | 'realtime' | 'db'

export interface DeploymentSetting {
  key: string
  kind: DeploymentSettingKind
  services: readonly DeploymentSettingService[]
  /** Whether a deployment must set it: without it a service fails, or runs unsafely or partly. */
  required: boolean
}

/** In the order setup reports them. */
export const DEPLOYMENT_SETTINGS = [
  { key: 'DATABASE_URL', kind: 'url', services: ['app', 'realtime', 'db'], required: true },
  { key: 'BETTER_AUTH_SECRET', kind: 'secret', services: ['app', 'realtime'], required: true },
  { key: 'NEXT_PUBLIC_APP_URL', kind: 'url', services: ['app', 'realtime'], required: true },
  { key: 'ENCRYPTION_KEY', kind: 'hexKey', services: ['app', 'realtime'], required: true },
  { key: 'INTERNAL_API_SECRET', kind: 'secret', services: ['app', 'realtime'], required: true },
  { key: 'REDIS_URL', kind: 'redisUrl', services: ['app', 'realtime'], required: true },
  /** Encrypts stored Sim API keys; without it they are stored in plain text. */
  { key: 'API_ENCRYPTION_KEY', kind: 'hexKey', services: ['app'], required: true },
  /** Authenticates the scheduler against the job endpoints; without it no scheduled work runs. */
  { key: 'CRON_SECRET', kind: 'secret', services: ['app'], required: true },
  { key: 'TRUSTED_ORIGINS', kind: 'list', services: ['app', 'realtime'], required: false },
] as const satisfies readonly DeploymentSetting[]

export type DeploymentSettingKey = (typeof DEPLOYMENT_SETTINGS)[number]['key']

type KeyIfRead<Setting, Service> = Setting extends {
  key: infer Key
  services: readonly (infer Listed)[]
}
  ? Service extends Listed
    ? Key
    : never
  : never

/** The keys a service reads, required or not. */
export type DeploymentSettingKeyFor<Service extends DeploymentSettingService> = KeyIfRead<
  (typeof DEPLOYMENT_SETTINGS)[number],
  Service
>

/** Keys of the settings that match `predicate`, in registry order. */
export function deploymentSettingKeys(
  predicate: (setting: DeploymentSetting) => boolean
): DeploymentSettingKey[] {
  return DEPLOYMENT_SETTINGS.filter(predicate).map((setting) => setting.key)
}

/** Keys a service refuses to work without, in registry order. */
export function requiredDeploymentSettingKeys(
  service: DeploymentSettingService
): DeploymentSettingKey[] {
  return deploymentSettingKeys((setting) => setting.required && setting.services.includes(service))
}

/** Settings setup generates as random values. */
export function isGeneratedSetting(setting: DeploymentSetting): boolean {
  return setting.kind === 'secret' || setting.kind === 'hexKey'
}

/**
 * Secrets held to 32 characters: the ones realtime reads, which refuses to start on a shorter one.
 * Any other secret works at any length.
 */
export function isLengthCheckedSecret(setting: DeploymentSetting): boolean {
  return setting.kind === 'secret' && setting.services.includes('realtime')
}
