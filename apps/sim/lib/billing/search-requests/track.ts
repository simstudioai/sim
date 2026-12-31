import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { getRequestContext } from '@sim/logger'
import { isOrganizationMember } from '@/lib/access-grants/repository'
import { recordSearchRequest } from '@/lib/billing/search-requests/record'
import type {
  SearchRequestResult,
  SearchRequestSurface,
  SearchRequestType,
} from '@/lib/billing/search-requests/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { KnowledgeUsageLimitExceededError } from '@/lib/knowledge/application/billing'

/** The surface of a request from Sim's own app: the desktop app sends the web app's requests. */
export function appSearchSurface(): SearchRequestSurface {
  return getRequestContext()?.client?.surface === 'desktop' ? 'desktop' : 'web'
}

/** Who made a request and with which credential, as its record keeps them. */
export function searchRequester(principal: Principal) {
  return {
    userId: resolvePrincipalSubjectUserId(principal) ?? null,
    authKind: principal.kind,
    clientName:
      principal.kind === 'oauth_access_token'
        ? principal.clientName
        : getRequestContext()?.client?.surface,
  }
}

/** How a failed request ended. A refusal is one Sim made before doing the work asked for. */
export function searchFailureResult(error: unknown, signal?: AbortSignal): SearchRequestResult {
  if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return 'cancelled'
  if (error instanceof KnowledgeUsageLimitExceededError) return 'refused'
  if (
    error instanceof OrchestrationError &&
    (error.code === 'forbidden' || error.code === 'validation')
  )
    return 'refused'
  return 'error'
}

interface TrackedSearchRequest {
  /** Fixed when the request can be sent twice, or when an answer is open under it. */
  id?: string
  principal: Principal
  organizationId: string
  type: SearchRequestType
  surface: SearchRequestSurface
  executionId?: string
  signal?: AbortSignal
}

/** Runs one Search request and records how it ended; `failed` reads a failure from its result. */
export async function trackSearchRequest<R>(
  { principal, signal, ...request }: TrackedSearchRequest,
  run: () => Promise<R>,
  failed?: (result: R) => boolean
): Promise<R> {
  const startedAt = new Date()
  let outcome: SearchRequestResult = 'success'
  try {
    const result = await run()
    if (failed?.(result)) outcome = 'error'
    return result
  } catch (error) {
    outcome = searchFailureResult(error, signal)
    throw error
  } finally {
    const requester = searchRequester(principal)
    /** Success proves access. A failure may be an outsider's call, which isn't the organization's. */
    if (
      outcome === 'success' ||
      (requester.userId &&
        (await isOrganizationMember(db, request.organizationId, requester.userId).catch(
          () => false
        )))
    )
      await recordSearchRequest({ ...request, ...requester, startedAt, outcome })
  }
}
