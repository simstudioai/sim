import {
  fetchProvider,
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
 * have, so any success is enough. The administrator log comes last: it is the cheapest read a
 * log-only application ("Grant read log") can make, but Duo allows it 16 times a minute per account.
 * Duo plans to deprecate this v1 endpoint: when it does, switch to `/admin/v2/logs/activity`
 * (mintime and maxtime in milliseconds, limit 10), which allows only 2 requests a minute.
 */
const ADMIN_READS = [
  () => ({ path: '/admin/v1/info/summary' }),
  () => ({ path: '/admin/v1/users', query: { limit: 1 } }),
  () => ({
    path: '/admin/v1/logs/administrator',
    query: { mintime: Math.floor(Date.now() / 1000) - 180 },
  }),
]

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
  if (response.status === 403) {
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
      if (await accepts(auth, read())) {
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
