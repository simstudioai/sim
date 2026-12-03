import { z } from 'zod'
import { type ContractJsonResponse, defineRouteContract } from '@/lib/api/contracts/types'
import { v2TimestampSchema } from '@/lib/api/contracts/v2/shared'
import { MANAGED_MCP_CONNECTOR_IDS } from '@/lib/credential-groups/managed-mcp-connectors'
import type { McpToolSchema, McpToolSchemaProperty } from '@/lib/mcp/types'

const MAX_MCP_REFRESH_SERVER_IDS = 100

const dateStringSchema = z.preprocess(
  (value) => (value instanceof Date ? value.toISOString() : value),
  v2TimestampSchema
)

const optionalStringFromNullableSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.string().optional()
)

const optionalDateStringFromNullableSchema = z.preprocess((value) => {
  if (value instanceof Date) return value.toISOString()
  return value === null ? undefined : value
}, v2TimestampSchema.optional())

const optionalNumberFromNullableSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.number().optional()
)

const optionalConnectionStatusFromNullableSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  // `connection_status` is a free-text column; tolerate an off-enum value as undefined
  // rather than failing the whole list's validation.
  z
    .enum(['connected', 'disconnected', 'error'])
    .optional()
    .catch(undefined)
)

const optionalHeadersFromNullableSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.record(z.string(), z.string()).optional()
)

export const mcpTransportSchema = z.enum(['streamable-http'])

/**
 * Transport as read back from storage. The `transport` column is free text, and
 * rows predating the Streamable HTTP consolidation (or copied verbatim by an
 * older fork) may still hold legacy `http`/`sse` values. Every server is operated
 * over Streamable HTTP regardless, so any non-canonical value normalizes to the
 * supported transport — this stops a single legacy row from failing the entire
 * server list's response validation.
 */
const mcpTransportResponseSchema = mcpTransportSchema.catch('streamable-http')

export const mcpAuthTypeSchema = z.enum(['none', 'headers', 'oauth'])
export const managedMcpConnectorIdSchema = z.enum(MANAGED_MCP_CONNECTOR_IDS)

const consecutiveFailuresSchema = z.preprocess(
  (value) => (typeof value === 'number' ? value : undefined),
  z.number().default(0)
)

export const mcpServerStatusConfigSchema = z
  .object({
    consecutiveFailures: consecutiveFailuresSchema,
    lastSuccessfulDiscovery: z.string().nullable().default(null),
  })
  .passthrough()

export const mcpToolSchemaPropertySchema: z.ZodType<McpToolSchemaProperty> = z.lazy(() =>
  z
    .object({
      type: z.union([z.string(), z.array(z.string())]).optional(),
      description: z.string().optional(),
      items: z
        .union([mcpToolSchemaPropertySchema, z.array(mcpToolSchemaPropertySchema)])
        .optional(),
      properties: z.record(z.string(), mcpToolSchemaPropertySchema).optional(),
      required: z.array(z.string()).optional(),
      enum: z.array(z.unknown()).optional(),
      default: z.unknown().optional(),
    })
    .passthrough()
)

export const mcpToolInputSchema: z.ZodType<McpToolSchema> = z
  .object({
    type: z.literal('object'),
    properties: z.record(z.string(), mcpToolSchemaPropertySchema).optional(),
    required: z.array(z.string()).optional(),
    description: z.string().optional(),
  })
  .passthrough()

export const mcpToolSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  inputSchema: mcpToolInputSchema,
  /** Server-authored below the `object` wrapper; passed through as discovered. */
  outputSchema: z
    .object({ type: z.literal('object') })
    .passthrough()
    .optional(),
  serverId: z.string(),
  canonicalServerId: z.string().optional(),
  serverName: z.string(),
  managedConnectorId: managedMcpConnectorIdSchema.optional(),
})

export const storedMcpToolSchema = z.object({
  workflowId: z.string(),
  workflowName: z.string(),
  serverId: z.string(),
  serverUrl: z.string().optional(),
  toolName: z.string(),
  schema: mcpToolInputSchema.optional(),
})

export const mcpServerSchema = z
  .object({
    id: z.string(),
    canonicalServerId: z.string().optional(),
    canonicalServerName: z.string().optional(),
    workspaceId: z.string(),
    name: z.string(),
    description: optionalStringFromNullableSchema,
    transport: mcpTransportResponseSchema,
    // Response-side tolerance: `auth_type` is a free-text column, so a value outside
    // the enum normalizes to undefined rather than failing the whole list's validation.
    authType: mcpAuthTypeSchema.optional().catch(undefined),
    url: optionalStringFromNullableSchema,
    timeout: optionalNumberFromNullableSchema,
    retries: optionalNumberFromNullableSchema,
    /**
     * Header *values* are the upstream credential and are served only to callers
     * who may already rewrite them; readers get `hasHeaders`/`headerNames` alone.
     */
    headers: optionalHeadersFromNullableSchema,
    hasHeaders: z.boolean().optional(),
    headerNames: z.array(z.string()).optional(),
    enabled: z.boolean(),
    connectionStatus: optionalConnectionStatusFromNullableSchema,
    lastError: z.string().nullable().optional(),
    statusConfig: z.preprocess(
      (value) => (value === null ? undefined : value),
      mcpServerStatusConfigSchema.optional()
    ),
    toolCount: optionalNumberFromNullableSchema,
    lastToolsRefresh: optionalDateStringFromNullableSchema,
    lastConnected: optionalDateStringFromNullableSchema,
    createdAt: dateStringSchema,
    updatedAt: dateStringSchema,
    deletedAt: optionalDateStringFromNullableSchema,
    oauthClientId: optionalStringFromNullableSchema,
    hasOauthClientSecret: z.boolean().optional(),
    credentialGroupId: optionalStringFromNullableSchema,
    managedConnectorId: z.preprocess(
      (value) => (value === null ? undefined : value),
      managedMcpConnectorIdSchema.optional()
    ),
  })
  .passthrough()
export type McpServer = z.output<typeof mcpServerSchema>

export const managedMcpCatalogSchema = z.object({
  servers: z.array(mcpServerSchema).max(500),
  tools: z.array(mcpToolSchema).max(500_000),
})

export type ManagedMcpCatalog = z.output<typeof managedMcpCatalogSchema>

export const mcpWorkspaceQuerySchema = z.object({
  workspaceId: z.string().min(1),
})

export const mcpServerIdParamsSchema = z.object({
  id: z.string().min(1),
})

export const createMcpServerBodySchema = z
  .object({
    name: z.string().min(1).max(255, 'name must be at most 255 characters'),
    description: z.string().max(2000, 'description must be at most 2000 characters').optional(),
    transport: mcpTransportSchema,
    url: z.string().optional(),
    authType: mcpAuthTypeSchema.optional(),
    headers: z.record(z.string(), z.string()).optional(),
    timeout: z.number().optional(),
    retries: z.number().optional(),
    enabled: z.boolean().optional(),
    source: z.string().optional(),
    workspaceId: z.string().optional(),
    oauthClientId: z.string().nullable().optional(),
    oauthClientSecret: z.string().nullable().optional(),
    managedConnectorId: z.never().optional(),
  })
  .passthrough()

export const updateMcpServerBodySchema = createMcpServerBodySchema.partial()

export const deleteMcpServerQuerySchema = mcpWorkspaceQuerySchema.extend({
  serverId: z.string().min(1),
  source: z.string().optional(),
})

export const deleteMcpServerByQuerySchema = z.object({
  serverId: z.string().optional(),
  source: z.string().optional(),
})

export const discoverMcpToolsQuerySchema = mcpWorkspaceQuerySchema.extend({
  serverId: z.string().optional(),
  refresh: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
})

export const refreshMcpToolsBodySchema = z.object({
  serverIds: z
    .array(z.string().min(1))
    .transform((serverIds) => [...new Set(serverIds)])
    .pipe(
      z
        .array(z.string())
        .max(
          MAX_MCP_REFRESH_SERVER_IDS,
          `At most ${MAX_MCP_REFRESH_SERVER_IDS} MCP servers can be refreshed at once`
        )
    ),
})

export const mcpEventsQuerySchema = z.object({
  workspaceId: z.string().min(1).nullable(),
})

export const mcpServeRouteParamsSchema = z.object({
  serverId: z.string().min(1),
})

export const mcpToolDiscoveryQuerySchema = z.object({
  serverId: z.string().optional(),
  refresh: z.string().optional(),
})

export const mcpToolResultSchema = z
  .object({
    content: z.array(z.unknown()).optional(),
    isError: z.boolean().optional(),
    structuredContent: z.unknown().optional(),
  })
  .passthrough()

export const mcpJsonRpcRequestSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: z.union([z.string(), z.number()]),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .passthrough()

export const mcpJsonRpcNotificationSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .passthrough()

export const mcpJsonRpcMessageSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
  })
  .passthrough()

export const mcpToolCallParamsSchema = z
  .object({
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough()

export const mcpServerTestBodySchema = z
  .object({
    name: z.string().min(1),
    transport: mcpTransportSchema,
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    timeout: z.number().optional(),
    workspaceId: z.string().optional(),
  })
  .passthrough()
export type McpServerTestBody = z.input<typeof mcpServerTestBodySchema>

export const mcpServerTestResultSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  error: z.string().optional(),
  authRequired: z.boolean().optional(),
  authType: mcpAuthTypeSchema.optional(),
  serverInfo: z
    .object({
      name: z.string(),
      version: z.string(),
    })
    .optional(),
  negotiatedVersion: z.string().optional(),
  supportedCapabilities: z.array(z.string()).optional(),
  toolCount: z.number().optional(),
  warnings: z.array(z.string()).optional(),
})
export type McpServerTestResult = z.output<typeof mcpServerTestResultSchema>

export const refreshMcpServerResultSchema = z.object({
  status: z.enum(['connected', 'disconnected', 'error']),
  toolCount: z.number(),
  lastConnected: z.string().nullable(),
  error: z.string().nullable(),
  workflowsUpdated: z.number(),
  updatedWorkflowIds: z.array(z.string()),
})
export type RefreshMcpServerResult = z.output<typeof refreshMcpServerResultSchema>

const mcpSuccessResponseSchema = <T extends z.ZodType>(dataSchema: T) =>
  z.object({
    success: z.literal(true),
    data: dataSchema,
  })

export const listMcpServersContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/servers',
  query: mcpWorkspaceQuerySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        servers: z.array(mcpServerSchema),
      })
    ),
  },
})

export const listManagedMcpCatalogContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/managed-connections',
  query: mcpWorkspaceQuerySchema,
  response: {
    mode: 'json',
    schema: managedMcpCatalogSchema,
  },
})
export type ListMcpServersResponse = ContractJsonResponse<typeof listMcpServersContract>

export const createMcpServerContract = defineRouteContract({
  method: 'POST',
  path: '/api/mcp/servers',
  body: createMcpServerBodySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        serverId: z.string(),
        updated: z.boolean().optional(),
        authType: mcpAuthTypeSchema.optional(),
      })
    ),
  },
})

export const deleteMcpServerContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/mcp/servers',
  query: deleteMcpServerQuerySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        message: z.string(),
      })
    ),
  },
})

export const updateMcpServerContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/mcp/servers/[id]',
  params: mcpServerIdParamsSchema,
  query: mcpWorkspaceQuerySchema,
  body: updateMcpServerBodySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        server: mcpServerSchema,
      })
    ),
  },
})

export const refreshMcpServerContract = defineRouteContract({
  method: 'POST',
  path: '/api/mcp/servers/[id]/refresh',
  params: mcpServerIdParamsSchema,
  query: mcpWorkspaceQuerySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(refreshMcpServerResultSchema),
  },
})

export const discoverMcpToolsContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/tools/discover',
  query: discoverMcpToolsQuerySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        tools: z.array(mcpToolSchema),
        totalCount: z.number(),
        byServer: z.record(z.string(), z.number()),
      })
    ),
  },
})
export type DiscoverMcpToolsResponse = ContractJsonResponse<typeof discoverMcpToolsContract>

export const listStoredMcpToolsContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/tools/stored',
  query: mcpWorkspaceQuerySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(
      z.object({
        tools: z.array(storedMcpToolSchema),
      })
    ),
  },
})

export const testMcpServerConnectionContract = defineRouteContract({
  method: 'POST',
  path: '/api/mcp/servers/test-connection',
  body: mcpServerTestBodySchema,
  response: {
    mode: 'json',
    schema: mcpSuccessResponseSchema(mcpServerTestResultSchema),
  },
})

export const startMcpOauthQuerySchema = z.object({
  serverId: z.string().min(1, 'serverId is required'),
  workspaceId: z.string().min(1, 'workspaceId is required'),
})

export const startMcpOauthResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('redirect'), authorizationUrl: z.string().url() }),
  z.object({ status: z.literal('already_authorized') }),
])
export type StartMcpOauthResult = z.output<typeof startMcpOauthResultSchema>

export const startMcpOauthContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/oauth/start',
  query: startMcpOauthQuerySchema,
  response: {
    mode: 'json',
    schema: startMcpOauthResultSchema,
  },
})

/**
 * Provider can return any subset depending on the outcome:
 * - success: `state` + `code`
 * - provider error: `error` + optional `error_description` + optional `state`
 * - malformed callback: nothing
 * All fields are optional so the route can render an HTML error page itself.
 */
export const mcpOauthCallbackQuerySchema = z.object({
  state: z.string().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
})

export const mcpOauthCallbackContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/oauth/callback',
  query: mcpOauthCallbackQuerySchema,
  response: { mode: 'text' },
})

/**
 * Sim's OAuth Client ID Metadata Document: the client details an MCP authorization server fetches
 * when Sim presents this document's URL as its `client_id`. Sim is a public PKCE client, so the
 * document carries no secret or key material, and `strict` keeps one from being added unnoticed.
 * Both authentication-method fields are present: the singular one is what MCP's profile and older
 * servers read, the plural one is what the current draft prefers.
 */
export const mcpOauthClientMetadataDocumentSchema = z
  .object({
    client_id: z.string().url(),
    client_name: z.string().min(1),
    client_uri: z.string().url(),
    logo_uri: z.string().url(),
    tos_uri: z.string().url().optional(),
    policy_uri: z.string().url().optional(),
    redirect_uris: z.array(z.string().url()).min(1),
    grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).min(1),
    response_types: z.array(z.literal('code')).min(1),
    token_endpoint_auth_method: z.literal('none'),
    token_endpoint_auth_methods_supported: z.array(z.literal('none')).min(1),
  })
  .strict()
export type McpOauthClientMetadataDocument = z.output<typeof mcpOauthClientMetadataDocumentSchema>

export const getMcpOauthClientMetadataDocumentContract = defineRouteContract({
  method: 'GET',
  path: '/api/mcp/oauth/client-metadata',
  response: {
    mode: 'json',
    schema: mcpOauthClientMetadataDocumentSchema,
  },
})

export const getAllowedMcpDomainsContract = defineRouteContract({
  method: 'GET',
  path: '/api/settings/allowed-mcp-domains',
  response: {
    mode: 'json',
    schema: z.object({
      allowedMcpDomains: z.array(z.string()).nullable(),
    }),
  },
})
