import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterGroupIdSchema,
  identityCenterIdentityStoreIdSchema,
  identityCenterUserIdSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  groupId: identityCenterGroupIdSchema,
  userId: identityCenterUserIdSchema,
})

export const awsIdentityCenterCreateGroupMembershipContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/create-group-membership',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      message: z.string(),
      membershipId: z.string(),
      identityStoreId: z.string(),
    }),
  },
})
export type AwsIdentityCenterCreateGroupMembershipBody = ContractBody<
  typeof awsIdentityCenterCreateGroupMembershipContract
>
