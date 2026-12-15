import { z } from 'zod'
import { iamConnectionShape, iamUserName64Schema } from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * AWS lets `UserName` default to the caller; Sim requires it so a removal never lands on the
 * credential's own user.
 */
const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName64Schema,
})

export const awsIamDeleteLoginProfileContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-login-profile',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteLoginProfileBody = ContractBody<typeof awsIamDeleteLoginProfileContract>
