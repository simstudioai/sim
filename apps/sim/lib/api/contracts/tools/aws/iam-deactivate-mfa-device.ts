import { z } from 'zod'
import {
  iamConnectionShape,
  iamMfaSerialNumberSchema,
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
  serialNumber: iamMfaSerialNumberSchema,
})

export const awsIamDeactivateMfaDeviceContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/deactivate-mfa-device',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeactivateMfaDeviceBody = ContractBody<typeof awsIamDeactivateMfaDeviceContract>
