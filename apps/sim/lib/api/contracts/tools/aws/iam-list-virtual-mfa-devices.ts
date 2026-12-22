import { z } from 'zod'
import {
  iamConnectionShape,
  iamMarkerSchema,
  iamMaxItemsSchema,
  iamPaginationResponseShape,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  assignmentStatus: z
    .enum(['Assigned', 'Unassigned', 'Any'], {
      message: 'Assignment status must be one of: Assigned, Unassigned, Any',
    })
    .optional()
    .nullable(),
  maxItems: iamMaxItemsSchema.optional().nullable(),
  marker: iamMarkerSchema.optional().nullable(),
})

export const awsIamListVirtualMfaDevicesContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-virtual-mfa-devices',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      virtualMfaDevices: z.array(
        z.object({
          serialNumber: z.string(),
          enableDate: z.string().nullable(),
          userName: z.string().nullable(),
          userArn: z.string().nullable(),
        })
      ),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListVirtualMfaDevicesBody = ContractBody<
  typeof awsIamListVirtualMfaDevicesContract
>
