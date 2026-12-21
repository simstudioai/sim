import { AuditAction, AuditResourceType, recordAccessDenied } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { toRecord } from '@sim/utils/object'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { cancelWorkflowExecution } from '@/lib/execution/cancel-workflow-execution'
import { getSlackBotCredential } from '@/lib/oauth/credential-service'
import { findWebhooksByRoutingKey, type WebhookDispatchResult } from '@/lib/webhooks/processor'
import { verifySlackRequestSignature } from '@/lib/webhooks/providers/slack'
import { setSlackAgentSessionStatus } from '@/lib/webhooks/slack-agent-api'
import { LEGACY_SLACK_CUSTOM_BOT_INGRESS_MODE } from '@/lib/webhooks/slack-custom-ingress-constants'
import { dispatchSlackWebhooks } from '@/lib/webhooks/slack-dispatch'
import {
  listSlackStreamSessions,
  resolveStoppedSlackSession,
  unregisterSlackStreamSession,
} from '@/lib/webhooks/slack-stream-sessions'

const logger = createLogger('SlackCustomBotIngress')

interface LegacySlackPathWebhook {
  id: string
  provider: string | null
  routingKey: string | null
  providerConfig: unknown
}

interface SlackCustomBotRequestOptions {
  credentialId: string
  request: NextRequest
  rawBody: string
  requestId: string
}

interface DispatchSlackCustomBotOptions {
  credentialId: string
  body: unknown
  request: NextRequest
  requestId: string
  receivedAt: number
}

/**
 * Returns the custom-bot credential attached to a migrated legacy Slack path.
 * A persisted marker is treated as a strict contract so partial migrations fail
 * instead of silently falling back to the duplicated legacy secrets.
 */
export function getLegacySlackCustomBotCredentialId(
  foundWebhook: LegacySlackPathWebhook
): string | null {
  const providerConfig = toRecord(foundWebhook.providerConfig)

  if (providerConfig.ingressMode !== LEGACY_SLACK_CUSTOM_BOT_INGRESS_MODE) {
    return null
  }
  if (foundWebhook.provider !== 'slack') {
    throw new Error(`Legacy Slack custom-bot webhook ${foundWebhook.id} must use provider slack`)
  }
  if (providerConfig.triggerId !== 'slack_webhook') {
    throw new Error(
      `Legacy Slack custom-bot webhook ${foundWebhook.id} must use trigger slack_webhook`
    )
  }

  const credentialId =
    typeof providerConfig.credentialId === 'string' && providerConfig.credentialId.length > 0
      ? providerConfig.credentialId
      : null
  if (!credentialId) {
    throw new Error(`Legacy Slack custom-bot webhook ${foundWebhook.id} has no credentialId`)
  }
  if (foundWebhook.routingKey !== credentialId) {
    throw new Error(
      `Legacy Slack custom-bot webhook ${foundWebhook.id} routing key does not match its credential`
    )
  }

  return credentialId
}

export async function verifySlackCustomBotCredentialRequest({
  credentialId,
  request,
  rawBody,
  requestId,
}: SlackCustomBotRequestOptions): Promise<NextResponse | null> {
  const result = await authenticateSlackCustomBotRequest({
    credentialId,
    request,
    rawBody,
    requestId,
  })
  return 'error' in result ? result.error : null
}

type SlackCustomBotAuthentication =
  | { credentialVersion: string }
  /** `workspaceId` is the bot's own, present once its credential was found and refused the request. */
  | { error: NextResponse; workspaceId?: string | null }

/** Captures the exact credential version that authenticated this delivery. */
export async function authenticateSlackCustomBotRequest({
  credentialId,
  request,
  rawBody,
  requestId,
}: SlackCustomBotRequestOptions): Promise<SlackCustomBotAuthentication> {
  const botCredential = await getSlackBotCredential(credentialId)
  if (!botCredential) {
    logger.warn(`Unknown Slack bot credential ${credentialId}`, { requestId })
    return { error: new NextResponse(null, { status: 404 }) }
  }
  if (!botCredential.signingSecret) {
    logger.warn(`Slack bot credential ${credentialId} has no signing secret`, { requestId })
    return { error: new NextResponse(null, { status: 404 }) }
  }

  const error = await verifySlackRequestSignature(
    botCredential.signingSecret,
    request,
    rawBody,
    requestId
  )
  if (error) return { error, workspaceId: botCredential.workspaceId }
  return { credentialVersion: botCredential.credentialVersion }
}

/** Records a request to a bot's own URL that failed its signature, in the bot's workspace. */
export function recordRejectedSlackCustomBotRequest(
  credentialId: string,
  workspaceId: string,
  request: NextRequest
): void {
  recordAccessDenied({
    key: credentialId,
    params: {
      workspaceId,
      actorId: null,
      action: AuditAction.WEBHOOK_REQUEST_REJECTED,
      resourceType: AuditResourceType.CREDENTIAL,
      resourceId: credentialId,
      description: 'Rejected a request to the Slack bot that failed its authentication',
      metadata: { provider: 'slack' },
      request,
    },
  })
}

export async function dispatchSlackCustomBotCredential({
  credentialId,
  body,
  request,
  requestId,
  receivedAt,
}: DispatchSlackCustomBotOptions): Promise<WebhookDispatchResult[]> {
  const webhooks = await findWebhooksByRoutingKey(credentialId, requestId, 'slack')
  if (webhooks.length === 0) {
    logger.info(`No active trigger for bot credential ${credentialId}; nothing to run`, {
      requestId,
    })
    return []
  }

  return dispatchSlackWebhooks(webhooks, { body, request, requestId, receivedAt })
}

/** Cancels every workflow currently associated with Slack's stopped agent session. */
export async function handleSlackAgentSessionStopped(
  credentialId: string,
  body: unknown
): Promise<void> {
  const target = resolveStoppedSlackSession(body)
  if (!target) return

  const executions = await listSlackStreamSessions(credentialId, target)
  if (executions.length === 0) return
  await Promise.all(
    executions.map(async (execution) => {
      await cancelWorkflowExecution({
        executionId: execution.executionId,
        workflowId: execution.workflowId,
        attributedUserId: execution.userId,
        workspaceId: execution.workspaceId,
      })
      await unregisterSlackStreamSession(credentialId, target, execution.executionId)
    })
  )

  const credential = await getSlackBotCredential(credentialId)
  if (!credential) {
    throw new Error('Slack agent session stop credential is unavailable')
  }
  const { botToken, workspaceId } = credential
  const restoreStatus = () => setSlackAgentSessionStatus(botToken, target, 'active')
  await (workspaceId ? withResourceOutboundScope({ workspaceId }, restoreStatus) : restoreStatus())
}
