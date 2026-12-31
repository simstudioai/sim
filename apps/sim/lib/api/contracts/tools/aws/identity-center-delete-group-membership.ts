import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterIdentityStoreIdSchema,
  identityCenterMembershipIdSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  membershipId: identityCenterMembershipIdSchema,
})

export const awsIdentityCenterDeleteGroupMembershipContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/delete-group-membership',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIdentityCenterDeleteGroupMembershipBody = ContractBody<
  typeof awsIdentityCenterDeleteGroupMembershipContract
>
