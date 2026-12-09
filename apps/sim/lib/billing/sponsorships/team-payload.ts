import { z } from 'zod'
import {
  issuanceInvitationSchema,
  MAX_ISSUANCE_WORKSPACE_SELECTION,
} from '@/lib/billing/issued-subscriptions'
import { MAX_INVITE_EMAILS } from '@/lib/invitations/limits'

/**
 * Payload of a sponsored Team issue operation. Kept apart from its handler so the invitation
 * follow-up can read the operation it belongs to without loading the issue path. A sponsored
 * Enterprise pilot has no payload of its own: it is an Enterprise issue whose request carries
 * `sponsorshipEndsAt`.
 */
const sponsoredTeamIssuePayloadSchema = z.object({
  version: z.literal(1),
  subscriptionId: z.string().min(1),
  organizationId: z.string().min(1),
  ownerUserId: z.string().min(1),
  plan: z.string().min(1),
  seats: z.number().int().positive(),
  endsAt: z.string().min(1),
  /** Owner's personal workspaces the admin chose to move into the organization, sorted. */
  workspaceIds: z.array(z.string().min(1)).max(MAX_ISSUANCE_WORKSPACE_SELECTION).default([]),
  invitations: z
    .array(issuanceInvitationSchema.extend({ email: z.string().email() }))
    .max(MAX_INVITE_EMAILS)
    .default([]),
  requestedBy: z.object({
    userId: z.string().min(1).nullable(),
    name: z.string().min(1),
    email: z.string().min(1),
  }),
  stripeProgress: z
    .object({
      customerId: z.string().min(1).optional(),
      subscriptionId: z.string().min(1).optional(),
    })
    .default({}),
  /** Set in the transaction that scheduled the workspace moves, invitations and member billing. */
  setupEnqueuedAt: z.string().datetime().optional(),
})

export type SponsoredTeamIssuePayload = z.infer<typeof sponsoredTeamIssuePayloadSchema>

/** The sponsored Team issue operation's payload, or null when it does not match the schema. */
export function parseSponsoredTeamIssuePayload(value: unknown): SponsoredTeamIssuePayload | null {
  const result = sponsoredTeamIssuePayloadSchema.safeParse(value)
  return result.success ? result.data : null
}
