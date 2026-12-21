import { createLogger } from '@sim/logger'
import { isValidUuid } from '@sim/utils/id'
import { type NextRequest, NextResponse } from 'next/server'
import {
  webhookTriggerDeleteContract,
  webhookTriggerGetContract,
  webhookTriggerPatchContract,
  webhookTriggerPostContract,
  webhookTriggerPutContract,
} from '@/lib/api/contracts/webhooks'
import { parseRequest } from '@/lib/api/server'
import { admissionRejectedResponse, tryAdmit } from '@/lib/core/admission/gate'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isDroppedDispatch } from '@/lib/webhooks/dispatch-result'
import {
  dispatchResolvedWebhookTarget,
  findAllWebhooksForPath,
  handlePreLookupWebhookVerification,
  handleProviderChallenges,
  handleProviderReachabilityTest,
  parseWebhookBody,
  recordRejectedWebhookRequest,
  verifyProviderAuth,
  verifyReplacedRegistration,
  type WebhookDispatchResult,
} from '@/lib/webhooks/processor'
import { acceptsPathWebhookDelivery, acceptsWebhookDeliveryMethod } from '@/lib/webhooks/providers'
import {
  dispatchSlackCustomBotCredential,
  getLegacySlackCustomBotCredentialId,
  verifySlackCustomBotCredentialRequest,
} from '@/lib/webhooks/slack-custom-ingress'
import { getSlackDispatchFailureResponse } from '@/lib/webhooks/slack-dispatch'

const logger = createLogger('WebhookTriggerAPI')
const MAX_LEGACY_SLACK_CREDENTIALS_PER_PATH = 25

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

type RouteContext = { params: Promise<{ path: string }> }

type WebhookTriggerContract =
  | typeof webhookTriggerGetContract
  | typeof webhookTriggerPostContract
  | typeof webhookTriggerPutContract
  | typeof webhookTriggerPatchContract
  | typeof webhookTriggerDeleteContract

/**
 * The path is the only credential of a trigger without a signing secret. A generated (UUID) path
 * keeps its first 8 characters so a log line can still be traced to its webhook row.
 */
function maskWebhookPath(pathname: string): string {
  const pathStart = pathname.lastIndexOf('/') + 1
  const webhookPath = pathname.slice(pathStart)
  const traceablePrefix = isValidUuid(webhookPath) ? webhookPath.slice(0, 8) : ''
  return `${pathname.slice(0, pathStart)}${traceablePrefix}[redacted]`
}

/**
 * Shared delivery entry point, running the steps that need no body — and therefore no load-shed
 * ticket — before admission, in the order the `GET` route has always run them:
 *
 * 1. resolve the path,
 * 2. offer the request to the provider challenge handlers,
 * 3. on `GET`, answer a setup-time verification probe for a path that has no webhook row yet,
 * 4. take a ticket and hand off to the delivery path.
 *
 * Steps 2 and 3 keep their relative order because a challenge is the more specific answer: a
 * provider echoing a token it chose beats a generic "reachable" 200 when a path somehow has both
 * pending at once.
 */
function defineDeliveryRoute(
  contract: WebhookTriggerContract,
  options: { probeBeforeLookup?: boolean } = {}
) {
  return withRouteHandler(
    async (request: NextRequest, context: RouteContext) => {
      const requestId = generateRequestId()
      const parsed = await parseRequest(contract, request, context)
      if (!parsed.success) return parsed.response
      const { path } = parsed.data.params

      const challenge = await handleProviderChallenges({}, request, requestId, path)
      if (challenge) return challenge

      if (options.probeBeforeLookup) {
        const verification = await handlePreLookupWebhookVerification(
          request.method,
          undefined,
          requestId,
          path
        )
        if (verification) return verification
      }

      const ticket = tryAdmit()
      if (!ticket) {
        return admissionRejectedResponse()
      }

      try {
        return await handleWebhookDelivery(request, requestId, path)
      } finally {
        ticket.release()
      }
    },
    { maskLoggedPath: maskWebhookPath }
  )
}

/**
 * `GET` alone probes before the lookup, because a provider validating a URL it has not been given
 * a webhook for can only be answered there. `handleWebhookDelivery` runs the same check for every
 * method once the lookup comes back empty.
 */
export const GET = defineDeliveryRoute(webhookTriggerGetContract, { probeBeforeLookup: true })

export const POST = defineDeliveryRoute(webhookTriggerPostContract)

/**
 * Accepted only by a webhook whose provider declares the method AND whose owner has opted in.
 * Everything else gets a 405 from `handleWebhookDelivery`.
 */
export const PUT = defineDeliveryRoute(webhookTriggerPutContract)
export const PATCH = defineDeliveryRoute(webhookTriggerPatchContract)
export const DELETE = defineDeliveryRoute(webhookTriggerDeleteContract)

/**
 * A 405 response carries `Allow` per RFC 9110. Every rejection here allows exactly `POST`: a
 * webhook
 * that accepts more never reaches this branch, so the header cannot be used to tell an unknown
 * path from a configured one.
 */
function methodNotAllowedResponse(): NextResponse {
  return new NextResponse('Method not allowed', { status: 405, headers: { Allow: 'POST' } })
}

/**
 * The answer for a path that will not accept this delivery. `POST` keeps its historical 404 so
 * existing callers see no change; anything else answers 405 uniformly, whether the path is
 * unknown, holds only non-path triggers, or holds a trigger that has not opted into the method —
 * so a probe cannot tell those apart.
 *
 * Every `POST` 404 carries `x-slack-no-retry`, which tells Slack not to redeliver an event to a
 * deleted trigger. It is sent unconditionally, so it reveals nothing the 404 itself does not.
 */
function notDeliverableResponse(method: string): NextResponse {
  return method === 'POST'
    ? new NextResponse('Not Found', { status: 404, headers: { 'x-slack-no-retry': '1' } })
    : methodNotAllowedResponse()
}

/** Whether a webhook turned the delivery away, rather than being unable to check it. */
function isRefusal({ status }: NextResponse): boolean {
  return status === 401 || status === 403
}

async function handleWebhookDelivery(
  request: NextRequest,
  requestId: string,
  path: string
): Promise<NextResponse> {
  const receivedAt = Date.now()
  /**
   * Slack signs every interactive request with the originating interaction time.
   * Capturing it lets the executor surface the true trigger_id age (the window
   * that expires at 3s) instead of only the in-workflow block timings.
   */
  const slackRequestTimestamp = request.headers.get('x-slack-request-timestamp')
  const triggerTimestampMs = slackRequestTimestamp
    ? Number(slackRequestTimestamp) * 1000
    : undefined

  const parseResult = await parseWebhookBody(request, requestId)

  // Check if parseWebhookBody returned an error response
  if (parseResult instanceof NextResponse) {
    return parseResult
  }

  const { body, rawBody } = parseResult

  /**
   * Offered a second time, now with the parsed body: the pre-admission pass answers only the
   * handshakes readable from the URL, and the rest match on body shape.
   */
  const challengeResponse = await handleProviderChallenges(body, request, requestId, path, rawBody)
  if (challengeResponse) {
    return challengeResponse
  }

  // Find all webhooks for this path (multiple webhooks in one workflow may share a path)
  const allWebhooksForPath = await findAllWebhooksForPath({ requestId, path })

  const pathWebhooks = allWebhooksForPath.filter(({ webhook: foundWebhook }) =>
    acceptsPathWebhookDelivery(foundWebhook.provider)
  )

  if (allWebhooksForPath.length > 0 && pathWebhooks.length === 0) {
    logger.warn('Rejected HTTP delivery to non-path trigger', { requestId })
    return notDeliverableResponse(request.method)
  }

  const webhooksForPath = pathWebhooks.filter(({ webhook: foundWebhook }) =>
    acceptsWebhookDeliveryMethod(foundWebhook.provider, request.method, foundWebhook.providerConfig)
  )

  if (pathWebhooks.length > 0 && webhooksForPath.length === 0) {
    logger.warn(
      `Rejected ${request.method} delivery: no trigger on this path accepts that method`,
      { requestId }
    )
    return methodNotAllowedResponse()
  }

  if (webhooksForPath.length === 0) {
    const verificationResponse = await handlePreLookupWebhookVerification(
      request.method,
      body as Record<string, unknown> | undefined,
      requestId,
      path
    )
    if (verificationResponse) {
      return verificationResponse
    }

    logger.debug('Webhook or workflow not found for path', { requestId })
    return notDeliverableResponse(request.method)
  }

  const legacySlackCredentialIds = new Set<string>()
  const directWebhooksForPath = webhooksForPath.filter(({ webhook: foundWebhook }) => {
    const credentialId = getLegacySlackCustomBotCredentialId(foundWebhook)
    if (!credentialId) return true
    legacySlackCredentialIds.add(credentialId)
    return false
  })
  if (legacySlackCredentialIds.size > MAX_LEGACY_SLACK_CREDENTIALS_PER_PATH) {
    throw new Error(
      `Webhook path resolves more than ${MAX_LEGACY_SLACK_CREDENTIALS_PER_PATH} legacy Slack credentials`
    )
  }

  /** One target refusing a delivery meant for another is ordinary; all of them refusing it is not. */
  let isRefusedByAll = true
  const recordIfRefusedByAll = () => {
    if (!isRefusedByAll) return
    const [{ webhook, workflow }] = webhooksForPath
    recordRejectedWebhookRequest(webhook, workflow, request)
  }

  let authenticatedLegacySlackAlias = false
  let firstLegacySlackAuthError: NextResponse | null = null
  const legacySlackDispatchResults: WebhookDispatchResult[] = []
  for (const credentialId of legacySlackCredentialIds) {
    const authError = await verifySlackCustomBotCredentialRequest({
      credentialId,
      request,
      rawBody,
      requestId,
    })
    if (authError) {
      firstLegacySlackAuthError ??= authError
      if (!isRefusal(authError)) isRefusedByAll = false
      continue
    }

    const dispatchResults = await dispatchSlackCustomBotCredential({
      credentialId,
      body,
      request,
      requestId,
      receivedAt,
    })
    authenticatedLegacySlackAlias = true
    isRefusedByAll = false
    legacySlackDispatchResults.push(...dispatchResults)
  }

  if (
    legacySlackCredentialIds.size > 0 &&
    !authenticatedLegacySlackAlias &&
    directWebhooksForPath.length === 0
  ) {
    recordIfRefusedByAll()
    return (
      firstLegacySlackAuthError ??
      new NextResponse('Unauthorized - Invalid Slack signature', { status: 401 })
    )
  }

  /**
   * Process each unmarked webhook matched on this path. Marked Slack rows were
   * already included in the routing-key fan-out and must not run twice.
   */
  const responses: NextResponse[] = []
  const failures: NextResponse[] = []
  /** Kept apart so a missing block's no-retry 404 never stands in for a target that must retry. */
  const blockMissingResponses: NextResponse[] = []
  let hasDroppedTarget = false
  for (const dispatchResult of legacySlackDispatchResults) {
    if (dispatchResult.outcome === 'failed') {
      failures.push(getSlackDispatchFailureResponse(dispatchResult))
      continue
    }
    if (isDroppedDispatch(dispatchResult)) {
      hasDroppedTarget = true
      continue
    }
    responses.push(dispatchResult.response)
  }
  const dispatchTargetCount = directWebhooksForPath.length + legacySlackDispatchResults.length

  for (const {
    webhook: foundWebhook,
    workflow: foundWorkflow,
    triggerBlockDeployed,
  } of directWebhooksForPath) {
    const provider = foundWebhook.provider
    if (!provider) {
      isRefusedByAll = false
      const missingProviderResponse = NextResponse.json(
        { error: 'Webhook provider is missing' },
        { status: 500 }
      )
      if (dispatchTargetCount > 1) {
        logger.error(`Webhook ${foundWebhook.id} has no provider, continuing to next`, {
          requestId,
        })
        continue
      }
      return missingProviderResponse
    }

    const authError = await verifyProviderAuth(
      foundWebhook,
      foundWorkflow,
      request,
      rawBody,
      requestId
    )
    const replacedWebhookId =
      authError && isRefusal(authError)
        ? await verifyReplacedRegistration(
            foundWebhook,
            foundWorkflow,
            request,
            body,
            rawBody,
            requestId
          )
        : null
    if (authError && !replacedWebhookId) {
      if (!isRefusal(authError)) isRefusedByAll = false
      if (dispatchTargetCount > 1) {
        logger.warn(`Auth failed for webhook ${foundWebhook.id}, continuing to next`, { requestId })
        continue
      }
      recordIfRefusedByAll()
      return authError
    }
    isRefusedByAll = false

    const reachabilityResponse = handleProviderReachabilityTest({ provider }, body, requestId)
    if (reachabilityResponse) {
      return reachabilityResponse
    }

    const dispatchResult = await dispatchResolvedWebhookTarget(
      foundWebhook,
      foundWorkflow,
      body,
      request,
      {
        requestId,
        path,
        receivedAt,
        triggerTimestampMs: Number.isFinite(triggerTimestampMs) ? triggerTimestampMs : undefined,
        triggerBlockDeployed,
        ...(replacedWebhookId ? { replacedWebhookId } : {}),
      }
    )

    if (dispatchResult.reason === 'filtered') {
      continue
    }

    if (dispatchResult.reason === 'admission-rejected') {
      hasDroppedTarget = true
      continue
    }

    if (dispatchResult.outcome === 'failed' || dispatchResult.reason === 'block-missing') {
      if (dispatchTargetCount > 1) {
        logger.warn(`Webhook dispatch failed for ${foundWebhook.id}, continuing to next`, {
          requestId,
          reason: dispatchResult.reason,
          status: dispatchResult.response.status,
        })
        if (dispatchResult.outcome === 'failed') {
          failures.push(dispatchResult.response)
        } else {
          blockMissingResponses.push(dispatchResult.response)
        }
        continue
      }
      return dispatchResult.response
    }

    responses.push(dispatchResult.response)
  }

  recordIfRefusedByAll()

  if (responses.length === 0) {
    if (failures.length > 0) {
      return failures[0]
    }
    if (blockMissingResponses.length > 0) {
      return blockMissingResponses[0]
    }
    if (hasDroppedTarget) {
      return new NextResponse(null, { status: 200 })
    }
    return new NextResponse('No webhooks processed successfully', { status: 500 })
  }

  if (responses.length === 1) {
    return responses[0]
  }

  // For multiple webhooks, return success if at least one succeeded
  logger.info(`Processed ${responses.length} webhooks for one path`, { requestId })
  return NextResponse.json({
    success: true,
    webhooksProcessed: responses.length,
  })
}
