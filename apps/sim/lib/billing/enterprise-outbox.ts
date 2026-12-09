import { outboxEvent } from '@sim/db/schema'
import { isRecordLike } from '@sim/utils/object'
import { and, desc, eq, sql } from 'drizzle-orm'
import type Stripe from 'stripe'
import { z } from 'zod'
import { MAX_BILLING_CONCURRENCY_LIMIT } from '@/lib/billing/concurrency-defaults'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import {
  ENTERPRISE_METADATA_SYNC_EVENT_TYPE,
  ENTERPRISE_PROVISION_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import { MAX_WORKFLOW_EXECUTION_TIMEOUT_SECONDS } from '@/lib/billing/execution-timeout-defaults'
import { hasSponsorshipSubscriptionTerms } from '@/lib/billing/issued-subscriptions/sponsorship'
import { isSelfServeEnterpriseMetadata } from '@/lib/billing/subscriptions/utils'
import type { DbOrTx } from '@/lib/db/types'
import { MAX_INVITE_EMAILS } from '@/lib/invitations/limits'

const nonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

export const enterpriseProvisionRequestSchema = z.object({
  requestKey: z.string().min(1),
  ownerUserId: z.string().min(1),
  organizationId: z.string().min(1),
  requestedByEmail: z.string().min(1),
  requestedByUserId: z.string().nullable(),
  requestedByName: z.string().min(1).default('Admin Panel'),
  invoiceAmountCents: z.number().int().positive(),
  billingInterval: z.enum(['month', 'year']).default('month'),
  reportingPeriodAnchorDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  workspaceIds: z.array(z.string().min(1)).max(1_000).default([]),
  invitations: z
    .array(
      z.object({
        email: z.string().email(),
        role: z.enum(['admin', 'member']),
        permission: z.enum(['admin', 'write', 'read']),
      })
    )
    .max(MAX_INVITE_EMAILS)
    .default([]),
  usageLimitCredits: nonnegativeInteger,
  prepaidBalanceCreditsAtIssuance: nonnegativeInteger.default(0),
  seats: z.number().int().positive(),
  concurrencyLimit: z.number().int().positive().max(MAX_BILLING_CONCURRENCY_LIMIT).optional(),
  workflowExecutionTimeoutSeconds: z
    .number()
    .int()
    .positive()
    .max(MAX_WORKFLOW_EXECUTION_TIMEOUT_SECONDS)
    .optional(),
  pausePaymentCollection: z.boolean().default(false),
  /** Set when the contract is issued as a sponsorship (a pilot) ending at this time. */
  sponsorshipEndsAt: z.string().datetime().optional(),
  logoutOwnerOnApply: z.boolean().default(false),
})

/**
 * Version 3 marks a sponsored issue (`request.sponsorshipEndsAt` set). Releases that only know
 * versions 1 and 2 strip the unknown field and would bill the pilot at full price, so they must
 * fail to parse it and leave the event for a worker that understands sponsorships.
 */
export const SPONSORED_ENTERPRISE_PROVISION_PAYLOAD_VERSION = 3

export const enterpriseProvisionPayloadSchema = z
  .object({
    version: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(SPONSORED_ENTERPRISE_PROVISION_PAYLOAD_VERSION),
    ]),
    request: enterpriseProvisionRequestSchema,
    retryRevision: nonnegativeInteger,
    stripeProgress: z
      .object({
        customerId: z.string().min(1).optional(),
        productId: z.string().min(1).optional(),
        priceId: z.string().min(1).optional(),
        subscriptionId: z.string().min(1).optional(),
      })
      .default({}),
    applicationResult: z
      .object({
        appliedAt: z.string().datetime(),
        subscriptionId: z.string().min(1),
      })
      .optional(),
  })
  .refine(
    (payload) =>
      (payload.version === SPONSORED_ENTERPRISE_PROVISION_PAYLOAD_VERSION) ===
      (payload.request.sponsorshipEndsAt !== undefined),
    { message: 'Sponsored Enterprise issues use payload version 3, and only they do' }
  )

export type EnterpriseProvisionPayload = z.infer<typeof enterpriseProvisionPayloadSchema>
export type EnterpriseProvisionRequest = EnterpriseProvisionPayload['request']

export const enterpriseMetadataSyncPayloadSchema = z.object({
  subscriptionId: z.string().min(1),
  revision: z.number().int().positive(),
  deliveryRevision: nonnegativeInteger.default(0),
  acknowledgement: z
    .object({
      startedAt: z.string().datetime(),
      deadlineAt: z.string().datetime(),
    })
    .optional(),
  metadata: z.record(z.string(), z.unknown()),
  terms: z
    .object({
      invoiceAmountCents: z.number().int().positive(),
      billingInterval: z.enum(['month', 'year']),
    })
    .optional(),
  commercialTermsRetiredAt: z.string().datetime().optional(),
  stripeProgress: z.object({ priceId: z.string().min(1).optional() }).default({}),
  deliveryState: z
    .object({
      priorPause: z
        .object({
          behavior: z.enum(['keep_as_draft', 'mark_uncollectible', 'void']),
          resumesAt: z.number().int().nullable(),
        })
        .nullable(),
      billingIntervalChanged: z.boolean(),
      providerAcceptedAt: z.string().datetime().optional(),
      verifiedAt: z.string().datetime().optional(),
    })
    .optional(),
})

export type EnterpriseMetadataSyncPayload = z.infer<typeof enterpriseMetadataSyncPayloadSchema>

export function enterpriseMetadataDeliveryIsVerified(
  payload: EnterpriseMetadataSyncPayload
): boolean {
  return payload.deliveryState?.verifiedAt !== undefined
}

export function enterpriseMetadataIntentProviderAccepted(
  payload: EnterpriseMetadataSyncPayload
): boolean {
  return (
    payload.deliveryState?.providerAcceptedAt !== undefined || payload.acknowledgement !== undefined
  )
}

function stripeMetadataValueMatches(
  metadata: Stripe.Metadata,
  key: string,
  expected: unknown
): boolean {
  if (expected === null) return metadata[key] === undefined || metadata[key] === ''
  if (expected === undefined) return true
  return metadata[key] === String(expected)
}

/** Exact guard before a configuration marker can acknowledge an admin intent. */
export function enterpriseMetadataIntentMatchesStripeSubscription(
  payload: EnterpriseMetadataSyncPayload,
  operationId: string,
  stripeSubscription: Stripe.Subscription
): boolean {
  const metadata = stripeSubscription.metadata ?? {}
  if (
    metadata.simConfigOperationId !== operationId ||
    metadata.simConfigRevision !== String(payload.revision) ||
    metadata.simConfigDeliveryRevision !== String(payload.deliveryRevision) ||
    !Object.entries(payload.metadata).every(([key, value]) =>
      stripeMetadataValueMatches(metadata, key, value)
    )
  ) {
    return false
  }

  if (!payload.terms) return true
  const items = stripeSubscription.items?.data ?? []
  const price = items[0]?.price
  return (
    !stripeSubscription.schedule &&
    stripeSubscription.collection_method === 'send_invoice' &&
    stripeSubscription.days_until_due === INVOICE_DAYS_UNTIL_DUE &&
    items.length === 1 &&
    (items[0]?.quantity ?? 1) === 1 &&
    price?.currency === 'usd' &&
    price.unit_amount === payload.terms.invoiceAmountCents &&
    price.recurring?.interval === payload.terms.billingInterval &&
    (price.recurring.interval_count ?? 1) === 1
  )
}

export const enterpriseWorkspaceMovePayloadSchema = z.object({
  provisioningOperationId: z.string().min(1),
  workspaceId: z.string().min(1),
  destinationOrganizationId: z.string().min(1),
  expectedOwnerId: z.string().min(1),
  adminUserId: z.string().min(1).nullable().default(null),
  adminName: z.string().min(1).default('Admin Panel'),
  adminEmail: z.string().min(1),
  sequence: z.number().int().min(0),
})

export type EnterpriseWorkspaceMovePayload = z.infer<typeof enterpriseWorkspaceMovePayloadSchema>

export const enterpriseInvitePeoplePayloadSchema = z.object({
  /**
   * The operation that scheduled the invitation: an Enterprise issue, a sponsored Team issue, or
   * an admin invitation operation. The first two wait for their workspace sweep.
   */
  source: z.enum(['enterprise', 'sponsored-team', 'admin']).default('enterprise'),
  provisioningOperationId: z.string().min(1),
  organizationId: z.string().min(1),
  ownerUserId: z.string().min(1),
  email: z.string().email(),
  role: z.enum(['admin', 'member']),
  permission: z.enum(['admin', 'write', 'read']),
  sequence: z.number().int().min(0),
  attemptedAt: z.string().datetime().optional(),
  delivery: z
    .object({
      completedAt: z.string().datetime(),
      resultId: z.string().min(1),
      outcome: z.enum(['sent', 'added', 'unchanged']).default('sent'),
    })
    .optional(),
})

export type EnterpriseInvitePeoplePayload = z.infer<typeof enterpriseInvitePeoplePayloadSchema>

export const enterpriseMemberReconciliationPayloadSchema = z.object({
  organizationId: z.string().min(1),
  provisioningOperationId: z.string().min(1).nullable().default(null),
  afterUserId: z.string().min(1).nullable().default(null),
})

export type EnterpriseOperationStatus =
  | 'pending'
  | 'processing'
  | 'dead_letter'
  | 'awaiting_webhook'
  | 'applied'

export function parseEnterpriseProvisionPayload(value: unknown): EnterpriseProvisionPayload | null {
  const result = enterpriseProvisionPayloadSchema.safeParse(value)
  return result.success ? result.data : null
}

export function deriveEnterpriseOperationStatus(
  outboxStatus: string,
  payload: EnterpriseProvisionPayload
): EnterpriseOperationStatus {
  if (payload.applicationResult) return 'applied'
  if (outboxStatus === 'processing') return 'processing'
  if (outboxStatus === 'dead_letter') return 'dead_letter'
  if (outboxStatus === 'completed') return 'awaiting_webhook'
  return 'pending'
}

export function isEnterpriseOperationUnresolved(
  outboxStatus: string,
  payload: EnterpriseProvisionPayload
): boolean {
  return deriveEnterpriseOperationStatus(outboxStatus, payload) !== 'applied'
}

export class EnterpriseIssuanceInProgressError extends Error {
  constructor(readonly organizationId: string) {
    super('Organization has an unfinished Enterprise issuance')
    this.name = 'EnterpriseIssuanceInProgressError'
  }
}

function stripeMetadataInteger(metadata: Stripe.Metadata, key: string): number | null {
  const value = metadata[key]
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** Exact commercial-term guard used before a webhook can close/admin-attribute an issuance. */
export function enterpriseOperationMatchesStripeSubscription(
  payload: EnterpriseProvisionPayload,
  stripeSubscription: Stripe.Subscription,
  referenceId: string
): boolean {
  const request = payload.request
  const items = stripeSubscription.items?.data ?? []
  const item = items[0]
  const price = item?.price
  const metadata = stripeSubscription.metadata ?? {}
  const pauseCollection = stripeSubscription.pause_collection
  const paymentCollectionMatches = request.pausePaymentCollection
    ? pauseCollection?.behavior === 'keep_as_draft' && pauseCollection.resumes_at === null
    : pauseCollection == null
  return (
    request.organizationId === referenceId &&
    items.length === 1 &&
    (item?.quantity ?? 1) === 1 &&
    stripeSubscription.collection_method === 'send_invoice' &&
    stripeSubscription.days_until_due === INVOICE_DAYS_UNTIL_DUE &&
    price?.currency === 'usd' &&
    price.unit_amount === request.invoiceAmountCents &&
    price.recurring?.interval === request.billingInterval &&
    (price.recurring.interval_count ?? 1) === 1 &&
    stripeMetadataInteger(metadata, 'invoiceAmountCents') === request.invoiceAmountCents &&
    stripeMetadataInteger(metadata, 'usageLimitCredits') === request.usageLimitCredits &&
    (request.reportingPeriodAnchorDate === undefined ||
      (metadata.reportingPeriodAnchorDate === request.reportingPeriodAnchorDate &&
        metadata.reportingPeriodInterval === request.billingInterval)) &&
    stripeMetadataInteger(metadata, 'seats') === request.seats &&
    (request.concurrencyLimit === undefined ||
      stripeMetadataInteger(metadata, 'concurrencyLimit') === request.concurrencyLimit) &&
    (request.workflowExecutionTimeoutSeconds === undefined ||
      stripeMetadataInteger(metadata, 'workflowExecutionTimeoutSeconds') ===
        request.workflowExecutionTimeoutSeconds) &&
    paymentCollectionMatches &&
    sponsorshipMatches(request.sponsorshipEndsAt, stripeSubscription)
  )
}

/**
 * A sponsored pilot must carry its marker, its end date, the 100% coupon and `cancel_at`, and a
 * paid contract none of the marker, so changed terms cannot be applied as either.
 */
function sponsorshipMatches(
  sponsorshipEndsAt: string | undefined,
  stripeSubscription: Stripe.Subscription
): boolean {
  const metadata = stripeSubscription.metadata ?? {}
  if (sponsorshipEndsAt === undefined) {
    return metadata.sponsored === undefined && metadata.sponsorshipEndsAt === undefined
  }
  return (
    metadata.sponsored === 'true' &&
    metadata.sponsorshipEndsAt === sponsorshipEndsAt &&
    hasSponsorshipSubscriptionTerms(stripeSubscription, new Date(sponsorshipEndsAt))
  )
}

export async function getLatestEnterpriseIssuanceForOrganization(
  executor: DbOrTx,
  organizationId: string
) {
  const [row] = await executor
    .select()
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, ENTERPRISE_PROVISION_EVENT_TYPE),
        sql`${outboxEvent.payload} #>> '{request,organizationId}' = ${organizationId}`
      )
    )
    .orderBy(desc(outboxEvent.createdAt), desc(outboxEvent.id))
    .limit(1)
  if (!row) return null
  const payload = parseEnterpriseProvisionPayload(row.payload)
  if (!payload) {
    throw new Error(`Enterprise issuance outbox payload ${row.id} is invalid`)
  }
  return { row, payload }
}

/**
 * Fail closed while the generic outbox contains an Enterprise issuance that
 * has not yet been transactionally marked applied by its Stripe webhook.
 * Mutation callers must hold the organization mutation lock while invoking
 * this guard so entitlement creation cannot pass concurrently with issuance.
 */
export async function assertNoUnresolvedEnterpriseIssuance(
  executor: DbOrTx,
  organizationId: string
): Promise<void> {
  await assertNoCompetingEnterpriseIssuance(executor, organizationId, null)
}

/**
 * Variant used by the generic Stripe subscription callback. It may pass the
 * operation ID carried by the Stripe object so the authoritative Enterprise
 * webhook can apply that exact issuance, while every competing entitlement is
 * still rejected.
 */
export async function assertNoCompetingEnterpriseIssuance(
  executor: DbOrTx,
  organizationId: string,
  allowedOperationId: string | null
): Promise<void> {
  const latest = await getLatestEnterpriseIssuanceForOrganization(executor, organizationId)
  if (
    latest &&
    latest.row.id !== allowedOperationId &&
    isEnterpriseOperationUnresolved(latest.row.status, latest.payload)
  ) {
    throw new EnterpriseIssuanceInProgressError(organizationId)
  }
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return isRecordLike(value) ? (value as Record<string, unknown>) : {}
}

function positiveInteger(value: unknown): number | null {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/** The metadata Stripe holds once an intent is delivered: a null value clears its key. */
export function deliveredEnterpriseMetadata(
  metadata: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value != null))
}

export interface EnterpriseMetadataIntentState {
  latestRevision: number
  desiredMetadata: Record<string, unknown>
  desiredTerms: EnterpriseMetadataSyncPayload['terms'] | null
  hasUnappliedIntent: boolean
  effectiveSeatCapacity: number | null
  /**
   * Whether the contract's seats are a baseline members may outgrow (self-serve, trued up) rather
   * than a cap. Holds only when both the applied terms and any pending change are self-serve, so a
   * change turning self-serve off caps seats from the moment it is requested.
   */
  seatsUncapped: boolean
  configurationUpdate: {
    id: string
    status: 'pending' | 'processing' | 'failed'
    requestedMetadata: Record<string, unknown>
    requestedTerms: EnterpriseMetadataSyncPayload['terms'] | null
    providerAccepted: boolean
    error: string | null
  } | null
}

/**
 * Resolve the latest admin-authored Enterprise configuration entirely from the
 * generic outbox. A dead letter before the provider accepts the mutation is
 * ineffective. Once the durable acknowledgement window starts, Stripe already
 * contains the desired state, so a later dead letter remains effective and
 * fail-closed until reconciliation or an explicit retry completes.
 */
export async function resolveEnterpriseMetadataIntent(
  executor: DbOrTx,
  subscriptionId: string,
  appliedMetadataValue: unknown
): Promise<EnterpriseMetadataIntentState> {
  const appliedMetadata = metadataRecord(appliedMetadataValue)
  const appliedSeats = positiveInteger(appliedMetadata.seats)
  const appliedRevision = positiveInteger(appliedMetadata.simConfigRevision) ?? 0
  const [latest] = await executor
    .select({
      id: outboxEvent.id,
      status: outboxEvent.status,
      payload: outboxEvent.payload,
      lastError: outboxEvent.lastError,
    })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, ENTERPRISE_METADATA_SYNC_EVENT_TYPE),
        sql`${outboxEvent.payload} ->> 'subscriptionId' = ${subscriptionId}`
      )
    )
    .orderBy(
      desc(sql`coalesce((${outboxEvent.payload} ->> 'revision')::bigint, 0)`),
      desc(outboxEvent.createdAt),
      desc(outboxEvent.id)
    )
    .limit(1)

  const appliedSelfServe = isSelfServeEnterpriseMetadata(appliedMetadata)
  if (!latest) {
    return {
      latestRevision: appliedRevision,
      desiredMetadata: appliedMetadata,
      desiredTerms: null,
      hasUnappliedIntent: false,
      effectiveSeatCapacity: appliedSeats,
      seatsUncapped: appliedSelfServe,
      configurationUpdate: null,
    }
  }

  const parsed = enterpriseMetadataSyncPayloadSchema.safeParse(latest.payload)
  if (!parsed.success) {
    throw new Error(`Enterprise metadata outbox payload ${latest.id} is invalid`)
  }

  const appliedOperationId = appliedMetadata.simConfigOperationId
  const operationApplied = appliedOperationId === latest.id
  const providerAccepted = enterpriseMetadataIntentProviderAccepted(parsed.data)
  const retiredCommercialTerms =
    parsed.data.terms !== undefined &&
    parsed.data.commercialTermsRetiredAt !== undefined &&
    !providerAccepted
  const hasUnappliedIntent =
    !operationApplied &&
    !retiredCommercialTerms &&
    (latest.status !== 'dead_letter' || providerAccepted)
  const desiredMetadata = hasUnappliedIntent ? parsed.data.metadata : appliedMetadata
  const desiredSeats = positiveInteger(parsed.data.metadata.seats)
  const effectiveSeatCapacity = hasUnappliedIntent
    ? appliedSeats === null
      ? desiredSeats
      : desiredSeats === null
        ? appliedSeats
        : Math.min(appliedSeats, desiredSeats)
    : appliedSeats

  return {
    latestRevision: Math.max(appliedRevision, parsed.data.revision),
    desiredMetadata,
    desiredTerms: hasUnappliedIntent ? (parsed.data.terms ?? null) : null,
    hasUnappliedIntent,
    effectiveSeatCapacity,
    seatsUncapped:
      appliedSelfServe &&
      (!hasUnappliedIntent ||
        isSelfServeEnterpriseMetadata(deliveredEnterpriseMetadata(parsed.data.metadata))),
    configurationUpdate: operationApplied
      ? null
      : {
          id: latest.id,
          status:
            retiredCommercialTerms || latest.status === 'dead_letter'
              ? 'failed'
              : latest.status === 'processing'
                ? 'processing'
                : 'pending',
          requestedMetadata: parsed.data.metadata,
          requestedTerms: parsed.data.terms ?? null,
          providerAccepted,
          error: retiredCommercialTerms
            ? 'Enterprise commercial-term updates are no longer supported. Submit a reporting-period change instead.'
            : latest.status === 'dead_letter'
              ? (latest.lastError ?? null)
              : null,
        },
  }
}
