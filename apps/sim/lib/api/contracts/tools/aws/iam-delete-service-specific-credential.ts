import { z } from 'zod'
import {
  iamConnectionShape,
  iamServiceSpecificCredentialIdSchema,
  iamUserName64Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * AWS lets `UserName` default to the caller; Sim requires it so a removal never lands on the
 * credential's own user.
 */
const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName64Schema,
  serviceSpecificCredentialId: iamServiceSpecificCredentialIdSchema,
})

export const awsIamDeleteServiceSpecificCredentialContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-service-specific-credential',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteServiceSpecificCredentialBody = ContractBody<
  typeof awsIamDeleteServiceSpecificCredentialContract
>
