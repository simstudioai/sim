import { z } from 'zod'
import {
  iamConnectionShape,
  iamMarkerSchema,
  iamMaxItemsSchema,
  iamPaginationResponseShape,
  iamUserName128Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName128Schema.optional().nullable(),
  maxItems: iamMaxItemsSchema.optional().nullable(),
  marker: iamMarkerSchema.optional().nullable(),
})

export const awsIamListMfaDevicesContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-mfa-devices',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      mfaDevices: z.array(
        z.object({
          userName: z.string(),
          serialNumber: z.string(),
          enableDate: z.string().nullable(),
        })
      ),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListMfaDevicesBody = ContractBody<typeof awsIamListMfaDevicesContract>
