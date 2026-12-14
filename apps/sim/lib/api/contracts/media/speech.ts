import { z } from 'zod'
import { resourceOwnerSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const speechTokenBodySchema = resourceOwnerSchema

const speechTokenResponseSchema = z.object({
  token: z.string(),
})

export const speechTokenContract = defineRouteContract({
  method: 'POST',
  path: '/api/speech/token',
  body: speechTokenBodySchema,
  response: { mode: 'json', schema: speechTokenResponseSchema },
})
