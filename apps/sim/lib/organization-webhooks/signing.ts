import { hmacSha256Hex } from '@sim/security/hmac'
import { generateRandomHex } from '@sim/utils/random'

/** A new endpoint signing secret: `whsec_` and 32 random bytes in hex. */
export function generateOrganizationWebhookSecret(): string {
  return `whsec_${generateRandomHex(64)}`
}

/**
 * The `Sim-Signature` value for `body` sent at `timestamp` (Unix seconds): `t=<timestamp>`, then
 * one `v1=<hex>` per secret, each an HMAC-SHA256 keyed with the whole secret string over
 * `<timestamp>.<body>`. While a rotated-out secret is still valid it signs too, after the current
 * one, so a receiver can accept either while it switches over.
 */
export function signOrganizationWebhookBody(
  body: string,
  secrets: readonly string[],
  timestamp: number
): string {
  const signed = `${timestamp}.${body}`
  return [`t=${timestamp}`, ...secrets.map((secret) => `v1=${hmacSha256Hex(signed, secret)}`)].join(
    ','
  )
}
