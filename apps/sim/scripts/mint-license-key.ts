/**
 * Mints a Sim Enterprise license key for one customer deployment.
 *
 *   bun run scripts/mint-license-key.ts --licensee "Acme Inc" --features sso,scim,auditLogs \
 *     --expires 2027-11-30 [--id lic_acme_2026] [--signing-key ~/.cache/sim-local/license-signing-key.json]
 *
 * The signing key file holds `{ kid, secretKey }` (base64url). It never enters the repo; its
 * public half lives in `packages/deployment-config/src/ee/license-public-keys.ts` under the same `kid`. The customer sets the
 * printed key as `SIM_LICENSE_KEY`.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import {
  LICENSED_FEATURES,
  type LicensedFeature,
  signLicenseKey,
  verifyLicenseKey,
} from '@sim/deployment-config/ee/license-key'
import { LICENSE_PUBLIC_KEYS } from '@sim/deployment-config/ee/license-public-keys'
import { generateShortId } from '@sim/utils/id'

const { values } = parseArgs({
  options: {
    licensee: { type: 'string' },
    features: { type: 'string' },
    expires: { type: 'string' },
    id: { type: 'string' },
    'signing-key': { type: 'string' },
  },
})

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const licensee = values.licensee ?? fail('--licensee is required')
const expires = values.expires ?? fail('--expires is required (YYYY-MM-DD)')
const expiresAt = new Date(`${expires}T23:59:59Z`)
if (Number.isNaN(expiresAt.getTime())) fail(`--expires is not a date: ${expires}`)
const requested = (values.features ?? LICENSED_FEATURES.join(',')).split(',').map((f) => f.trim())
const unknown = requested.filter((f) => !(LICENSED_FEATURES as readonly string[]).includes(f))
if (unknown.length)
  fail(`Unknown features: ${unknown.join(', ')}. Known: ${LICENSED_FEATURES.join(', ')}`)

const keyPath = (values['signing-key'] ?? '~/.cache/sim-local/license-signing-key.json').replace(
  /^~/,
  homedir()
)
const signing = JSON.parse(readFileSync(keyPath, 'utf8')) as { kid: string; secretKey: string }
if (!LICENSE_PUBLIC_KEYS[signing.kid])
  fail(`Key ${signing.kid} is not in packages/deployment-config/src/ee/license-public-keys.ts`)

const token = signLicenseKey(
  {
    kid: signing.kid,
    id: values.id ?? `lic_${generateShortId()}`,
    licensee,
    features: requested as LicensedFeature[],
    issuedAt: new Date().toISOString(),
    expiresAt: expiresAt.toISOString(),
  },
  new Uint8Array(Buffer.from(signing.secretKey, 'base64url'))
)
const check = verifyLicenseKey(token, LICENSE_PUBLIC_KEYS, new Date())
if (!check.valid) fail(`Minted key does not verify: ${check.reason}`)
process.stdout.write(`${token}\n`)
