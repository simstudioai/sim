/**
 * MCP Serve Endpoint - Implements MCP protocol for workflow servers using SDK types.
 */

import {
  type CallToolResult,
  ErrorCode,
  type InitializeResult,
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCError,
  type JSONRPCMessage,
  type JSONRPCResultResponse,
  LATEST_PROTOCOL_VERSION,
  type ListToolsResult,
  type RequestId,
  RequestIdSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { AuditAction, AuditResourceType, recordAccessDenied, servedRequest } from '@sim/audit'
import {
  isReadOnlyApiKeyPrincipal,
  isUserCredentialPrincipal,
  type OAuthAccessTokenPrincipal,
  type Principal,
  type WorkflowExecutionPrincipal,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  workflow,
  workflowDeploymentVersion,
  workflowMcpServer,
  workflowMcpTool,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { actionableApiKeyError, READ_ONLY_API_KEY_DENIED } from '@/lib/api-key/policy-messages'
import {
  mcpJsonRpcNotificationSchema,
  mcpJsonRpcRequestSchema,
  mcpServeRouteParamsSchema,
  mcpToolCallParamsSchema,
} from '@/lib/api/contracts/mcp'
import { type AuthResult, checkHybridAuth } from '@/lib/auth/hybrid'
import {
  InvalidOAuthAccessTokenError,
  parseBearerToken,
  verifyOAuthAccessToken,
} from '@/lib/auth/oauth-access-token'
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_API_READ_SCOPE,
  OAUTH_API_WRITE_SCOPE,
  type OAuthApiScope,
  oauthScopeSatisfies,
} from '@/lib/auth/oauth-provider'
import {
  assertBillingAttributionSnapshot,
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
} from '@/lib/billing/core/attribution'
import {
  InsufficientScopeError,
  NoWorkspaceAccessError,
  userCredentialRefusalError,
  WorkspaceApiKeyScopeAuthorizationError,
} from '@/lib/core/application'
import { ReadOnlyApiKeyError } from '@/lib/core/application/oauth-authorization'
import { recordOperationRefusal } from '@/lib/core/application/refusal-audit'
import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import { acceptsMediaType } from '@/lib/core/utils/media-types'
import { generateRequestId } from '@/lib/core/utils/request'
import { describeResponseError } from '@/lib/core/utils/response-error'
import { encodeSSE, encodeSSEComment, SSE_HEADERS } from '@/lib/core/utils/sse'
import {
  assertContentLengthWithinLimit,
  assertKnownSizeWithinLimit,
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { parseCallChain, SIM_VIA_HEADER } from '@/lib/execution/call-chain'
import { mcpServerOperations } from '@/lib/mcp/application/operations'
import {
  MAX_MCP_PARAMETER_SCHEMA_BYTES,
  MAX_MCP_TOOLS_LIST_RESPONSE_BYTES,
  MAX_MCP_TOOLS_PER_SERVER,
  MAX_MCP_WORKFLOW_RESPONSE_BYTES,
} from '@/lib/mcp/constants'
import { withWorkflowMcpAuthChallenge } from '@/lib/mcp/oauth-metadata'
import { buildWorkflowMcpServerUrl } from '@/lib/mcp/urls'
import { getMeaningfulWorkflowDescription } from '@/lib/mcp/workflow-tool-schema'
import { executeWorkflowService } from '@/lib/workflows/executor/execute-service'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'
import {
  PublicApiNotAllowedError,
  validatePublicApiAllowed,
} from '@/ee/access-control/utils/permission-check'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { refuseResolvedSecretProjection } from '@/executor/utils/resolved-secret-projection-refusal'
import {
  isResolvedSecretTraceProvenanceV1,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('WorkflowMcpServeAPI')
const MAX_MCP_SERVE_BODY_BYTES = 10 * 1024 * 1024
const MAX_MCP_WORKFLOW_REQUEST_BYTES = 10 * 1024 * 1024
const MAX_MCP_TOOL_RESULT_TEXT_BYTES = 10 * 1024 * 1024
const MAX_MCP_TOOLS_LIST_COUNT = MAX_MCP_TOOLS_PER_SERVER
const MAX_MCP_TOOLS_LIST_SCHEMA_BYTES = MAX_MCP_PARAMETER_SCHEMA_BYTES
const MCP_STREAM_KEEPALIVE_INTERVAL_MS = 15_000
const MB = 1024 * 1024

function negotiateProtocolVersion(rpcParams: unknown): string {
  const requested =
    rpcParams && typeof rpcParams === 'object' && 'protocolVersion' in rpcParams
      ? (rpcParams as { protocolVersion?: unknown }).protocolVersion
      : undefined
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested
  }
  return LATEST_PROTOCOL_VERSION
}

export const dynamic = 'force-dynamic'

interface RouteParams {
  serverId: string
}

interface ExecuteAuthContext {
  userId: string
  useAuthenticatedUserAsActor: boolean
  principal: WorkflowExecutionPrincipal
}

function createResponse(id: RequestId, result: unknown): JSONRPCResultResponse {
  return {
    jsonrpc: '2.0',
    id,
    result: result as JSONRPCResultResponse['result'],
  }
}

function createError(
  id: RequestId,
  code: ErrorCode | number,
  message: string,
  data?: unknown
): JSONRPCError {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data !== undefined && { data }) },
  }
}

type NotARequestReason =
  | 'batch'
  | 'not_an_object'
  | 'invalid_response'
  | 'missing_method'
  | 'invalid_id'
  | 'invalid_version'
  | 'not_a_request'

/**
 * Names the shape of a body that is neither a notification, a response, nor a request, so the
 * log line says what a client sent without logging the body. JSON-RPC batches are refused: the
 * 2025-06-18 transport removed them and this route answers one message per POST.
 */
function describeNotARequest(body: unknown): NotARequestReason {
  if (Array.isArray(body)) return 'batch'
  if (!isRecordLike(body)) return 'not_an_object'
  if (body.jsonrpc !== '2.0') return 'invalid_version'
  if (body.method === undefined && ('result' in body || 'error' in body)) return 'invalid_response'
  if (typeof body.method !== 'string') return 'missing_method'
  if ('id' in body && !RequestIdSchema.safeParse(body.id).success) return 'invalid_id'
  return 'not_a_request'
}

/** A 400 for a body that is not a usable JSON-RPC message, with its reason kept for the route's log line. */
function malformedMessageResponse(
  code: ErrorCode,
  message: string,
  reason: 'invalid_json' | 'invalid_notification' | 'invalid_request' | NotARequestReason
): NextResponse {
  const response = NextResponse.json(createError(0, code, message), { status: 400 })
  describeResponseError(response, { errorCode: String(code), errorReason: reason })
  return response
}

const SESSION_SIGNAL_STATUSES = new Set([400, 401, 404])

/**
 * Answers a well-formed request with a JSON-RPC error. Streamable HTTP clients read a 400, 401,
 * or 404 as a lost or unauthenticated session and reconnect instead of surfacing the error, so
 * those go out at 200, as the SDK server sends them; every other status keeps its limit, retry,
 * or alarm meaning. A malformed message has no request to answer and keeps its 400.
 */
function jsonRpcErrorResponse(
  error: JSONRPCError,
  init: { status?: number; headers?: HeadersInit } = {}
): NextResponse {
  const status =
    init.status === undefined || SESSION_SIGNAL_STATUSES.has(init.status) ? 200 : init.status
  return NextResponse.json(error, { status, headers: init.headers })
}

function clientCancelledJsonRpcResponse(id: RequestId): NextResponse {
  return jsonRpcErrorResponse(
    createError(id, ErrorCode.ConnectionClosed, 'Client cancelled request'),
    {
      status: 499,
    }
  )
}

function callerAbortedJsonRpcResponse(
  id: RequestId,
  abortSignal?: ManagedAbortSignal | null
): NextResponse | null {
  return abortSignal?.isCallerAborted() ? clientCancelledJsonRpcResponse(id) : null
}

function acceptsEventStream(request: NextRequest): boolean {
  return acceptsMediaType(request.headers.get('accept'), 'text/event-stream')
}

/**
 * Sends a Streamable HTTP response as SSE so a long tool call can keep the
 * connection active before its terminal JSON-RPC message is available.
 */
function streamJsonRpcResponse(
  id: RequestId,
  requestSignal: AbortSignal,
  run: (signal: AbortSignal) => Promise<NextResponse>
): Response {
  const executionController = new AbortController()
  let cancelled = false
  let keepaliveId: ReturnType<typeof setInterval> | undefined

  const stopKeepalive = () => {
    if (keepaliveId) {
      clearInterval(keepaliveId)
      keepaliveId = undefined
    }
  }
  const abortExecution = (reason?: unknown) => {
    if (!executionController.signal.aborted) {
      executionController.abort(reason ?? new Error('MCP client disconnected'))
    }
  }
  const abortFromRequest = () => abortExecution(requestSignal.reason)

  if (requestSignal.aborted) {
    abortFromRequest()
  } else {
    requestSignal.addEventListener('abort', abortFromRequest, { once: true })
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: Uint8Array): boolean => {
        if (cancelled) return false
        try {
          controller.enqueue(chunk)
          return true
        } catch {
          cancelled = true
          stopKeepalive()
          abortExecution()
          return false
        }
      }

      if (send(encodeSSEComment('keepalive'))) {
        keepaliveId = setInterval(() => {
          send(encodeSSEComment('keepalive'))
        }, MCP_STREAM_KEEPALIVE_INTERVAL_MS)
      }

      void run(executionController.signal)
        .then(async (response) => {
          const message: unknown = await response.json()
          send(encodeSSE(message))
        })
        .catch((error) => {
          logger.error('MCP response stream failed', { error: getErrorMessage(error) })
          send(encodeSSE(createError(id, ErrorCode.InternalError, 'Internal error')))
        })
        .finally(() => {
          stopKeepalive()
          requestSignal.removeEventListener('abort', abortFromRequest)
          if (!cancelled) controller.close()
        })
    },
    cancel(reason) {
      cancelled = true
      stopKeepalive()
      requestSignal.removeEventListener('abort', abortFromRequest)
      abortExecution(reason)
    },
  })

  return new Response(stream, {
    headers: {
      ...SSE_HEADERS,
      'Cache-Control': 'no-cache, no-transform',
      Vary: 'Accept',
    },
  })
}

function limitMessage(label: string, maxBytes: number): string {
  return `${label} exceeds maximum size of ${Math.round(maxBytes / MB)}MB`
}

async function readJsonRpcBody(request: NextRequest): Promise<unknown> {
  assertContentLengthWithinLimit(request.headers, MAX_MCP_SERVE_BODY_BYTES, 'MCP request body')
  const buffer = await readStreamToBufferWithLimit(request.body, {
    maxBytes: MAX_MCP_SERVE_BODY_BYTES,
    label: 'MCP request body',
    signal: request.signal,
  })
  return JSON.parse(buffer.toString('utf-8'))
}

interface ManagedAbortSignal {
  signal: AbortSignal
  cleanup: () => void
  isCallerAborted: () => boolean
  isTimedOut: () => boolean
}

function createManagedAbortSignal(
  parentSignal: AbortSignal,
  timeoutMs: number
): ManagedAbortSignal {
  const controller = new AbortController()
  let callerAborted = false
  let timedOut = false

  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`MCP workflow execution timed out after ${timeoutMs}ms`))
  }, timeoutMs)

  const abortFromParent = () => {
    callerAborted = true
    controller.abort(parentSignal.reason ?? new Error('MCP client disconnected'))
  }

  if (parentSignal.aborted) {
    abortFromParent()
  } else {
    parentSignal.addEventListener('abort', abortFromParent, { once: true })
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeoutId)
      parentSignal.removeEventListener('abort', abortFromParent)
    },
    isCallerAborted: () => callerAborted || parentSignal.aborted,
    isTimedOut: () => timedOut,
  }
}

function serializeToolText(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? 'null'
  assertKnownSizeWithinLimit(
    Buffer.byteLength(text, 'utf-8'),
    MAX_MCP_TOOL_RESULT_TEXT_BYTES,
    'MCP tool result text'
  )
  return text
}

async function projectWorkflowToolOutput(
  value: unknown,
  provenance: unknown,
  scope: { userId: string; workspaceId: string }
): Promise<unknown> {
  /**
   * Deliberately compares the tenant only, never the user. The executor stamps provenance with
   * the workflow AUTHOR (`personalEnvUserId` falls back to `metadata.workflowUserId` on this
   * non-session path) while `scope` here is the ACTING caller, and a caller who did not author
   * the workflow is the ordinary team configuration — demanding they match refuses every such
   * call after the workflow has already run and been billed. Restoring a user comparison here
   * is not hardening: the registry compares both scope fields itself and marks every entry
   * imported from another user anonymous, so a non-author already sees the opaque redaction
   * placeholder rather than the author's secret names.
   */
  if (
    !isResolvedSecretTraceProvenanceV1(provenance) ||
    !provenance.complete ||
    provenance.scope?.workspaceId !== scope.workspaceId
  ) {
    throw new Error('MCP workflow execution provenance is unavailable')
  }

  const registry = new ResolvedSecretTraceRegistry([], scope)
  const imported = await registry.importProvenance(provenance, {
    trusted: true,
    origin: 'mcpServe.workflowCrossing',
  })
  if (!imported || !registry.isComplete()) {
    throw new Error('MCP workflow execution provenance could not be restored')
  }
  const projected = projectResolvedSecretModelContent(
    value,
    registry,
    MAX_MCP_TOOL_RESULT_TEXT_BYTES
  )
  if (!projected.safe) {
    refuseResolvedSecretProjection({
      site: 'mcpServe.workflowOutput',
      message: 'MCP workflow execution output could not be safely projected',
      registry,
    })
  }
  return projected.value
}

function createJsonRpcResponseWithLimit(
  id: RequestId,
  result: unknown,
  maxBytes: number,
  label: string
): NextResponse {
  const responseBody = createResponse(id, result)
  const responseText = JSON.stringify(responseBody)
  assertKnownSizeWithinLimit(Buffer.byteLength(responseText, 'utf-8'), maxBytes, label)
  return new NextResponse(responseText, {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function toToolInputSchema(schema: unknown): Partial<Tool['inputSchema']> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {}

  const candidate = schema as Record<string, unknown>
  const properties = isRecordLike(candidate.properties)
    ? (candidate.properties as Tool['inputSchema']['properties'])
    : {}
  const required = Array.isArray(candidate.required)
    ? candidate.required.filter((entry): entry is string => typeof entry === 'string')
    : undefined

  return {
    properties,
    ...(required && required.length > 0 && { required }),
  }
}

function getWorkflowErrorStatus(status: number): number {
  return [400, 401, 402, 403, 404, 408, 409, 413, 429, 499, 503].includes(status) ? status : 500
}

function getWorkflowErrorCode(status: number, executeResult: Record<string, unknown>): ErrorCode {
  if (status === 499) return ErrorCode.ConnectionClosed
  if (status === 400) return ErrorCode.InvalidParams
  if (status === 413 && executeResult.code !== 'workflow_response_too_large') {
    return ErrorCode.InvalidRequest
  }
  return ErrorCode.InternalError
}

function getToolsListCursor(rpcParams: unknown): string | undefined {
  if (!rpcParams || typeof rpcParams !== 'object' || !('cursor' in rpcParams)) return undefined
  const cursor = (rpcParams as { cursor?: unknown }).cursor
  return typeof cursor === 'string' && cursor.length > 0 ? cursor : undefined
}

async function getDuplicateToolName(serverId: string): Promise<string | null> {
  const [duplicate] = await db
    .select({ toolName: workflowMcpTool.toolName })
    .from(workflowMcpTool)
    .where(and(eq(workflowMcpTool.serverId, serverId), isNull(workflowMcpTool.archivedAt)))
    .groupBy(workflowMcpTool.toolName)
    .having(sql`count(*) > 1`)
    .limit(1)

  return duplicate?.toolName ?? null
}

async function getServer(serverId: string) {
  const [server] = await db
    .select({
      id: workflowMcpServer.id,
      name: workflowMcpServer.name,
      workspaceId: workflowMcpServer.workspaceId,
      isPublic: workflowMcpServer.isPublic,
      createdBy: workflowMcpServer.createdBy,
      workspaceOrganizationId: workspace.organizationId,
      workspaceAllowsPersonalApiKeys: workspace.allowPersonalApiKeys,
      workspaceBilledAccountUserId: workspace.billedAccountUserId,
    })
    .from(workflowMcpServer)
    .innerJoin(workspace, eq(workflowMcpServer.workspaceId, workspace.id))
    .where(
      and(
        eq(workflowMcpServer.id, serverId),
        isNull(workflowMcpServer.deletedAt),
        isNull(workspace.archivedAt),
        isNull(workspace.retiredAt)
      )
    )
    .limit(1)

  return server
}

type WorkflowMcpServeServer = NonNullable<Awaited<ReturnType<typeof getServer>>>

/**
 * Captures attribution at the trusted MCP boundary. The workflow execute route
 * remains the single attributed usage and reservation gate.
 */
async function resolveWorkflowMcpBillingAttribution(
  actorUserId: string,
  workspaceId: string
): Promise<BillingAttributionSnapshot> {
  const attribution = assertBillingAttributionSnapshot(
    await resolveBillingAttribution({ actorUserId, workspaceId })
  )
  if (attribution.actorUserId !== actorUserId || attribution.workspaceId !== workspaceId) {
    throw new Error('Resolved MCP billing attribution does not match the execution scope')
  }
  return attribution
}

/**
 * A 401 that points OAuth clients at this server's protected-resource metadata,
 * so they can discover Sim's authorization server and start the flow.
 */
function unauthorizedResponse(
  serverId: string,
  invalidToken = false,
  error?: string
): NextResponse {
  return withWorkflowMcpAuthChallenge(
    NextResponse.json(
      { error: invalidToken ? 'Invalid access token' : (error ?? 'Unauthorized') },
      {
        status: 401,
        ...(invalidToken && { headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }),
      }
    ),
    serverId
  )
}

/**
 * A 403 whose `insufficient_scope` challenge lets an OAuth client step up to
 * exactly the scope the request needed.
 */
function insufficientScopeResponse(
  serverId: string,
  scope: OAuthApiScope,
  body: unknown
): NextResponse {
  return withWorkflowMcpAuthChallenge(
    NextResponse.json(body, {
      status: 403,
      headers: { 'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${scope}"` },
    }),
    serverId
  )
}

/** Audits a caller this server's workspace refused, as an operation's own funnel would. */
function recordServeRefusal(
  server: WorkflowMcpServeServer,
  principal: Principal,
  error: unknown
): void {
  recordOperationRefusal({
    error,
    principal,
    operation: mcpServerOperations.serveWorkflowDeployment,
    target: { workspaceId: server.workspaceId, organizationId: server.workspaceOrganizationId },
  })
}

/** Audits a caller of a public server, who presents no credential, by address alone. */
function recordPublicRefusal(server: WorkflowMcpServeServer): void {
  /** A workspace outside any organization has no audit log to show the entry in. */
  if (server.workspaceOrganizationId === null) return
  const operation = mcpServerOperations.serveWorkflowDeployment.id
  recordAccessDenied({
    key: JSON.stringify([operation, server.id]),
    params: {
      workspaceId: server.workspaceId,
      actorId: null,
      action: AuditAction.ACCESS_DENIED,
      resourceType: AuditResourceType.MCP_SERVER,
      resourceId: server.id,
      resourceName: server.name,
      description: `Refused ${operation} to a public caller`,
      metadata: { operation, reason: 'PUBLIC_ACCESS_DISABLED' },
      request: servedRequest(),
    },
  })
}

/**
 * Authenticates a Sim OAuth access token bound to this server's URL; any other
 * credential goes through hybrid auth. An API key wins when both are sent, as
 * on the other MCP servers. Every method reads the server's tools, so a token
 * needs at least `api:read` (`api:write` implies it).
 */
async function authenticateMcpServeRequest(
  request: NextRequest,
  serverId: string
): Promise<AuthResult | 'invalid_token' | { insufficientScope: OAuthAccessTokenPrincipal }> {
  const bearer = parseBearerToken(request.headers)
  if (!bearer?.startsWith(OAUTH_ACCESS_TOKEN_PREFIX) || request.headers.has('x-api-key')) {
    return checkHybridAuth(request, { requireWorkflowId: false })
  }
  try {
    const principal = await verifyOAuthAccessToken(bearer, {
      resource: buildWorkflowMcpServerUrl(serverId),
    })
    if (!oauthScopeSatisfies(principal.scopes, OAUTH_API_READ_SCOPE)) {
      return { insufficientScope: principal }
    }
    return { success: true, userId: principal.userId, principal }
  } catch (error) {
    if (!(error instanceof InvalidOAuthAccessTokenError)) throw error
    logger.warn('Invalid OAuth access token for workflow MCP server', {
      serverId,
      reason: error.reason,
    })
    return 'invalid_token'
  }
}

async function authorizeMcpServeRequest(
  request: NextRequest,
  server: WorkflowMcpServeServer,
  options: { requireAuthForPublic?: boolean } = {}
): Promise<{ response?: NextResponse; executeAuthContext?: ExecuteAuthContext }> {
  if (server.isPublic) {
    // The public-API gate, checked per request so a revocation reaches servers already public.
    try {
      await validatePublicApiAllowed(server.workspaceBilledAccountUserId, server.workspaceId, {
        grants: false,
      })
    } catch (error) {
      if (!(error instanceof PublicApiNotAllowedError)) throw error
      recordPublicRefusal(server)
      return {
        response: NextResponse.json(
          { error: 'Public access to this MCP server is disabled' },
          { status: 403 }
        ),
      }
    }
    if (!options.requireAuthForPublic) return {}
  }

  const auth = await authenticateMcpServeRequest(request, server.id)
  if (auth === 'invalid_token') return { response: unauthorizedResponse(server.id, true) }
  if ('insufficientScope' in auth) {
    /** No target: nothing has shown yet that this workspace may be told who the caller is. */
    recordOperationRefusal({
      error: new InsufficientScopeError(OAUTH_API_READ_SCOPE),
      principal: auth.insufficientScope,
      operation: mcpServerOperations.serveWorkflowDeployment,
    })
    return {
      response: insufficientScopeResponse(server.id, OAUTH_API_READ_SCOPE, {
        error: `This server requires the ${OAUTH_API_READ_SCOPE} scope`,
      }),
    }
  }
  if (!auth.success || !auth.userId) {
    return {
      response: unauthorizedResponse(server.id, false, actionableApiKeyError(auth.error)),
    }
  }
  if (!auth.principal) {
    throw new Error('Authenticated MCP request is missing its principal')
  }

  if (server.isPublic) return {}

  const { principal } = auth
  if (auth.apiKeyType === 'workspace' && auth.workspaceId !== server.workspaceId) {
    recordServeRefusal(server, principal, new WorkspaceApiKeyScopeAuthorizationError())
    return { response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const workspacePermission = await getUserEntityPermissions(
    auth.userId,
    'workspace',
    server.workspaceId
  )
  if (workspacePermission === null) {
    recordServeRefusal(server, principal, new NoWorkspaceAccessError())
    return { response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  /**
   * The in-process execution service receives the resolved actor, not the
   * caller's original credential type, and this route never enters the
   * workspace funnel, so it applies the funnel's credential checks here. OAuth
   * tokens are the same authorization class as personal keys.
   */
  const isUserCredential = isUserCredentialPrincipal(principal)
  if (isUserCredential) {
    const refusal = await userCredentialRefusalError(principal, {
      workspaceId: server.workspaceId,
      workspaceOrganizationId: server.workspaceOrganizationId,
      allowPersonalApiKeys: server.workspaceAllowsPersonalApiKeys,
    })
    if (refusal) {
      recordServeRefusal(server, principal, refusal)
      return { response: NextResponse.json({ error: refusal.message }, { status: 403 }) }
    }
  }

  return {
    executeAuthContext: {
      userId: auth.userId,
      useAuthenticatedUserAsActor: isUserCredential,
      principal,
    },
  }
}

/**
 * Calling a tool runs a workflow, so an OAuth token needs `api:write` and a
 * read-only API key is refused outright: it has no scope to step up to.
 */
function insufficientToolCallScopeResponse(
  id: RequestId,
  server: WorkflowMcpServeServer,
  executeAuthContext: ExecuteAuthContext | null
): NextResponse | null {
  const principal = executeAuthContext?.principal
  if (principal && isReadOnlyApiKeyPrincipal(principal)) {
    recordServeRefusal(server, principal, new ReadOnlyApiKeyError())
    return NextResponse.json(
      createError(id, ErrorCode.InvalidRequest, READ_ONLY_API_KEY_DENIED, {
        code: 'READ_ONLY_API_KEY',
      }),
      { status: 403 }
    )
  }
  if (principal?.kind !== 'oauth_access_token') return null
  if (oauthScopeSatisfies(principal.scopes, OAUTH_API_WRITE_SCOPE)) return null
  recordServeRefusal(server, principal, new InsufficientScopeError(OAUTH_API_WRITE_SCOPE))
  return insufficientScopeResponse(
    server.id,
    OAUTH_API_WRITE_SCOPE,
    createError(
      id,
      ErrorCode.InvalidRequest,
      `Calling tools requires the ${OAUTH_API_WRITE_SCOPE} scope`
    )
  )
}

function unsupportedSseGetResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: 'unsupported_transport',
        message: 'Standalone SSE GET transport is not supported for workflow MCP servers',
        supportedTransports: ['streamable-http'],
        allowedMethods: ['GET', 'POST', 'DELETE'],
      },
    },
    {
      status: 405,
      headers: {
        Allow: 'GET, POST, DELETE',
        'X-MCP-Supported-Transport': 'streamable-http',
      },
    }
  )
}

export const GET = withRouteHandler(
  async (request: NextRequest, { params }: { params: Promise<RouteParams> }) => {
    try {
      const { serverId } = mcpServeRouteParamsSchema.parse(await params)
      const server = await getServer(serverId)
      if (!server) {
        return NextResponse.json({ error: 'Server not found' }, { status: 404 })
      }

      const authResult = await authorizeMcpServeRequest(request, server)
      if (authResult.response) return authResult.response

      if (acceptsEventStream(request)) {
        return unsupportedSseGetResponse()
      }

      return NextResponse.json({
        name: server.name,
        version: '1.0.0',
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
      })
    } catch (error) {
      logger.error('Error getting MCP server info:', error)
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

export const POST = withRouteHandler(
  async (request: NextRequest, { params }: { params: Promise<RouteParams> }) => {
    try {
      const { serverId } = mcpServeRouteParamsSchema.parse(await params)
      const server = await getServer(serverId)
      if (!server) {
        return NextResponse.json({ error: 'Server not found' }, { status: 404 })
      }

      let executeAuthContext: ExecuteAuthContext | null = null
      const authResult = await authorizeMcpServeRequest(request, server)
      if (authResult.response) return authResult.response
      executeAuthContext = authResult.executeAuthContext ?? null

      let body: unknown
      try {
        body = await readJsonRpcBody(request)
      } catch (error) {
        if (isPayloadSizeLimitError(error)) {
          logger.warn('MCP request body exceeded size limit', {
            maxBytes: error.maxBytes,
            observedBytes: error.observedBytes,
          })
          return NextResponse.json(
            createError(
              0,
              ErrorCode.InvalidRequest,
              limitMessage('MCP request body', MAX_MCP_SERVE_BODY_BYTES)
            ),
            { status: 413 }
          )
        }
        if (request.signal.aborted) return clientCancelledJsonRpcResponse(0)
        return malformedMessageResponse(ErrorCode.ParseError, 'Invalid JSON body', 'invalid_json')
      }
      const message = body as JSONRPCMessage

      if (isJSONRPCNotification(message)) {
        const notificationValidation = mcpJsonRpcNotificationSchema.safeParse(message)
        if (!notificationValidation.success) {
          return malformedMessageResponse(
            ErrorCode.InvalidRequest,
            'Invalid JSON-RPC message',
            'invalid_notification'
          )
        }

        logger.info(`Received notification: ${message.method}`)
        return new NextResponse(null, { status: 202 })
      }

      const responseKind = isJSONRPCResultResponse(message)
        ? 'result'
        : isJSONRPCErrorResponse(message)
          ? 'error'
          : null
      if (responseKind) {
        logger.info('Ignored client JSON-RPC response', { kind: responseKind })
        return new NextResponse(null, { status: 202 })
      }

      if (!isJSONRPCRequest(message)) {
        return malformedMessageResponse(
          ErrorCode.InvalidRequest,
          'Invalid JSON-RPC message',
          describeNotARequest(body)
        )
      }

      const requestValidation = mcpJsonRpcRequestSchema.safeParse(message)
      if (!requestValidation.success) {
        return malformedMessageResponse(
          ErrorCode.InvalidRequest,
          'Invalid JSON-RPC message',
          'invalid_request'
        )
      }

      const { id, method, params: rpcParams } = requestValidation.data

      switch (method) {
        case 'initialize': {
          const result: InitializeResult = {
            protocolVersion: negotiateProtocolVersion(rpcParams),
            capabilities: { tools: {} },
            serverInfo: { name: server.name, version: '1.0.0' },
          }
          return NextResponse.json(createResponse(id, result))
        }

        case 'ping':
          return NextResponse.json(createResponse(id, {}))

        case 'tools/list':
          return handleToolsList(id, serverId, rpcParams)

        case 'tools/call': {
          const scopeResponse = insufficientToolCallScopeResponse(id, server, executeAuthContext)
          if (scopeResponse) return scopeResponse

          const paramsValidation = mcpToolCallParamsSchema.safeParse(rpcParams)
          if (!paramsValidation.success) {
            return jsonRpcErrorResponse(
              createError(id, ErrorCode.InvalidParams, 'Invalid tool call parameters')
            )
          }

          const callTool = (signal: AbortSignal) =>
            handleToolsCall(
              id,
              serverId,
              server.workspaceId,
              paramsValidation.data,
              executeAuthContext,
              server.isPublic ? server.createdBy : undefined,
              request.headers.get(SIM_VIA_HEADER),
              signal
            )

          if (acceptsEventStream(request)) {
            return streamJsonRpcResponse(id, request.signal, callTool)
          }
          return callTool(request.signal)
        }

        default:
          return jsonRpcErrorResponse(
            createError(id, ErrorCode.MethodNotFound, `Method not found: ${method}`)
          )
      }
    } catch (error) {
      logger.error('Error handling MCP request:', error)
      return NextResponse.json(createError(0, ErrorCode.InternalError, 'Internal error'), {
        status: 500,
      })
    }
  }
)

async function handleToolsList(
  id: RequestId,
  serverId: string,
  rpcParams: unknown
): Promise<NextResponse> {
  try {
    const duplicateToolName = await getDuplicateToolName(serverId)
    if (duplicateToolName) {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InvalidRequest, 'MCP server has duplicate tool names', {
          code: 'duplicate_tool_name',
          toolName: duplicateToolName,
          recovery: 'Rename or remove duplicate workflow MCP tools before listing this server',
        }),
        { status: 409 }
      )
    }

    const cursor = getToolsListCursor(rpcParams)
    const pageCondition = cursor ? gt(workflowMcpTool.id, cursor) : undefined
    const toolSizes = await db
      .select({
        id: workflowMcpTool.id,
        toolNameBytes: sql<number>`octet_length(${workflowMcpTool.toolName})`,
        toolDescriptionBytes: sql<number>`coalesce(octet_length(${workflowMcpTool.toolDescription}), 0)`,
        parameterSchemaBytes: sql<number>`octet_length(${workflowMcpTool.parameterSchema}::text)`,
      })
      .from(workflowMcpTool)
      .where(
        and(
          eq(workflowMcpTool.serverId, serverId),
          isNull(workflowMcpTool.archivedAt),
          pageCondition
        )
      )
      .orderBy(asc(workflowMcpTool.id))
      .limit(MAX_MCP_TOOLS_LIST_COUNT + 1)

    const pageSizes = toolSizes.slice(0, MAX_MCP_TOOLS_LIST_COUNT)

    let estimatedSchemaBytes = 0
    let estimatedMetadataBytes = 0
    for (const toolSize of pageSizes) {
      estimatedSchemaBytes += Number(toolSize.parameterSchemaBytes) || 0
      estimatedMetadataBytes +=
        (Number(toolSize.toolNameBytes) || 0) +
        (Number(toolSize.toolDescriptionBytes) || 0) +
        (Number(toolSize.parameterSchemaBytes) || 0)
      assertKnownSizeWithinLimit(
        estimatedSchemaBytes,
        MAX_MCP_TOOLS_LIST_SCHEMA_BYTES,
        'MCP tools/list schemas'
      )
      assertKnownSizeWithinLimit(
        estimatedMetadataBytes,
        MAX_MCP_TOOLS_LIST_RESPONSE_BYTES,
        'MCP tools/list stored metadata'
      )
    }

    const tools = await db
      .select({
        id: workflowMcpTool.id,
        toolName: workflowMcpTool.toolName,
        toolDescription: workflowMcpTool.toolDescription,
        parameterSchema: workflowMcpTool.parameterSchema,
        workflowName: workflow.name,
        workflowDescription: workflow.description,
      })
      .from(workflowMcpTool)
      .innerJoin(workflow, eq(workflowMcpTool.workflowId, workflow.id))
      .where(
        and(
          eq(workflowMcpTool.serverId, serverId),
          isNull(workflowMcpTool.archivedAt),
          pageCondition
        )
      )
      .orderBy(asc(workflowMcpTool.id))
      .limit(MAX_MCP_TOOLS_LIST_COUNT + 1)

    const hasNextPage = tools.length > MAX_MCP_TOOLS_LIST_COUNT
    const pageTools = tools.slice(0, MAX_MCP_TOOLS_LIST_COUNT)
    const nextCursor = hasNextPage ? pageTools.at(-1)?.id : undefined
    let schemaBytes = 0
    const result: ListToolsResult = {
      tools: pageTools.map((tool) => {
        const schema = toToolInputSchema(tool.parameterSchema)
        const schemaByteLength = Buffer.byteLength(JSON.stringify(schema ?? {}), 'utf-8')
        schemaBytes += schemaByteLength
        assertKnownSizeWithinLimit(
          schemaBytes,
          MAX_MCP_TOOLS_LIST_SCHEMA_BYTES,
          'MCP tools/list schemas'
        )
        return {
          name: tool.toolName,
          description:
            tool.toolDescription?.trim() ||
            getMeaningfulWorkflowDescription(tool.workflowDescription, tool.workflowName) ||
            `Execute workflow: ${tool.toolName}`,
          inputSchema: {
            type: 'object' as const,
            properties: schema?.properties || {},
            ...(schema?.required && schema.required.length > 0 && { required: schema.required }),
          },
        }
      }),
      ...(nextCursor && { nextCursor }),
    }

    return createJsonRpcResponseWithLimit(
      id,
      result,
      MAX_MCP_TOOLS_LIST_RESPONSE_BYTES,
      'MCP tools/list response'
    )
  } catch (error) {
    if (isPayloadSizeLimitError(error)) {
      logger.warn('MCP tools/list exceeded size limit', {
        serverId,
        maxBytes: error.maxBytes,
        observedBytes: error.observedBytes,
      })
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InternalError, 'MCP tools/list response is too large', {
          code: 'payload_too_large',
          maxBytes: error.maxBytes,
          observedBytes: error.observedBytes,
          recovery: 'Reduce tool names, descriptions, schemas, or tool count before retrying',
        }),
        { status: 413 }
      )
    }
    logger.error('Error listing tools:', error)
    return jsonRpcErrorResponse(createError(id, ErrorCode.InternalError, 'Failed to list tools'), {
      status: 500,
    })
  }
}

async function handleToolsCall(
  id: RequestId,
  serverId: string,
  serverWorkspaceId: string,
  params: { name: string; arguments?: Record<string, unknown> },
  executeAuthContext?: ExecuteAuthContext | null,
  publicServerOwnerId?: string,
  simViaHeader?: string | null,
  requestSignal?: AbortSignal
): Promise<NextResponse> {
  let abortSignal: ManagedAbortSignal | null = null
  try {
    abortSignal = createManagedAbortSignal(
      requestSignal ?? new AbortController().signal,
      getMaxExecutionTimeout()
    )
    const abortedBeforeToolLookup = callerAbortedJsonRpcResponse(id, abortSignal)
    if (abortedBeforeToolLookup) return abortedBeforeToolLookup

    const matchingTools = await db
      .select({
        toolName: workflowMcpTool.toolName,
        workflowId: workflowMcpTool.workflowId,
      })
      .from(workflowMcpTool)
      .where(
        and(
          eq(workflowMcpTool.serverId, serverId),
          eq(workflowMcpTool.toolName, params.name),
          isNull(workflowMcpTool.archivedAt)
        )
      )
      .orderBy(asc(workflowMcpTool.id))
      .limit(2)
    const abortedAfterToolLookup = callerAbortedJsonRpcResponse(id, abortSignal)
    if (abortedAfterToolLookup) return abortedAfterToolLookup
    if (matchingTools.length > 1) {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InvalidRequest, `Duplicate tool name: ${params.name}`, {
          code: 'duplicate_tool_name',
          toolName: params.name,
          recovery: 'Rename or remove duplicate workflow MCP tools before calling this tool',
        }),
        { status: 409 }
      )
    }
    const [tool] = matchingTools
    if (!tool) {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InvalidParams, `Tool not found: ${params.name}`)
      )
    }

    const [wf] = await db
      .select({
        workspaceId: workflow.workspaceId,
        deploymentVersionId: workflowDeploymentVersion.id,
      })
      .from(workflow)
      .leftJoin(
        workflowDeploymentVersion,
        and(
          eq(workflowDeploymentVersion.workflowId, workflow.id),
          eq(workflowDeploymentVersion.isActive, true)
        )
      )
      .where(and(eq(workflow.id, tool.workflowId), isNull(workflow.archivedAt)))
      .limit(1)
    const abortedAfterWorkflowLookup = callerAbortedJsonRpcResponse(id, abortSignal)
    if (abortedAfterWorkflowLookup) return abortedAfterWorkflowLookup

    /**
     * Deployed means an active version snapshot exists — the legacy
     * `workflow.isDeployed` flag is not consulted because when the two
     * disagree the workflow cannot serve traffic anyway. Same definition as
     * the deploy status GET route.
     */
    if (!wf?.deploymentVersionId) {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InternalError, 'Workflow is not deployed')
      )
    }

    if (!wf.workspaceId || wf.workspaceId !== serverWorkspaceId) {
      logger.warn('Blocked workflow MCP tool with invalid workspace scope', {
        serverId,
        workflowId: tool.workflowId,
      })
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InternalError, 'Workflow is unavailable for this MCP server'),
        { status: 403 }
      )
    }

    const actorUserId = publicServerOwnerId ?? executeAuthContext?.userId
    if (!actorUserId) {
      throw new Error('Workflow MCP execution is missing an authenticated actor')
    }
    const billingAttribution = await resolveWorkflowMcpBillingAttribution(
      actorUserId,
      wf.workspaceId
    )

    const abortedBeforeExecute = callerAbortedJsonRpcResponse(id, abortSignal)
    if (abortedBeforeExecute) return abortedBeforeExecute

    logger.info(`Executing workflow ${tool.workflowId} via MCP tool ${params.name} (in-process)`)

    const workflowInput = params.arguments || {}
    assertKnownSizeWithinLimit(
      Buffer.byteLength(JSON.stringify(workflowInput), 'utf-8'),
      MAX_MCP_WORKFLOW_REQUEST_BYTES,
      'MCP workflow execution request body'
    )

    /**
     * In-process execution replaces the historical HTTP hop to the execute
     * endpoint: the bridge's special needs — deployment-version pinning, MCP
     * response-size rejection, actor override — are typed options instead of
     * header sniffing, and billing attribution is passed as the immutable
     * upstream snapshot exactly as the header carried it.
     */
    const serviceResult = await executeWorkflowService({
      workflowId: tool.workflowId,
      principal:
        executeAuthContext?.principal ??
        ({
          kind: 'system',
          serviceId: 'public_api',
          workspaceId: wf.workspaceId,
          workflowId: tool.workflowId,
        } satisfies WorkflowExecutionPrincipal),
      userId: actorUserId,
      input: workflowInput,
      triggerType: 'mcp',
      requestId: generateRequestId(),
      useAuthenticatedUserAsActor: executeAuthContext?.useAuthenticatedUserAsActor ?? false,
      upstreamBillingAttribution: billingAttribution,
      deploymentVersionId: wf.deploymentVersionId,
      includeFileBase64: false,
      rejectLargeInlineOutput: true,
      callChain: simViaHeader ? parseCallChain(simViaHeader) : undefined,
      abortSignal: abortSignal.signal,
    })

    if (!serviceResult.ok) {
      const failure = serviceResult.failure
      const status = getWorkflowErrorStatus(failure.statusCode)
      const responseHeaders: Record<string, string> = {}
      if (failure.retryAfterMs !== undefined) {
        responseHeaders['Retry-After'] = Math.max(
          1,
          Math.ceil(failure.retryAfterMs / 1000)
        ).toString()
      }
      return jsonRpcErrorResponse(
        createError(
          id,
          getWorkflowErrorCode(failure.statusCode, { code: failure.code }),
          failure.message,
          {
            httpStatus: failure.statusCode,
            retryable: [408, 429, 503].includes(failure.statusCode),
            code: failure.code,
            ...(failure.executionId ? { executionId: failure.executionId } : {}),
          }
        ),
        { status, headers: responseHeaders }
      )
    }

    if ('queued' in serviceResult || 'stream' in serviceResult) {
      // The bridge never requests async or stream modes.
      throw new Error('Unexpected execution mode result for MCP tool call')
    }

    if (serviceResult.aborted === 'client') {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.ConnectionClosed, 'Client cancelled request', {
          httpStatus: 499,
          retryable: false,
          executionId: serviceResult.executionId,
        }),
        { status: 499 }
      )
    }

    if (serviceResult.aborted === 'timeout') {
      return jsonRpcErrorResponse(
        createError(
          id,
          ErrorCode.InternalError,
          serviceResult.error?.message ?? 'Execution timed out',
          {
            httpStatus: 408,
            retryable: true,
            code: 'TIMEOUT',
            executionId: serviceResult.executionId,
          }
        ),
        { status: 408 }
      )
    }

    const isError = serviceResult.status === 'failed' || serviceResult.status === 'cancelled'
    const toolOutput = isError
      ? {
          success: false,
          executionId: serviceResult.executionId,
          output: serviceResult.output ?? {},
          // Structured error: parents/clients route on `code` and hand the
          // provider the executionId to reproduce the failure.
          error: serviceResult.error,
        }
      : (serviceResult.output ?? {})
    const projectedToolOutput = await projectWorkflowToolOutput(
      toolOutput,
      serviceResult.resolvedSecretTraceProvenance,
      { userId: actorUserId, workspaceId: wf.workspaceId }
    )
    const result: CallToolResult = {
      content: [{ type: 'text', text: serializeToolText(projectedToolOutput) }],
      isError,
    }

    return createJsonRpcResponseWithLimit(
      id,
      result,
      MAX_MCP_WORKFLOW_RESPONSE_BYTES,
      'MCP tool call response'
    )
  } catch (error) {
    if (abortSignal?.isTimedOut()) {
      return jsonRpcErrorResponse(
        createError(id, ErrorCode.InternalError, 'Tool execution timed out', {
          code: 'timeout',
          retryable: true,
        }),
        {
          status: 408,
        }
      )
    }
    const abortedAfterExecute = callerAbortedJsonRpcResponse(id, abortSignal)
    if (abortedAfterExecute) return abortedAfterExecute
    if (isPayloadSizeLimitError(error)) {
      logger.warn('MCP tool call exceeded size limit', {
        maxBytes: error.maxBytes,
        observedBytes: error.observedBytes,
        label: error.label,
      })
      return jsonRpcErrorResponse(
        createError(
          id,
          error.label === 'MCP workflow execution request body'
            ? ErrorCode.InvalidParams
            : ErrorCode.InternalError,
          limitMessage(error.label, error.maxBytes),
          {
            code: 'payload_too_large',
            maxBytes: error.maxBytes,
            observedBytes: error.observedBytes,
            retryable: false,
          }
        ),
        { status: 413 }
      )
    }
    logger.error('Error calling tool:', error)
    return jsonRpcErrorResponse(createError(id, ErrorCode.InternalError, 'Tool execution failed'), {
      status: 500,
    })
  } finally {
    abortSignal?.cleanup()
  }
}

export const DELETE = withRouteHandler(
  async (request: NextRequest, { params }: { params: Promise<RouteParams> }) => {
    try {
      const { serverId } = mcpServeRouteParamsSchema.parse(await params)
      const server = await getServer(serverId)
      if (!server) {
        return NextResponse.json({ error: 'Server not found' }, { status: 404 })
      }

      const authResult = await authorizeMcpServeRequest(request, server, {
        requireAuthForPublic: true,
      })
      if (authResult.response) return authResult.response

      logger.info(`MCP session terminated for server ${serverId}`)
      return new NextResponse(null, { status: 204 })
    } catch (error) {
      logger.error('Error handling MCP DELETE request:', error)
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
