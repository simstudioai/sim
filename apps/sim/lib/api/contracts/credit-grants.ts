import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'

const identifier = z.string().min(1).max(128)
const email = z.string().trim().toLowerCase().email().max(320)
const cents = z.number().int().positive().max(100_000_000)
const reason = z.string().trim().max(2000).nullable().default(null)
export const issueCreditGrantBodySchema = z.object({
  issuanceKey: identifier,
  recipientEmail: email,
  amountCents: cents,
  reason,
})
export type IssueCreditGrantInput = z.infer<typeof issueCreditGrantBodySchema>

const grant = z.object({
  id: z.string(),
  recipientEmail: z.string(),
  amount: z.string(),
  remaining: z.string(),
  spent: z.string(),
  removed: z.string(),
  status: z.enum(['pending', 'claimed', 'revoked']),
  revision: z.number().int(),
  reason: z.string().nullable(),
  claimedOrganizationId: z.string().nullable(),
  claimedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
})
const grantResponse = z.object({ grant })
const params = z.object({ grantId: identifier })
const page = z.object({
  after: identifier.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
const listResponse = z.object({ grants: z.array(grant), nextCursor: z.string().nullable() })
const editBody = z.object({
  operationId: identifier,
  expectedRevision: z.number().int().positive(),
  recipientEmail: email,
  amountCents: cents,
  reason,
})
const removeBody = z
  .object({
    operationId: identifier,
    expectedRevision: z.number().int().positive(),
    action: z.enum(['revoke', 'remove_balance']),
    amountCents: cents.optional(),
    reason,
  })
  .superRefine((value, ctx) => {
    if ((value.action === 'remove_balance') !== (value.amountCents !== undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['amountCents'],
        message: 'Specify an amount only for partial balance removal',
      })
  })
export type EditCreditGrantInput = z.infer<typeof editBody> & { grantId: string }
export type RemoveCreditGrantInput = z.infer<typeof removeBody> & { grantId: string }

export const issueCreditGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/credit-grants',
  body: issueCreditGrantBodySchema,
  response: { mode: 'json', schema: grantResponse },
})
export const listAdminCreditGrantsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/credit-grants',
  query: page.extend({ email: email.optional() }),
  response: { mode: 'json', schema: listResponse },
})
export const editCreditGrantContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v1/admin/credit-grants/[grantId]',
  params,
  body: editBody,
  response: { mode: 'json', schema: grantResponse },
})
export const removeCreditGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/credit-grants/[grantId]/revoke',
  params,
  body: removeBody,
  response: { mode: 'json', schema: grantResponse },
})
const bulkBody = z.object({ rows: z.array(z.unknown()).min(1).max(100) })
const bulkResponse = z.object({
  results: z.array(
    z.discriminatedUnion('ok', [
      z.object({ index: z.number(), ok: z.literal(true), grant }),
      z.object({ index: z.number(), ok: z.literal(false), error: z.string() }),
    ])
  ),
  processed: z.number(),
})
export const bulkIssueCreditGrantsContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/credit-grants/bulk',
  body: bulkBody,
  response: { mode: 'json', schema: bulkResponse },
})

/*
 * The Admin dashboard adapter. Same operations and bodies as the service routes above, but
 * authenticated as a human dashboard session so audit rows name the operator.
 */
export const dashboardIssueCreditGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/credit-grants',
  body: issueCreditGrantBodySchema,
  response: { mode: 'json', schema: grantResponse },
})
export const dashboardListCreditGrantsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/dashboard/credit-grants',
  query: page.extend({ email: email.optional() }),
  response: { mode: 'json', schema: listResponse },
})
export const dashboardEditCreditGrantContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v1/admin/dashboard/credit-grants/[grantId]',
  params,
  body: editBody,
  response: { mode: 'json', schema: grantResponse },
})
export const dashboardRemoveCreditGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/credit-grants/[grantId]/revoke',
  params,
  body: removeBody,
  response: { mode: 'json', schema: grantResponse },
})
export const dashboardBulkIssueCreditGrantsContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/credit-grants/bulk',
  body: bulkBody,
  response: { mode: 'json', schema: bulkResponse },
})
export const listRecipientCreditGrantsContract = defineRouteContract({
  method: 'GET',
  path: '/api/credits/grants',
  query: page,
  response: { mode: 'json', schema: listResponse },
})
export const claimCreditGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/credits/grants/[grantId]/claim',
  params,
  body: z.object({ organizationId: organizationIdSchema }),
  response: { mode: 'json', schema: grantResponse },
})
