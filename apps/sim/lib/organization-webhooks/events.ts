/**
 * The organization events an endpoint can subscribe to, and their `data`. Every event reaches an
 * endpoint as `{ id, type, createdAt, organizationId, data }`, signed. Payloads carry only ids and
 * enum values. Delivery is at least once with no ordering, so receivers dedupe on `id`.
 *
 * Dependency-free: the outbox handler registry and the API contracts import it.
 */
export const ORGANIZATION_WEBHOOK_EVENT_TYPES = [
  'access_request.created',
  'access_request.decided',
  'workspace.member.added',
  'workspace.member.removed',
] as const

export type OrganizationWebhookEventType = (typeof ORGANIZATION_WEBHOOK_EVENT_TYPES)[number]

/** What an access request names, as stored: its kind plus the ids or keys of what it asks for. */
type AccessRequestTargetData = { kind: string } & Record<string, string>

export interface OrganizationWebhookEventData {
  'access_request.created': {
    accessRequest: {
      id: string
      requesterId: string
      workspaceId: string | null
      target: AccessRequestTargetData
      status: 'pending'
      createdAt: string
    }
  }
  'access_request.decided': {
    accessRequest: {
      id: string
      requesterId: string
      workspaceId: string | null
      status: 'fulfilled' | 'declined' | 'cancelled' | 'closed'
      decidedBy: string | null
      decidedAt: string
    }
  }
  'workspace.member.added': {
    workspaceId: string
    userId: string
    permission: 'admin' | 'write' | 'read'
  }
  'workspace.member.removed': { workspaceId: string; userId: string }
}

/** Records the event and fans it out to each subscribed endpoint, one delivery per endpoint. */
export const ORGANIZATION_WEBHOOK_FANOUT_EVENT = 'organization-webhook.fanout'
/** One HTTP attempt of one delivery; deferred with backoff until it succeeds or expires. */
export const ORGANIZATION_WEBHOOK_DELIVER_EVENT = 'organization-webhook.deliver'
/** Emails the organization's owners and admins that Sim turned a failing endpoint off. */
export const ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT = 'organization-webhook.disabled-notice'

/** Most endpoints one organization may register. */
export const MAX_ORGANIZATION_WEBHOOK_ENDPOINTS = 10
