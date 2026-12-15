import { z } from 'zod'
import {
  iamConnectionShape,
  iamSshPublicKeyIdSchema,
  iamUserName64Schema,
} from '@/lib/api/contracts/tools/aws/iam-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

const Schema = z.object({
  ...iamConnectionShape,
  userName: iamUserName64Schema,
  sshPublicKeyId: iamSshPublicKeyIdSchema,
})

export const awsIamDeleteSshPublicKeyContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/delete-ssh-public-key',
  body: Schema,
  response: { mode: 'json', schema: z.object({ message: z.string() }) },
})
export type AwsIamDeleteSshPublicKeyBody = ContractBody<typeof awsIamDeleteSshPublicKeyContract>
