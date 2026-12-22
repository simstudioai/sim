import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { SOURCE_PROVIDER_KEYS } from '@/lib/mothership/sources/types'

const paramsSchema = z.object({ id: organizationIdSchema })
const sourceAccountSchema = z.object({
  credentialId: z.string(),
  displayName: z.string(),
  provider: z.enum(SOURCE_PROVIDER_KEYS),
  providerName: z.string(),
  /** The crawler cannot use it until its owner reconnects it. */
  needsReconnect: z.boolean(),
  /** Whether the crawler may use it: true unless it was opted out, bound yet or not. */
  isCrawled: z.boolean(),
})

export const listAssistantSourcesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/assistant-sources',
  params: paramsSchema,
  response: {
    mode: 'json',
    schema: z.object({ enabled: z.boolean(), accounts: z.array(sourceAccountSchema) }),
  },
})

export const setAssistantSourceContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/assistant-sources',
  params: paramsSchema,
  body: z.object({ credentialId: z.string().min(1).max(128), isCrawled: z.boolean() }),
  response: { mode: 'json', schema: z.object({ account: sourceAccountSchema }) },
})
