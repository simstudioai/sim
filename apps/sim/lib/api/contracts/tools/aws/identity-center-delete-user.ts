import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterIdentityStoreIdSchema,
  identityCenterUserIdSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  userId: identityCenterUserIdSchema,
})

export const awsIdentityCenterDeleteUserContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/delete-user',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIdentityCenterDeleteUserBody = ContractBody<
  typeof awsIdentityCenterDeleteUserContract
>
