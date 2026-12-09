import { isRecordLike } from '@sim/utils/object'
import { TERMINAL_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'

const TERMINAL_STATUSES = new Set<string>(TERMINAL_SUBSCRIPTION_STATUSES)

/**
 * Names one kind of subscription Sim issues to an organization outside checkout. Every Stripe
 * object the operation creates carries the operation id under `metadataKey`, every Stripe write
 * uses the idempotency key `${idempotencyPrefix}:${operationId}:<step>`, and operator-facing
 * errors name the operation by `label`. The values are part of the wire contract with Stripe and
 * the webhook reconciler, so a kind's values never change once it has issued anything.
 */
export interface IssuedSubscriptionKind {
  metadataKey: string
  idempotencyPrefix: string
  label: string
}

/** Stripe or row metadata as a record; anything that is not an object reads as empty. */
export function metadataRecord(value: unknown): Record<string, unknown> {
  return isRecordLike(value) ? (value as Record<string, unknown>) : {}
}

/** A non-empty string metadata value, or null. */
export function metadataString(metadata: unknown, key: string): string | null {
  const value = metadataRecord(metadata)[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** A missing status counts as nonterminal, so an unknown row blocks a second subscription. */
export function isNonterminalSubscriptionStatus(status: string | null | undefined): boolean {
  return !status || !TERMINAL_STATUSES.has(status)
}

/**
 * The organization a Stripe subscription's metadata names: its `referenceId` when set, otherwise
 * its `organizationId`. Null when the one it reads is not a non-empty string.
 */
export function subscriptionOrganizationId(metadata: unknown): string | null {
  const record = metadataRecord(metadata)
  const value = record.referenceId ?? record.organizationId
  return typeof value === 'string' && value.length > 0 ? value : null
}
