import { z } from 'zod'
import {
  iamConnectionShape,
  iamMarkerSchema,
  iamMaxItemsSchema,
  iamPaginationResponseShape,
  iamUserName64Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName64Schema.optional().nullable(),
  maxItems: iamMaxItemsSchema.optional().nullable(),
  marker: iamMarkerSchema.optional().nullable(),
})

export const awsIamListSshPublicKeysContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-ssh-public-keys',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      sshPublicKeys: z.array(
        z.object({
          userName: z.string(),
          sshPublicKeyId: z.string(),
          status: z.string(),
          uploadDate: z.string().nullable(),
        })
      ),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListSshPublicKeysBody = ContractBody<typeof awsIamListSshPublicKeysContract>
