import { z } from 'zod'
import {
  customSearchQueriesSchema,
  customSearchRevisionSchema,
  customSearchSetupSchema,
  customSearchStateSchema,
  customSearchTrialSchema,
} from '@/lib/api/contracts/custom-search-setup'
import {
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2ResourceWebUrlSchema,
} from '@/lib/api/contracts/v2/shared'

const collectionPath = '/api/v2/organizations/[organizationId]/search/custom-sources'
const sourcePath = `${collectionPath}/[sourceId]`

const organizationParams = z.strictObject({
  organizationId: organizationIdSchema.describe('Organization identifier.'),
})
const sourceParams = organizationParams.extend({
  sourceId: nonEmptyIdSchema.describe('Custom Search source identifier.'),
})

const nameSchema = z
  .string()
  .trim()
  .min(1, 'name cannot be empty')
  .max(80, 'name cannot exceed 80 characters')
  .describe('Name people see for the source.')
const urlSchema = z
  .string()
  .trim()
  .min(1, 'url cannot be empty')
  .max(2048)
  .describe('Address of the MCP server.')
const authorizationServerSchema = z
  .string()
  .min(1, 'authorizationServer cannot be empty')
  .max(2048)
  .describe('Sign-in service the server uses, exactly as Inspect custom Search source returns it.')
const headersSchema = z
  .array(
    z.strictObject({
      name: z.string().trim().min(1, 'name cannot be empty').max(128).describe('Header name.'),
      value: z
        .string()
        .min(1, 'value cannot be empty')
        .max(4096)
        .nullable()
        .describe('Header value. Null keeps the saved value of an existing header.'),
    })
  )
  .max(10, 'headers cannot hold more than 10 headers')
const oauthClientIdSchema = z.string().trim().min(1).max(512).nullable()
const oauthClientSecretSchema = z.string().min(1).max(4096).nullable()

const effectSchema = z.enum(['read', 'write'])
const toolNameSchema = z.string().min(1).max(128).describe('Tool name on the MCP server.')

const accountSchema = z
  .object({
    displayName: z.string().describe('Name of the connected account.'),
    status: z
      .enum(['active', 'needs_reauth'])
      .describe('`needs_reauth` when the person must sign in again in the browser.'),
  })
  .nullable()
  .describe(
    'The calling person’s own connected account, or null. Connect one in the browser at `webUrl`.'
  )

const sourceSummarySchema = z.object({
  id: z.string().describe('Custom Search source identifier.'),
  name: nameSchema,
  status: z
    .enum(['setup', 'on', 'off'])
    .describe('`setup` until the source is first enabled. People can use it only while `on`.'),
  account: accountSchema,
  webUrl: v2ResourceWebUrlSchema,
})

const sourceDetailSchema = sourceSummarySchema.extend({
  url: z.string().describe('Address of the MCP server.'),
  authorizationServer: z.string().describe('Sign-in service the server uses.'),
  headerNames: z
    .array(z.string())
    .describe('Names of the extra headers Sim sends. Their values are never returned.'),
  oauthClientId: z.string().nullable().describe('OAuth client Sim signs people in with, if any.'),
  hasOauthClientSecret: z.boolean().describe('Whether a client secret is saved. Never returned.'),
  redirectUrl: z.string().describe('Redirect URL to register with a sign-in service.'),
  configVersion: z
    .number()
    .int()
    .describe('Version of the connection. Pass it to Update custom Search source.'),
  tools: z
    .array(
      z.object({
        name: toolNameSchema,
        description: z.string().describe('What the server says about the tool.'),
        version: z
          .string()
          .nullable()
          .describe(
            'Version of the tool as listed. Pass it when marking the tool. Null when the server no longer lists it, and then it can only be turned off.'
          ),
        suggestedEffect: effectSchema.describe('Mark suggested by what the server declares.'),
        effect: effectSchema.nullable().describe('Saved mark, or null while the tool is off.'),
      })
    )
    .describe('Tools connected accounts listed. Empty until an account is connected.'),
})

export const v2ListCustomSearchSourcesContract = defineRouteContract({
  method: 'GET',
  path: collectionPath,
  params: organizationParams,
  query: noInputSchema,
  response: { mode: 'json', schema: v2CursorListResponse(sourceSummarySchema, { paged: false }) },
})

export const v2InspectCustomSearchSourceContract = defineRouteContract({
  method: 'POST',
  path: `${collectionPath}/inspect`,
  params: organizationParams,
  query: noInputSchema,
  body: z.strictObject({ url: urlSchema }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        url: z.string().describe('Address to save.'),
        authorizationServer: z
          .string()
          .describe('Sign-in service to confirm and pass when creating the source.'),
        requiresClient: z
          .boolean()
          .describe('Whether the sign-in service needs an OAuth client you registered with it.'),
        redirectUrl: z.string().describe('Redirect URL to register with that OAuth client.'),
      })
    ),
  },
})

export const v2CreateCustomSearchSourceContract = defineRouteContract({
  method: 'POST',
  path: collectionPath,
  params: organizationParams,
  query: noInputSchema,
  body: z.strictObject({
    name: nameSchema,
    url: urlSchema,
    authorizationServer: authorizationServerSchema,
    headers: headersSchema.default([]).describe('Extra headers Sim sends to the server.'),
    oauthClientId: oauthClientIdSchema
      .default(null)
      .describe('OAuth client identifier, when the sign-in service needs one.'),
    oauthClientSecret: oauthClientSecretSchema
      .optional()
      .describe('Secret of that OAuth client. Stored encrypted and never returned.'),
  }),
  response: {
    mode: 'json',
    status: 201,
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Custom Search source identifier.'),
        name: nameSchema,
        webUrl: v2ResourceWebUrlSchema,
      })
    ),
  },
})

export const v2GetCustomSearchSourceContract = defineRouteContract({
  method: 'GET',
  path: sourcePath,
  params: sourceParams,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(sourceDetailSchema) },
})

export const v2UpdateCustomSearchSourceContract = defineRouteContract({
  method: 'PATCH',
  path: sourcePath,
  params: sourceParams,
  query: noInputSchema,
  body: z
    .strictObject({
      configVersion: z
        .number()
        .int()
        .nonnegative()
        .describe('Version the source was read at. A connection changed since returns 409.'),
      name: nameSchema.optional(),
      url: urlSchema.optional(),
      authorizationServer: authorizationServerSchema.optional(),
      headers: headersSchema
        .optional()
        .describe(
          'Complete replacement list of extra headers. Omit to keep the saved ones, except when moving to another host, which needs their values again.'
        ),
      oauthClientId: oauthClientIdSchema
        .optional()
        .describe('OAuth client identifier. Null removes it.'),
      oauthClientSecret: oauthClientSecretSchema
        .optional()
        .describe('Replacement client secret. Null removes it.'),
    })
    .refine(
      ({ configVersion: _, ...changes }) =>
        Object.values(changes).some((value) => value !== undefined),
      'Provide at least one of name, url, authorizationServer, headers, oauthClientId, or oauthClientSecret.'
    ),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Custom Search source identifier.'),
        reconnect: z
          .boolean()
          .describe('Whether the change ended everyone’s connections, so each person reconnects.'),
      })
    ),
  },
})

export const v2DeleteCustomSearchSourceContract = defineRouteContract({
  method: 'DELETE',
  path: sourcePath,
  params: sourceParams,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Deleted custom Search source identifier.'),
        deleted: z
          .literal(true)
          .describe('The source was removed. Connections are ended asynchronously.'),
      })
    ),
  },
})

const statusResponse = v2DataResponse(
  z.object({
    id: z.string().describe('Custom Search source identifier.'),
    status: z.enum(['on', 'off']).describe('Whether people can use the source.'),
  })
)

export const v2EnableCustomSearchSourceContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/enable`,
  params: sourceParams,
  query: noInputSchema,
  response: { mode: 'json', schema: statusResponse },
})

export const v2DisableCustomSearchSourceContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/disable`,
  params: sourceParams,
  query: noInputSchema,
  response: { mode: 'json', schema: statusResponse },
})

export const v2DescribeCustomSearchSourceToolsContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/tools/describe`,
  params: sourceParams,
  query: noInputSchema,
  body: z.strictObject({
    names: z
      .array(toolNameSchema)
      .min(1)
      .max(10, 'names cannot hold more than 10 tools')
      .optional()
      .describe('Tools to return with their inputs. Omit to list every read tool in brief.'),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        tools: z
          .array(
            z.object({
              name: toolNameSchema,
              description: z.string().describe('What the server says about the tool.'),
              inputSchema: z
                .record(z.string(), z.unknown().describe('One JSON Schema keyword.'))
                .optional()
                .describe('JSON Schema of the arguments. Only for tools asked for by name.'),
              outputSchema: z
                .record(z.string(), z.unknown().describe('One JSON Schema keyword.'))
                .optional()
                .describe('JSON Schema of the result, when the server gives a short one.'),
            })
          )
          .describe('Tools of the source marked as read that the caller’s account can use.'),
      })
    ),
  },
})

export const v2RefreshCustomSearchSourceToolsContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/tools/refresh`,
  params: sourceParams,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Custom Search source identifier.'),
        refreshed: z.literal(true).describe('The tools were listed again.'),
      })
    ),
  },
})

export const v2UpdateCustomSearchSourceToolsContract = defineRouteContract({
  method: 'PATCH',
  path: `${sourcePath}/tools`,
  params: sourceParams,
  query: noInputSchema,
  body: z.strictObject({
    tools: z
      .array(
        z.union([
          z.strictObject({
            name: toolNameSchema,
            effect: effectSchema.describe('`read` only when the tool changes nothing.'),
            version: z
              .string()
              .min(1)
              .max(128)
              .describe('Version from Get custom Search source. A tool changed since returns 409.'),
          }),
          z.strictObject({
            name: toolNameSchema,
            effect: z.null().describe('Turns the tool off.'),
          }),
        ])
      )
      .min(1, 'tools cannot be empty')
      .max(1000)
      .describe('Tools to mark or turn off. Tools left out keep their mark.'),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Custom Search source identifier.'),
        changed: z.number().int().describe('How many tools changed.'),
      })
    ),
  },
})

export const v2CallCustomSearchSourceToolContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/tools/call`,
  params: sourceParams,
  query: noInputSchema,
  body: z.strictObject({
    tool: toolNameSchema,
    arguments: z
      .record(z.string().min(1).max(200), z.json().describe('One argument.'))
      .default({})
      .describe('Arguments of the call, as the tool’s input schema describes them.'),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        result: z
          .string()
          .describe(
            'The tool’s response as JSON text. Blank fields and sign-in links are removed.'
          ),
        truncated: z.boolean().describe('Whether the response was cut to fit.'),
      })
    ),
  },
})

export const v2GetCustomSearchSourceSetupContract = defineRouteContract({
  method: 'GET',
  path: `${sourcePath}/setup`,
  params: sourceParams,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(customSearchStateSchema) },
})

export const v2TryCustomSearchSourceSetupContract = defineRouteContract({
  method: 'POST',
  path: `${sourcePath}/setup/try`,
  params: sourceParams,
  query: noInputSchema,
  body: z.strictObject({
    setup: customSearchSetupSchema
      .optional()
      .describe('Setup to try without saving it. Omit to try the saved one.'),
    queries: customSearchQueriesSchema,
  }),
  response: { mode: 'json', schema: v2DataResponse(customSearchTrialSchema) },
})

export const v2SaveCustomSearchSourceSetupContract = defineRouteContract({
  method: 'PUT',
  path: `${sourcePath}/setup`,
  params: sourceParams,
  query: noInputSchema,
  body: z.strictObject({
    setup: customSearchSetupSchema.describe('Complete replacement setup.'),
    queries: customSearchQueriesSchema,
    expectedRevision: customSearchRevisionSchema.describe(
      'Revision the setup was read at. A newer one returns 409.'
    ),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        saved: z
          .boolean()
          .describe('False when the setup did not work on the caller’s account. `trial` says why.'),
        revision: customSearchRevisionSchema.describe('Current revision of the saved setup.'),
        trial: customSearchTrialSchema.describe('What the setup did on the caller’s account.'),
      })
    ),
  },
})

export const v2DeleteCustomSearchSourceSetupContract = defineRouteContract({
  method: 'DELETE',
  path: `${sourcePath}/setup`,
  params: sourceParams,
  query: z.strictObject({
    expectedRevision: z.coerce
      .number()
      .int('expectedRevision must be a whole number')
      .nonnegative('expectedRevision cannot be negative')
      .describe('Revision the setup was read at. A newer one returns 409.'),
  }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({
        id: z.string().describe('Custom Search source identifier.'),
        deleted: z.literal(true).describe('The search setup was removed.'),
      })
    ),
  },
})
