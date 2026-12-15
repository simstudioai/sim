import { z } from 'zod'
import {
  identityCenterConnectionShape,
  identityCenterIdentityStoreIdSchema,
  identityCenterUserAttributeSchema,
  identityCenterUserNameSchema,
} from '@/lib/api/contracts/tools/aws/identity-center-shared'
import type { ContractBody } from '@/lib/api/contracts/types'
import { defineRouteContract } from '@/lib/api/contracts/types'

/**
 * AWS documents `DisplayName` and `Name` as required when the identity store belongs to IAM
 * Identity Center, so Sim requires the display name and both name parts.
 */
const Schema = z.object({
  ...identityCenterConnectionShape,
  identityStoreId: identityCenterIdentityStoreIdSchema,
  userName: identityCenterUserNameSchema,
  displayName: identityCenterUserAttributeSchema('Display name'),
  givenName: identityCenterUserAttributeSchema('Given name'),
  familyName: identityCenterUserAttributeSchema('Family name'),
  email: identityCenterUserAttributeSchema('Email').optional().nullable(),
  title: identityCenterUserAttributeSchema('Title').optional().nullable(),
})

export const awsIdentityCenterCreateUserContract = defineRouteContract({
  method: 'POST',
  path: '/api/tools/identity-center/create-user',
  body: Schema,
  response: {
    mode: 'json',
    schema: z.object({
      message: z.string(),
      userId: z.string(),
      identityStoreId: z.string(),
    }),
  },
})
export type AwsIdentityCenterCreateUserBody = ContractBody<
  typeof awsIdentityCenterCreateUserContract
>
