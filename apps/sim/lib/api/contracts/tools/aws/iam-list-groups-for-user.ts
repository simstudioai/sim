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
  userName: iamUserName128Schema,
  maxItems: iamMaxItemsSchema.optional().nullable(),
  marker: iamMarkerSchema.optional().nullable(),
})

export const awsIamListGroupsForUserContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-groups-for-user',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      groups: z.array(
        z.object({
          groupName: z.string(),
          groupId: z.string(),
          arn: z.string(),
          path: z.string(),
          createDate: z.string().nullable(),
        })
      ),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListGroupsForUserBody = ContractBody<typeof awsIamListGroupsForUserContract>
