import { normalizeEmail } from '@sim/utils/string'
import { z } from 'zod'
import { CREDIT_TIERS } from '@/lib/billing/constants'

export const issueSponsorshipInput = z
  .object({
    issuanceKey: z.string().trim().min(1).max(200),
    recipientEmail: z.email().max(320).transform(normalizeEmail),
    tier: z
      .string()
      .refine(
        (value) => CREDIT_TIERS.some((tier) => value === `team_${tier.credits}`),
        'Select a supported Team tier'
      ),
    durationSeconds: z.number().int().positive().max(2147483647),
    seatCap: z.number().int().positive().max(2147483647),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict()

export const setupSponsorshipInput = z
  .object({
    sponsorshipId: z.string().min(1).max(200),
    grantId: z.string().min(1).max(200).optional(),
    organizationName: z.string().trim().min(1).max(200),
    workspaceName: z.string().trim().min(1).max(200),
  })
  .strict()

export const extendSponsorshipInput = z
  .object({
    sponsorshipId: z.string().min(1).max(200),
    expectedRevision: z.number().int().positive(),
    expectedPaidContinuationRevision: z.number().int().positive().optional(),
    operationId: z.string().min(1).max(200),
    endsAt: z.iso.datetime(),
  })
  .strict()
