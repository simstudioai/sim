import { z } from 'zod'
import { iamConnectionShape, iamUserName64Schema } from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName64Schema,
})

export const awsIamDeleteUserPermissionsBoundaryContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-user-permissions-boundary',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteUserPermissionsBoundaryBody = ContractBody<
  typeof awsIamDeleteUserPermissionsBoundaryContract
>
