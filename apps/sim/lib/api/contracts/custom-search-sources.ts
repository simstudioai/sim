import { z } from 'zod'
import {
  customSearchQueriesSchema,
  customSearchRevisionSchema,
  customSearchSetupSchema,
  customSearchStateSchema,
  customSearchTrialSchema,
} from '@/lib/api/contracts/custom-search-setup'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { type ContractBodyInput, defineRouteContract } from '@/lib/api/contracts/types'
import { ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS } from '@/lib/assistant-actions/limits'

const idSchema = z.string().min(1).max(128)
const organizationParamsSchema = z.object({ id: organizationIdSchema })
const sourceParamsSchema = organizationParamsSchema.extend({ sourceId: idSchema })
const urlSchema = z.string().trim().min(1, 'Enter the address').max(2048)

const connectionBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a name').max(80, 'Use 80 characters or fewer'),
    url: urlSchema,
    /** The sign-in service the admin was shown and agreed to. */
    authorizationServer: z.string().min(1).max(2048),
    headers: z
      .array(
        z
          .object({
            name: z.string().trim().min(1, 'Enter a header name').max(128),
            /** Null keeps the saved value. */
            value: z.string().min(1, 'Enter a header value').max(4096).nullable(),
          })
          .strict()
      )
      .max(10, 'Add 10 headers or fewer'),
    oauthClientId: z.string().trim().min(1).max(512).nullable(),
    /** Omitted keeps the saved secret; null removes it. */
    oauthClientSecret: z.string().min(1).max(4096).nullable().optional(),
  })
  .strict()
export type CustomSourceConnectionBody = z.input<typeof connectionBodySchema>

/** Names the setup the form was opened on, so it never undoes a change made meanwhile. */
const configVersionSchema = z.number().int().nonnegative()

const toolEffectSchema = z.enum(['read', 'write'])
const sourceStatusSchema = z.enum(['setup', 'on', 'off'])
const accountSchema = z.object({
  credentialId: idSchema,
  displayName: z.string(),
  status: z.enum(['active', 'needs_reauth']),
})

const sourceSummarySchema = z.object({
  sourceId: idSchema,
  serverId: idSchema,
  name: z.string(),
  iconUrl: z.string().nullable(),
  status: sourceStatusSchema,
  /** The viewer's own connection. */
  account: accountSchema.nullable(),
})
export type CustomSourceSummary = z.output<typeof sourceSummarySchema>

const sourceToolSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS),
  /** Null for an added tool the server no longer lists: it can only be turned off. */
  version: z.string().nullable(),
  suggestedEffect: toolEffectSchema,
  /** Null while the tool is off: nobody can use it until an admin adds it. */
  effect: toolEffectSchema.nullable(),
})
export type CustomSourceTool = z.output<typeof sourceToolSchema>

const sourceDetailSchema = sourceSummarySchema.extend({
  url: z.string(),
  authorizationServer: z.string(),
  /** Header values are never returned. */
  headerNames: z.array(z.string()),
  oauthClientId: z.string().nullable(),
  hasOauthClientSecret: z.boolean(),
  configVersion: configVersionSchema,
  redirectUrl: z.string(),
  tools: z.array(sourceToolSchema),
})
export type CustomSourceDetail = z.output<typeof sourceDetailSchema>

const successSchema = z.object({ success: z.literal(true) })

export const listCustomSourcesContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/custom-sources',
  params: organizationParamsSchema,
  response: { mode: 'json', schema: z.object({ sources: z.array(sourceSummarySchema) }) },
})

export const inspectCustomSourceContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/custom-sources/inspect',
  params: organizationParamsSchema,
  body: z.object({ url: urlSchema }).strict(),
  response: {
    mode: 'json',
    schema: z.object({
      url: z.string(),
      authorizationServer: z.string(),
      requiresClient: z.boolean(),
      /** What to register with a sign-in service that needs an OAuth client. */
      redirectUrl: z.string(),
    }),
  },
})

export const createCustomSourceContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/custom-sources',
  params: organizationParamsSchema,
  body: connectionBodySchema,
  response: { mode: 'json', schema: z.object({ sourceId: idSchema, serverId: idSchema }) },
})

export const getCustomSourceContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]',
  params: sourceParamsSchema,
  response: { mode: 'json', schema: z.object({ source: sourceDetailSchema }) },
})

export const updateCustomSourceContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]',
  params: sourceParamsSchema,
  body: connectionBodySchema.extend({ configVersion: configVersionSchema }),
  response: { mode: 'json', schema: z.object({ reconnect: z.boolean() }) },
})

export const removeCustomSourceContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]',
  params: sourceParamsSchema,
  response: { mode: 'json', schema: successSchema },
})

export const removeCustomSourceIconContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/icon',
  params: sourceParamsSchema,
  response: { mode: 'json', schema: successSchema },
})

export const setCustomSourceOnContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/on',
  params: sourceParamsSchema,
  body: z.object({ on: z.boolean() }).strict(),
  response: { mode: 'json', schema: successSchema },
})

export const refreshCustomSourceToolsContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/tools/refresh',
  params: sourceParamsSchema,
  response: { mode: 'json', schema: successSchema },
})

export const sortCustomSourceToolsContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/tools',
  params: sourceParamsSchema,
  body: z
    .object({
      tools: z
        .array(
          z.union([
            z
              .object({
                name: z.string().min(1).max(128),
                effect: toolEffectSchema,
                version: z.string().min(1).max(128),
              })
              .strict(),
            /** Turns the tool off. */
            z.object({ name: z.string().min(1).max(128), effect: z.null() }).strict(),
          ])
        )
        .min(1)
        .max(1000),
    })
    .strict(),
  response: { mode: 'json', schema: successSchema },
})
export type SortCustomSourceToolsBody = ContractBodyInput<typeof sortCustomSourceToolsContract>

export const getCustomSourceSearchContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/search',
  params: sourceParamsSchema,
  response: { mode: 'json', schema: customSearchStateSchema },
})

/** `saved` is false when the setup did not work on the admin's account, and `trial` says why. */
export const saveCustomSourceSearchContract = defineRouteContract({
  method: 'PUT',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/search',
  params: sourceParamsSchema,
  body: z
    .object({
      setup: customSearchSetupSchema,
      queries: customSearchQueriesSchema,
      expectedRevision: customSearchRevisionSchema,
    })
    .strict(),
  response: {
    mode: 'json',
    schema: z.object({
      saved: z.boolean(),
      revision: customSearchRevisionSchema,
      trial: customSearchTrialSchema,
    }),
  },
})
export type SaveCustomSourceSearchBody = ContractBodyInput<typeof saveCustomSourceSearchContract>

export const removeCustomSourceSearchContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/search',
  params: sourceParamsSchema,
  query: z.object({ expectedRevision: z.coerce.number().pipe(customSearchRevisionSchema) }),
  response: { mode: 'json', schema: successSchema },
})

export const tryCustomSourceSearchContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/custom-sources/[sourceId]/search/try',
  params: sourceParamsSchema,
  /** Without a setup, tries the saved one. */
  body: z
    .object({ setup: customSearchSetupSchema.optional(), queries: customSearchQueriesSchema })
    .strict(),
  response: { mode: 'json', schema: customSearchTrialSchema },
})
