import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterIdentityStoreIdSchema,
  identityCenterMaxResultsSchema,
  identityCenterNextTokenSchema,
  identityCenterUserIdSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  userId: identityCenterUserIdSchema,
  maxResults: identityCenterMaxResultsSchema.optional(),
  nextToken: identityCenterNextTokenSchema.optional(),
})

export const awsIdentityCenterListGroupMembershipsForMemberContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/list-group-memberships-for-member',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      memberships: z.array(
        z.object({
          membershipId: z.string(),
          groupId: z.string(),
          userId: z.string().nullable(),
        })
      ),
      nextToken: z.string().nullable(),
      count: z.number(),
    }),
  },
})
export type AwsIdentityCenterListGroupMembershipsForMemberBody = ContractBody<
  typeof awsIdentityCenterListGroupMembershipsForMemberContract
>
