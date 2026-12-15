/**
 * The organization events an endpoint can subscribe to, and their `data`. Every event reaches an
 * endpoint as `{ id, type, createdAt, organizationId, data }`, signed. Payloads carry only ids and
 * enum values, and change only additively: a breaking change ships as a new event type. Delivery
 * is at least once and usually, not always, in event order per endpoint, so receivers dedupe on `id`
 * and order by the payload's `createdAt`.
 *
 * Emit from application code, in the transaction that makes the fact true, through
 * `emitOrganizationWebhookEventTx`. Use a database trigger only for a fact with many writers, or
 * one that also changes through a cascade no application code runs, as workspace membership does.
 *
 * Dependency-free: the outbox handler registry and the API contracts import it.
 */
export const ORGANIZATION_WEBHOOK_EVENT_TYPES = [
  'access_request.created',
  'access_request.resolved',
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
  'access_request.resolved': {
    accessRequest: {
      id: string
      requesterId: string
      workspaceId: string | null
      status: 'fulfilled' | 'declined' | 'cancelled' | 'closed'
      resolvedBy: string | null
      resolvedAt: string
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
/**
 * Sends one endpoint's pending deliveries in order. One per endpoint is coalesced while pending;
 * it waits out the endpoint's backoff after a failure.
 */
export const ORGANIZATION_WEBHOOK_DRAIN_EVENT = 'organization-webhook.drain'
/** Emails the organization's owners and admins that Sim turned a failing endpoint off. */
export const ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT = 'organization-webhook.disabled-notice'

/** Most endpoints one organization may register. */
export const MAX_ORGANIZATION_WEBHOOK_ENDPOINTS = 10
