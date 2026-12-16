import { z } from 'zod'

export const adminCredentialAccessSchema = z.enum(['read', 'write'])
export const issueAdminCredentialInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    access: adminCredentialAccessSchema,
    expiresInDays: z.number().int().min(1).max(365),
  })
  .strict()
export const listAdminCredentialsInput = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  after: z.string().uuid().optional(),
})
export const adminCredentialTarget = z.object({ credentialId: z.string().uuid() })
