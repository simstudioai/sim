import { z } from 'zod'
import {
  adminCredentialAccessSchema,
  adminCredentialTarget,
  issueAdminCredentialInput,
  listAdminCredentialsInput,
} from '@/lib/admin/credentials/inputs'
import { defineRouteContract } from '@/lib/api/contracts/types'

const credentialSchema = z.object({
  id: z.string(),
  name: z.string(),
  audience: z.string(),
  access: adminCredentialAccessSchema,
  createdAt: z.string(),
  expiresAt: z.string(),
  revokedAt: z.string().nullable(),
})
export const issueAdminCredentialContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/service-credentials',
  body: issueAdminCredentialInput,
  response: {
    mode: 'json',
    status: 201,
    schema: z.object({ secret: z.string(), credential: credentialSchema }),
  },
})
export const listAdminCredentialsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/dashboard/service-credentials',
  query: listAdminCredentialsInput,
  response: {
    mode: 'json',
    schema: z.object({ credentials: z.array(credentialSchema), nextCursor: z.string().nullable() }),
  },
})
export const revokeAdminCredentialContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v1/admin/dashboard/service-credentials/[credentialId]',
  params: adminCredentialTarget,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
export const currentAdminCredentialContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/service-credentials/current',
  response: {
    mode: 'json',
    schema: z.object({
      principal: z.object({
        kind: z.literal('admin'),
        credential: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('environment') }),
          z.object({ kind: z.literal('service'), credentialId: z.string() }),
        ]),
        access: adminCredentialAccessSchema,
      }),
    }),
  },
})
