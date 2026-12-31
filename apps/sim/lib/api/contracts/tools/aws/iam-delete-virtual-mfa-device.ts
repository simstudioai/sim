import { z } from 'zod'
import {
  iamConnectionShape,
  iamMfaSerialNumberSchema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  serialNumber: iamMfaSerialNumberSchema,
})

export const awsIamDeleteVirtualMfaDeviceContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-virtual-mfa-device',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteVirtualMfaDeviceBody = ContractBody<
  typeof awsIamDeleteVirtualMfaDeviceContract
>
