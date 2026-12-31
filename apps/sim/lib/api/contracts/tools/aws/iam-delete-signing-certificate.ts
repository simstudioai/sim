import { z } from 'zod'
import {
  iamConnectionShape,
  iamSigningCertificateIdSchema,
  iamUserName128Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * AWS lets `UserName` default to the caller; Sim requires it so a removal never lands on the
 * credential's own user.
 */
const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName128Schema,
  certificateId: iamSigningCertificateIdSchema,
})

export const awsIamDeleteSigningCertificateContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-signing-certificate',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteSigningCertificateBody = ContractBody<
  typeof awsIamDeleteSigningCertificateContract
>
