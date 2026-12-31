import { z } from 'zod'
import {
  iamConnectionShape,
  iamInlinePolicyNameSchema,
  iamUserName128Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName128Schema,
  policyName: iamInlinePolicyNameSchema,
})

export const awsIamDeleteUserPolicyContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-user-policy',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteUserPolicyBody = ContractBody<typeof awsIamDeleteUserPolicyContract>
