import {
  createMcpHandler,
  isLegacyRequest,
  type McpServer,
  ProtocolErrorCode,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type { NextRequest } from 'next/server'
import type { z } from 'zod'
import {
  authenticateV2ApiKey,
  V2ApiKeyUnauthenticatedError,
} from '@/lib/api/server/routes/v2-api-key-auth'
import type { V2CredentialHeaders } from '@/lib/api/server/routes/v2-credential-headers'
import {
  invalidJsonBodyResponse,
  type ParseRequestOptions,
  type RequestSlice,
  validationErrorResponse,
} from '@/lib/api/server/validation'
import { type OAuthAccessTokenOptions, parseBearerToken } from '@/lib/auth/oauth-access-token'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { describeResponseError, describeValidationError } from '@/lib/core/utils/response-error'

const NO_STORE = 'private, no-store'

/**
 * The credential an MCP request presents. MCP clients send whatever they hold
 * as `Authorization: Bearer`, so a bearer that is not one of Sim's OAuth access
 * tokens is an API key. `x-api-key` is accepted too; two different credentials
 * are refused rather than one being silently chosen.
 */
export function readMcpCredentialHeaders(headers: Headers): V2CredentialHeaders {
  const apiKey = headers.get('x-api-key')
  const bearer = parseBearerToken(headers)
  if ((headers.has('authorization') && !bearer) || (apiKey && bearer && apiKey !== bearer)) {
    throw new V2ApiKeyUnauthenticatedError('Provide one valid API key')
  }
  const oauthBearer = bearer?.startsWith(OAUTH_ACCESS_TOKEN_PREFIX) ? bearer : null
  return { apiKey: apiKey ?? (oauthBearer ? null : bearer), bearer: oauthBearer }
}

/**
 * Authenticates an MCP request, verifying OAuth tokens against the server's own audience. A server
 * for one organization names it, for the rate limits of its Search-only members.
 */
export function mcpCredentialAuth(audience: OAuthAccessTokenOptions, organizationId?: string) {
  return {
    authenticate(request: NextRequest) {
      return authenticateV2ApiKey(
        readMcpCredentialHeaders(request.headers),
        audience,
        organizationId
      )
    },
  }
}

/**
 * Serves one JSON-RPC message statelessly: the server exists for this request
 * only, so no credential outlives the request that presented it. A 2026-07-28
 * client's message carries its protocol version and is served by the SDK's
 * per-request handler; a 2025-era client's message goes through the stateless
 * transport it has always used, answered as JSON.
 *
 * The server's lists are built for this request and never change while it is served, so it never
 * advertises `listChanged`. Advertising it (the SDK's default once a tool, resource or prompt is
 * registered) invites a 2026-07-28 client to open a change subscription, which this server must
 * refuse, and some clients retry that refusal without end.
 */
export async function serveStatelessMcp(
  server: McpServer,
  request: Request,
  parsedBody: unknown
): Promise<Response> {
  const { tools, resources, prompts } = server.server.getCapabilities()
  server.server.registerCapabilities({
    ...(tools && { tools: { listChanged: false } }),
    ...(resources && { resources: { listChanged: false } }),
    ...(prompts && { prompts: { listChanged: false } }),
  })
  const legacy = await isLegacyRequest(request, parsedBody)
  const { response, served } = await dispatchMcpMessage(server, request, parsedBody, legacy)
  response.headers.set('Cache-Control', NO_STORE)
  if (response.status >= 400) await describeTransportRefusal(response, request, served === 'legacy')
  return response
}

/**
 * The SDK's per-request handler closes its transport once the answer is
 * delivered, so a streamed answer is never cut short; the 2025-era transport
 * answers as JSON, so its server closes as soon as the answer is built. A
 * 2026-07-28 message whose envelope the handler cannot read is answered by the
 * 2025-era transport instead (see {@link isRefusedEnvelope}).
 */
async function dispatchMcpMessage(
  server: McpServer,
  request: Request,
  parsedBody: unknown,
  legacy: boolean
): Promise<{ response: Response; served: 'modern' | 'legacy' }> {
  if (!legacy) {
    // Stateless and never pushes, so a subscription stream is refused in-band, after the SDK's checks.
    const response = await createMcpHandler(() => server, {
      legacy: 'reject',
      maxSubscriptions: 0,
    }).fetch(request, { parsedBody })
    if (!(await isRefusedEnvelope(response))) return { response, served: 'modern' }
    await server.close()
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    let response = await transport.handleRequest(request, { parsedBody })
    if (isRecordLike(parsedBody)) {
      if (parsedBody.method === 'tools/list') response = await withLegacyToolSchemas(response)
      else if (isUnknownToolCall(server, parsedBody)) response = await asLegacyToolError(response)
    }
    return { response, served: 'legacy' }
  } finally {
    await server.close()
  }
}

/**
 * Whether the 2026-07-28 handler refused a message because it could not read its per-request
 * envelope: an invalid-params 400, or a 400 with no readable JSON-RPC error. Such a message is
 * answered as a 2025-era server answers it, so the client falls back to the handshake it used
 * before this server spoke 2026-07-28 rather than losing the connection. Every other refusal keeps
 * its 2026-07-28 answer: version negotiation and header mismatches are answers the client acts
 * on, and a refusal raised once serving began must never be served a second time.
 */
async function isRefusedEnvelope(response: Response): Promise<boolean> {
  if (response.status !== 400) return false
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined)
  if (!isRecordLike(body) || !isRecordLike(body.error)) return true
  return body.error.code === ProtocolErrorCode.InvalidParams
}

function isUnknownToolCall(server: McpServer, message: Record<string, unknown>): boolean {
  if (message.method !== 'tools/call' || !isRecordLike(message.params)) return false
  const { name } = message.params
  return typeof name === 'string' && server.toolInputSchemaJson(name) === undefined
}

/**
 * A 2025-era call to a tool the server does not have, answered as v1 of the SDK
 * did: a tool error the model can read, not a protocol error. Only the SDK's
 * invalid-params answer is rewritten; every other answer passes through.
 */
async function asLegacyToolError(response: Response): Promise<Response> {
  if (response.status !== 200) return response
  const body: unknown = await response.clone().json()
  if (!isRecordLike(body) || !isRecordLike(body.error)) return response
  const { code, message } = body.error
  if (code !== ProtocolErrorCode.InvalidParams || typeof message !== 'string') return response
  return Response.json(
    {
      result: { content: [{ type: 'text', text: `MCP error ${code}: ${message}` }], isError: true },
      jsonrpc: '2.0',
      id: body.id,
    },
    response
  )
}

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'

/**
 * A 2025-era tools/list as v1 of the SDK gave it: every schema declared draft-07,
 * which clients compiling it with a draft-07 validator expect, and every tool's
 * task support forbidden. Our schemas convert the same in both dialects.
 */
async function withLegacyToolSchemas(response: Response): Promise<Response> {
  if (response.status !== 200) return response
  const body: unknown = await response.json()
  if (!isRecordLike(body) || !isRecordLike(body.result) || !Array.isArray(body.result.tools)) {
    return Response.json(body, response)
  }
  const tools = body.result.tools.map((tool) => (isRecordLike(tool) ? legacyTool(tool) : tool))
  return Response.json({ ...body, result: { ...body.result, tools } }, response)
}

function legacyTool(tool: Record<string, unknown>): Record<string, unknown> {
  return {
    ...tool,
    inputSchema: draft07(tool.inputSchema),
    ...(tool.outputSchema ? { outputSchema: draft07(tool.outputSchema) } : {}),
    execution: { taskSupport: 'forbidden' },
  }
}

function draft07(schema: unknown): unknown {
  return isRecordLike(schema) ? { ...schema, $schema: DRAFT_07 } : schema
}

const UNSUPPORTED_PROTOCOL_VERSION = 'Bad Request: Unsupported protocol version'

/**
 * Records why the SDK refused a request (an unsupported protocol version, a
 * malformed JSON-RPC message) for the route's log line. A 2025-era refusal is
 * fixed text except for a value after a second `: `; a 2026-07-28 refusal can
 * quote the method or name the caller sent after its first `: `. Either value
 * is dropped; an unsupported 2025-era version header is kept, bounded, as the
 * detail. A 2026-07-28 client naming a revision this server does not serve is
 * the protocol's ordinary version negotiation, so it is logged as expected.
 */
async function describeTransportRefusal(
  response: Response,
  request: Request,
  legacy: boolean
): Promise<void> {
  let body: unknown
  try {
    body = await response.clone().json()
  } catch {
    return
  }
  const error = isRecordLike(body) ? body.error : undefined
  if (!isRecordLike(error)) return
  if (error.code === ProtocolErrorCode.UnsupportedProtocolVersion) {
    const requested = isRecordLike(error.data) ? error.data.requested : undefined
    describeResponseError(response, {
      errorCode: String(error.code),
      errorReason: UNSUPPORTED_PROTOCOL_VERSION,
      ...(typeof requested === 'string' ? { errorDetail: truncate(requested, 40) } : {}),
      expected: true,
    })
    return
  }
  const reason =
    typeof error.message === 'string'
      ? truncate(error.message.split(': ', legacy ? 2 : 1).join(': '), 200)
      : undefined
  const protocolVersion = request.headers.get('mcp-protocol-version')
  describeResponseError(response, {
    errorCode: String(error.code),
    ...(reason ? { errorReason: reason } : {}),
    ...(protocolVersion && reason === UNSUPPORTED_PROTOCOL_VERSION
      ? { errorDetail: truncate(protocolVersion, 40) }
      : {}),
  })
}

/**
 * `parseRequest` options for an MCP route: the default 400 bodies, described
 * for the route's log line. A JSON-RPC message keeps keys the caller chose, so
 * a validation failure names only the slice.
 */
export const MCP_PARSE_ERROR_RESPONSES = {
  validationErrorResponseBySlice(error: z.ZodError, slice: RequestSlice) {
    const response = validationErrorResponse(error)
    describeValidationError(response, error, slice, { sliceOnly: true })
    return response
  },
  invalidJsonResponse() {
    const response = invalidJsonBodyResponse()
    describeResponseError(response, { errorCode: 'BAD_REQUEST', errorReason: 'invalid_json' })
    return response
  },
} satisfies ParseRequestOptions

/** Stateless servers take POST only; callers authenticate before answering 405. */
export function mcpMethodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'Cache-Control': NO_STORE } })
}
