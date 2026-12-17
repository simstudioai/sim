import { z } from 'zod'

export const usageLimitReadSchema = z.object({
  context: z.enum(['user', 'organization']).optional().default('user'),
  userId: z.string().optional(),
  organizationId: z.string().optional(),
  memberLimit: z.coerce.number().int().min(1).max(100).default(50),
  memberOffset: z.coerce.number().int().min(0).default(0),
})
export const usageLimitUpdateSchema = z
  .object({
    limit: z.number().min(0, 'Limit must be a non-negative number'),
    context: z.enum(['user', 'organization']).optional().default('user'),
    organizationId: z.string().optional(),
  })
  .refine((data) => data.context !== 'organization' || data.organizationId, {
    message: 'Organization ID is required when context is organization',
  })
/**
 * A credit limit in whole credits: a member's cap, the default cap, or a workspace budget, as
 * every surface that writes or reports one accepts it.
 */
export const creditLimitSchema = z
  .number()
  .int('Credit limit must be a whole number of credits')
  .min(0, 'Credit limit cannot be negative')
  .max(Number.MAX_SAFE_INTEGER, 'Credit limit is too large')

/**
 * A member's own cap: whole credits, `'unlimited'` to exempt them from the organization default,
 * or null to clear it so they follow the default.
 */
export const memberCreditLimitUpdateSchema = z.object({
  creditLimit: z.union([creditLimitSchema, z.literal('unlimited'), z.null()], {
    error: 'Credit limit must be a whole number of credits, "unlimited", or null',
  }),
})

export const defaultMemberCreditLimitUpdateSchema = z.object({
  creditLimit: creditLimitSchema.nullable(),
})

/** A workspace's monthly credit budget in whole credits; removing one is its own request. */
export const workspaceBudgetUpdateSchema = z.object({
  creditLimit: creditLimitSchema,
})
export type MemberCreditLimit = z.output<typeof memberCreditLimitUpdateSchema>['creditLimit']
export type UsageLimitReadInput = z.input<typeof usageLimitReadSchema>
export type UsageLimitUpdateInput = z.input<typeof usageLimitUpdateSchema>
