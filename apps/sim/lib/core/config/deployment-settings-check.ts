import {
  DEPLOYMENT_SETTINGS,
  isLengthCheckedSecret,
} from '@sim/deployment-config/deployment-settings'
import { createLogger } from '@sim/logger'
import { isHexEncryptionKey } from '@sim/security/encryption'

const logger = createLogger('DeploymentSettings')

/**
 * Problems with the secrets and keys the app reads, one message per setting: a required one
 * missing, an encryption key that is not 64 hex characters, or a secret realtime reads under 32
 * characters (the length realtime enforces).
 * URLs and Redis are checked where they are parsed (the database URL may be role-specific).
 */
export function deploymentSettingProblems(values: Record<string, string | undefined>): string[] {
  const problems: string[] = []
  for (const setting of DEPLOYMENT_SETTINGS) {
    if (!(setting.services as readonly string[]).includes('app')) continue
    if (setting.kind !== 'secret' && setting.kind !== 'hexKey') continue
    const value = values[setting.key]
    if (!value?.trim()) {
      if (setting.required) problems.push(`${setting.key} is required`)
      continue
    }
    // The raw value, as the app reads it: a key with stray whitespace fails there too.
    if (setting.kind === 'hexKey' && !isHexEncryptionKey(value)) {
      problems.push(`${setting.key} must be 64 hex characters (openssl rand -hex 32)`)
    }
    if (isLengthCheckedSecret(setting) && value.length < 32) {
      problems.push(`${setting.key} must be at least 32 characters (openssl rand -hex 32)`)
    }
  }
  return problems
}

/**
 * Logs each problem at boot as an error, naming the setting, so it shows at the default production
 * log level. The app still starts: a deployment running with a short secret today keeps running.
 */
export function reportDeploymentSettings(values: Record<string, string | undefined>): void {
  for (const problem of deploymentSettingProblems(values)) {
    logger.error('Invalid deployment setting', { problem })
  }
}
