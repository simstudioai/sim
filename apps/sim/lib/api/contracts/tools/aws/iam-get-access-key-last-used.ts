import { z } from 'zod'
import {
  iamAccessKeyIdentifierSchema,
  iamConnectionShape,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  accessKeyIdToCheck: iamAccessKeyIdentifierSchema,
})

export const awsIamGetAccessKeyLastUsedContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/get-access-key-last-used',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      userName: z.string(),
      lastUsedDate: z.string().nullable(),
      serviceName: z.string(),
      region: z.string(),
    }),
  },
})
export type AwsIamGetAccessKeyLastUsedBody = ContractBody<typeof awsIamGetAccessKeyLastUsedContract>
