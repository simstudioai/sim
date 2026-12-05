import { createOTP } from '@better-auth/utils/otp'
import {
  generateRandomString,
  type SecretConfig,
  symmetricDecrypt,
  symmetricEncrypt,
} from 'better-auth/crypto'

/**
 * The authenticator-app parameters. Better Auth's plugin defaults, written out because the
 * enrollment this module mints and the plugin's own verification must agree on them exactly.
 */
const TOTP_DIGITS = 6
const TOTP_PERIOD_SECONDS = 30

const BACKUP_CODE_COUNT = 10
const BACKUP_CODE_LENGTH = 10

type SecretKey = string | SecretConfig

/** A stored enrollment as Better Auth's two-factor plugin writes it. */
export interface StoredTwoFactor {
  secret: string
  backupCodes: string
}

export interface MintedEnrollment {
  /** The `otpauth://` URI an authenticator app scans. */
  totpURI: string
  /** Backup codes in plain text, shown once. */
  backupCodes: string[]
  /** The values to store, encrypted the way the plugin reads them. */
  stored: StoredTwoFactor
}

/**
 * Mints a new authenticator secret and backup codes in the plugin's storage format: a 32-character
 * secret and a JSON array of `xxxxx-xxxxx` codes, each encrypted with the Better Auth secret.
 * Verification after this point is the plugin's own, so the format must match it byte for byte.
 */
export async function mintEnrollment(input: {
  key: SecretKey
  issuer: string
  accountName: string
}): Promise<MintedEnrollment> {
  const secret = generateRandomString(32)
  const backupCodes = Array.from({ length: BACKUP_CODE_COUNT }, () => {
    const code = generateRandomString(BACKUP_CODE_LENGTH, 'a-z', '0-9', 'A-Z')
    return `${code.slice(0, 5)}-${code.slice(5)}`
  })
  const [encryptedSecret, encryptedBackupCodes] = await Promise.all([
    symmetricEncrypt({ key: input.key, data: secret }),
    symmetricEncrypt({ key: input.key, data: JSON.stringify(backupCodes) }),
  ])
  return {
    totpURI: createOTP(secret, { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS }).url(
      input.issuer,
      input.accountName
    ),
    backupCodes,
    stored: { secret: encryptedSecret, backupCodes: encryptedBackupCodes },
  }
}

/** Whether `code` is the authenticator app's current code for this enrollment. */
export async function isValidTotpCode(
  stored: Pick<StoredTwoFactor, 'secret'>,
  code: string,
  key: SecretKey
): Promise<boolean> {
  const secret = await symmetricDecrypt({ key, data: stored.secret })
  return createOTP(secret, { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS }).verify(code)
}

/** Whether `code` is one of this enrollment's unused backup codes. */
export async function isValidBackupCode(
  stored: Pick<StoredTwoFactor, 'backupCodes'>,
  code: string,
  key: SecretKey
): Promise<boolean> {
  try {
    const codes: unknown = JSON.parse(await symmetricDecrypt({ key, data: stored.backupCodes }))
    return Array.isArray(codes) && codes.includes(code)
  } catch {
    return false
  }
}
