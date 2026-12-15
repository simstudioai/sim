import { hmacSha256Hex } from '@sim/security/hmac'
import { generateRandomHex } from '@sim/utils/random'

/** A new endpoint signing secret: `whsec_` and 32 random bytes in hex. */
export function generateOrganizationWebhookSecret(): string {
  return `whsec_${generateRandomHex(64)}`
}

/** Sent as `X-Sim-Signature-Version`, and the key of each signature in `X-Sim-Signature`. */
export const ORGANIZATION_WEBHOOK_SIGNATURE_VERSION = 'v1'

/**
 * The `X-Sim-Signature` value for `body` sent at `timestamp` (Unix seconds), in the format data
 * drain webhooks use: `t=<timestamp>,v1=<hex>`, the HMAC-SHA256 keyed with the whole secret string
 * over `<timestamp>.<body>`. While a rotated-out secret is still valid it adds a second `v1=<hex>`
 * after the current one's, so a receiver can accept either while it switches over.
 */
export function signOrganizationWebhookBody(
  body: string,
  secrets: readonly string[],
  timestamp: number
): string {
  const signed = `${timestamp}.${body}`
  return [
    `t=${timestamp}`,
    ...secrets.map(
      (secret) => `${ORGANIZATION_WEBHOOK_SIGNATURE_VERSION}=${hmacSha256Hex(signed, secret)}`
    ),
  ].join(',')
}
