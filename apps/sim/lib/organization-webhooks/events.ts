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
  'access_grant.created',
  'access_grant.updated',
  'access_grant.deleted',
  'access_grant.member.added',
  'access_grant.member.removed',
  'access_request.created',
  'access_request.resolved',
  'workspace.member.added',
  'workspace.member.removed',
  'workspace.retired',
  'workspace.retired_items.deleted',
] as const

export type OrganizationWebhookEventType = (typeof ORGANIZATION_WEBHOOK_EVENT_TYPES)[number]

/** What an access request names, as stored: its kind plus the ids or keys of what it asks for. */
type AccessRequestTargetData = { kind: string } & Record<string, string>

/** A person, or an organization API key, that filed or decided an access request. */
interface AccessRequestPartyData {
  kind: 'user' | 'organization_api_key'
  id: string
}

/** Who changed an access grant: a person or an organization API key; null when Sim did. */
type AccessGrantActorData = AccessRequestPartyData | null

export interface OrganizationWebhookEventData {
  'access_grant.created': { accessGrantId: string; changedBy: AccessGrantActorData }
  /** Its name, reason, end date, items, workspaces or directory group changed. */
  'access_grant.updated': { accessGrantId: string; changedBy: AccessGrantActorData }
  'access_grant.deleted': { accessGrantId: string; changedBy: AccessGrantActorData }
  /** A person was named on the grant, or their end date changed. */
  'access_grant.member.added': {
    accessGrantId: string
    userId: string
    /** When their access through the grant ends; null when it never does. */
    endsAt: string | null
    changedBy: AccessGrantActorData
  }
  /** A person was taken off the grant, by an admin or because they left the organization. */
  'access_grant.member.removed': {
    accessGrantId: string
    userId: string
    changedBy: AccessGrantActorData
  }
  'access_request.created': {
    accessRequest: {
      id: string
      requesterId: string
      workspaceId: string | null
      /** Whom it asks for: the requester there, the requester in every workspace, or the workspace. */
      requestedFor: 'requester' | 'requester_everywhere' | 'workspace'
      target: AccessRequestTargetData
      status: 'pending'
      /** Who filed the request for the requester; null when the requester filed it. */
      filedBy: AccessRequestPartyData | null
      createdAt: string
      /** When the request lapses if nobody decides it; null for kinds that never expire. */
      expiresAt: string | null
    }
  }
  'access_request.resolved': {
    accessRequest: {
      id: string
      requesterId: string
      workspaceId: string | null
      status: 'fulfilled' | 'declined' | 'cancelled' | 'closed'
      /** Who decided, a person or an organization API key; null when the request ended on its own. */
      resolvedBy: AccessRequestPartyData | null
      /** The workspace permission a fulfilled membership request granted; null otherwise. */
      appliedPermission: 'admin' | 'write' | 'read' | null
      /**
       * The credit limit a fulfilled credit request set, in credits: a member's credit cap or a
       * workspace's monthly credit budget. Null otherwise.
       */
      appliedCreditLimit: number | null
      /**
       * How a fulfilled permission request was applied: `grant` gave the requester an access grant,
       * `policy` changed their governing permission group for everyone it governs. Null otherwise.
       */
      outcome: 'grant' | 'workspace_grant' | 'policy' | null
      /** The access grant a `grant` or `workspace_grant` outcome used; null otherwise. */
      accessGrantId: string | null
      resolvedAt: string
    }
  }
  'workspace.member.added': {
    workspaceId: string
    userId: string
    permission: 'admin' | 'write' | 'read'
  }
  'workspace.member.removed': { workspaceId: string; userId: string }
  /** A departed member's member workspace was retired; it is deleted at `deletesAt`. */
  'workspace.retired': { workspaceId: string; memberUserId: string; deletesAt: string }
  /** A retired workspace was deleted, with the items still in it counted by kind. */
  'workspace.retired_items.deleted': {
    workspaceId: string
    counts: {
      workflow: number
      schedule: number
      deployment: number
      knowledge_base: number
      table: number
      file: number
    }
  }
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
