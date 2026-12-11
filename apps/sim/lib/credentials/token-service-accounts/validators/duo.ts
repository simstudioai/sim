import {
  fetchProvider,
  isVendorJsonForbidden,
  TokenServiceAccountValidationError,
  throwForProviderResponse,
} from '@/lib/credentials/token-service-accounts/errors'
import type {
  TokenServiceAccountFields,
  TokenServiceAccountValidationResult,
} from '@/lib/credentials/token-service-accounts/server'
import { readJsonBody } from '@/lib/credentials/token-service-accounts/validators/http'
import { normalizeDuoHost } from '@/tools/duo/host'
import { prepareDuoRequest } from '@/tools/duo/request'
import type { DuoAuthParams } from '@/tools/duo/types'
import { assertDuoSuccess } from '@/tools/duo/utils'

const STEP = 'verify'

/**
 * Reads that each prove an Admin API key. Every one needs a permission the application may not
 * have, so any success is enough.
 */
const ADMIN_READS = [
  { path: '/admin/v1/info/summary' },
  { path: '/admin/v1/users', query: { limit: 1 } },
] as const

/** Whether Duo accepted the keys for one read: `false` when it answered that they may not. */
async function accepts(
  auth: DuoAuthParams,
  call: Parameters<typeof prepareDuoRequest>[2]
): Promise<boolean> {
  const request = prepareDuoRequest(auth, 'GET', call)
  const response = await fetchProvider(
    request.url,
    { method: 'GET', headers: request.headers() },
    STEP,
    { dnsFailureCode: 'site_not_found' }
  )
  if (isVendorJsonForbidden(response)) {
    await response.body?.cancel().catch(() => undefined)
    return false
  }
  if (!response.ok) await throwForProviderResponse(response, STEP)
  try {
    await assertDuoSuccess({ json: () => readJsonBody(response, 'Duo') })
  } catch {
    throw new TokenServiceAccountValidationError('provider_unavailable', 502, {
      step: STEP,
      reason: 'unexpected response',
    })
  }
  return true
}

/**
 * Verifies a Duo application's keys and works out which API they belong to. Duo answers 403 when
 * a key is for the other API or lacks a permission, and does not document whether it checks the
 * signature first, so a 403 never counts as proof: the keys are saved only once a read succeeds.
 */
export async function validateDuoServiceAccount(
  fields: TokenServiceAccountFields
): Promise<TokenServiceAccountValidationResult> {
  const integrationKey = (fields.providerWorkspaceId ?? '').trim()
  let domain: string
  try {
    domain = normalizeDuoHost(fields.domain)
  } catch {
    throw new TokenServiceAccountValidationError('site_not_found', 400, {
      step: STEP,
      reason: 'not a Duo API hostname',
    })
  }
  if (!/^[A-Za-z0-9]{1,64}$/.test(integrationKey)) {
    throw new TokenServiceAccountValidationError('invalid_credentials', 400, {
      step: STEP,
      reason: 'invalid integration key',
    })
  }
  const auth = { accessToken: fields.apiToken, domain, providerWorkspaceId: integrationKey }

  let api: 'Auth API' | 'Admin API' | undefined
  if (await accepts(auth, { path: '/auth/v2/check' })) {
    api = 'Auth API'
  } else {
    for (const read of ADMIN_READS) {
      if (await accepts(auth, read)) {
        api = 'Admin API'
        break
      }
    }
  }
  if (!api) {
    throw new TokenServiceAccountValidationError('invalid_credentials', 403, {
      step: STEP,
      reason: 'no readable endpoint',
    })
  }
  return {
    displayName: `Duo ${api} (${domain})`,
    principal: null,
    auditMetadata: { domain, accountId: integrationKey, api },
    normalizedDomain: domain,
    normalizedWorkspaceId: integrationKey,
  }
}
