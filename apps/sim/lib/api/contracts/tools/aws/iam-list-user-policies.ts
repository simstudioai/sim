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

export const awsIamListUserPoliciesContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-user-policies',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      policyNames: z.array(z.string()),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListUserPoliciesBody = ContractBody<typeof awsIamListUserPoliciesContract>
