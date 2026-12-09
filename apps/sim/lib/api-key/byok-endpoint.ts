import { maskByokApiKey } from '@/lib/api-key/byok-display'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { decryptSecret } from '@/lib/core/security/encryption'
import { validateUrlWithDNS } from '@/lib/core/security/input-validation.server'

/**
 * Refuses an endpoint-provider base URL the `selfHostedService` egress profile blocks (private,
 * loopback, link-local and metadata addresses unless the operator allowlisted them), as a
 * `validation` error carrying the reason. Run before an entry is stored; every request and model
 * listing validates the stored URL again, since its DNS can change after it is saved.
 */
export async function assertByokEndpointAllowed(baseUrl: string): Promise<void> {
  const validation = await validateUrlWithDNS(baseUrl, 'LiteLLM endpoint', 'selfHostedService')
  if (!validation.isValid) throw new OrchestrationError('validation', validation.error)
}

/** Masks the submitted key, or the kept stored key when an endpoint update submitted none. */
export async function maskStoredOrSubmittedKey(
  submittedKey: string | undefined,
  encryptedApiKey: string
): Promise<string> {
  if (submittedKey !== undefined) return maskByokApiKey(submittedKey)
  try {
    return maskByokApiKey((await decryptSecret(encryptedApiKey)).decrypted)
  } catch {
    return '••••••••'
  }
}
