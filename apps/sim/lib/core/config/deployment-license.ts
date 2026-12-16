/**
 * Loaded by `next.config.ts` through `env-flags`, before the `@/` alias is available, so
 * dependencies use workspace packages or relative imports.
 */

import { verifyLicenseKey } from '@sim/deployment-config/ee/license-key'
import { LICENSE_PUBLIC_KEYS } from '@sim/deployment-config/ee/license-public-keys'
import { env } from './env'

/**
 * The deployment's Sim Enterprise license, checked once at load on the server
 * (see `@sim/deployment-config/ee/license-key`). Self-hosted, a licensed feature runs only when
 * this key grants it; its own flag can then switch it off but never on, and
 * `ENTERPRISE_ENABLED` no longer reaches it. The browser cannot check the key:
 * it learns the result through the deployment shape.
 */
export const deploymentLicense =
  typeof window === 'undefined' && env.SIM_LICENSE_KEY
    ? verifyLicenseKey(env.SIM_LICENSE_KEY, LICENSE_PUBLIC_KEYS, new Date())
    : null
