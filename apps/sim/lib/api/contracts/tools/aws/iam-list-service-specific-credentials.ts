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

const Schema = z
  .object({
    ...iamConnectionShape,
    userName: iamUserName64Schema.optional().nullable(),
    allUsers: z.boolean().optional().nullable(),
    serviceName: z.string().min(1, 'Service name cannot be empty').optional().nullable(),
    maxItems: iamMaxItemsSchema.optional().nullable(),
    marker: iamMarkerSchema.optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.allUsers && data.userName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Set either a user name or All Users, not both',
        path: ['allUsers'],
      })
    }
  })

export const awsIamListServiceSpecificCredentialsContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/iam/list-service-specific-credentials',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      serviceSpecificCredentials: z.array(
        z.object({
          userName: z.string(),
          serviceName: z.string(),
          serviceUserName: z.string().nullable(),
          serviceCredentialAlias: z.string().nullable(),
          serviceSpecificCredentialId: z.string(),
          status: z.string(),
          createDate: z.string().nullable(),
          expirationDate: z.string().nullable(),
        })
      ),
      ...iamPaginationResponseShape,
    }),
  },
})
export type AwsIamListServiceSpecificCredentialsBody = ContractBody<
  typeof awsIamListServiceSpecificCredentialsContract
>
