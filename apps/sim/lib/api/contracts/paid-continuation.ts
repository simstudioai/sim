import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'

const id = z.string().min(1).max(200)
export const quotePaidInput = z
  .object({ sponsorshipId: id, plan: id, seats: z.number().int().positive().max(10000) })
  .strict()
export const paidMutationInput = z
  .object({ sponsorshipId: id, operationId: id, expectedRevision: z.number().int().positive() })
  .strict()
export const consentPaidInput = paidMutationInput.extend({ consent: z.literal(true) }).strict()
export const paidStatusInput = z.object({ sponsorshipId: id }).strict()
export const extendPaidInput = paidMutationInput
  .extend({ endsAt: z.iso.datetime(), expectedSponsorshipRevision: z.number().int().positive() })
  .strict()

export const paidContinuationReceiptSchema = z.object({
  id,
  sponsorshipId: id,
  revision: z.number().int().positive(),
  state: z.enum(['quoted', 'setup_ready', 'scheduled', 'awaiting_payment', 'active', 'cancelled']),
  plan: id,
  seats: z.number().int().positive(),
  unitAmount: z.number().int().positive(),
  totalAmount: z.number().int().positive(),
  currency: z.string().min(3).max(3),
  interval: z.literal('month'),
  startsAt: z.iso.datetime(),
  quoteExpiresAt: z.iso.datetime(),
  pendingOperationId: id.nullable(),
})
export const paidContinuationStatusSchema = paidContinuationReceiptSchema.extend({
  setupClientSecret: z.string().nullable(),
  paymentClientSecret: z.string().nullable(),
  invoiceStatus: z.string().nullable(),
  paymentStatus: z.string().nullable(),
})
export type PaidContinuationReceipt = z.output<typeof paidContinuationReceiptSchema>
export type PaidContinuationStatus = z.output<typeof paidContinuationStatusSchema>
export type QuotePaidInput = z.input<typeof quotePaidInput>
export type PaidMutationInput = z.input<typeof paidMutationInput>
export type ConsentPaidInput = z.input<typeof consentPaidInput>
export type PaidStatusInput = z.input<typeof paidStatusInput>
export type ExtendPaidInput = z.input<typeof extendPaidInput>

export const paidQuoteContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/quote',
  body: quotePaidInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})

export const paidSetupContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/setup',
  body: paidMutationInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})

export const paidConsentContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/consent',
  body: consentPaidInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})

export const paidCancelContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/cancel',
  body: paidMutationInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})

export const paidRecoverContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/recover',
  body: paidMutationInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})

export const paidStatusContract = defineRouteContract({
  method: 'GET',
  path: '/api/billing/sponsorship-paid/status',
  query: paidStatusInput,
  response: { mode: 'json', schema: paidContinuationStatusSchema },
})

export const paidRetryContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship-paid/retry',
  body: paidMutationInput,
  response: { mode: 'json', schema: paidContinuationReceiptSchema },
})
