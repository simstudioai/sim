import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { generateId } from '@sim/utils/id'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { NextResponse } from 'next/server'
import { secureFetchWithValidation } from '@/lib/core/security/input-validation.server'
import { getNotificationUrl, getProviderConfig } from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  AuthContext,
  DeleteSubscriptionContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { buildFallbackDeliveryFingerprint } from '@/lib/webhooks/providers/utils'
import { getGitLabApiBase, UnsafeGitLabHostError } from '@/tools/gitlab/utils'

const logger = createLogger('WebhookProvider:GitLab')

function gitlabProjectHooksUrl(projectId: string, host: unknown): string {
  return `${getGitLabApiBase(host)}/projects/${encodeURIComponent(projectId)}/hooks`
}

/**
 * Best-effort cleanup that deletes any project hook pointing at `url`. Used to
 * avoid orphaning a hook when the create response can't be parsed for its id.
 */
async function cleanupGitLabHookByUrl(
  projectId: string,
  accessToken: string,
  url: string,
  host: unknown
): Promise<void> {
  const res = await secureFetchWithValidation(gitlabProjectHooksUrl(projectId, host), {
    profile: 'configuredEndpoint',
    headers: { 'PRIVATE-TOKEN': accessToken },
  }).catch(() => null)
  if (!res || !res.ok) return

  const hooks = (await res.json().catch(() => null)) as Array<{ id?: number; url?: string }> | null
  if (!Array.isArray(hooks)) return

  await Promise.all(
    hooks
      .filter((hook) => hook.url === url && hook.id != null)
      .map((hook) =>
        secureFetchWithValidation(`${gitlabProjectHooksUrl(projectId, host)}/${hook.id}`, {
          profile: 'configuredEndpoint',
          method: 'DELETE',
          headers: { 'PRIVATE-TOKEN': accessToken },
        }).catch(() => null)
      )
  )
}

export const gitlabHandler: WebhookProviderHandler = {
  /**
   * GitLab echoes the configured "Secret token" verbatim in the `X-Gitlab-Token`
   * header (plain equality, not an HMAC). The secret is generated during
   * auto-registration, so a missing secret means misconfiguration — fail closed.
   */
  verifyAuth({ request, requestId, providerConfig }: AuthContext) {
    const secret = providerConfig.webhookSecret as string | undefined
    if (!secret) {
      logger.warn('GitLab webhook secret not configured', { requestId })
      return new NextResponse('Unauthorized - Missing GitLab webhook secret', { status: 401 })
    }

    const token = request.headers.get('X-Gitlab-Token')
    if (!token) {
      logger.warn('GitLab webhook missing X-Gitlab-Token header', { requestId })
      return new NextResponse('Unauthorized - Missing GitLab token', { status: 401 })
    }

    if (!safeCompare(token, secret)) {
      logger.warn('GitLab token verification failed', { requestId })
      return new NextResponse('Unauthorized - Invalid GitLab token', { status: 401 })
    }

    return null
  },

  async matchEvent({ body, requestId, providerConfig }: EventMatchContext) {
    const triggerId = providerConfig.triggerId as string | undefined
    if (!triggerId || triggerId === 'gitlab_webhook') return true

    const objectKind = toRecord(body).object_kind as string | undefined

    const { isGitLabEventMatch } = await import('@/triggers/gitlab/utils')
    if (!isGitLabEventMatch(triggerId, objectKind || '')) {
      logger.debug(`GitLab event '${objectKind}' does not match trigger ${triggerId}, skipping`, {
        requestId,
      })
      return false
    }
    return true
  },

  /**
   * GitLab 17.2+ adds a `type` field inside `object_attributes` on Issue Hook
   * payloads (e.g. "Issue", "Incident", "Task"). `type` is a reserved
   * TriggerOutput meta-key, so it can't be declared in the output schema
   * under that name — exposed there as `work_item_type` instead. The raw
   * `type` key is kept in the delivered data alongside it (this is plain
   * passthrough data, not schema-constrained) so a workflow already
   * referencing the undocumented raw path keeps working.
   */
  async formatInput({ body, headers }: FormatInputContext): Promise<FormatInputResult> {
    const b = toRecord(body)
    const eventType = headers['x-gitlab-event'] || ''
    const ref = typeof b.ref === 'string' ? b.ref : ''
    const branch = ref.replace('refs/heads/', '')
    const objectAttributes = b.object_attributes
    let input: Record<string, unknown> = { ...b, event_type: eventType, branch }
    if (isRecordLike(objectAttributes)) {
      const workItemType = (objectAttributes as Record<string, unknown>).type
      if (workItemType !== undefined) {
        input = {
          ...input,
          object_attributes: { ...objectAttributes, work_item_type: workItemType },
        }
      }
    }

    return { input }
  },

  /**
   * GitLab does not automatically retry a failed delivery — a failed request
   * only counts toward auto-disabling the webhook (4 consecutive failures
   * disables it temporarily, 40 permanently), and re-delivery only happens
   * via a manual "Resend Request" (UI or API), which carries the same
   * `webhook-id`/`Idempotency-Key`/`X-Gitlab-Event-UUID` headers as the
   * original. Those headers are already in the shared idempotency service's
   * allowlist and checked ahead of this method, which only receives the body.
   * This is a content-derived fallback for the rare case those headers are
   * stripped in transit (e.g. by an intermediary proxy). checkout_sha is
   * null on branch/tag deletion (after falls back to the all-zeros SHA), so
   * ref is included to keep unrelated deletions in one project from
   * colliding onto the same key. Pipeline Hook payloads have no updated_at
   * at all (confirmed against docs.gitlab.com — only Issue/Merge Request/
   * Note hooks reliably include it), so status + finished_at/created_at is
   * used there instead to keep each lifecycle transition of one pipeline
   * (pending/running/success/failed) from colliding onto the same key.
   */
  extractIdempotencyId(body: unknown): string | null {
    const b = toRecord(body)
    const objectKind = (b.object_kind as string) || ''
    const project = toRecord(b.project)
    const projectId = project.id != null ? String(project.id) : ''

    if (objectKind === 'push' || objectKind === 'tag_push') {
      const ref = (b.ref as string) || ''
      const checkoutSha = (b.checkout_sha as string) || (b.after as string) || ''
      if (!checkoutSha && !ref) return null
      return `gitlab:${objectKind}:${projectId}:${ref}:${checkoutSha}`
    }

    const objectAttributes = toRecord(b.object_attributes)
    const id = objectAttributes.id != null ? String(objectAttributes.id) : ''
    if (!id) return null
    const version =
      (objectAttributes.updated_at as string) ||
      [objectAttributes.status, objectAttributes.finished_at || objectAttributes.created_at]
        .filter(Boolean)
        .join(':') ||
      ''
    return `gitlab:${objectKind || 'event'}:${projectId}:${id}:${version}`
  },

  /** GitLab sends every webhook of a project the same body, so the whole body names the event. */
  subscriptionHandover: {
    scopeFields: ['host', 'projectId'],
    getEventId: buildFallbackDeliveryFingerprint,
  },

  /**
   * Validates the optional self-managed host up front so a structurally
   * unsafe value surfaces as a clear error instead of an unhandled
   * UnsafeGitLabHostError.
   */
  async createSubscription(ctx: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    const config = getProviderConfig(ctx.webhook)
    const accessToken = config.accessToken as string | undefined
    const projectId = config.projectId as string | undefined
    const triggerId = config.triggerId as string | undefined
    const host = config.host as string | undefined

    if (!accessToken) {
      throw new WebhookDeploymentConfigurationError(
        'GitLab Personal Access Token is required to create the webhook.'
      )
    }
    if (!projectId) {
      throw new WebhookDeploymentConfigurationError(
        'GitLab Project ID is required to create the webhook.'
      )
    }

    try {
      getGitLabApiBase(host)
    } catch (error) {
      if (error instanceof UnsafeGitLabHostError) {
        throw new WebhookDeploymentConfigurationError(
          'GitLab host is invalid. Provide a domain like gitlab.example.com (no protocol, path, or credentials).'
        )
      }
      throw error
    }

    const { getGitLabEventFlags } = await import('@/triggers/gitlab/utils')
    const secretToken = generateId()
    const res = await secureFetchWithValidation(gitlabProjectHooksUrl(projectId, host), {
      profile: 'configuredEndpoint',
      method: 'POST',
      headers: { 'PRIVATE-TOKEN': accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: getNotificationUrl(ctx.webhook),
        token: secretToken,
        enable_ssl_verification: true,
        ...getGitLabEventFlags(triggerId ?? 'gitlab_webhook'),
      }),
    })

    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      logger.error(`Failed to create GitLab webhook (${res.status})`, {
        requestId: ctx.requestId,
        detail,
      })
      if (res.status === 401)
        throw new Error(
          'GitLab authentication failed. Verify your Personal Access Token has the api scope.'
        )
      if (res.status === 403)
        throw new Error(
          'GitLab access denied. You need the Maintainer or Owner role on the project.'
        )
      if (res.status === 404) throw new Error('GitLab project not found. Verify the Project ID.')
      throw new Error(`Failed to create GitLab webhook: ${res.status}`)
    }

    const created = (await res.json().catch(() => ({}))) as { id?: number | string }
    if (created.id === undefined || created.id === null) {
      await cleanupGitLabHookByUrl(projectId, accessToken, getNotificationUrl(ctx.webhook), host)
      throw new Error('GitLab webhook created but no hook ID was returned.')
    }

    logger.info(`Created GitLab webhook ${created.id} for project ${projectId}`, {
      requestId: ctx.requestId,
    })
    return { providerConfigUpdates: { externalId: String(created.id), webhookSecret: secretToken } }
  },

  /**
   * A structurally unsafe host must not abort cleanup in non-strict mode —
   * mirrors the graceful skip used for missing credentials below.
   */
  async deleteSubscription(ctx: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(ctx.webhook)
    const accessToken = config.accessToken as string | undefined
    const projectId = config.projectId as string | undefined
    const externalId = config.externalId as string | undefined
    const host = config.host as string | undefined

    if (!accessToken || !projectId || !externalId) {
      if (ctx.strict) throw new Error('Missing GitLab credentials or hook ID for webhook deletion.')
      logger.warn('Skipping GitLab webhook cleanup — missing token, project, or hook ID', {
        requestId: ctx.requestId,
      })
      return
    }

    try {
      getGitLabApiBase(host)
    } catch (error) {
      if (error instanceof UnsafeGitLabHostError) {
        if (ctx.strict) {
          throw new Error('Cannot delete GitLab webhook: the configured host is invalid.')
        }
        logger.warn('Skipping GitLab webhook cleanup — configured host is invalid', {
          requestId: ctx.requestId,
        })
        return
      }
      throw error
    }

    const res = await secureFetchWithValidation(
      `${gitlabProjectHooksUrl(projectId, host)}/${externalId}`,
      { profile: 'configuredEndpoint', method: 'DELETE', headers: { 'PRIVATE-TOKEN': accessToken } }
    )

    if (!res.ok && res.status !== 404) {
      if (ctx.strict) throw new Error(`Failed to delete GitLab webhook: ${res.status}`)
      logger.warn(`Failed to delete GitLab webhook ${externalId} (non-fatal): ${res.status}`, {
        requestId: ctx.requestId,
      })
      return
    }
    logger.info(`Deleted GitLab webhook ${externalId}`, { requestId: ctx.requestId })
  },
}
