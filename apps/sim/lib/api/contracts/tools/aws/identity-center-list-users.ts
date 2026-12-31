import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterIdentityStoreIdSchema,
  identityCenterMaxResultsSchema,
  identityCenterNextTokenSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  maxResults: identityCenterMaxResultsSchema.optional(),
  nextToken: identityCenterNextTokenSchema.optional(),
})

export const awsIdentityCenterListUsersContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/list-users',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      users: z.array(
        z.object({
          userId: z.string(),
          userName: z.string(),
          displayName: z.string().nullable(),
          email: z.string().nullable(),
          givenName: z.string().nullable(),
          familyName: z.string().nullable(),
          userStatus: z.string().nullable(),
          title: z.string().nullable(),
          externalIds: z.array(z.object({ issuer: z.string(), id: z.string() })),
        })
      ),
      nextToken: z.string().nullable(),
      count: z.number(),
    }),
  },
})
export type AwsIdentityCenterListUsersBody = ContractBody<typeof awsIdentityCenterListUsersContract>
