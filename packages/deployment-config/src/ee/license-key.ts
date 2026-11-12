import { ed25519 } from '@noble/curves/ed25519.js'

/**
 * The Sim Enterprise license key: a signed, offline token that names the
 * enterprise features a self-hosted deployment may run and until when.
 *
 * Format: `sim_ee_v1.<payload>.<signature>`, both parts base64url. The payload
 * is JSON ({@link LicenseClaims}); the signature is Ed25519 over the bytes of
 * `sim_ee_v1.<payload>`, made with Sim's private key and checked here against
 * the public keys in `license-public-keys.ts`, so verification needs no network and
 * works air-gapped. Keys are minted with `apps/sim/scripts/mint-license-key.ts`.
 *
 * Pure and synchronous on purpose: `env-flags` resolves every enterprise flag at
 * module scope, in the app, its workers and the browser alike.
 */

/** Enterprise features a license key can grant. Everything else is Apache-2.0 and needs no key. */
export const LICENSED_FEATURES = [
  'sso',
  'scim',
  'auditLogs',
  'accessControl',
  'dataRetention',
  'dataDrains',
  'sessionPolicies',
  'whitelabeling',
  'usageMonitoring',
] as const

export type LicensedFeature = (typeof LICENSED_FEATURES)[number]

/** Days a key keeps working after it expires, so a renewal never cuts a deployment off mid-term. */
export const LICENSE_GRACE_DAYS = 14

const PREFIX = 'sim_ee_v1'
const DAY_MS = 24 * 60 * 60 * 1000

export interface LicenseClaims {
  /** The public key that signed this token, by id in `license-public-keys.ts`. */
  kid: string
  /** The license's id, for support and revocation. */
  id: string
  /** Who the license is issued to. */
  licensee: string
  features: LicensedFeature[]
  /** ISO timestamps. */
  issuedAt: string
  expiresAt: string
}

export type LicenseCheck =
  | { valid: true; claims: LicenseClaims; inGrace: boolean }
  | { valid: false; reason: 'malformed' | 'unknown-key' | 'bad-signature' | 'expired' }

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function isLicensedFeature(value: unknown): value is LicensedFeature {
  return typeof value === 'string' && (LICENSED_FEATURES as readonly string[]).includes(value)
}

function parseClaims(json: string): LicenseClaims | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { kid, id, licensee, issuedAt, expiresAt, features } = value as Record<string, unknown>
  if (
    typeof kid !== 'string' ||
    typeof id !== 'string' ||
    typeof licensee !== 'string' ||
    typeof issuedAt !== 'string' ||
    typeof expiresAt !== 'string' ||
    Number.isNaN(Date.parse(expiresAt)) ||
    !Array.isArray(features) ||
    !features.every(isLicensedFeature)
  ) {
    return null
  }
  return { kid, id, licensee, issuedAt, expiresAt, features }
}

/**
 * Checks a license key against Sim's public keys at `now`. A key past its
 * expiry stays valid for {@link LICENSE_GRACE_DAYS} with `inGrace` set.
 */
export function verifyLicenseKey(
  token: string,
  publicKeys: Readonly<Record<string, string>>,
  now: Date
): LicenseCheck {
  const parts = token.trim().split('.')
  if (parts.length !== 3 || parts[0] !== PREFIX) return { valid: false, reason: 'malformed' }
  const [, payload, signature] = parts
  let claims: LicenseClaims | null
  let signatureBytes: Uint8Array
  try {
    claims = parseClaims(new TextDecoder().decode(fromBase64Url(payload)))
    signatureBytes = fromBase64Url(signature)
  } catch {
    return { valid: false, reason: 'malformed' }
  }
  if (!claims) return { valid: false, reason: 'malformed' }
  const publicKey = publicKeys[claims.kid]
  if (!publicKey) return { valid: false, reason: 'unknown-key' }
  const signed = new TextEncoder().encode(`${PREFIX}.${payload}`)
  let verified = false
  try {
    verified = ed25519.verify(signatureBytes, signed, fromBase64Url(publicKey))
  } catch {
    verified = false
  }
  if (!verified) return { valid: false, reason: 'bad-signature' }
  const expiresAt = Date.parse(claims.expiresAt)
  if (now.getTime() > expiresAt + LICENSE_GRACE_DAYS * DAY_MS) {
    return { valid: false, reason: 'expired' }
  }
  return { valid: true, claims, inGrace: now.getTime() > expiresAt }
}

/** Signs claims into a license key. Only Sim's minting script holds a secret key to call this with. */
export function signLicenseKey(claims: LicenseClaims, secretKey: Uint8Array): string {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)))
  const signature = ed25519.sign(new TextEncoder().encode(`${PREFIX}.${payload}`), secretKey)
  return `${PREFIX}.${payload}.${toBase64Url(signature)}`
}
