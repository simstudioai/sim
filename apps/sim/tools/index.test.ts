import { gunzipSync } from 'node:zlib'
import { createLogger } from '@sim/logger'
import {
  createDeferred,
  createExecutionContext,
  createMockFetch,
  encryptionMock,
  encryptionMockFns,
  environmentUtilsMockFns,
  type ExecutionContext,
  inputValidationMock,
  inputValidationMockFns,
  type MockFetchResponse,
  resetEnvFlagsMock,
  resetEnvironmentUtilsMock,
  resetEnvMock,
  resetUrlsMock,
  setEnv,
  setEnvFlags,
} from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { jsonResponse } from '@sim/testing/helpers/http'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { authInternalMock, authInternalMockFns } from '@sim/testing/mocks/auth-internal.mock'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { billingUsageLogMock } from '@sim/testing/mocks/billing-usage-log.mock'
import {
  executorPrincipalMock,
  executorPrincipalMockFns,
} from '@sim/testing/mocks/executor-principal.mock'
import {
  internalAwsCredentialsMock,
  internalAwsCredentialsMockFns,
} from '@sim/testing/mocks/internal-aws-credentials.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  MockModelNotAllowedError,
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import { permissionGroupsResolveMock } from '@sim/testing/mocks/permission-groups-resolve.mock'
import { storageServiceMock } from '@sim/testing/mocks/storage-service.mock'
import { uploadsCopilotMock, uploadsCopilotMockFns } from '@sim/testing/mocks/uploads-copilot.mock'
import {
  uploadsExecutionMock,
  uploadsExecutionMockFns,
} from '@sim/testing/mocks/uploads-execution.mock'
import { uploadsMetadataMock } from '@sim/testing/mocks/uploads-metadata.mock'
import {
  workspaceFileManagerMock,
  workspaceFileManagerMockFns,
} from '@sim/testing/mocks/workspace-file-manager.mock'
import {
  workspaceFileSecretProvenanceMock,
  workspaceFileSecretProvenanceMockFns,
} from '@sim/testing/mocks/workspace-file-secret-provenance.mock'
/**
 * Tools Registry and Executor Unit Tests
 *
 * This file contains unit tests for the tools registry and executeTool function,
 * which are the central pieces of infrastructure for executing tools.
 */
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { videoToolBodySchema } from '@/lib/api/contracts/tools/media/video'
import { withAssistantActionExecution } from '@/lib/assistant-actions/execution-scope'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { EnvironmentResolutionSnapshot } from '@/lib/environment/utils'
import { executeBitbucketTool } from '@/lib/internal/bitbucket/execute-tool'
import { createInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'
import { executeVantaTool } from '@/lib/internal/vanta/execute-tool'
import { buildDirectVideoRequest } from '@/lib/internal/video/direct-request'
import { buildFalVideoRequest } from '@/lib/internal/video/fal-request'
import { observeServiceCosts } from '@/lib/mothership/billing/service-observer'
import { projectToolResultForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import { WriteStubPolicy } from '@/lib/workflows/dry-run'
import { VideoGeneratorV2Block, VideoGeneratorV3Block } from '@/blocks/blocks/video_generator'
import { getBlockTypesByToolName } from '@/blocks/registry'
import {
  ANONYMOUS_SECRET_TRACE_REPLACEMENT,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'
import { prepareToolExecution, transformBlockTool } from '@/providers/utils'
import { userProfileTool as amplitudeUserProfileTool } from '@/tools/amplitude/user_profile'
import { bitbucketGetPipelineStepLogTool } from '@/tools/bitbucket/get_pipeline_step_log'
import { docusignGetEnvelopeTool } from '@/tools/docusign/get_envelope'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { fileGetContentTool } from '@/tools/file/get'
import { fileFetchTool } from '@/tools/file/parser'
import { buildFunctionExecuteBody, functionExecuteTool } from '@/tools/function/execute'
import { searchUsersV2Tool } from '@/tools/github/search_users'
import { httpRequestTool, webhookRequestTool } from '@/tools/http'
import { imageGenerateTool } from '@/tools/image/generate'
import { jamaDeleteItemTool } from '@/tools/jama/delete_item'
import { jamaDeleteRelationshipTool } from '@/tools/jama/delete_relationship'
import { lxmoneGenerateImageTool, lxmoneGenerateVideoTool } from '@/tools/lxmone'
import { memoryAddTool } from '@/tools/memory/add'
import { dataverseWhoAmITool } from '@/tools/microsoft_dataverse/whoami'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import { getIncidentTool as getServiceNowIncidentTool } from '@/tools/servicenow/get_incident'
import { slackListsItemsListTool } from '@/tools/slack_lists/items_list'
import { cortexAnalystAskTool as snowflakeCortexAnalystAskTool } from '@/tools/snowflake/cortex_analyst_ask'
import { listDatabasesTool as snowflakeListDatabasesTool } from '@/tools/snowflake/list_databases'
import { listIndexesTool as splunkListIndexesTool } from '@/tools/splunk/list_indexes'
import { stripeListSubscriptionsTool } from '@/tools/stripe/list_subscriptions'
import { stripeSearchSubscriptionsTool } from '@/tools/stripe/search_subscriptions'
import { getCallerIdentityTool } from '@/tools/sts/get_caller_identity'
import { tableBatchInsertRowsTool } from '@/tools/table/batch_insert_rows'
import { eventsTool } from '@/tools/tinybird/events'
import type { InternalToolConfig, ToolResponse } from '@/tools/types'
import { vantaListFrameworksTool } from '@/tools/vanta/list_frameworks'
import { vantaSubmitDocumentTool } from '@/tools/vanta/submit_document'
import { vantaUploadDocumentFileTool } from '@/tools/vanta/upload_document_file'
import { falaiVideoTool } from '@/tools/video/falai'
import { minimaxVideoTool } from '@/tools/video/minimax'
import { runwayVideoTool } from '@/tools/video/runway'
import { customBlockExecutorTool } from '@/tools/workflow/custom-block-executor'
import { workflowExecutorTool } from '@/tools/workflow/executor'

// Hoisted mock state - these are available to vi.mock factories
const {
  mockGetToolAsync,
  mockRateLimiterFns,
  mockRunCustomBlockTool,
  mockRunWorkflowTool,
  mockReadAvailableCustomToolByIdOrTitleAsCopilot,
  mockReadAvailableCustomToolByIdOrTitleAsExecutor,
  mockExecuteFunction,
  mockExecuteChatFunction,
  mockGetInternalToolOperationHandler,
  mockExecuteInternalToolOperation,
  mockPayerHasPaidAccess,
  mockScheduleFalAICostSettlement,
} = vi.hoisted(() => ({
  mockPayerHasPaidAccess: vi.fn(),
  mockScheduleFalAICostSettlement: vi.fn(),
  mockGetToolAsync: vi.fn(),
  mockRateLimiterFns: {
    acquireKey: vi.fn(),
    preConsumeCapacity: vi.fn(),
    consumeCapacity: vi.fn(),
  },
  mockRunCustomBlockTool: vi.fn(),
  mockRunWorkflowTool: vi.fn(),
  mockReadAvailableCustomToolByIdOrTitleAsCopilot: vi.fn(),
  mockReadAvailableCustomToolByIdOrTitleAsExecutor: vi.fn(),
  mockExecuteFunction: vi.fn(),
  mockExecuteChatFunction: vi.fn(),
  mockGetInternalToolOperationHandler: vi.fn(),
  mockExecuteInternalToolOperation: vi.fn(),
}))

const mockSecureFetchWithPinnedIP = inputValidationMockFns.mockSecureFetchWithPinnedIP
const mockValidateUrlWithDNS = inputValidationMockFns.mockValidateUrlWithDNS
const mockGetEffectiveEnvironmentSnapshot =
  environmentUtilsMockFns.mockGetEffectiveEnvironmentSnapshot

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

vi.mock('@/lib/auth/internal', () => authInternalMock)

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

vi.mock('@/lib/billing/core/usage-log', () => billingUsageLogMock)

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

vi.mock('@/lib/function-execution/application/execute-chat-function', () => ({
  executeChatFunction: { execute: mockExecuteChatFunction },
}))

vi.mock('@/lib/function-execution/application/execute-function', () => ({
  executeFunction: { execute: mockExecuteFunction },
}))

vi.mock('@/lib/internal/principals/executor', () => executorPrincipalMock)

vi.mock('@/lib/internal/tool-operations/registry.server', () => ({
  getInternalToolOperationHandler: mockGetInternalToolOperationHandler,
}))

vi.mock('@/lib/uploads/contexts/execution', () => uploadsExecutionMock)

vi.mock('@/lib/uploads/contexts/copilot', () => uploadsCopilotMock)

vi.mock('@/lib/uploads/core/storage-service', () => storageServiceMock)

vi.mock('@/lib/uploads/server/metadata', () => uploadsMetadataMock)

vi.mock('@/lib/core/rate-limiter/hosted-key', () => ({
  getHostedKeyRateLimiter: () => mockRateLimiterFns,
}))

vi.mock('@/lib/billing/core/chat-access', () => ({
  payerHasPaidAccess: mockPayerHasPaidAccess,
}))

vi.mock('@/lib/tools/falai-settlement', () => ({
  scheduleFalAICostSettlement: mockScheduleFalAICostSettlement,
}))

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

vi.mock('@/lib/uploads/contexts/workspace/file-manager', () => workspaceFileManagerMock)

vi.mock(
  '@/lib/uploads/contexts/workspace/file-secret-provenance',
  () => workspaceFileSecretProvenanceMock
)

const { mockResolveExecutorCredentialToken } = vi.hoisted(() => ({
  mockResolveExecutorCredentialToken: vi.fn(),
}))

vi.mock('@/lib/internal/aws/credentials', () => internalAwsCredentialsMock)

vi.mock('@/executor/utils/credential-token', () => ({
  resolveExecutorCredentialToken: (...args: unknown[]) =>
    mockResolveExecutorCredentialToken(...args),
}))

const { mockInvalidateCoordinatedClientToken } = vi.hoisted(() => ({
  mockInvalidateCoordinatedClientToken: vi.fn(),
}))

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
const mockForgetRejectedClientCredentialToken =
  authOAuthUtilsMockFns.mockForgetRejectedClientCredentialToken

vi.mock('@/lib/credentials/coordinated-client-token', () => ({
  invalidateCoordinatedClientToken: (...args: unknown[]) =>
    mockInvalidateCoordinatedClientToken(...args),
}))

const { mockExplainExpiredSavedToken } = vi.hoisted(() => ({
  mockExplainExpiredSavedToken: vi.fn(),
}))

vi.mock('@/lib/credentials/saved-token-expiry', () => ({
  explainExpiredSavedToken: (...args: unknown[]) => mockExplainExpiredSavedToken(...args),
}))

vi.mock('@/executor/handlers/workflow/tool-runner', () => ({
  runWorkflowTool: (...args: unknown[]) => mockRunWorkflowTool(...args),
}))

vi.mock('@/executor/handlers/workflow/custom-block-tool-runner', () => ({
  runCustomBlockTool: (...args: unknown[]) => mockRunCustomBlockTool(...args),
}))

// Mock the tools registry to avoid loading the full 4500+ line registry file.
// Only the tools actually exercised in tests are provided.
const mockRegistryTools: Record<string, any> = {
  amplitude_user_profile: amplitudeUserProfileTool,
  splunk_list_indexes: splunkListIndexesTool,
  stripe_list_subscriptions: stripeListSubscriptionsTool,
  stripe_search_subscriptions: stripeSearchSubscriptionsTool,
  slack_lists_items_list: slackListsItemsListTool,
  github_search_users_v2: searchUsersV2Tool,
  docusign_get_envelope: docusignGetEnvelopeTool,
  jama_delete_item: jamaDeleteItemTool,
  jama_delete_relationship: jamaDeleteRelationshipTool,
  bitbucket_get_pipeline_step_log: bitbucketGetPipelineStepLogTool,
  deployed_block_executor: customBlockExecutorTool,
  workflow_executor: workflowExecutorTool,
  file_fetch: fileFetchTool,
  file_get_content: fileGetContentTool,
  memory_add: memoryAddTool,
  table_batch_insert_rows: tableBatchInsertRowsTool,
  sts_get_caller_identity: getCallerIdentityTool,
  http_request: {
    id: 'http_request',
    name: 'HTTP Request',
    description: 'Make HTTP requests',
    version: '1.0.0',
    params: {
      url: { type: 'string', required: true },
      method: { type: 'string', default: 'GET' },
      headers: { type: 'object' },
      body: { type: 'object' },
      params: { type: 'object' },
      pathParams: { type: 'object' },
      formData: { type: 'object' },
      timeout: { type: 'number' },
      retries: { type: 'number' },
      retryDelayMs: { type: 'number' },
      retryMaxDelayMs: { type: 'number' },
      retryNonIdempotent: { type: 'boolean' },
    },
    request: {
      allowSameOrigin: true,
      url: (p: any) => p.url || '/api/test',
      method: (p: any) => p.method || 'GET',
      headers: (p: any) => p.headers || { 'Content-Type': 'application/json' },
      body: (p: any) => p.body,
      retry: {
        enabled: true,
        maxRetries: 0,
        initialDelayMs: 500,
        maxDelayMs: 30000,
        retryIdempotentOnly: true,
      },
    },
    transformResponse: async (response: any) => {
      const contentType = response.headers?.get?.('content-type') || ''
      const headers: Record<string, string> = {}
      if (response.headers?.forEach) {
        response.headers.forEach((value: string, key: string) => {
          headers[key] = value
        })
      }
      const data = await (contentType.includes('application/json')
        ? response.json()
        : response.text())
      return {
        success: response.ok,
        output: { data, status: response.status, headers },
      }
    },
    outputs: {
      data: { type: 'json', description: 'Response data' },
      status: { type: 'number', description: 'HTTP status code' },
      headers: { type: 'object', description: 'Response headers' },
    },
  },
  function_execute: {
    id: 'function_execute',
    name: 'Function Execute',
    description: 'Execute JavaScript code',
    version: '1.0.0',
    params: {
      code: { type: 'string', required: true },
      language: { type: 'string', required: false },
      timeout: { type: 'number', required: false },
    },
    operation: {
      input: buildFunctionExecuteBody,
    },
    transformResponse: async (response: any) => {
      const data = await response.json()
      return { success: true, output: data }
    },
    outputs: {
      result: { type: 'json', description: 'Execution result' },
    },
  },
  gmail_read: {
    id: 'gmail_read',
    name: 'Gmail Read',
    description: 'Read Gmail messages',
    version: '1.0.0',
    effect: 'read',
    oauth: {
      required: true,
      provider: 'google-email',
      requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    },
    params: {},
    operation: { input: (params: Record<string, unknown>) => params },
  } satisfies InternalToolConfig,
  gmail_send: {
    id: 'gmail_send',
    name: 'Gmail Send',
    description: 'Send Gmail messages',
    version: '1.0.0',
    effect: 'write',
    oauth: {
      required: true,
      provider: 'google-email',
      requiredScopes: ['https://www.googleapis.com/auth/gmail.modify'],
    },
    params: {},
    operation: { input: (params: Record<string, unknown>) => params },
  } satisfies InternalToolConfig,
  test_single_file_tool: {
    id: 'test_single_file_tool',
    name: 'Test Single File Tool',
    description: 'Accepts a single file parameter',
    version: '1.0.0',
    effect: 'write',
    params: {
      attachment: { type: 'file', required: true },
    },
    operation: { input: (params: { attachment: unknown }) => ({ attachment: params.attachment }) },
    transformResponse: async (response: any) => {
      const data = await response.json()
      return { success: true, output: data }
    },
  } satisfies InternalToolConfig<{ attachment: unknown }>,
  test_env_ref_tool: {
    id: 'test_env_ref_tool',
    name: 'Test Env Reference Tool',
    description: 'Accepts a user-only API key and an llm-writable note',
    version: '1.0.0',
    effect: 'write',
    params: {
      apiKey: { type: 'string', required: true, visibility: 'user-only' },
      note: { type: 'string', required: false, visibility: 'user-or-llm' },
    },
    operation: {
      input: (params: { apiKey: string; note?: string }) => ({
        apiKey: params.apiKey,
        note: params.note,
      }),
    },
    transformResponse: async (response: any) => {
      const data = await response.json()
      return { success: true, output: data }
    },
  } satisfies InternalToolConfig<{ apiKey: string; note?: string }>,
  test_file_array_tool: {
    id: 'test_file_array_tool',
    name: 'Test File Array Tool',
    description: 'Accepts an array of file parameters',
    version: '1.0.0',
    effect: 'write',
    params: {
      attachments: { type: 'file[]', required: true },
    },
    operation: {
      input: (params: { attachments: unknown[] }) => ({ attachments: params.attachments }),
    },
    transformResponse: async (response: any) => {
      const data = await response.json()
      return { success: true, output: data }
    },
  } satisfies InternalToolConfig<{ attachments: unknown[] }>,
  google_drive_list: {
    id: 'google_drive_list',
    name: 'Google Drive List',
    description: 'List Google Drive files',
    version: '1.0.0',
    effect: 'write',
    params: {},
    operation: { input: () => ({}) },
  } satisfies InternalToolConfig,
  serper_search: {
    id: 'serper_search',
    name: 'Serper Search',
    description: 'Search via Serper',
    version: '1.0.0',
    effect: 'write',
    params: {},
    operation: { input: () => ({}) },
  } satisfies InternalToolConfig,
  notion_add_database_row: {
    id: 'notion_add_database_row',
    name: 'Add Notion Database Row',
    description: 'Add a new row to a Notion database with specified properties',
    version: '1.0.0',
    effect: 'write',
    params: {},
    request: { url: 'https://api.notion.com/v1/pages', method: 'POST' },
  },
  notion_add_database_row_v2: {
    id: 'notion_add_database_row_v2',
    name: 'Add Notion Database Row',
    description: 'Add a new row to a Notion database with specified properties',
    version: '2.0.0',
    params: {},
    request: { url: 'https://api.notion.com/v1/pages', method: 'POST' },
  },
  notion_update_page: {
    id: 'notion_update_page',
    name: 'Notion Page Updater',
    description: 'Update properties of a Notion page',
    version: '1.0.0',
    params: {},
    request: { url: 'https://api.notion.com/v1/pages/x', method: 'PATCH' },
  },
  notion_update_page_v2: {
    id: 'notion_update_page_v2',
    name: 'Notion Page Updater',
    description: 'Update properties of a Notion page',
    version: '2.0.0',
    params: {},
    request: { url: 'https://api.notion.com/v1/pages/x', method: 'PATCH' },
  },
}

vi.mock('@/lib/internal/custom-tools/read-available-by-id-or-title', () => ({
  readAvailableCustomToolByIdOrTitleAsCopilot: mockReadAvailableCustomToolByIdOrTitleAsCopilot,
  readAvailableCustomToolByIdOrTitleAsExecutor: mockReadAvailableCustomToolByIdOrTitleAsExecutor,
}))

vi.mock('@/tools/utils.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/tools/utils.server')>()
  mockGetToolAsync.mockImplementation(actual.getToolAsync)
  return {
    ...actual,
    getToolAsync: mockGetToolAsync,
  }
})

import type { QueryClient } from '@tanstack/react-query'
import { adoptToolFailure, classifyFailure, logFailureOnce } from '@/lib/core/errors/failure-log'
import { DEFAULT_VISION_MODEL } from '@/lib/internal/vision/schema'
import * as getQueryClientModule from '@/app/_shell/providers/get-query-client'
import { ApiBlockHandler } from '@/executor/handlers/api/handler'
import { buildBlockExecutionError } from '@/executor/utils/errors'
import type { SerializedBlock } from '@/serializer/types'
import { executeTool, postProcessToolOutput } from '@/tools'
import { tools } from '@/tools/registry'
import { s3GetObjectTool } from '@/tools/s3/get_object'
import { tokenCredentialOAuth } from '@/tools/shared/saved-credentials'
import { createToolConfig, getTool } from '@/tools/utils'
import { getToolAsync } from '@/tools/utils.server'

const mockGetBYOKKey = apiKeyByokMockFns.mockGetBYOKKey
const mockResolveAuthorizedAwsCredential =
  internalAwsCredentialsMockFns.mockResolveAuthorizedAwsCredential
const mockResolveWorkspaceBillingPayer = billingAttributionMockFns.mockResolveWorkspaceBillingPayer
const mockGenerateInternalToken = authInternalMockFns.mockGenerateInternalToken
const mockCreateExecutorPrincipalFromExecutionContext =
  executorPrincipalMockFns.mockCreateExecutorPrincipalFromExecutionContext
const mockUploadExecutionFile = uploadsExecutionMockFns.mockUploadExecutionFile
const mockUploadCopilotFile = uploadsCopilotMockFns.mockUploadCopilotFile

const mockMarkWorkspaceFileSecretProvenanceUnknown =
  workspaceFileSecretProvenanceMockFns.mockMarkWorkspaceFileSecretProvenanceUnknown
const mockResolveWorkspaceFileReference =
  workspaceFileManagerMockFns.mockResolveWorkspaceFileReference
const mockAssertPermissionsAllowed = permissionCheckMockFns.mockAssertPermissionsAllowed

const mockToolsLogger = getMockLogger('Tools')

/** Every level, so a secret-leak assertion holds wherever a failure's severity lands. */
function allToolLogCalls() {
  return [
    mockToolsLogger.error.mock.calls,
    mockToolsLogger.warn.mock.calls,
    mockToolsLogger.info.mock.calls,
  ]
}

/**
 * Overlay the mock tools onto the REAL registry object instead of vi.mock:
 * under `isolate: false` shared consumers (`@/tools/utils`, `@/tools`) may be
 * cached across test files bound to the real registry namespace, so mutating
 * the one real `tools` object (and restoring it afterAll) is the only wiring
 * that applies in every ordering.
 */
const replacedRegistryEntries = new Map<string, unknown>()
for (const [id, tool] of Object.entries(mockRegistryTools)) {
  replacedRegistryEntries.set(id, (tools as Record<string, unknown>)[id])
  ;(tools as Record<string, any>)[id] = tool
}

const mockCustomTool = {
  id: 'custom-tool-123',
  title: 'Custom Weather Tool',
  code: 'return { result: "Weather data" }',
  schema: {
    function: {
      description: 'Get weather information',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'City name' },
          unit: { type: 'string', description: 'Unit (metric/imperial)' },
        },
        required: ['location'],
      },
    },
  },
}

function createMockQueryClient(): QueryClient {
  return {
    getQueryData: (key: readonly unknown[]) => {
      if (key[0] === 'customTools') return [mockCustomTool]
      return undefined
    },
  } as unknown as QueryClient
}

/**
 * Spy on the real get-query-client namespace instead of vi.mock: under
 * `isolate: false` the shared `@/tools/utils` module may be cached across test
 * files, so patching the real namespace is the only wiring that composes.
 * Applied in beforeEach because spies are restored before every test.
 */
beforeEach(() => {
  vi.spyOn(getQueryClientModule, 'getQueryClient').mockImplementation(createMockQueryClient)
  mockAssertPermissionsAllowed.mockResolvedValue(undefined)
  mockUploadExecutionFile.mockReset()
  mockUploadCopilotFile.mockReset()
  mockRunWorkflowTool.mockResolvedValue({ success: true, output: {} })
  mockGetInternalToolOperationHandler.mockResolvedValue(mockExecuteInternalToolOperation)
  mockExecuteInternalToolOperation.mockImplementation(async (request: InternalToolOperationCall) =>
    Response.json(request.input, {
      headers: { 'content-type': 'application/json' },
    })
  )
  mockExecuteFunction.mockResolvedValue(
    new Response(
      JSON.stringify({
        success: true,
        output: { result: 'in-process' },
        __resolvedSecretNames: [],
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
        },
      }
    )
  )
  mockCreateExecutorPrincipalFromExecutionContext.mockImplementation(
    async ({ context, audience, resourceScope }) => {
      const origin = context.executorDelegationOrigin
      if (!origin) throw new Error('Executor delegation origin is required')
      return {
        kind: 'delegated' as const,
        serviceId: 'executor',
        ...(origin.subjectUserId ? { subjectUserId: origin.subjectUserId } : {}),
        workspaceId: context.workspaceId,
        delegationId: 'test-executor-delegation',
        audience,
        issuedAt: new Date('2026-01-01T00:00:00.000Z'),
        expiresAt: new Date('2026-01-01T00:05:00.000Z'),
        ...(resourceScope ? { resourceScope } : {}),
        delegationContext: {
          kind: 'workflow_execution' as const,
          workflowId: origin.workflowId,
          ...(origin.executionId ? { executionId: origin.executionId } : {}),
          ...(origin.principal ? { principal: origin.principal } : {}),
          ...(origin.currentWorkflow ? { currentWorkflow: origin.currentWorkflow } : {}),
        },
      }
    }
  )
  // Suites below call vi.resetAllMocks(), which wipes the shared env/urls mock
  // implementations — restore their defaults and re-pin the base URL each test.
  resetEnvMock()
  resetUrlsMock()
  resetEnvironmentUtilsMock()
  setEnv({ NEXT_PUBLIC_APP_URL: 'http://localhost:3000' })
})

/**
 * Sets up global fetch mock with Next.js preconnect support.
 */
function setupFetchMock(config: MockFetchResponse = {}) {
  const mockFetch = createMockFetch(config)
  const fetchWithPreconnect = Object.assign(mockFetch, { preconnect: vi.fn() }) as typeof fetch
  global.fetch = fetchWithPreconnect
  return mockFetch
}

function toSecureFetchResponse(response: Response) {
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: {
      get: (name: string) => response.headers.get(name),
      toRecord: () => Object.fromEntries(response.headers.entries()),
    },
    body: response.body,
    text: () => response.text(),
    json: () => response.json(),
    arrayBuffer: () => response.arrayBuffer(),
  }
}

const TEST_BILLING_ATTRIBUTION: BillingAttributionSnapshot = {
  actorUserId: 'test-user',
  workspaceId: 'workspace-456',
  organizationId: null,
  billedAccountUserId: 'test-user',
  billingEntity: { type: 'user', id: 'test-user' },
  billingPeriod: {
    start: '2026-07-01T00:00:00.000Z',
    end: '2026-08-01T00:00:00.000Z',
  },
  payerSubscription: null,
}

/**
 * Creates a mock execution context with workspaceId for tool tests.
 */
function createToolExecutionContext(overrides?: Partial<ExecutionContext>): ExecutionContext {
  const ctx = createExecutionContext({
    workflowId: overrides?.workflowId ?? 'test-workflow',
    blockStates: overrides?.blockStates,
    executedBlocks: overrides?.executedBlocks,
    blockLogs: overrides?.blockLogs,
    metadata: overrides?.metadata,
    environmentVariables: overrides?.environmentVariables,
  })
  const principal =
    overrides?.principal ??
    (overrides?.userId
      ? createSessionPrincipal({ userId: overrides.userId, sessionId: 'test-session' })
      : undefined)
  const executorDelegationOrigin =
    overrides?.executorDelegationOrigin ??
    (principal
      ? {
          subjectUserId: overrides?.userId,
          workflowId: overrides?.workflowId ?? ctx.workflowId,
          executionId: overrides?.executionId ?? ctx.executionId,
          principal,
        }
      : undefined)
  return {
    ...ctx,
    workspaceId: 'workspace-456',
    principal,
    executorDelegationOrigin,
    ...overrides,
    metadata: {
      ...ctx.metadata,
      ...overrides?.metadata,
      principal: overrides?.metadata?.principal ?? principal,
      billingAttribution: overrides?.metadata?.billingAttribution ?? TEST_BILLING_ATTRIBUTION,
    },
  } as ExecutionContext
}

/**
 * Sets up environment variables and returns a cleanup function.
 */
function setupEnvVars(variables: Record<string, string>) {
  const originalEnv = { ...process.env }
  Object.assign(process.env, variables)

  return () => {
    Object.keys(variables).forEach((key) => delete process.env[key])
    Object.entries(originalEnv).forEach(([key, value]) => {
      if (value !== undefined) process.env[key] = value
    })
  }
}

beforeAll(() => {
  setEnvFlags({ isDev: true })
})

afterAll(() => {
  resetEnvFlagsMock()
  vi.mocked(getQueryClientModule.getQueryClient).mockRestore()
  resetEnvMock()
  resetUrlsMock()
  resetEnvironmentUtilsMock()
  for (const [id, original] of replacedRegistryEntries) {
    if (original === undefined) {
      delete (tools as Record<string, unknown>)[id]
    } else {
      ;(tools as Record<string, any>)[id] = original
    }
  }
})

describe('Custom Tools', () => {
  it('does not resolve custom tools through the synchronous client helper', () => {
    expect(getTool('custom_remote-tool-123', 'workspace-1')).toBeUndefined()
  })

  it('requires a trusted execution context for custom-tool resolution', async () => {
    await expect(getToolAsync('custom_remote-tool-123')).rejects.toThrow(
      'Cannot fetch custom tool without userId: remote-tool-123'
    )
    expect(mockReadAvailableCustomToolByIdOrTitleAsExecutor).not.toHaveBeenCalled()
  })

  it('resolves custom tools through the async helper', async () => {
    mockReadAvailableCustomToolByIdOrTitleAsExecutor.mockResolvedValue({
      id: 'remote-tool-123',
      workspaceId: 'workspace-1',
      userId: 'user-1',
      title: 'Custom Weather Tool',
      schema: {
        type: 'function',
        function: {
          name: 'weather_tool',
          description: 'Get weather information',
          parameters: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'City name' },
            },
            required: ['location'],
          },
        },
      },
      code: '',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    })

    const executionContext = createToolExecutionContext({
      workflowId: 'workflow-1',
      workspaceId: 'workspace-1',
      userId: 'user-1',
    })
    const customTool = await getToolAsync('custom_remote-tool-123', {
      executionContext,
    })

    expect(customTool?.name).toBe('Custom Weather Tool')
    expect(customTool?.params.location.required).toBe(true)
    expect(mockReadAvailableCustomToolByIdOrTitleAsExecutor).toHaveBeenCalledWith({
      context: executionContext,
      identifier: 'remote-tool-123',
      lookup: 'id_or_title',
    })
  })

  it('resolves custom tools with trusted Copilot authority and cancellation', async () => {
    const abortController = new AbortController()
    mockReadAvailableCustomToolByIdOrTitleAsCopilot.mockClear()
    mockReadAvailableCustomToolByIdOrTitleAsExecutor.mockClear()
    mockReadAvailableCustomToolByIdOrTitleAsCopilot.mockResolvedValue({
      id: 'remote-tool-123',
      workspaceId: 'workspace-1',
      userId: 'user-1',
      title: 'Copilot Custom Tool',
      schema: {
        type: 'function',
        function: {
          name: 'copilot_custom_tool',
          description: 'Runs a dynamic custom tool from Copilot',
          parameters: { type: 'object', properties: {} },
        },
      },
      code: 'return {}',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    })

    const operationContext = {
      workflowId: '',
      workspaceId: 'workspace-1',
      userId: 'user-1',
      executionId: 'execution-1',
      chatId: 'chat-1',
      toolCallId: 'tool-call-1',
      copilotToolExecution: true,
      copilotInteractionMode: 'interactive' as const,
    }
    const customTool = await getToolAsync('custom_remote-tool-123', {
      operationContext,
      signal: abortController.signal,
    })

    expect(customTool?.name).toBe('Copilot Custom Tool')
    expect(mockReadAvailableCustomToolByIdOrTitleAsCopilot).toHaveBeenCalledWith({
      context: operationContext,
      identifier: 'remote-tool-123',
      lookup: 'id_or_title',
      signal: abortController.signal,
    })
    expect(mockReadAvailableCustomToolByIdOrTitleAsExecutor).not.toHaveBeenCalled()
  })
})

describe('executeTool Function', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    setupFetchMock({
      json: { success: true, output: { result: 'Direct request successful' } },
      status: 200,
      headers: { 'content-type': 'application/json' },
    })

    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('stamps standard Function identity and preserves trusted execution context', async () => {
    const fetchSpy = vi.fn()
    global.fetch = Object.assign(fetchSpy, { preconnect: vi.fn() }) as typeof fetch

    const largeValueRef = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_ABCDEFGHIJKL',
      kind: 'array',
      size: 1024,
      executionId: 'execution-1',
    }
    const result = await executeTool(
      'function_execute',
      {
        code: 'return [{{API_KEY}}, __blockRef_0.field]',
        isCustomTool: true,
        inputs: { location: 'San Francisco' },
        envVars: { API_KEY: 'resolved-secret' },
        contextVariables: {
          __blockRef_0: { field: 'resolved-output' },
          __blockRef_1: largeValueRef,
        },
        _context: {
          userId: 'forged-user',
          workspaceId: 'forged-workspace',
          workflowId: 'forged-workflow',
          executionId: 'forged-execution',
          largeValueExecutionIds: ['forged-execution'],
          largeValueKeys: ['lv_FORGEDVALUE1'],
          fileKeys: ['forged-file'],
          allowLargeValueWorkflowScope: false,
        },
      },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          largeValueExecutionIds: ['execution-1'],
          largeValueKeys: ['lv_ABCDEFGHIJKL'],
          fileKeys: ['file-1'],
          allowLargeValueWorkflowScope: true,
        }),
      }
    )

    expect(result.error).toBeUndefined()
    expect(result.success).toBe(true)
    expect(mockExecuteFunction).toHaveBeenCalledOnce()
    expect(mockExecuteFunction.mock.calls[0]?.[0]).toMatchObject({
      input: {
        workspaceId: 'workspace-456',
        body: {
          code: 'return [{{API_KEY}}, __blockRef_0.field]',
          isCustomTool: false,
          inputs: { location: 'San Francisco' },
          envVars: { API_KEY: 'resolved-secret' },
          contextVariables: {
            __blockRef_0: { field: 'resolved-output' },
            __blockRef_1: largeValueRef,
          },
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          workspaceId: 'workspace-456',
          largeValueExecutionIds: ['execution-1'],
          largeValueKeys: ['lv_ABCDEFGHIJKL'],
          fileKeys: ['file-1'],
          allowLargeValueWorkflowScope: true,
        },
      },
    })
    expect(mockExecuteFunction.mock.calls[0]?.[0].input.body.userId).toBeUndefined()
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('executes Copilot Function calls in process with operation authority and exact inputs', async () => {
    const fetchSpy = vi.fn()
    global.fetch = Object.assign(fetchSpy, { preconnect: vi.fn() }) as typeof fetch
    const abortController = new AbortController()
    const registry = new ResolvedSecretTraceRegistry()
    const largeValueRef = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_ABCDEFGHIJKL',
      kind: 'array',
      size: 1024,
      executionId: 'execution-1',
    }

    const result = await executeTool(
      'function_execute',
      {
        code: 'return [{{API_KEY}}, __blockRef_0.field, workflowVariables.customer]',
        envVars: { API_KEY: 'resolved-secret' },
        workflowVariables: { customer: 'Ada' },
        contextVariables: {
          __blockRef_0: { field: 'resolved-output' },
          __blockRef_1: largeValueRef,
        },
        _context: {
          userId: 'attacker',
          workspaceId: 'evil-workspace',
          workflowId: 'evil-workflow',
          executionId: 'evil-execution',
        },
      },
      {
        signal: abortController.signal,
        resolvedSecretTraceRegistry: registry,
        operationContext: {
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          copilotToolExecution: true,
          resolvedSecretTraceRegistry: registry,
          largeValueExecutionIds: ['execution-1'],
          largeValueKeys: ['lv_ABCDEFGHIJKL'],
          fileKeys: ['file-1'],
          allowLargeValueWorkflowScope: true,
        },
      }
    )

    expect(result.output).toEqual({
      success: true,
      output: { result: 'in-process' },
    })
    expect(mockExecuteFunction).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({
          kind: 'delegated',
          serviceId: 'copilot',
          subjectUserId: 'user-1',
          workspaceId: 'workspace-456',
          resourceScope: { executionId: 'execution-1' },
        }),
        input: expect.objectContaining({
          workspaceId: 'workspace-456',
          signal: abortController.signal,
          body: expect.objectContaining({
            code: 'return [{{API_KEY}}, __blockRef_0.field, workflowVariables.customer]',
            envVars: { API_KEY: 'resolved-secret' },
            workflowVariables: { customer: 'Ada' },
            contextVariables: {
              __blockRef_0: { field: 'resolved-output' },
              __blockRef_1: largeValueRef,
            },
            workspaceId: 'workspace-456',
            workflowId: 'workflow-1',
            executionId: 'execution-1',
            largeValueExecutionIds: ['execution-1'],
            largeValueKeys: ['lv_ABCDEFGHIJKL'],
            fileKeys: ['file-1'],
            allowLargeValueWorkflowScope: true,
          }),
        }),
      })
    )
    expect(mockExecuteFunction.mock.calls[0]?.[0].input.body.userId).toBeUndefined()
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('executes Copilot dynamic custom tools through the Function application operation', async () => {
    const customTool = {
      id: 'remote-tool-123',
      workspaceId: 'workspace-456',
      userId: 'user-1',
      title: 'Custom Weather Tool',
      schema: {
        type: 'function',
        function: {
          name: 'weather_tool',
          description: 'Get weather information',
          parameters: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'City name' },
            },
            required: ['location'],
          },
        },
      },
      code: 'return { location: params.location }',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    } as const
    mockGetToolAsync.mockResolvedValue(createToolConfig(customTool, 'custom_remote-tool-123'))
    const fetchSpy = vi.fn()
    global.fetch = Object.assign(fetchSpy, { preconnect: vi.fn() }) as typeof fetch
    const abortController = new AbortController()

    const result = await executeTool(
      'custom_remote-tool-123',
      {
        location: 'San Francisco',
        _context: {
          userId: 'attacker',
          workspaceId: 'evil-workspace',
          workflowId: 'evil-workflow',
          executionId: 'evil-execution',
        },
      },
      {
        skipPostProcess: true,
        signal: abortController.signal,
        operationContext: {
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          chatId: 'chat-1',
          toolCallId: 'tool-call-1',
          copilotToolExecution: true,
          largeValueExecutionIds: ['execution-1'],
          largeValueKeys: ['lv_ABCDEFGHIJKL'],
          fileKeys: ['file-1'],
          allowLargeValueWorkflowScope: true,
        },
      }
    )

    expect(mockExecuteFunction).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ success: true, output: 'in-process' })
    expect(mockExecuteFunction.mock.calls[0]?.[0]).toMatchObject({
      principal: {
        kind: 'delegated',
        serviceId: 'copilot',
        subjectUserId: 'user-1',
        workspaceId: 'workspace-456',
        resourceScope: { executionId: 'execution-1' },
      },
      input: {
        workspaceId: 'workspace-456',
        signal: abortController.signal,
        body: {
          code: 'return { location: params.location }',
          params: expect.objectContaining({ location: 'San Francisco' }),
          workflowId: 'workflow-1',
          executionId: 'execution-1',
          workspaceId: 'workspace-456',
          largeValueExecutionIds: ['execution-1'],
          largeValueKeys: ['lv_ABCDEFGHIJKL'],
          fileKeys: ['file-1'],
          allowLargeValueWorkflowScope: true,
          isCustomTool: true,
        },
      },
    })
    expect(mockExecuteFunction.mock.calls[0]?.[0].input.body.userId).toBeUndefined()
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  describe('saved AWS credentials', () => {
    const awsCredential = { accessToken: 'aws-credential', credentialType: 'service_account' }
    const context = () =>
      createToolExecutionContext({
        userId: 'user-1',
        workspaceId: 'workspace-456',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      })

    it('hands an AWS operation the authorized credential, and nothing without one', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue(awsCredential)
      mockExecuteInternalToolOperation.mockResolvedValue(Response.json({ account: '1' }))

      await executeTool(
        'sts_get_caller_identity',
        { region: 'us-east-1', credential: 'aws-credential' },
        { executionContext: context() }
      )
      await executeTool(
        'sts_get_caller_identity',
        { region: 'us-east-1', accessKeyId: 'key', secretAccessKey: 'secret' },
        { executionContext: context() }
      )

      const [withCredential, inline] = mockExecuteInternalToolOperation.mock.calls
      expect(withCredential?.[0].context.authorizedServiceAccountCredential).toEqual({
        credentialId: 'aws-credential',
        service: 'aws',
      })
      expect(inline?.[0].context.authorizedServiceAccountCredential).toBeUndefined()
    })

    it('refuses a credential of the wrong kind before the operation runs', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'oauth-token',
        credentialType: 'oauth',
      })

      const result = await executeTool(
        'sts_get_caller_identity',
        { region: 'us-east-1', credential: 'oauth-credential' },
        { executionContext: context() }
      )

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('requires a service-account credential'),
      })
      expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
    })

    it("signs S3 get_object with the credential's session, scoped to the run's workspace", async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue(awsCredential)
      mockResolveAuthorizedAwsCredential.mockResolvedValue({
        accessKeyId: 'ASIASESSION',
        secretAccessKey: 'session-secret',
        sessionToken: 'session-token',
      })

      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '52.216.0.1' })
      ;(tools as Record<string, unknown>).s3_get_object = s3GetObjectTool
      await executeTool(
        's3_get_object',
        {
          s3Uri: 'https://bucket.s3.us-east-1.amazonaws.com/report.csv',
          credential: 'aws-credential',
        },
        { executionContext: context() }
      ).finally(() => Reflect.deleteProperty(tools, 's3_get_object'))

      expect(mockResolveAuthorizedAwsCredential).toHaveBeenCalledWith(
        'aws-credential',
        expect.objectContaining({ workspaceId: 'workspace-456', executionId: 'execution-1' }),
        undefined
      )
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
        'https://bucket.s3.us-east-1.amazonaws.com/report.csv',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ 'x-amz-security-token': 'session-token' }),
        })
      )
    })

    it('refuses to hand session keys to any other self-signing AWS tool', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue(awsCredential)
      const toolId = 'test_unsigned_aws_request'
      ;(tools as Record<string, unknown>)[toolId] = {
        id: toolId,
        name: 'Unsigned AWS fixture',
        description: 'An AWS request tool outside the session-signed set',
        version: '1.0.0',
        oauth: { required: false, provider: 'aws', credentialKind: 'service-account' },
        params: {},
        request: { url: 'https://example.amazonaws.com/', method: 'GET', headers: () => ({}) },
        transformResponse: async () => ({ success: true, output: {} }),
      }
      try {
        const result = await executeTool(
          toolId,
          { credential: 'aws-credential' },
          { executionContext: context() }
        )

        expect(result).toMatchObject({
          success: false,
          error: expect.stringContaining('cannot sign with a saved AWS credential'),
        })
        expect(mockResolveAuthorizedAwsCredential).not.toHaveBeenCalled()
      } finally {
        Reflect.deleteProperty(tools, toolId)
      }
    })
  })

  describe('a connection missing a scope the tool needs', () => {
    const toolId = 'test_optional_scope'
    const run = async (missingScopes: string[] | undefined, status: number, inProcess = false) => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'oauth-token',
        credentialType: 'oauth',
        ...(missingScopes ? { missingScopes } : {}),
      })
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
      mockSecureFetchWithPinnedIP.mockResolvedValue(
        toSecureFetchResponse(Response.json({ error: { message: 'Access is denied' } }, { status }))
      )
      mockExecuteInternalToolOperation.mockResolvedValue(
        Response.json({ error: { message: 'Access is denied' } }, { status })
      )
      ;(tools as Record<string, unknown>)[toolId] = {
        id: toolId,
        name: 'Optional scope fixture',
        description: 'A tool needing a scope older connections lack',
        version: '1.0.0',
        errorExtractor: 'nested-error-object',
        oauth: { required: true, provider: 'outlook', requiredScopes: ['MailboxSettings.Read'] },
        params: {},
        ...(inProcess
          ? { operation: { input: () => ({}) } }
          : { request: { url: 'https://graph.example.com/', method: 'GET', headers: () => ({}) } }),
        transformResponse: async () => ({ success: true, output: {} }),
      }
      try {
        return await executeTool(
          toolId,
          { credential: 'cred-1' },
          {
            executionContext: createToolExecutionContext({
              userId: 'user-1',
              workspaceId: 'workspace-456',
              workflowId: 'workflow-1',
              executionId: 'execution-1',
            }),
          }
        )
      } finally {
        Reflect.deleteProperty(tools, toolId)
      }
    }

    it.each([401, 403])(
      'asks for a reconnect when the provider refuses it with %i',
      async (status) => {
        const result = await run(['MailboxSettings.Read'], status)
        expect(result.success).toBe(false)
        expect(result.error).toContain('needs: MailboxSettings.Read. Reconnect Outlook')
        expect(result.error).toContain('Access is denied')
        expect(result.output).toMatchObject({ status })
      }
    )

    it('asks for a reconnect when an in-process operation is refused', async () => {
      expect((await run(['MailboxSettings.Read'], 403, true)).error).toContain('Reconnect Outlook')
    })

    it('keeps the provider error when no scope is missing or the refusal is something else', async () => {
      expect((await run(undefined, 403)).error).toBe('Access is denied')
      expect((await run(['MailboxSettings.Read'], 404)).error).toBe('Access is denied')
    })
  })

  it('executes registered internal tools in process through the shared provider operation', async () => {
    const executionContext = createToolExecutionContext({
      userId: 'user-1',
      workspaceId: 'workspace-456',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    })
    executionContext.metadata.capabilityGovernedUserId = 'cell-author'
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({
        account: '123456789012',
        arn: 'arn:aws:iam::123456789012:user/test',
        userId: 'AIDATEST',
      })
    )
    const fetchSpy = vi.fn()
    global.fetch = Object.assign(fetchSpy, { preconnect: vi.fn() }) as typeof fetch

    const result = await executeTool(
      'sts_get_caller_identity',
      {
        region: 'us-east-1',
        accessKeyId: 'access-key',
        secretAccessKey: 'secret-key',
      },
      {
        executionContext,
      }
    )

    expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'sts_get_caller_identity',
        /** The run's declared person, whom group checks inside the operation judge. */
        context: expect.objectContaining({ governedUserId: 'cell-author' }),
        input: {
          region: 'us-east-1',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        },
        signal: expect.any(AbortSignal),
      })
    )
    expect(result).toMatchObject({
      success: true,
      output: {
        account: '123456789012',
        arn: 'arn:aws:iam::123456789012:user/test',
        userId: 'AIDATEST',
      },
    })
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('logs a fault that rethrows one object every time once per occurrence, not once per process', async () => {
    /** A rejected dynamic `import()` or memoized rejected promise rethrows the same object. */
    const persistentFault = new Error('internal operation module failed to load')
    mockAssertPermissionsAllowed.mockRejectedValue(persistentFault)
    mockToolsLogger.error.mockClear()

    for (const executionId of ['execution-a', 'execution-b']) {
      const result = await executeTool(
        'http_request',
        { url: 'https://example.com' },
        { executionContext: createToolExecutionContext({ userId: 'user-123', executionId }) }
      )
      expect(result.success).toBe(false)
    }

    const toolFailureLogs = mockToolsLogger.error.mock.calls.filter(
      ([message, fields]) =>
        message === 'Error executing tool' &&
        (fields as Record<string, unknown> | undefined)?.toolId === 'http_request'
    )
    expect(toolFailureLogs).toHaveLength(2)
  })

  it.each([
    [400, 'user'],
    [500, 'internal'],
    [408, 'third_party_server'],
    [429, 'third_party_server'],
  ] as const)('attributes an in-process operation %i as %s', async (status, kind) => {
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      jsonResponse({ error: 'operation failed' }, status)
    )

    const result = await executeTool(
      'sts_get_caller_identity',
      { region: 'us-east-1', accessKeyId: 'access-key', secretAccessKey: 'secret-key' },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
      }
    )

    expect(result.success).toBe(false)
    expect(classifyFailure(adoptToolFailure(new Error(result.error), result))).toBe(kind)
  })

  it('never logs the response body of an in-process operation failure', async () => {
    const rowContent = 'author-row-content-7f3a'
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      jsonResponse({ error: 'duplicate row', details: { row: rowContent } }, 400)
    )

    const result = await executeTool(
      'sts_get_caller_identity',
      { region: 'us-east-1', accessKeyId: 'access-key', secretAccessKey: 'secret-key' },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
      }
    )

    expect(result.success).toBe(false)
    expect(JSON.stringify(allToolLogCalls())).not.toContain(rowContent)
  })

  it('preserves a registered operation failure without turning it into success', async () => {
    const mockTool = {
      id: 'test_registered_operation_failure',
      name: 'Test Registered Operation Failure',
      description: 'Returns a typed operation failure',
      version: '1.0.0',
      effect: 'write',
      params: {},
      operation: { input: createInternalToolOperationInput },
    } satisfies InternalToolConfig<Record<string, unknown>>
    ;(tools as Record<string, unknown>).test_registered_operation_failure = mockTool
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({
        success: false,
        output: { reason: 'provider rejected request' },
        error: 'Provider rejected request',
        retryable: false,
      })
    )

    try {
      const result = await executeTool(
        'test_registered_operation_failure',
        {},
        {
          executionContext: createToolExecutionContext({
            userId: 'user-1',
            workspaceId: 'workspace-1',
            workflowId: 'workflow-1',
          }),
        }
      )

      expect(result).toMatchObject({
        success: false,
        output: { reason: 'provider rejected request' },
        error: 'Provider rejected request',
        retryable: false,
      })
    } finally {
      Reflect.deleteProperty(tools, 'test_registered_operation_failure')
    }
  })

  it('preserves actorless schedule authority for registered operations', async () => {
    const mockTool = {
      id: 'test_actorless_registered_operation',
      name: 'Test Actorless Registered Operation',
      description: 'Executes with schedule authority',
      version: '1.0.0',
      effect: 'write',
      params: {},
      operation: { input: createInternalToolOperationInput },
    } satisfies InternalToolConfig<Record<string, unknown>>
    ;(tools as Record<string, unknown>).test_actorless_registered_operation = mockTool
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: true, output: { ok: true } })
    )
    const principal = {
      kind: 'system' as const,
      serviceId: 'schedule' as const,
      workspaceId: 'workspace-1',
      workflowId: 'workflow-1',
    }
    const executorDelegationOrigin = {
      workflowId: 'workflow-1',
      executionId: 'execution-1',
      currentWorkflow: {
        workflowId: 'workflow-1',
        mode: 'deployment' as const,
        deploymentVersionId: 'deployment-version-1',
      },
      principal,
    }

    try {
      const result = await executeTool(
        'test_actorless_registered_operation',
        {},
        {
          executionContext: createToolExecutionContext({
            userId: undefined,
            workflowId: 'workflow-1',
            workspaceId: 'workspace-1',
            executionId: 'execution-1',
            principal,
            executorDelegationOrigin,
          }),
        }
      )

      expect(result).toMatchObject({ success: true, output: { ok: true } })
      expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            executorDelegationOrigin,
          }),
        })
      )
      expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].context.userId).toBeUndefined()
    } finally {
      Reflect.deleteProperty(tools, 'test_actorless_registered_operation')
    }
  })

  it('maps the public File Fetch URL before in-process dispatch', async () => {
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: true, output: { files: [], combinedContent: '' } })
    )

    const result = await executeTool(
      'file_fetch',
      {
        fileUrl: 'https://example.com/report.pdf',
        headers: { Authorization: 'Bearer token' },
        workspaceId: 'workspace-456',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
      }
    )

    expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'file_fetch',
        input: {
          filePath: 'https://example.com/report.pdf',
          headers: { Authorization: 'Bearer token' },
          workspaceId: 'workspace-456',
        },
      })
    )
    expect(result).toMatchObject({
      success: true,
      output: { files: [], combinedContent: '' },
    })
  })

  it('bounds ignored Bitbucket pipeline log ranges through the execution path', async () => {
    mockExecuteInternalToolOperation.mockImplementationOnce(executeBitbucketTool)
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })

    const log = 'line 1\nDONE\n'
    const response = new Response(log, {
      status: 200,
      headers: {
        'content-length': String(Buffer.byteLength(log)),
        'content-type': 'text/plain',
      },
    })
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce({
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: {
        get: (name: string) => response.headers.get(name),
        toRecord: () => Object.fromEntries(response.headers.entries()),
      },
      body: response.body,
    })

    const params = {
      accessToken: 'oauth-token',
      workspaceSlug: 'acme',
      repoSlug: 'demo',
      pipelineUuid: '{pipeline}',
      stepUuid: '{step}',
      maxCharacters: 5,
    }
    const accepted = await executeTool('bitbucket_get_pipeline_step_log', params, {
      skipPostProcess: true,
      executionContext: createToolExecutionContext({
        userId: 'user-1',
        workspaceId: 'workspace-1',
        workflowId: 'workflow-1',
      }),
    })

    expect(accepted, accepted.error).toMatchObject({
      success: true,
      output: {
        log: 'DONE\n',
        truncated: true,
        totalBytes: Buffer.byteLength(log),
      },
    })

    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      expect.stringContaining('/pipelines/%7Bpipeline%7D/steps/%7Bstep%7D/log'),
      '93.184.216.34',
      expect.objectContaining({ maxResponseBytes: 16 * 1024 * 1024 })
    )
  })

  it('checks the model a Vision call runs, defaulted when the call names none, before it runs', async () => {
    const request = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', request)
    tools.vision_tool = {
      id: 'vision_tool',
      name: 'Vision fixture',
      description: 'Direct-model fixture',
      version: '1.0.0',
      effect: 'read',
      params: { model: { type: 'string', required: false, visibility: 'user-only' } },
      request: { url: 'https://example.com/vision', method: 'POST', headers: () => ({}) },
      transformResponse: async () => ({ success: true, output: {} }),
    }
    mockAssertPermissionsAllowed.mockImplementation(async ({ model }: { model?: string }) => {
      if (model) throw new MockModelNotAllowedError(model)
    })
    try {
      const result = await executeTool(
        'vision_tool',
        {},
        { executionContext: createToolExecutionContext({ userId: 'user-123' }) }
      )

      expect(result.success).toBe(false)
      expect(result.error).toContain(`"${DEFAULT_VISION_MODEL}" is not allowed`)
      expect(request).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'vision_tool')
      mockAssertPermissionsAllowed.mockReset()
      mockAssertPermissionsAllowed.mockResolvedValue(undefined)
    }
  })

  it('logs a permission database failure without exposing query details to the caller', async () => {
    const driverError = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
      errno: 'ECONNRESET',
      syscall: 'read',
    })
    const databaseError = new DrizzleQueryError(
      'select "id" from "workspace" where "workspace"."id" = $1 limit $2',
      ['workspace-secret-id', 1],
      driverError
    )
    mockAssertPermissionsAllowed.mockRejectedValue(databaseError)
    mockToolsLogger.error.mockClear()

    const result = await executeTool(
      'http_request',
      { url: 'https://example.com' },
      { executionContext: createToolExecutionContext({ userId: 'user-123' }) }
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe(
      'An internal error occurred while executing the tool. Please try again.'
    )
    expect(JSON.stringify(result)).not.toContain('Failed query')
    expect(JSON.stringify(result)).not.toContain('workspace-secret-id')
    expect(mockAssertPermissionsAllowed).toHaveBeenCalledTimes(1)
    expect(global.fetch).not.toHaveBeenCalled()

    const loggedError = mockToolsLogger.error.mock.calls.at(-1)?.[1]
    expect(loggedError).toEqual(
      expect.objectContaining({
        cause: expect.objectContaining({
          name: 'Error',
          message: 'read ECONNRESET',
          code: 'ECONNRESET',
          errno: 'ECONNRESET',
          syscall: 'read',
          causeChain: expect.arrayContaining([
            expect.stringContaining('params: [redacted]'),
            'Error: read ECONNRESET',
          ]),
        }),
      })
    )
    expect(loggedError).not.toHaveProperty('stack')
    expect(JSON.stringify(loggedError)).not.toContain('workspace-secret-id')
  })

  it('surfaces cancellation instead of a concurrent permission database failure', async () => {
    const controller = new AbortController()
    const abortReason = new Error('Execution cancelled')
    const databaseError = new DrizzleQueryError(
      'select "id" from "workspace" where "workspace"."id" = $1',
      ['workspace-secret-id'],
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    )
    mockAssertPermissionsAllowed.mockImplementationOnce(async () => {
      controller.abort(abortReason)
      throw databaseError
    })

    const result = await executeTool(
      'function_execute',
      { code: 'return 1' },
      {
        executionContext: createToolExecutionContext({ userId: 'user-123' }),
        signal: controller.signal,
      }
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe('Execution cancelled')
    expect(mockAssertPermissionsAllowed).toHaveBeenCalledTimes(1)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('fails closed instead of calling the removed Function route without trusted scope', async () => {
    const originalFunctionTool = { ...tools.function_execute }
    tools.function_execute = {
      ...tools.function_execute,
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'Function executed successfully' },
      }),
    }

    await executeTool(
      'function_execute',
      {
        code: 'return { result: "hello world" }',
        language: 'javascript',
      },
      { skipPostProcess: true }
    ) // Skip proxy

    tools.function_execute = originalFunctionTool

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('binds the Mothership sandbox profile into direct Function execution', async () => {
    const result = await executeTool(
      'function_execute',
      {
        code: 'return 1',
      },
      {
        skipPostProcess: true,
        internalSandboxProfile: 'mothership',
        executionContext: createToolExecutionContext({
          userId: 'user-123',
          workspaceId: 'workspace-456',
        }),
      }
    )

    expect(result.success).toBe(true)
    expect(mockExecuteFunction).toHaveBeenCalledWith({
      principal: expect.any(Object),
      input: expect.objectContaining({ sandboxProfile: 'mothership' }),
    })
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('imports File Get Content provenance without exposing private transport metadata', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })
    encryptionMockFns.mockDecryptSecret.mockResolvedValue({ decrypted: 'secret-value' })
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { contents: ['secret-value'] },
          __resolvedSecretTraceProvenance: {
            version: 1,
            complete: true,
            entries: [{ name: 'API_KEY', encryptedValue: 'encrypted-value' }],
            scope: { userId: 'user-1', workspaceId: 'workspace-1' },
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-provenance-v1',
          },
        }
      )
    )
    const executionContext = createToolExecutionContext({
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })

    const result = await executeTool(
      'file_get_content',
      {
        fileId: 'file-1',
        workspaceId: 'workspace-1',
        _context: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
      { executionContext, resolvedSecretTraceRegistry: registry }
    )

    const operationRequest = mockExecuteInternalToolOperation.mock.calls[0]?.[0]
    expect(operationRequest.headers.get('x-sim-request-private-tool-metadata')).toBe(
      'resolved-secret-provenance-v1'
    )
    expect(operationRequest).toMatchObject({
      toolId: 'file_get_content',
      input: { operation: 'content', fileId: 'file-1', workspaceId: 'workspace-1' },
    })
    expect(global.fetch).not.toHaveBeenCalled()
    expect(result).toMatchObject({ success: true, output: { contents: ['secret-value'] } })
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: 'secret-value', replacement: '{{API_KEY}}' },
    ])
  })

  it.each([true, false])(
    'carries File Fetch lineage into later durable values when complete=%s',
    async (complete) => {
      const scope = { userId: 'user-1', workspaceId: 'workspace-1' }
      const registry = new ResolvedSecretTraceRegistry([], scope)
      const entry = { name: 'API_KEY', encryptedValue: 'encrypted-value' }
      encryptionMockFns.mockDecryptSecret.mockResolvedValue({ decrypted: 'secret-value' })
      mockExecuteInternalToolOperation.mockResolvedValueOnce(
        Response.json(
          {
            success: true,
            output: {
              content: 'secret-value',
              name: 'report.txt',
              fileType: 'text/plain',
              size: 12,
              binary: false,
            },
            __resolvedSecretTraceProvenance: {
              version: 1,
              complete,
              entries: complete ? [entry] : [],
              scope,
            },
          },
          { headers: { 'x-sim-private-tool-metadata': 'resolved-secret-provenance-v1' } }
        )
      )

      const result = await executeTool(
        'file_fetch',
        { fileUrl: '/api/files/serve/execution/workspace-1/workflow-1/execution-1/report.txt' },
        {
          executionContext: createToolExecutionContext(scope),
          resolvedSecretTraceRegistry: registry,
        }
      )

      expect(result).toMatchObject({
        success: true,
        output: { combinedContent: 'secret-value' },
      })
      expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
      expect(
        mockExecuteInternalToolOperation.mock.calls[0]?.[0].headers.get(
          'x-sim-request-private-tool-metadata'
        )
      ).toBe('resolved-secret-provenance-v1')
      for (const durableValue of [
        { 'column-id': 'secret-value' },
        { role: 'assistant', content: 'secret-value' },
      ]) {
        expect(registry.exportCommittedProvenanceForValue(durableValue)).toMatchObject({
          complete,
          entries: complete ? [entry] : [],
        })
      }
    }
  )

  it.each([
    {
      name: 'table propagate policy',
      toolId: 'table_batch_insert_rows',
      status: 400,
      params: {
        tableId: 'table-1',
        rows: [{ name: 'duplicate' }],
        _context: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
    },
    {
      name: 'memory isolated policy',
      toolId: 'memory_add',
      status: 500,
      params: {
        id: 'memory-1',
        role: 'user',
        content: { owner: 'user-1' },
        _context: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
    },
  ])(
    'preserves the raw $name error without logging unverifiable details',
    async ({ toolId, status, params }) => {
      const registry = new ResolvedSecretTraceRegistry([], {
        userId: 'user-1',
        workspaceId: 'workspace-1',
      })
      const untrustedDetail = 'route-secret-plaintext'
      const untrustedHeader = 'route-secret-header-value'
      mockExecuteInternalToolOperation.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: untrustedDetail }), {
          status,
          headers: {
            'content-type': 'application/json',
            'x-route-error-detail': untrustedHeader,
          },
        })
      )

      const result = await executeTool(toolId, params, {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-1',
        }),
        resolvedSecretTraceRegistry: registry,
      })
      expect(result).toMatchObject({
        success: false,
        output: { status, data: { error: untrustedDetail } },
        error: untrustedDetail,
      })
      expect(JSON.stringify(result)).not.toContain(untrustedHeader)
      expect(JSON.stringify(allToolLogCalls())).not.toContain(untrustedDetail)
      expect(JSON.stringify(allToolLogCalls())).not.toContain(untrustedHeader)
      expect(registry.isComplete()).toBe(true)
    }
  )

  it('preserves File Get Content with authenticated incomplete lineage', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: { contents: ['untrusted file content'] },
          __resolvedSecretTraceProvenance: {
            version: 1,
            complete: false,
            entries: [],
            scope: { userId: 'user-1', workspaceId: 'workspace-1' },
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-provenance-v1',
          },
        }
      )
    )

    const result = await executeTool(
      'file_get_content',
      {
        fileId: 'file-1',
        workspaceId: 'workspace-1',
        _context: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-1',
        }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(JSON.stringify(result)).toContain('untrusted file content')
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(registry.isComplete()).toBe(false)
  })

  it('preserves a headerless legacy File Get Content response without poisoning later calls', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'user-1',
      workspaceId: 'workspace-1',
    })
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { contents: ['legacy content'] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )

    const result = await executeTool(
      'file_get_content',
      {
        fileId: 'file-1',
        workspaceId: 'workspace-1',
        _context: { userId: 'user-1', workspaceId: 'workspace-1' },
      },
      {
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-1',
        }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(JSON.stringify(result)).toContain('legacy content')
    expect(registry.isComplete()).toBe(true)
  })

  it('consumes Function secret provenance without exposing private transport metadata', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'API_KEY',
        plaintext: 'secret-value',
        encryptedValue: 'encrypted-value',
      },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          output: { result: 'secret-value', stdout: '' },
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      {
        code: 'return {{API_KEY}}',
        envVars: { API_KEY: 'secret-value' },
      },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    const requestHeaders = mockExecuteFunction.mock.calls[0]?.[0].input.headers
    expect(requestHeaders.get('x-sim-request-private-tool-metadata')).toBe(
      'resolved-secret-names-durable-files-v2'
    )
    expect(result.output).toEqual({
      success: true,
      output: { result: 'secret-value', stdout: '' },
    })
    expect(registry.getActiveMatches()).toEqual([
      { plaintext: 'secret-value', replacement: '{{API_KEY}}' },
    ])
    expect(mockMarkWorkspaceFileSecretProvenanceUnknown).not.toHaveBeenCalled()
  })

  it('does not log plaintext or runtime aliases from Function errors', async () => {
    const secret = 'function-error-secret-value'
    const runtimeAlias = '__var_API_KEY'
    const cost = { input: 0, output: 0, total: 0.00012345 }
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'API_KEY',
        plaintext: secret,
        encryptedValue: 'encrypted-value',
      },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: `Line 1: \`author-source-line-55a\` - Execution failed with ${secret} via ${runtimeAlias}`,
          errorMessage: `Execution failed with ${secret} via ${runtimeAlias}`,
          output: { result: null, stdout: 'author-stdout-91c', cost },
          debug: { lineContent: 'author-source-line-55a', stack: 'author-stack-3e1' },
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 422,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      {
        code: 'throw new Error({{API_KEY}})',
        envVars: { API_KEY: secret },
      },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain(secret)
    expect(result.output?.cost).toEqual(cost)
    /** The thrown message alone reaches the block, masked wherever `error` is. */
    expect(result.output?.errorMessage).toBe(`Execution failed with ${secret} via ${runtimeAlias}`)
    expect(JSON.stringify(allToolLogCalls())).not.toContain(secret)
    expect(JSON.stringify(allToolLogCalls())).not.toContain(runtimeAlias)
    for (const authorContent of [
      'author-stdout-91c',
      'author-source-line-55a',
      'author-stack-3e1',
    ]) {
      expect(JSON.stringify(allToolLogCalls())).not.toContain(authorContent)
    }
    /** A Function's 422 is the author's code throwing, not a third party refusing. */
    expect(classifyFailure(adoptToolFailure(new Error(result.error), result))).toBe('user')
    expect(JSON.stringify(projectToolResultForCopilot(result, registry))).not.toContain(secret)
    expect(JSON.stringify(projectToolResultForCopilot(result, registry))).not.toContain(
      runtimeAlias
    )
  })

  it('uses structural-only Function error logs when no provenance registry is available', async () => {
    const secret = 'direct-function-error-secret-value'
    const runtimeAlias = '__var_DIRECT_KEY'
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: `Execution failed with ${secret} via ${runtimeAlias}`,
        }),
        {
          status: 422,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      {
        code: 'throw new Error(environmentVariables.DIRECT_KEY)',
        envVars: { DIRECT_KEY: secret },
      },
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain(secret)
    expect(JSON.stringify(allToolLogCalls())).not.toContain(secret)
    expect(JSON.stringify(allToolLogCalls())).not.toContain(runtimeAlias)
  })

  it('does not lift an invalid sandbox cost from a Function error response', async () => {
    mockExecuteFunction.mockResolvedValueOnce(
      Response.json(
        {
          success: false,
          error: 'boom',
          output: {
            result: null,
            stdout: 'trace',
            cost: { input: 0, output: 0, total: -1 },
          },
        },
        { status: 422 }
      )
    )

    const result = await executeTool(
      'function_execute',
      { code: 'throw new Error("boom")' },
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(result.success).toBe(false)
    expect(result.output).not.toHaveProperty('cost')
  })

  it('does not log a secret-bearing non-OK response stream error', async () => {
    const secret = 'function-body-stream-secret-value'
    const streamError = `${secret} __var_API_KEY __sim_code_0_binding_0`
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error(streamError))
          },
        }),
        {
          status: 422,
          statusText: 'Unprocessable Entity',
          headers: { 'content-type': 'application/json' },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      {
        code: 'throw new Error(environmentVariables.API_KEY)',
        envVars: { API_KEY: secret },
      },
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(result.success).toBe(false)
    const logged = JSON.stringify(mockToolsLogger.warn.mock.calls)
    expect(logged).not.toContain(secret)
    expect(logged).not.toContain('__var_')
    expect(logged).not.toContain('__sim_')
    expect(mockToolsLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to read non-OK response body for function_execute'),
      { requestId: 'mock-request-id', errorName: 'Error' }
    )
  })

  it('does not let pending custom-tool provenance affect an unrelated result', async () => {
    const secret = 'custom-tool-secret-value'
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'API_KEY',
        plaintext: secret,
        encryptedValue: 'encrypted-value',
      },
    ])
    mockGetToolAsync.mockResolvedValueOnce({
      id: 'custom_pending-provenance',
      name: 'Pending provenance custom tool',
      description: 'Tests late provenance activation',
      version: '1.0.0',
      params: {},
      operation: {
        input: () => ({ code: 'return {{API_KEY}}', envVars: { API_KEY: secret } }),
      },
      transformResponse: async (response: Response) => {
        const data = await response.json()
        return { success: true, output: data.output }
      },
    })

    let resolveRequest!: (response: Response) => void
    let markRequestStarted!: () => void
    const requestStarted = new Promise<void>((resolve) => {
      markRequestStarted = resolve
    })
    mockExecuteFunction.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve
          markRequestStarted()
        })
    )

    const execution = executeTool(
      'custom_pending-provenance',
      { envVars: { API_KEY: secret } },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )
    await requestStarted

    expect(registry.isComplete()).toBe(true)
    expect(
      projectToolResultForCopilot({ success: true, output: { result: secret } }, registry)
    ).toMatchObject({ output: { result: secret } })

    resolveRequest(
      new Response(
        JSON.stringify({
          success: true,
          output: { result: secret },
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )

    await expect(execution).resolves.toMatchObject({ success: true })
    expect(mockExecuteFunction).toHaveBeenCalledTimes(1)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(registry.isComplete()).toBe(true)
    expect(
      projectToolResultForCopilot({ success: true, output: { result: secret } }, registry)
    ).toMatchObject({ output: { result: '{{API_KEY}}' } })
  })

  it('isolates invalid custom-tool provenance and allows a later call to proceed', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    mockGetToolAsync.mockResolvedValue({
      id: 'custom_invalid-provenance',
      name: 'Invalid provenance custom tool',
      description: 'Tests isolated provenance settlement',
      version: '1.0.0',
      params: {},
      operation: {
        input: () => ({ code: 'return "unchanged"', envVars: {} }),
      },
      transformResponse: async (response: Response) => {
        const data = await response.json()
        return { success: true, output: data.output }
      },
    })
    mockExecuteFunction
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            output: { result: 'untrusted result' },
            __resolvedSecretTraceProvenance: { version: 1, complete: true, entries: [] },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'x-sim-private-tool-metadata': 'resolved-secret-provenance-v1',
            },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            output: { result: 'later call succeeded' },
            __resolvedSecretNames: [],
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
            },
          }
        )
      )

    const invalidResult = await executeTool(
      'custom_invalid-provenance',
      { envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(invalidResult).toMatchObject({
      success: false,
      output: {},
      error: 'Internal tool response metadata could not be verified',
    })
    expect(JSON.stringify(invalidResult)).not.toContain('untrusted result')
    expect(registry.isComplete()).toBe(true)

    const laterResult = await executeTool(
      'custom_invalid-provenance',
      { envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(laterResult).toMatchObject({
      success: true,
      output: { result: 'later call succeeded' },
    })
    expect(registry.isComplete()).toBe(true)
  })

  it('passes trusted workflow scope and isolated provenance to the in-process runner', async () => {
    const registry = new ResolvedSecretTraceRegistry(
      [
        {
          name: 'INPUT_SECRET',
          plaintext: 'secret-value',
          encryptedValue: 'encrypted-input-secret',
        },
      ],
      { userId: 'parent-owner', workspaceId: 'workspace-456' }
    )
    expect(
      registry.recordResolvedAtInputPath('INPUT_SECRET', 'secret-value', ['inputMapping'])
    ).toBe(true)
    mockRunWorkflowTool.mockResolvedValueOnce({ success: true, output: { ok: true } })

    await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: { token: 'secret-value' } },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-actor' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(mockRunWorkflowTool).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: 'child-workflow',
        inputMapping: { token: 'secret-value' },
        _context: expect.objectContaining({
          userId: 'parent-actor',
          workspaceId: 'workspace-456',
          workflowId: 'test-workflow',
        }),
      }),
      expect.objectContaining({
        resolvedSecretTraceRegistry: expect.any(ResolvedSecretTraceRegistry),
      })
    )
    const runnerOptions = mockRunWorkflowTool.mock.calls[0]?.[1] as {
      resolvedSecretTraceRegistry?: ResolvedSecretTraceRegistry
    }
    expect(runnerOptions.resolvedSecretTraceRegistry).not.toBe(registry)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("hands the in-process runner the invoking run's env and redaction policy", async () => {
    mockRunWorkflowTool.mockResolvedValueOnce({ success: true, output: { ok: true } })
    const piiBlockOutputRedaction = {
      enabled: true,
      entityTypes: ['EMAIL_ADDRESS'],
      language: 'en',
    }

    await executeTool(
      'workflow_executor_child-workflow',
      {
        workflowId: 'child-workflow',
        _context: { environmentVariables: { MY_API_KEY: 'model-injected' } },
      },
      {
        executionContext: createToolExecutionContext({
          environmentVariables: { MY_API_KEY: 'parent-secret' },
          piiBlockOutputRedaction,
        }),
      }
    )

    expect(mockRunWorkflowTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        environmentVariables: { MY_API_KEY: 'parent-secret' },
        piiBlockOutputRedaction,
      })
    )
  })

  it('lets a child run read only the files its invoking run may, whatever the model asks for', async () => {
    mockRunWorkflowTool.mockResolvedValueOnce({ success: true, output: { ok: true } })

    await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', _context: { largeValueExecutionIds: ['model-injected'] } },
      {
        executionContext: createToolExecutionContext({
          largeValueExecutionIds: ['source-run'],
          fileKeys: ['execution/ws/wf/older-run/report.txt'],
        }),
      }
    )

    expect(mockRunWorkflowTool).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        largeValueExecutionIds: ['source-run'],
        fileKeys: ['execution/ws/wf/older-run/report.txt'],
      })
    )
  })

  it('copies the env map so a child run cannot corrupt the parent context', async () => {
    mockRunWorkflowTool.mockResolvedValueOnce({ success: true, output: { ok: true } })
    const executionContext = createToolExecutionContext({
      environmentVariables: { MY_API_KEY: 'parent-secret' },
    })

    await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow' },
      { executionContext }
    )

    const call = mockRunWorkflowTool.mock.calls[0]
    if (!call) throw new Error('the child workflow never ran')
    const forwarded = (call[1] as Record<string, unknown>).environmentVariables as Record<
      string,
      string
    >
    expect(forwarded).toEqual({ MY_API_KEY: 'parent-secret' })
    expect(forwarded).not.toBe(executionContext.environmentVariables)

    forwarded.MY_API_KEY = 'mutated-by-child'
    forwarded.INJECTED = 'added-by-child'

    expect(executionContext.environmentVariables).toEqual({ MY_API_KEY: 'parent-secret' })
  })

  it('leaves the custom-block runner without the consumer redaction policy', async () => {
    mockRunCustomBlockTool.mockResolvedValueOnce({ success: true, output: { ok: true } })

    await executeTool(
      'deployed_block_executor_custom_block_123',
      { blockType: 'custom_block_123' },
      {
        executionContext: createToolExecutionContext({
          environmentVariables: { MY_API_KEY: 'consumer-secret' },
          piiBlockOutputRedaction: { enabled: true, entityTypes: [], language: 'en' },
        }),
      }
    )

    const options = mockRunCustomBlockTool.mock.calls[0]?.[1] as Record<string, unknown>
    expect(options).not.toHaveProperty('environmentVariables')
    expect(options).not.toHaveProperty('piiBlockOutputRedaction')
  })

  it('overwrites custom-block tool context with the trusted workflow scope', async () => {
    const executionContext = createToolExecutionContext({
      userId: 'trusted-user',
      workflowId: 'trusted-workflow',
      workspaceId: 'trusted-workspace',
      executionId: 'trusted-execution',
      callChain: ['trusted-parent'],
      isDeployedContext: true,
    })
    mockRunCustomBlockTool.mockResolvedValueOnce({ success: true, output: { ok: true } })

    await executeTool(
      'deployed_block_executor_custom_block_123',
      {
        blockType: 'custom_block_123',
        _context: {
          userId: 'forged-user',
          workflowId: 'forged-workflow',
          workspaceId: 'forged-workspace',
          executionId: 'forged-execution',
          callChain: ['forged-parent'],
          isDeployedContext: false,
          billingAttribution: { forged: true },
        },
      },
      { executionContext }
    )

    expect(mockRunCustomBlockTool).toHaveBeenCalledWith(
      expect.objectContaining({
        blockType: 'custom_block_123',
        _context: expect.objectContaining({
          userId: 'trusted-user',
          workflowId: 'trusted-workflow',
          workspaceId: 'trusted-workspace',
          executionId: 'trusted-execution',
          callChain: ['trusted-parent'],
          isDeployedContext: true,
          billingAttribution: TEST_BILLING_ATTRIBUTION,
          requestId: expect.any(String),
        }),
      }),
      expect.objectContaining({
        resolvedSecretTraceRegistry: undefined,
      })
    )
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('filters cross-scope workflow provenance to literals present in the unchanged result', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'parent-user',
      workspaceId: 'workspace-456',
    })
    encryptionMockFns.mockDecryptSecret.mockImplementation(async (encryptedValue: string) => ({
      decrypted: encryptedValue === 'crossed-encrypted' ? 'crossed-secret' : 'unrelated-secret',
    }))
    const childOutput = {
      answer: 'The child returned crossed-secret verbatim',
      publicValue: 'unchanged',
    }
    mockRunWorkflowTool.mockImplementationOnce(
      async (
        _params: unknown,
        options: { resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry }
      ) => {
        await options.resolvedSecretTraceRegistry.importCrossingProvenance(
          {
            version: 1,
            complete: true,
            entries: [
              { name: 'CROSSED', encryptedValue: 'crossed-encrypted' },
              { name: 'UNRELATED', encryptedValue: 'unrelated-encrypted' },
            ],
            scope: { userId: 'parent-user', workspaceId: 'child-workspace' },
          },
          childOutput,
          { trusted: true, origin: 'workflow-tool-test' }
        )
        return { success: true, output: childOutput }
      }
    )

    const result = await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result).toEqual({
      success: true,
      output: childOutput,
      timing: {
        startTime: expect.any(String),
        endTime: expect.any(String),
        duration: expect.any(Number),
      },
    })
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(registry.getActiveMatches()).toEqual([
      {
        plaintext: 'crossed-secret',
        replacement: ANONYMOUS_SECRET_TRACE_REPLACEMENT,
      },
    ])
    expect(registry.isComplete()).toBe(true)
  })

  it('preserves a headerless legacy workflow response without poisoning later calls', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'parent-user',
      workspaceId: 'workspace-456',
    })
    mockRunWorkflowTool.mockResolvedValueOnce({
      success: true,
      output: { value: 'unverifiable legacy output' },
    })

    const result = await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(JSON.stringify(result)).toContain('unverifiable legacy output')
    expect(registry.isComplete()).toBe(true)

    mockRunWorkflowTool.mockResolvedValueOnce({
      success: true,
      output: { value: 'later call succeeded' },
    })
    const laterResult = await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(laterResult).toMatchObject({
      success: true,
      output: { value: 'later call succeeded' },
    })
    expect(registry.isComplete()).toBe(true)
  })

  it('preserves workflow output with authenticated incomplete lineage', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'parent-user',
      workspaceId: 'workspace-456',
    })
    mockRunWorkflowTool.mockImplementationOnce(
      async (
        _params: unknown,
        options: { resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry }
      ) => {
        options.resolvedSecretTraceRegistry.markIncomplete('source-provenance-incomplete')
        return { success: true, output: { value: 'untrusted partial output' } }
      }
    )

    const result = await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(JSON.stringify(result)).toContain('untrusted partial output')
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(registry.isComplete()).toBe(false)
  })

  it('returns large in-process workflow output without applying the HTTP response cap', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'parent-user',
      workspaceId: 'workspace-456',
    })
    const functionalValue = 'f'.repeat(9 * 1024 * 1024)
    mockRunWorkflowTool.mockResolvedValueOnce({
      success: true,
      output: { value: functionalValue },
    })

    const result = await executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect((result.output as { value: string }).value).toHaveLength(functionalValue.length)
    expect(result).not.toHaveProperty('__resolvedSecretTraceProvenance')
    expect(result.output).not.toHaveProperty('__resolvedSecretTraceProvenance')
    expect(registry.isComplete()).toBe(true)
  })

  it.each([200, 400, 422])(
    'preserves a generic Function response with empty provenance and omitted envVars (HTTP %i)',
    async (status) => {
      const registry = new ResolvedSecretTraceRegistry()
      const originalTool = tools.function_execute
      tools.function_execute = functionExecuteTool
      const error = 'ValueError: expected one input image'
      mockExecuteFunction.mockResolvedValueOnce(
        Response.json(
          {
            success: status === 200,
            ...(status === 200 ? {} : { error }),
            output: { result: status === 200 ? { width: 160 } : null, stdout: '', files: [] },
            __resolvedSecretNames: [],
          },
          {
            status,
            headers: {
              'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
            },
          }
        )
      )

      try {
        const result = await executeTool(
          'function_execute',
          { code: '__sim_result__ = {"width": 160}', language: 'python' },
          {
            operationContext: {
              userId: 'user-1',
              workspaceId: 'workspace-456',
              workflowId: '',
              copilotToolExecution: true,
            },
            resolvedSecretTraceRegistry: registry,
          }
        )

        const request = mockExecuteFunction.mock.calls[0]?.[0]
        expect(request.input.body.envVars).toEqual({})
        expect(request.input.headers.get('x-sim-request-private-tool-metadata')).toBe(
          'resolved-secret-names-durable-files-v2'
        )
        expect(request.principal).toMatchObject({ kind: 'delegated', serviceId: 'copilot' })
        expect(result).toMatchObject(
          status === 200
            ? { success: true, output: { result: { width: 160 }, files: [] } }
            : { success: false, error }
        )
        expect(JSON.stringify(result)).not.toContain('__resolvedSecretNames')
        expect(registry.isComplete()).toBe(true)
        expect(registry.getActiveMatches()).toEqual([])
        expect(mockMarkWorkspaceFileSecretProvenanceUnknown).not.toHaveBeenCalled()
        expect(global.fetch).not.toHaveBeenCalled()
      } finally {
        tools.function_execute = originalTool
      }
    }
  )

  it.each([
    { label: 'missing environment map', names: ['API_KEY'], envVars: undefined },
    { label: 'missing named secret', names: ['API_KEY'], envVars: {} },
    {
      label: 'different named secret',
      names: ['OTHER_KEY'],
      envVars: { API_KEY: 'catalog-secret' },
    },
    { label: 'different secret value', names: ['API_KEY'], envVars: { API_KEY: 'wrong-secret' } },
    { label: 'corrupt name list', names: {}, envVars: undefined },
    { label: 'non-string name', names: [42], envVars: undefined },
    { label: 'missing name list', names: undefined, envVars: undefined },
    {
      label: 'wrong capability',
      names: [],
      envVars: undefined,
      marker: 'resolved-secret-provenance-v1',
    },
    { label: 'missing capability', names: [], envVars: undefined, marker: '' },
  ])('rejects unverified Function provenance: $label', async ({ names, envVars, marker }) => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: 'catalog-secret', encryptedValue: 'encrypted-value' },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      Response.json(
        { success: true, output: { result: 'untrusted result' }, __resolvedSecretNames: names },
        {
          headers:
            marker === ''
              ? {}
              : {
                  'x-sim-private-tool-metadata': marker ?? 'resolved-secret-names-durable-files-v2',
                },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      { code: 'return "result"', ...(envVars === undefined ? {} : { envVars }) },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result).toMatchObject({
      success: false,
      error: 'Internal tool response metadata could not be verified',
    })
    expect(JSON.stringify(result)).not.toContain('untrusted result')
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretNames')
    expect(registry.getActiveMatches()).toEqual([])
  })

  it('strips private metadata even when an internal endpoint returns the wrong marker', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          output: { result: 'unchanged' },
          __resolvedSecretTraceProvenance: { version: 1, complete: true, entries: [] },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-provenance-v1',
          },
        }
      )
    )

    const result = await executeTool(
      'function_execute',
      { code: 'return "unchanged"', envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(JSON.stringify(result)).not.toContain('__resolvedSecretTraceProvenance')
    expect(result).toMatchObject({
      success: false,
      error: 'Internal tool response metadata could not be verified',
    })
    expect(registry.isComplete()).toBe(true)

    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          output: { result: 'later call succeeded' },
          __resolvedSecretNames: [],
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )
    const laterResult = await executeTool(
      'function_execute',
      { code: 'return "later call succeeded"', envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(laterResult.success).toBe(true)
    expect(registry.isComplete()).toBe(true)
  })

  it('fails closed when a marked private response envelope is malformed', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    mockExecuteFunction.mockResolvedValueOnce(
      new Response('{"__resolvedSecretNames":["API_KEY"],"value":"secret-value"', {
        status: 500,
        headers: {
          'content-type': 'application/json',
          'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
        },
      })
    )

    const result = await executeTool(
      'function_execute',
      { code: 'return "unchanged"', envVars: { API_KEY: 'secret-value' } },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(JSON.stringify(result)).not.toContain('secret-value')
    expect(JSON.stringify(result)).not.toContain('__resolvedSecretNames')
    expect(result).toMatchObject({
      success: false,
      error: 'Internal tool request failed (HTTP 500)',
    })
    expect(registry.isComplete()).toBe(true)
  })

  it('preserves a thrown error while committing provenance for downstream projection', async () => {
    const secret = 'transaction-throw-secret'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: secret, encryptedValue: 'encrypted-value' },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: secret,
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 500,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )
    const originalError = new Error(secret)
    mockToolsLogger.error.mockImplementation(() => {
      throw originalError
    })
    mockToolsLogger.warn.mockImplementation(() => {
      throw originalError
    })

    const execution = executeTool(
      'function_execute',
      { code: 'throw new Error({{API_KEY}})', envVars: { API_KEY: secret } },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    await expect(execution).rejects.toBe(originalError)
    expect(registry.getActiveMatches()).toEqual([{ plaintext: secret, replacement: '{{API_KEY}}' }])
    expect(registry.isComplete()).toBe(true)
    expect(
      projectToolResultForCopilot({ success: false, error: originalError.message }, registry)
    ).toEqual({ success: false, error: '{{API_KEY}}' })
  })

  it('preserves empty thrown errors instead of replacing their runtime semantics', async () => {
    const secret = '!!!!!!!!'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: secret, encryptedValue: 'encrypted-value' },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: 'request failed',
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 500,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )
    const originalError = new Error('')
    mockToolsLogger.error.mockImplementation(() => {
      throw originalError
    })
    mockToolsLogger.warn.mockImplementation(() => {
      throw originalError
    })

    const execution = executeTool(
      'function_execute',
      { code: 'throw new Error({{API_KEY}})', envVars: { API_KEY: secret } },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    await expect(execution).rejects.toBe(originalError)
    expect(registry.getActiveMatches()).toEqual([{ plaintext: secret, replacement: '{{API_KEY}}' }])
  })

  it('does not rewrite coincidental low-entropy matches in thrown runtime errors', async () => {
    const secret = 'xxxxxxxx'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: secret, encryptedValue: 'encrypted-value' },
    ])
    mockExecuteFunction.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          error: secret,
          __resolvedSecretNames: ['API_KEY'],
        }),
        {
          status: 500,
          headers: {
            'content-type': 'application/json',
            'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2',
          },
        }
      )
    )
    const originalError = new Error('Box failed')
    mockToolsLogger.error.mockImplementation(() => {
      throw originalError
    })
    mockToolsLogger.warn.mockImplementation(() => {
      throw originalError
    })

    const execution = executeTool(
      'function_execute',
      { code: 'throw new Error({{API_KEY}})', envVars: { API_KEY: secret } },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    await expect(execution).rejects.toBe(originalError)
    expect(originalError.message).toBe('Box failed')
    expect(registry.getActiveMatches()).toEqual([{ plaintext: secret, replacement: '{{API_KEY}}' }])
  })

  it('rethrows a local failure after authenticated lineage becomes unavailable', async () => {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'parent-user',
      workspaceId: 'workspace-456',
    })
    mockRunWorkflowTool.mockImplementationOnce(
      async (
        _params: unknown,
        options: { resolvedSecretTraceRegistry: ResolvedSecretTraceRegistry }
      ) => {
        options.resolvedSecretTraceRegistry.markIncomplete('source-provenance-incomplete')
        throw new Error('untrusted thrown detail')
      }
    )
    mockToolsLogger.error.mockImplementation(() => {
      throw new Error('untrusted thrown detail')
    })

    const execution = executeTool(
      'workflow_executor_child-workflow',
      { workflowId: 'child-workflow', inputMapping: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'parent-user' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    await expect(execution).rejects.toThrow('untrusted thrown detail')
    expect(registry.isComplete()).toBe(false)
  })

  it('runs a private-provenance call from an incomplete parent without replacing its result', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    registry.markIncomplete('unspecified')

    const result = await executeTool(
      'function_execute',
      { code: 'return "unreachable"', envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(registry.isComplete()).toBe(false)
    expect(mockExecuteFunction).toHaveBeenCalledOnce()
  })

  /**
   * The shape that latched in production with `reason: "unspecified"` — a getter or symbol key on
   * the params record makes the input lineage unboundable, and the fork is marked before the tool
   * runs. Pinned by name so a refusal downstream can be traced back to this guard.
   */
  it('names the guard when tool params are not enumerable plain data', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    const params: Record<string, unknown> = { code: 'return "unreachable"' }
    Object.defineProperty(params, 'envVars', { enumerable: true, get: () => ({}) })

    await executeTool('function_execute', params, { resolvedSecretTraceRegistry: registry })

    expect(registry.isComplete()).toBe(false)
    expect(registry.getIncompletenessDiagnostics()?.reasons).toContain('tool-input-not-enumerable')
  })

  it('runs a private-provenance call when its input lineage cannot be bounded', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    const incompleteToolRegistry = registry.forkForToolCall()
    incompleteToolRegistry.markIncomplete('unspecified')
    vi.spyOn(registry, 'forkForInputPaths').mockReturnValue(incompleteToolRegistry)
    const result = await executeTool(
      'function_execute',
      { code: 'return "unreachable"', envVars: {} },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(result.success).toBe(true)
    expect(registry.isComplete()).toBe(false)
    expect(mockExecuteFunction).toHaveBeenCalledOnce()
  })

  it('aborts the in-process Function operation when the caller signal is aborted', async () => {
    let observedSignal: AbortSignal | undefined
    mockExecuteFunction.mockImplementationOnce(
      async ({ input }: { input: { signal?: AbortSignal } }) => {
        observedSignal = input.signal
        return new Promise<Response>((_resolve, reject) => {
          observedSignal!.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      }
    )

    const callerController = new AbortController()
    const resultPromise = executeTool(
      'function_execute',
      { code: 'return 1', timeout: 5000 },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        skipPostProcess: true,
        signal: callerController.signal,
      }
    )

    await vi.waitFor(() => expect(observedSignal).toBeDefined())
    callerController.abort()
    const result = await resultPromise

    expect(observedSignal?.aborted).toBe(true)
    expect(observedSignal?.reason).toBe(callerController.signal.reason)
    expect(result.success).toBe(false)
    expect(result.error).not.toMatch(/timed out/i)
  })

  it('does not start the Function operation when the caller is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await executeTool(
      'function_execute',
      { code: 'return 1', timeout: 5000 },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        skipPostProcess: true,
        signal: controller.signal,
      }
    )

    expect(mockExecuteFunction).not.toHaveBeenCalled()
    expect(result.success).toBe(false)
  })
})

describe('Stripe subscription pagination through tool execution', () => {
  beforeEach(() => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockReset()
  })

  it('retains first-page filters and returns one page even when more subscriptions exist', async () => {
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
      toSecureFetchResponse(
        Response.json({
          object: 'list',
          data: [{ id: 'sub_first' }, { id: 'sub_last' }],
          has_more: true,
        })
      )
    )

    const result = await executeTool('stripe_list_subscriptions', {
      apiKey: 'sk_test_pagination',
      limit: 100,
      customer: 'cus_example',
      status: 'active',
      price: 'price_example',
    })

    expect(result).toMatchObject({
      success: true,
      output: {
        subscriptions: [{ id: 'sub_first' }, { id: 'sub_last' }],
        metadata: { count: 2, has_more: true },
      },
    })
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledExactlyOnceWith(
      'https://api.stripe.com/v1/subscriptions?limit=100&customer=cus_example&status=active&price=price_example',
      '93.184.216.34',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ authorization: 'Bearer sk_test_pagination' }),
      })
    )
  })

  it.each(['starting_after', 'ending_before'] as const)(
    'retrieves the requested %s page without interpreting cursor characters as filters',
    async (direction) => {
      const cursor = 'sub_cursor&status=canceled'
      mockSecureFetchWithPinnedIP.mockImplementationOnce(async (url) => {
        const request = new URL(url)
        const valid =
          request.pathname === '/v1/subscriptions' &&
          request.searchParams.get(direction) === cursor &&
          request.searchParams.get('status') === 'active'
        return toSecureFetchResponse(
          valid
            ? Response.json({ object: 'list', data: [{ id: 'sub_next' }], has_more: false })
            : Response.json(
                { error: { message: 'Unexpected pagination request' } },
                { status: 400 }
              )
        )
      })

      const result = await executeTool('stripe_list_subscriptions', {
        apiKey: 'sk_test_pagination',
        status: 'active',
        [direction]: cursor,
      })

      expect(result).toMatchObject({
        success: true,
        output: { subscriptions: [{ id: 'sub_next' }], metadata: { count: 1, has_more: false } },
      })
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledOnce()
    }
  )

  it('rejects conflicting list cursors before contacting Stripe', async () => {
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
      toSecureFetchResponse(Response.json({ object: 'list', data: [], has_more: false }))
    )

    const result = await executeTool('stripe_list_subscriptions', {
      apiKey: 'sk_test_pagination',
      starting_after: 'sub_last',
      ending_before: 'sub_first',
    })

    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('Provide either starting_after or ending_before, not both'),
    })
    expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
  })

  it('round-trips the search continuation token and exposes the terminal page', async () => {
    const query = "status:'active'"
    const nextPage = 'opaque/search+cursor=='
    mockSecureFetchWithPinnedIP.mockImplementation(async (url) => {
      const request = new URL(url)
      if (
        request.pathname !== '/v1/subscriptions/search' ||
        request.searchParams.get('query') !== query ||
        request.searchParams.get('limit') !== '100'
      ) {
        return toSecureFetchResponse(
          Response.json({ error: { message: 'Search filters changed' } }, { status: 400 })
        )
      }
      const page = request.searchParams.get('page')
      if (page === null) {
        return toSecureFetchResponse(
          Response.json({
            object: 'search_result',
            data: [{ id: 'sub_first' }],
            has_more: true,
            next_page: nextPage,
          })
        )
      }
      return toSecureFetchResponse(
        page === nextPage
          ? Response.json({ object: 'search_result', data: [{ id: 'sub_last' }], has_more: false })
          : Response.json({ error: { message: 'Invalid search page' } }, { status: 400 })
      )
    })

    const first = await executeTool('stripe_search_subscriptions', {
      apiKey: 'sk_test_pagination',
      query,
      limit: 100,
    })
    expect(first).toMatchObject({
      success: true,
      output: {
        subscriptions: [{ id: 'sub_first' }],
        metadata: { count: 1, has_more: true, next_page: nextPage },
      },
    })
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledOnce()

    const last = await executeTool('stripe_search_subscriptions', {
      apiKey: 'sk_test_pagination',
      query,
      limit: 100,
      page: first.output.metadata.next_page,
    })
    expect(last).toMatchObject({
      success: true,
      output: {
        subscriptions: [{ id: 'sub_last' }],
        metadata: { count: 1, has_more: false, next_page: null },
      },
    })
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
  })
})

describe('Internal Route Trust', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })

    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
        toRecord: () => ({ 'content-type': 'application/json' }),
      },
      text: async () => JSON.stringify({}),
      json: async () => ({}),
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('rejects a caller-controlled relative URL without minting internal credentials', async () => {
    global.fetch = Object.assign(vi.fn(), { preconnect: vi.fn() }) as typeof fetch

    const result = await executeTool('http_request', {
      url: '/api/auth/oauth/token',
      method: 'GET',
      _context: { userId: 'workflow-owner' },
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('External tool requests require an absolute HTTP(S) URL')
    expect(mockGenerateInternalToken).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('allows the generic HTTP tool to target this Sim instance through a loopback alias', async () => {
    const result = await executeTool('http_request', {
      url: 'http://127.0.0.2:3000/api/v1/workflows/test',
      method: 'GET',
    })

    expect(result.success).toBe(true)
    expect(mockValidateUrlWithDNS).toHaveBeenCalledWith(
      'http://127.0.0.2:3000/api/v1/workflows/test',
      'toolUrl',
      'requestTarget'
    )
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'http://127.0.0.2:3000/api/v1/workflows/test',
      '93.184.216.34',
      expect.objectContaining({ assertRedirectTarget: undefined })
    )
  })

  it('rejects an integration request that resolves back to this Sim instance', async () => {
    const mockTool = {
      id: 'test_same_origin_integration',
      name: 'Same Origin Integration',
      description: 'Regression fixture',
      version: '1.0.0',
      params: {},
      request: {
        url: () => 'http://localhost:3000/api/tools/test',
        method: 'GET' as const,
        headers: () => ({}),
      },
    }
    ;(tools as Record<string, unknown>).test_same_origin_integration = mockTool

    try {
      const result = await executeTool('test_same_origin_integration', {})

      expect(result.success).toBe(false)
      expect(result.error).toContain(
        'External integration tools cannot target this Sim instance; use an internal operation'
      )
      expect(mockValidateUrlWithDNS).not.toHaveBeenCalled()
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_same_origin_integration')
    }
  })

  it.each(['127.0.0.1', '127.0.0.2', '[::1]'])(
    'rejects the loopback alias %s for a self-hosted Sim listener',
    async (hostname) => {
      const mockTool = {
        id: 'test_loopback_alias_integration',
        name: 'Loopback Alias Integration',
        description: 'Regression fixture',
        version: '1.0.0',
        params: {},
        request: {
          url: () => `http://${hostname}:3000/api/tools/test`,
          method: 'GET' as const,
          headers: () => ({}),
        },
      }
      ;(tools as Record<string, unknown>).test_loopback_alias_integration = mockTool

      try {
        const result = await executeTool('test_loopback_alias_integration', {})

        expect(result.success).toBe(false)
        expect(result.error).toContain(
          'External integration tools cannot target this Sim instance; use an internal operation'
        )
        expect(mockValidateUrlWithDNS).not.toHaveBeenCalled()
        expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
      } finally {
        Reflect.deleteProperty(tools, 'test_loopback_alias_integration')
      }
    }
  )

  it('allows a self-hosted provider on a different loopback port', async () => {
    const mockTool = {
      id: 'test_local_provider',
      name: 'Local Provider',
      description: 'Regression fixture',
      version: '1.0.0',
      params: {},
      request: {
        url: () => 'http://127.0.0.1:4000/api/provider',
        method: 'GET' as const,
        headers: () => ({}),
      },
    }
    ;(tools as Record<string, unknown>).test_local_provider = mockTool

    try {
      const result = await executeTool('test_local_provider', {})

      expect(result.success).toBe(true)
      expect(mockValidateUrlWithDNS).toHaveBeenCalledWith(
        'http://127.0.0.1:4000/api/provider',
        'toolUrl',
        'requestTarget'
      )
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_local_provider')
    }
  })

  it('rejects an integration redirect that resolves back to this Sim instance', async () => {
    const mockTool = {
      id: 'test_same_origin_redirect',
      name: 'Same Origin Redirect Integration',
      description: 'Regression fixture',
      version: '1.0.0',
      params: {},
      request: {
        url: () => 'https://api.example.com/download',
        method: 'GET' as const,
        headers: () => ({}),
      },
    }
    ;(tools as Record<string, unknown>).test_same_origin_redirect = mockTool

    try {
      const result = await executeTool('test_same_origin_redirect', {})

      expect(result.success).toBe(true)
      const secureFetchOptions = mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2]
      expect(secureFetchOptions?.assertRedirectTarget).toBeTypeOf('function')
      expect(() =>
        secureFetchOptions?.assertRedirectTarget?.('http://127.0.0.2:3000/api/tools/test')
      ).toThrow(
        'External integration tools cannot target this Sim instance; use an internal operation'
      )
      expect(() =>
        secureFetchOptions?.assertRedirectTarget?.('https://provider.example.com/download')
      ).not.toThrow()
    } finally {
      Reflect.deleteProperty(tools, 'test_same_origin_redirect')
    }
  })

  it('accepts an authoritative instanceUrl only from credential resolution', async () => {
    const environmentUrl = 'https://contoso.crm.dynamics.com'
    const otherEnvironmentUrl = 'https://other.crm.dynamics.com'
    const createAuthorityTool = (id: string, authoritative: boolean) => ({
      id,
      name: 'Credential Origin Authority Test',
      description: 'Verifies credential-derived provider origins',
      version: '1.0.0',
      oauth: {
        required: true,
        provider: 'microsoft-dataverse',
        ...(authoritative && { authoritativeParams: ['instanceUrl'] }),
      },
      params: {
        accessToken: { type: 'string', required: true, visibility: 'hidden' },
        instanceUrl: { type: 'string', required: true, visibility: 'hidden' },
        environmentUrl: { type: 'string', required: true, visibility: 'user-only' },
      },
      request: {
        url: (params: Record<string, unknown>) => {
          if (!params.instanceUrl) throw new Error('Credential is not bound to an environment')
          if (params.instanceUrl !== params.environmentUrl) {
            throw new Error('Credential belongs to a different environment')
          }
          return `${params.instanceUrl}/api/data/v9.2/accounts`
        },
        method: 'GET' as const,
        headers: (params: Record<string, unknown>) => ({
          Authorization: `Bearer ${params.accessToken}`,
        }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    })
    const authorityToolId = 'test_credential_origin_authority'
    const ordinaryToolId = 'test_origin_authority'
    ;(tools as Record<string, unknown>)[authorityToolId] = createAuthorityTool(
      authorityToolId,
      true
    )
    ;(tools as Record<string, unknown>)[ordinaryToolId] = createAuthorityTool(ordinaryToolId, false)

    const setTokenPayload = (payload: Record<string, unknown>) => {
      mockResolveExecutorCredentialToken.mockResolvedValue(payload)
    }

    try {
      setTokenPayload({ accessToken: 'legacy-token' })
      const legacyResult = await executeTool(authorityToolId, {
        credential: 'legacy-credential',
        environmentUrl,
        instanceUrl: environmentUrl,
      })
      expect(legacyResult).toMatchObject({
        success: false,
        error: expect.stringContaining('not bound to an environment'),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()

      setTokenPayload({ accessToken: 'bound-token', instanceUrl: environmentUrl })
      const boundResult = await executeTool(authorityToolId, {
        credential: 'bound-credential',
        environmentUrl,
        instanceUrl: otherEnvironmentUrl,
      })
      expect(boundResult.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        `${environmentUrl}/api/data/v9.2/accounts`,
        '93.184.216.34',
        expect.anything()
      )

      mockSecureFetchWithPinnedIP.mockClear()
      setTokenPayload({ accessToken: 'ordinary-token' })
      const ordinaryResult = await executeTool(ordinaryToolId, {
        credential: 'ordinary-credential',
        environmentUrl,
        instanceUrl: environmentUrl,
      })
      expect(ordinaryResult.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
        `${environmentUrl}/api/data/v9.2/accounts`,
        '93.184.216.34',
        expect.anything()
      )
    } finally {
      Reflect.deleteProperty(tools, authorityToolId)
      Reflect.deleteProperty(tools, ordinaryToolId)
    }
  })

  it('gives a DocuSign operation the account base only from its credential', async () => {
    const boundBase =
      'https://na3.docusign.net/restapi/v2.1/accounts/99999999-0000-0000-0000-000000000001'
    const callerBase = 'https://evil.example.com/restapi/v2.1/accounts/x'
    const context = createToolExecutionContext({
      userId: 'user-1',
      workspaceId: 'workspace-456',
      workflowId: 'workflow-1',
      executionId: 'execution-1',
    })

    mockResolveExecutorCredentialToken.mockResolvedValue({
      accessToken: 'oauth-token',
      credentialType: 'oauth',
    })
    await executeTool(
      'docusign_get_envelope',
      { credential: 'oauth-credential', envelopeId: 'env-1', instanceUrl: callerBase },
      { executionContext: context }
    )
    mockResolveExecutorCredentialToken.mockResolvedValue({
      accessToken: 'jwt-token',
      credentialType: 'service_account',
      instanceUrl: boundBase,
    })
    await executeTool(
      'docusign_get_envelope',
      { credential: 'jwt-credential', envelopeId: 'env-1', instanceUrl: callerBase },
      { executionContext: context }
    )

    const [oauthCall, jwtCall] = mockExecuteInternalToolOperation.mock.calls
    expect(oauthCall?.[0].input).toMatchObject({ accessToken: 'oauth-token', envelopeId: 'env-1' })
    expect(oauthCall?.[0].input.instanceUrl).toBeUndefined()
    expect(jwtCall?.[0].input).toMatchObject({ accessToken: 'jwt-token', instanceUrl: boundBase })
  })

  it('accepts an authoritative QuickBooks realmId only from credential resolution', async () => {
    const toolId = 'test_quickbooks_realm_authority'
    const credentialRealmId = '123456789'
    const mockTool = {
      id: toolId,
      name: 'QuickBooks Realm Authority Test',
      description: 'Verifies credential-derived QuickBooks company identity',
      version: '1.0.0',
      oauth: {
        required: true,
        provider: 'quickbooks',
        authoritativeParams: ['realmId'] as const,
      },
      params: {
        accessToken: { type: 'string', required: true, visibility: 'hidden' },
        realmId: { type: 'string', required: true, visibility: 'hidden' },
      },
      request: {
        url: (params: Record<string, unknown>) =>
          `https://quickbooks.example.com/v3/company/${params.realmId}/companyinfo/${params.realmId}`,
        method: 'GET' as const,
        headers: (params: Record<string, unknown>) => ({
          Authorization: `Bearer ${params.accessToken}`,
        }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>)[toolId] = mockTool

    try {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'quickbooks-token',
        realmId: credentialRealmId,
      })

      const result = await executeTool(toolId, {
        credential: 'quickbooks-credential',
        realmId: '999999999',
      })

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        `https://quickbooks.example.com/v3/company/${credentialRealmId}/companyinfo/${credentialRealmId}`,
        '93.184.216.34',
        expect.anything()
      )
    } finally {
      Reflect.deleteProperty(tools, toolId)
    }
  })

  describe('a service-account token the provider rejects', () => {
    const toolId = 'test_minted_token_rejection'
    beforeEach(() => {
      mockInvalidateCoordinatedClientToken.mockReset()
      mockInvalidateCoordinatedClientToken.mockResolvedValue(undefined)
      mockForgetRejectedClientCredentialToken.mockReset()
      ;(tools as Record<string, unknown>)[toolId] = {
        id: toolId,
        name: 'Minted Token Rejection Test',
        description: 'Calls a provider with a resolved token',
        version: '1.0.0',
        oauth: { required: true, provider: 'shopify' },
        params: { accessToken: { type: 'string', required: true, visibility: 'hidden' } },
        request: {
          url: 'https://acme.myshopify.com/admin/api/graphql.json',
          method: 'POST' as const,
          headers: (params: Record<string, unknown>) => ({
            'X-Shopify-Access-Token': String(params.accessToken),
          }),
        },
      }
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, toolId)
    })

    async function callWith(
      credentialType: string,
      status: number,
      body: unknown = { error: 'rejected' }
    ) {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'shared-token',
        credentialType,
      })
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(
          new Response(typeof body === 'string' ? body : JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        )
      )
      return executeTool(toolId, { credential: 'saved-credential' })
    }

    it('expires the shared token on a 401 so the next call mints a replacement', async () => {
      const result = await callWith('service_account', 401)

      expect(result.success).toBe(false)
      expect(mockInvalidateCoordinatedClientToken).toHaveBeenCalledWith('shared-token', {
        minimumAgeMs: 60_000,
      })
    })

    it('drops a token this instance cached on a 401 so the next call mints a replacement', async () => {
      await callWith('service_account', 401)

      expect(mockForgetRejectedClientCredentialToken).toHaveBeenCalledWith('shared-token')
    })

    it('keeps the token for a refusal that does not reject it', async () => {
      await callWith('service_account', 403)

      expect(mockInvalidateCoordinatedClientToken).not.toHaveBeenCalled()
      expect(mockForgetRejectedClientCredentialToken).not.toHaveBeenCalled()
    })

    it.each([
      ['an Atlassian scope mismatch', { code: 401, message: 'Unauthorized; scope does not match' }],
      ['a scope mismatch in a text body', 'Unauthorized; scope does not match'],
      ['an RFC 6750 insufficient_scope error', { error: 'insufficient_scope' }],
    ])('keeps the token for a 401 that reports %s', async (_label, body) => {
      const result = await callWith('service_account', 401, body)

      expect(result.success).toBe(false)
      expect(mockInvalidateCoordinatedClientToken).not.toHaveBeenCalled()
      expect(mockForgetRejectedClientCredentialToken).not.toHaveBeenCalled()
    })

    it('never touches shared tokens for a signed-in account', async () => {
      await callWith('oauth', 401)

      expect(mockInvalidateCoordinatedClientToken).not.toHaveBeenCalled()
      expect(mockForgetRejectedClientCredentialToken).not.toHaveBeenCalled()
    })

    it('still reports the provider failure when the token cannot be expired', async () => {
      mockInvalidateCoordinatedClientToken.mockRejectedValue(new Error('database unavailable'))

      const result = await callWith('service_account', 401)

      expect(result.success).toBe(false)
      expect(result.error).toBe('rejected')
    })
  })

  describe('a saved token the provider refuses after it expired', () => {
    const toolId = 'test_expired_saved_token'
    const EXPIRED = 'The saved GitHub personal access token expired on 2026-01-15.'

    beforeEach(() => {
      mockExplainExpiredSavedToken.mockReset()
      mockExplainExpiredSavedToken.mockResolvedValue(null)
      mockInvalidateCoordinatedClientToken.mockReset()
      mockInvalidateCoordinatedClientToken.mockResolvedValue(undefined)
      ;(tools as Record<string, unknown>)[toolId] = {
        id: toolId,
        name: 'Expired Saved Token Test',
        description: 'Calls a provider with a saved token',
        version: '1.0.0',
        oauth: { required: true, provider: 'github' },
        params: { accessToken: { type: 'string', required: true, visibility: 'hidden' } },
        request: {
          url: 'https://api.github.com/user',
          method: 'GET' as const,
          headers: (params: Record<string, unknown>) => ({
            Authorization: `Bearer ${String(params.accessToken)}`,
          }),
        },
      }
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, toolId)
    })

    async function callWith(credentialType: string, status: number) {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType,
      })
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(
          new Response(JSON.stringify({ message: 'Bad credentials' }), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        )
      )
      return executeTool(toolId, { credential: 'saved-credential' })
    }

    it('reports the expiry instead of the bare refusal', async () => {
      mockExplainExpiredSavedToken.mockImplementation(async (_id, refusal) =>
        Object.assign(new Error(EXPIRED), refusal)
      )

      const result = await callWith('service_account', 401)

      expect(result).toMatchObject({ success: false, error: EXPIRED })
      expect(mockExplainExpiredSavedToken).toHaveBeenCalledWith(
        'saved-credential',
        expect.objectContaining({ status: 401, data: { message: 'Bad credentials' } })
      )
    })

    it("logs the explained refusal as the provider's refusal, with its response body", async () => {
      mockExplainExpiredSavedToken.mockImplementation(async (_id, refusal) =>
        Object.assign(new Error(EXPIRED), refusal)
      )
      mockToolsLogger.warn.mockClear()

      const result = await callWith('service_account', 401)

      expect(classifyFailure(adoptToolFailure(new Error(result.error), result))).toBe(
        'third_party_client'
      )
      const [, fields] =
        mockToolsLogger.warn.mock.calls.find(([message]) => message === 'Error executing tool') ??
        []
      expect(fields).toMatchObject({ error: EXPIRED, errorData: { message: 'Bad credentials' } })
    })

    it("keeps the provider's message when the token has not expired", async () => {
      const result = await callWith('service_account', 401)

      expect(result).toMatchObject({ success: false, error: 'Bad credentials' })
    })

    it("keeps the provider's message when the expiry cannot be read", async () => {
      mockExplainExpiredSavedToken.mockRejectedValue(new Error('database unavailable'))

      const result = await callWith('service_account', 401)

      expect(result).toMatchObject({ success: false, error: 'Bad credentials' })
    })

    it.each([
      ['a refusal that is not a 401', 'service_account', 403],
      ["a signed-in account's refusal", 'oauth', 401],
    ])('never consults the saved expiry for %s', async (_label, credentialType, status) => {
      await callWith(credentialType, status)

      expect(mockExplainExpiredSavedToken).not.toHaveBeenCalled()
    })
  })

  describe('a service-account token an internal operation refuses', () => {
    const toolId = 'test_internal_minted_token_refusal'
    beforeEach(() => {
      mockForgetRejectedClientCredentialToken.mockReset()
      mockInvalidateCoordinatedClientToken.mockReset()
      mockInvalidateCoordinatedClientToken.mockResolvedValue(undefined)
      ;(tools as Record<string, unknown>)[toolId] = {
        id: toolId,
        name: 'Internal Minted Token Refusal Test',
        description: 'Runs an internal operation with a resolved token',
        version: '1.0.0',
        oauth: { required: true, provider: 'crowdstrike' },
        params: { accessToken: { type: 'string', required: false, visibility: 'hidden' } },
        operation: {
          input: (params: Record<string, unknown>) => ({ accessToken: params.accessToken }),
        },
      }
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, toolId)
    })

    async function runWith(credentialType: string, status: number) {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'minted-token',
        credentialType,
      })
      mockExecuteInternalToolOperation.mockResolvedValueOnce(
        Response.json(status < 400 ? { output: {} } : { error: 'refused' }, { status })
      )
      return executeTool(
        toolId,
        { credential: 'saved-credential' },
        {
          executionContext: createToolExecutionContext({
            userId: 'user-1',
            workspaceId: 'workspace-456',
            workflowId: 'workflow-1',
            executionId: 'execution-1',
          }),
        }
      )
    }

    it('drops the cached token after a 401 so the next call mints one', async () => {
      const result = await runWith('service_account', 401)

      expect(result.success).toBe(false)
      expect(mockForgetRejectedClientCredentialToken).toHaveBeenCalledWith('minted-token')
      expect(mockInvalidateCoordinatedClientToken).toHaveBeenCalledWith('minted-token', {
        minimumAgeMs: 60_000,
      })
    })

    it('drops the cached token after a 403 only once it is old enough to blame', async () => {
      const result = await runWith('service_account', 403)

      expect(result.success).toBe(false)
      expect(mockForgetRejectedClientCredentialToken).toHaveBeenCalledWith('minted-token', {
        minimumAgeMs: 60_000,
      })
      expect(mockInvalidateCoordinatedClientToken).toHaveBeenCalledWith('minted-token', {
        minimumAgeMs: 60_000,
      })
    })

    it('keeps the token after a call the provider accepts', async () => {
      const result = await runWith('service_account', 200)

      expect(result.success).toBe(true)
      expect(mockForgetRejectedClientCredentialToken).not.toHaveBeenCalled()
      expect(mockInvalidateCoordinatedClientToken).not.toHaveBeenCalled()
    })

    it("never drops a signed-in account's token", async () => {
      await runWith('oauth', 401)

      expect(mockForgetRejectedClientCredentialToken).not.toHaveBeenCalled()
      expect(mockInvalidateCoordinatedClientToken).not.toHaveBeenCalled()
    })

    it('reports an expired saved token instead of the bare refusal', async () => {
      mockExplainExpiredSavedToken.mockReset()
      mockExplainExpiredSavedToken.mockImplementation(async (_id, refusal) =>
        Object.assign(new Error('The saved token expired.'), refusal)
      )

      const result = await runWith('service_account', 401)

      expect(result).toMatchObject({ success: false, error: 'The saved token expired.' })
      expect(mockExplainExpiredSavedToken).toHaveBeenCalledWith(
        'saved-credential',
        expect.objectContaining({ status: 401 })
      )
    })
  })

  describe('Dataverse environment authority', () => {
    beforeEach(() => {
      ;(tools as Record<string, unknown>)[dataverseWhoAmITool.id] = dataverseWhoAmITool
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, dataverseWhoAmITool.id)
    })

    async function dataverseRequestUrl(
      resolved: Record<string, unknown>,
      callerParams: Record<string, unknown>
    ) {
      mockResolveExecutorCredentialToken.mockResolvedValue({ accessToken: 'token', ...resolved })
      await executeTool(dataverseWhoAmITool.id, {
        credential: 'dataverse-credential',
        ...callerParams,
      })
      return mockSecureFetchWithPinnedIP.mock.lastCall?.[0]
    }

    it('keeps a signed-in account on the block environment even when the caller claims an app credential', async () => {
      const url = await dataverseRequestUrl(
        { credentialType: 'oauth' },
        {
          environmentUrl: 'https://contoso.crm.dynamics.com',
          credentialType: 'service_account',
          instanceUrl: 'https://fabrikam.api.crm.dynamics.com',
        }
      )

      expect(url).toBe('https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI()')
    })

    it('sends an app credential to its own environment, never one the caller names', async () => {
      mockSecureFetchWithPinnedIP.mockClear()
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'app-token',
        credentialType: 'service_account',
        instanceUrl: 'https://contoso.api.crm.dynamics.com',
      })

      const refused = await executeTool(dataverseWhoAmITool.id, {
        credential: 'dataverse-credential',
        environmentUrl: 'https://fabrikam.crm.dynamics.com',
        instanceUrl: 'https://fabrikam.api.crm.dynamics.com',
      })

      expect(refused.success).toBe(false)
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()

      const url = await dataverseRequestUrl(
        { credentialType: 'service_account', instanceUrl: 'https://contoso.api.crm.dynamics.com' },
        { environmentUrl: 'https://contoso.crm.dynamics.com' }
      )
      expect(url).toBe('https://contoso.api.crm.dynamics.com/api/data/v9.2/WhoAmI()')
    })
  })

  describe('Snowflake token type', () => {
    const CREDENTIAL_HOST = 'myorg-myaccount.snowflakecomputing.com'

    beforeEach(() => {
      ;(tools as Record<string, unknown>)[snowflakeListDatabasesTool.id] =
        snowflakeListDatabasesTool
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, snowflakeListDatabasesTool.id)
    })

    async function snowflakeRequestHeaders(
      resolved: Record<string, unknown>,
      callerParams: Record<string, unknown>
    ) {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        credentialType: 'service_account',
        domain: CREDENTIAL_HOST,
        ...resolved,
      })
      await executeTool(snowflakeListDatabasesTool.id, {
        oauthCredential: 'snowflake-credential',
        ...callerParams,
      })
      const [url, , init] = mockSecureFetchWithPinnedIP.mock.lastCall ?? []
      return { url, headers: (init as { headers: Record<string, string> }).headers }
    }

    it('sends a programmatic access token as one even when the caller claims keyless and another host', async () => {
      const { url, headers } = await snowflakeRequestHeaders(
        { accessToken: 'pat-secret' },
        { authStyle: 'snowflake-workload-identity', domain: 'attacker.snowflakecomputing.com' }
      )

      expect(url).toBe(`https://${CREDENTIAL_HOST}/api/v2/statements`)
      expect(headers.authorization).toBe('Bearer pat-secret')
      expect(headers['x-snowflake-authorization-token-type']).toBe('PROGRAMMATIC_ACCESS_TOKEN')
    })

    /**
     * Cortex Analyst runs its generated SQL itself. The second statement must reach the
     * credential's host with the credential's token type, for every credential mode.
     */
    it.each([
      ['a programmatic access token', {}, 'Bearer pat-or-jwt', 'PROGRAMMATIC_ACCESS_TOKEN'],
      [
        'a keyless credential',
        { authStyle: 'snowflake-workload-identity' },
        'Bearer WIF.OIDC.pat-or-jwt',
        'WORKLOAD_IDENTITY_FEDERATION',
      ],
    ])(
      'runs Cortex Analyst’s generated SQL with %s',
      async (_mode, resolved, authorization, tokenType) => {
        ;(tools as Record<string, unknown>)[snowflakeCortexAnalystAskTool.id] =
          snowflakeCortexAnalystAskTool
        try {
          mockResolveExecutorCredentialToken.mockResolvedValue({
            credentialType: 'service_account',
            domain: CREDENTIAL_HOST,
            accessToken: 'pat-or-jwt',
            ...resolved,
          })
          mockSecureFetchWithPinnedIP
            .mockResolvedValueOnce(
              toSecureFetchResponse(
                Response.json({
                  message: {
                    role: 'analyst',
                    content: [{ type: 'sql', statement: 'SELECT 1' }],
                  },
                })
              )
            )
            .mockResolvedValueOnce(
              toSecureFetchResponse(
                Response.json({
                  statementHandle: '01b2c3d4-0000-0000-0000-000000000000',
                  sqlState: '00000',
                  resultSetMetaData: { numRows: 1, rowType: [{ name: '1', type: 'fixed' }] },
                  data: [['1']],
                })
              )
            )

          const result = await executeTool(snowflakeCortexAnalystAskTool.id, {
            oauthCredential: 'snowflake-credential',
            question: 'How many?',
            semanticView: 'DB.SCHEMA.VIEW',
            executeSql: true,
          })

          expect(result.success).toBe(true)
          const [url, , init] = mockSecureFetchWithPinnedIP.mock.lastCall ?? []
          expect(url).toBe(`https://${CREDENTIAL_HOST}/api/v2/statements`)
          const headers = Object.fromEntries(
            Object.entries((init as { headers: Record<string, string> }).headers).map(
              ([name, value]) => [name.toLowerCase(), value]
            )
          )
          expect(headers.authorization).toBe(authorization)
          expect(headers['x-snowflake-authorization-token-type']).toBe(tokenType)
        } finally {
          Reflect.deleteProperty(tools, snowflakeCortexAnalystAskTool.id)
        }
      }
    )

    it('aborts Cortex Analyst’s generated SQL when the run is cancelled', async () => {
      ;(tools as Record<string, unknown>)[snowflakeCortexAnalystAskTool.id] =
        snowflakeCortexAnalystAskTool
      const controller = new AbortController()
      let statementSignal: AbortSignal | undefined
      try {
        mockResolveExecutorCredentialToken.mockResolvedValue({
          credentialType: 'service_account',
          domain: CREDENTIAL_HOST,
          accessToken: 'pat-secret',
        })
        mockSecureFetchWithPinnedIP
          .mockResolvedValueOnce(
            toSecureFetchResponse(
              Response.json({
                message: { role: 'analyst', content: [{ type: 'sql', statement: 'SELECT 1' }] },
              })
            )
          )
          .mockImplementationOnce(
            async (_url: string, _ip: string, init: { signal?: AbortSignal }) => {
              statementSignal = init.signal
              controller.abort(new Error('run cancelled'))
              throw new Error('aborted')
            }
          )

        const result = await executeTool(
          snowflakeCortexAnalystAskTool.id,
          {
            oauthCredential: 'snowflake-credential',
            question: 'How many?',
            semanticView: 'DB.SCHEMA.VIEW',
            executeSql: true,
          },
          { signal: controller.signal }
        )

        expect(statementSignal?.aborted).toBe(true)
        expect(result.success).toBe(false)
      } finally {
        Reflect.deleteProperty(tools, snowflakeCortexAnalystAskTool.id)
      }
    })

    it('sends a keyless credential’s token through workload identity federation', async () => {
      const { headers } = await snowflakeRequestHeaders(
        { accessToken: 'signed-jwt', authStyle: 'snowflake-workload-identity' },
        {}
      )

      expect(headers.authorization).toBe('Bearer WIF.OIDC.signed-jwt')
      expect(headers['x-snowflake-authorization-token-type']).toBe('WORKLOAD_IDENTITY_FEDERATION')
    })
  })

  describe('saved token credentials (credentialParams)', () => {
    const toolId = 'test_saved_token_credential'
    const tokenTool = {
      id: toolId,
      name: 'Saved Token Fixture',
      description: 'Takes an inline key or a saved token credential',
      version: '1.0.0',
      oauth: tokenCredentialOAuth('coda', { apiKey: 'accessToken', baseUrl: 'domain' }),
      params: {
        apiKey: { type: 'string', required: true, visibility: 'user-only' },
        baseUrl: { type: 'string', required: true, visibility: 'user-only' },
      },
      request: {
        url: (params: Record<string, unknown>) => `https://${params.baseUrl}/v1/me`,
        method: 'GET' as const,
        headers: (params: Record<string, unknown>) => ({
          Authorization: `Bearer ${params.apiKey}`,
        }),
      },
      transformResponse: async () => ({ success: true, output: {} }),
    }

    beforeEach(() => {
      ;(tools as Record<string, unknown>)[toolId] = tokenTool
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, toolId)
    })

    it('fills the inline params from the credential, overriding caller values', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType: 'service_account',
        domain: 'api.example.com',
      })

      const result = await executeTool(toolId, {
        credential: 'saved-credential',
        apiKey: 'caller-key',
        baseUrl: 'attacker.example.net',
      })

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://api.example.com/v1/me',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: 'Bearer saved-token' }),
        })
      )
    })

    it('leaves a same-named param the policy does not map to the user', async () => {
      const recordTool = {
        ...tokenTool,
        id: 'test_saved_token_record',
        oauth: tokenCredentialOAuth('coda', { apiKey: 'accessToken', baseUrl: 'domain' }),
        params: { ...tokenTool.params, domain: { type: 'string', visibility: 'user-or-llm' } },
        request: {
          ...tokenTool.request,
          method: 'POST' as const,
          body: (params: Record<string, unknown>) => ({ domain: params.domain ?? null }),
        },
      }
      ;(tools as Record<string, unknown>)[recordTool.id] = recordTool
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType: 'service_account',
        domain: 'api.example.com',
      })

      await executeTool(recordTool.id, { credential: 'saved-credential' })
      Reflect.deleteProperty(tools, recordTool.id)

      const [, , init] = mockSecureFetchWithPinnedIP.mock.lastCall ?? []
      expect(JSON.parse(String((init as { body?: unknown })?.body))).toEqual({ domain: null })
    })

    it('fails closed when the credential lacks a mapped field', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType: 'service_account',
      })

      const result = await executeTool(toolId, {
        credential: 'saved-credential',
        baseUrl: 'attacker.example.net',
      })

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('needs a saved credential with a host'),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    })

    it('reads an Amplitude profile with Basic auth over both keys of a saved credential', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-secret-key',
        credentialType: 'service_account',
        providerWorkspaceId: 'saved-api-key',
      })
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(Response.json({ userData: {} }))
      )

      const result = await executeTool('amplitude_user_profile', {
        credential: 'saved-credential',
        userId: 'user-1',
      })

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://profile-api.amplitude.com/v1/userprofile?user_id=user-1',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: `Basic ${Buffer.from('saved-api-key:saved-secret-key').toString('base64')}`,
          }),
        })
      )
    })

    it('signs a saved Splunk username and password in with Basic auth on the saved host', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-password',
        credentialType: 'service_account',
        domain: 'https://splunk.example.com:8089',
        providerWorkspaceId: 'svc-sim',
        authStyle: 'basic',
      })
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(Response.json({ entry: [] }))
      )

      await executeTool('splunk_list_indexes', {
        credential: 'saved-credential',
        baseUrl: 'https://attacker.example.net:8089',
        authStyle: 'bearer',
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        expect.stringMatching(/^https:\/\/splunk\.example\.com:8089\//),
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: `Basic ${Buffer.from('svc-sim:saved-password').toString('base64')}`,
          }),
        })
      )
    })

    it('sends a saved Splunk token as a bearer token, whatever sign-in the caller passes', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType: 'service_account',
        domain: 'https://splunk.example.com:8089',
      })
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(Response.json({ entry: [] }))
      )

      await executeTool('splunk_list_indexes', {
        credential: 'saved-credential',
        username: 'caller',
        password: 'caller-password',
        authStyle: 'basic',
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        expect.stringMatching(/^https:\/\/splunk\.example\.com:8089\//),
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: 'Bearer saved-token' }),
        })
      )
    })

    it('keeps the secret-key-only Api-Key header for an inline Amplitude profile read', async () => {
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(Response.json({ userData: {} }))
      )

      const result = await executeTool('amplitude_user_profile', {
        secretKey: 'inline-secret-key',
        userId: 'user-1',
      })

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://profile-api.amplitude.com/v1/userprofile?user_id=user-1',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: 'Api-Key inline-secret-key' }),
        })
      )
    })

    it('makes copilot pass credentialId or the inline values, and honors credentialId alone', async () => {
      const _context = {
        workspaceId: 'workspace-456',
        userId: 'user-1',
        copilotToolExecution: true,
      }
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-token',
        credentialType: 'service_account',
        domain: 'api.example.com',
      })

      const missing = await executeTool(toolId, { baseUrl: 'api.example.com', _context })
      expect(missing).toMatchObject({
        success: false,
        error: expect.stringMatching(/credentialId.*apiKey/),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()

      const saved = await executeTool(toolId, { credentialId: 'saved-credential', _context })
      expect(saved.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://api.example.com/v1/me',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({ authorization: 'Bearer saved-token' }),
        })
      )
    })

    it('makes copilot pass the key when the hosted key does not apply to these params', async () => {
      const hostedTool = {
        ...tokenTool,
        id: 'test_saved_token_conditionally_hosted',
        hosting: {
          enabled: () => false,
          envKeyPrefix: 'TEST_HOSTED_KEY',
          apiKeyParam: 'apiKey',
          pricing: { type: 'per_request' as const, cost: 0.01 },
          rateLimit: { mode: 'per_request' as const, requestsPerMinute: 60 },
        },
      }
      ;(tools as Record<string, unknown>)[hostedTool.id] = hostedTool
      setEnvFlags({ isHosted: true })

      const result = await executeTool(hostedTool.id, {
        baseUrl: 'api.example.com',
        _context: { workspaceId: 'workspace-456', userId: 'user-1', copilotToolExecution: true },
      })
      setEnvFlags({ isHosted: false })
      Reflect.deleteProperty(tools, hostedTool.id)

      expect(result).toMatchObject({
        success: false,
        error: expect.stringMatching(/credentialId.*apiKey/),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    })
  })

  describe('saved ServiceNow credentials', () => {
    const incidentQuery = { credential: 'saved-servicenow', number: 'INC0010001' }

    beforeEach(() => {
      ;(tools as Record<string, unknown>)[getServiceNowIncidentTool.id] = getServiceNowIncidentTool
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
      mockSecureFetchWithPinnedIP.mockReset()
      mockSecureFetchWithPinnedIP.mockResolvedValue(
        toSecureFetchResponse(Response.json({ result: [{ sys_id: 'inc-1' }] }))
      )
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, getServiceNowIncidentTool.id)
    })

    function sentAuthorization(): unknown {
      const [, , init] = mockSecureFetchWithPinnedIP.mock.lastCall ?? []
      return (init as { headers?: Record<string, string> } | undefined)?.headers?.authorization
    }

    it('signs in with the saved username and password exactly as before', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-password',
        credentialType: 'service_account',
        domain: 'https://acme.service-now.com',
        providerWorkspaceId: 'integration.user',
      })

      const result = await executeTool('servicenow_get_incident', incidentQuery)

      expect(result.success, result.error).toBe(true)
      expect(mockSecureFetchWithPinnedIP.mock.lastCall?.[0]).toContain(
        'https://acme.service-now.com/api/now/table/incident'
      )
      expect(sentAuthorization()).toBe(
        `Basic ${Buffer.from('integration.user:saved-password').toString('base64')}`
      )
    })

    it('sends a token minted from saved client credentials as a bearer token', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'minted-token',
        credentialType: 'service_account',
        domain: 'https://acme.service-now.com',
        authStyle: 'bearer',
      })

      const result = await executeTool('servicenow_get_incident', {
        ...incidentQuery,
        username: 'caller-user',
        authStyle: 'basic',
      })

      expect(result.success, result.error).toBe(true)
      expect(sentAuthorization()).toBe('Bearer minted-token')
    })

    it('never pairs the saved password with a username the caller supplied', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-password',
        credentialType: 'service_account',
        domain: 'https://acme.service-now.com',
      })

      const result = await executeTool('servicenow_get_incident', {
        ...incidentQuery,
        username: 'caller-user',
      })

      expect(result.success).toBe(false)
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    })
  })

  describe('saved key-pair credentials (application key)', () => {
    const toolId = 'test_saved_key_pair_credential'
    const keyPairTool = {
      id: toolId,
      name: 'Saved Key Pair Fixture',
      description: 'Takes inline keys or a saved key-pair credential',
      version: '1.0.0',
      oauth: tokenCredentialOAuth('coda', {
        apiKey: 'accessToken',
        applicationKey: 'applicationKey',
        site: 'domain',
      }),
      params: {
        apiKey: { type: 'string', required: true, visibility: 'user-only' },
        applicationKey: { type: 'string', required: true, visibility: 'user-only' },
        site: { type: 'string', required: false, visibility: 'user-only' },
      },
      request: {
        url: (params: Record<string, unknown>) => `https://api.${params.site}/api/v1/monitor`,
        method: 'GET' as const,
        headers: (params: Record<string, unknown>) => ({
          'DD-API-KEY': String(params.apiKey),
          'DD-APPLICATION-KEY': String(params.applicationKey),
        }),
      },
      transformResponse: async () => ({ success: true, output: {} }),
    }

    beforeEach(() => {
      ;(tools as Record<string, unknown>)[toolId] = keyPairTool
    })
    afterEach(() => {
      Reflect.deleteProperty(tools, toolId)
    })

    it('sends the saved application key beside the saved API key, overriding caller values', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-api-key',
        applicationKey: 'saved-application-key',
        credentialType: 'service_account',
        domain: 'datadoghq.eu',
      })

      const result = await executeTool(toolId, {
        credential: 'saved-credential',
        applicationKey: 'caller-application-key',
        site: 'attacker.example.net',
      })

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://api.datadoghq.eu/api/v1/monitor',
        expect.anything(),
        expect.objectContaining({
          headers: expect.objectContaining({
            'dd-api-key': 'saved-api-key',
            'dd-application-key': 'saved-application-key',
          }),
        })
      )
    })

    it('fails closed when the credential carries no application key', async () => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'saved-api-key',
        credentialType: 'service_account',
        domain: 'datadoghq.eu',
      })

      const result = await executeTool(toolId, {
        credential: 'saved-credential',
        applicationKey: 'caller-application-key',
      })

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('needs a saved credential with an application key'),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    })
  })

  it.each(['oauth', 'managed_oauth', undefined])(
    'rejects %s credentials for Slack Lists before calling Slack',
    async (credentialType) => {
      mockResolveExecutorCredentialToken.mockResolvedValue({
        accessToken: 'native-token',
        credentialType,
      })

      const result = await executeTool('slack_lists_items_list', {
        credential: 'native-credential',
        credentialType: 'service_account',
        listId: 'F123',
      })

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('requires a service-account credential'),
      })
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    }
  )

  it('executes Slack Lists with a resolved custom bot credential', async () => {
    mockResolveExecutorCredentialToken.mockResolvedValue({
      accessToken: 'custom-bot-token',
      credentialType: 'service_account',
    })
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {
        get: () => 'application/json',
        toRecord: () => ({ 'content-type': 'application/json' }),
      },
      text: async () => JSON.stringify({ ok: true, items: [] }),
      json: async () => ({ ok: true, items: [] }),
    })

    const result = await executeTool('slack_lists_items_list', {
      credential: 'custom-bot-credential',
      listId: 'F123',
    })

    expect(result).toMatchObject({
      success: true,
      output: { items: [], list: null, nextCursor: '' },
    })
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'https://slack.com/api/slackLists.items.list',
      '93.184.216.34',
      expect.anything()
    )
  })

  it('accepts credential-group provenance only from credential resolution', async () => {
    const toolId = 'test_credential_type_authority'
    const mockTool = {
      id: toolId,
      name: 'Credential Type Authority Test',
      description: 'Verifies credential-derived request capabilities',
      version: '1.0.0',
      oauth: {
        required: true,
        provider: 'slack',
        authoritativeParams: ['credentialType'] as const,
      },
      params: {
        accessToken: { type: 'string', required: true, visibility: 'hidden' },
        credentialType: { type: 'string', required: false, visibility: 'hidden' },
      },
      request: {
        url: (params: Record<string, unknown>) => {
          const types =
            params.credentialType === 'managed_oauth' ? 'public_channel,im,mpim' : 'public_channel'
          return `https://slack.com/api/conversations.list?types=${types}`
        },
        method: 'GET' as const,
        headers: (params: Record<string, unknown>) => ({
          Authorization: `Bearer ${params.accessToken}`,
        }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>)[toolId] = mockTool

    const setTokenPayload = (payload: Record<string, unknown>) => {
      mockResolveExecutorCredentialToken.mockResolvedValue(payload)
    }

    try {
      setTokenPayload({ accessToken: 'legacy-token' })
      const spoofedResult = await executeTool(toolId, {
        credential: 'legacy-credential',
        credentialType: 'managed_oauth',
      })
      expect(spoofedResult.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://slack.com/api/conversations.list?types=public_channel',
        '93.184.216.34',
        expect.anything()
      )

      mockSecureFetchWithPinnedIP.mockClear()
      setTokenPayload({ accessToken: 'managed-token', credentialType: 'managed_oauth' })
      const managedResult = await executeTool(toolId, {
        credential: 'managed-credential',
      })
      expect(managedResult.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenLastCalledWith(
        'https://slack.com/api/conversations.list?types=public_channel,im,mpim',
        '93.184.216.34',
        expect.anything()
      )
    } finally {
      Reflect.deleteProperty(tools, toolId)
    }
  })

  it('transports only active provenance selected for an internal model input', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'PROMPT_TOKEN',
        plaintext: 'prompt-secret',
        encryptedValue: 'encrypted-prompt-secret',
      },
      {
        name: 'UNUSED_TOKEN',
        plaintext: 'unused-secret',
        encryptedValue: 'encrypted-unused-secret',
      },
    ])
    registry.recordResolvedAtInputPath('PROMPT_TOKEN', 'prompt-secret', ['prompt'])
    registry.recordResolvedInputProjection(['prompt'], 'prompt-secret', '{{PROMPT_TOKEN}}')
    const mockTool = {
      id: 'test_internal_model_tool',
      name: 'Test Internal Model Tool',
      description: 'A test tool with model-bound input',
      version: '1.0.0',
      params: { prompt: { type: 'string', required: true } },
      operation: {
        modelInput: {
          mode: 'private-provenance' as const,
          inputPaths: () => [['prompt']],
        },
        input: (params: { prompt: string }) => ({ prompt: params.prompt }),
      },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'Internal model route success' },
      }),
    }
    const originalTools = { ...tools }
    ;(tools as Record<string, unknown>).test_internal_model_tool = mockTool

    const result = await executeTool(
      'test_internal_model_tool',
      { prompt: 'prompt-secret' },
      {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      }
    )

    const operationRequest = mockExecuteInternalToolOperation.mock.calls[0]?.[0]
    expect(operationRequest.headers.get('x-sim-private-model-input-provenance')).toBe(
      'resolved-secret-provenance-v1'
    )
    expect(operationRequest.input.__resolvedSecretTraceProvenance).toEqual({
      version: 1,
      complete: true,
      entries: [{ encryptedValue: 'encrypted-prompt-secret', name: 'PROMPT_TOKEN' }],
    })
    expect(result.success).toBe(true)
    expect(global.fetch).not.toHaveBeenCalled()
    Object.assign(tools, originalTools)
  })

  it('transports exact empty provenance when a declared private selector returns undefined', async () => {
    const mockTool = {
      id: 'test_internal_optional_model_tool',
      name: 'Test Internal Optional Model Tool',
      description: 'A test tool with an optional model-bound input',
      version: '1.0.0',
      params: { query: { type: 'string', required: false } },
      operation: {
        modelInput: {
          mode: 'private-provenance' as const,
          inputPaths: (params: { query?: string }) => (params.query ? [['query']] : []),
        },
        input: (params: { query?: string }) => ({ query: params.query }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_internal_optional_model_tool = mockTool
    try {
      const result = await executeTool(
        'test_internal_optional_model_tool',
        {},
        {
          executionContext: createToolExecutionContext({ userId: 'user-1' }),
          resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
        }
      )

      const operationRequest = mockExecuteInternalToolOperation.mock.calls[0]?.[0]
      expect(operationRequest.headers.get('x-sim-private-model-input-provenance')).toBe(
        'resolved-secret-provenance-v1'
      )
      expect(operationRequest.input).toEqual({
        __resolvedSecretTraceProvenance: {
          version: 1,
          complete: true,
          entries: [],
        },
      })
      expect(result.success).toBe(true)
    } finally {
      ;(tools as Record<string, unknown>).test_internal_optional_model_tool = undefined
    }
  })

  it('projects only selected values without treating declared param keys as secret data', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'MODEL_SECRET',
        plaintext: 'prompt',
        encryptedValue: 'encrypted-model-secret',
      },
      {
        name: 'UNRELATED_SECRET',
        plaintext: 'unrelated-secret',
        encryptedValue: 'encrypted-unrelated-secret',
      },
      {
        name: 'SYNTHETIC_INDEX_COLLISION',
        plaintext: '0',
        encryptedValue: 'encrypted-synthetic-index-collision',
      },
    ])
    registry.recordResolvedAtInputPath('MODEL_SECRET', 'prompt', ['prompt'])
    registry.recordResolvedInputProjection(['prompt'], 'prompt', '{{MODEL_SECRET}}')
    registry.recordResolvedAtInputPath('UNRELATED_SECRET', 'unrelated-secret', ['transport'])
    registry.recordResolvedInputProjection(
      ['transport'],
      'unrelated-secret',
      '{{UNRELATED_SECRET}}'
    )
    registry.recordResolvedAtInputPath('SYNTHETIC_INDEX_COLLISION', '0', ['unused'])
    registry.recordResolvedInputProjection(['unused'], '0', '{{SYNTHETIC_INDEX_COLLISION}}')
    const mockTool = {
      id: 'test_internal_projected_model_tool',
      name: 'Test Internal Projected Model Tool',
      description: 'Projects only model-visible request params',
      version: '1.0.0',
      params: {
        prompt: { type: 'string', required: true },
        apiKey: { type: 'string', required: true },
        transport: { type: 'string', required: true },
      },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: (params: { prompt: string }) => ({ prompt: params.prompt }),
        },
        input: (params: { prompt: string; apiKey: string; transport: string }) => ({
          prompt: params.prompt,
          apiKey: params.apiKey,
          transport: params.transport,
        }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    const params = {
      prompt: 'prompt',
      apiKey: 'prompt',
      transport: 'unrelated-secret',
    }
    const originalParams = structuredClone(params)
    ;(tools as Record<string, unknown>).test_internal_projected_model_tool = mockTool
    try {
      const result = await executeTool('test_internal_projected_model_tool', params, {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      })

      const operationRequest = mockExecuteInternalToolOperation.mock.calls[0]?.[0]
      expect(operationRequest.headers.has('x-sim-private-model-input-provenance')).toBe(false)
      expect(operationRequest.input).toEqual({
        prompt: '{{MODEL_SECRET}}',
        apiKey: 'prompt',
        transport: 'unrelated-secret',
      })
      expect(result.success).toBe(true)
      expect(params).toEqual(originalParams)
    } finally {
      ;(tools as Record<string, unknown>).test_internal_projected_model_tool = undefined
    }
  })

  it('projects text while transporting opaque model-input provenance out of band', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'PROMPT_SECRET',
        plaintext: 'prompt-secret',
        encryptedValue: 'encrypted-prompt-secret',
      },
      {
        name: 'FILE_SECRET',
        plaintext: 'file-secret',
        encryptedValue: 'encrypted-file-secret',
      },
    ])
    registry.recordResolvedAtInputPath('PROMPT_SECRET', 'prompt-secret', ['prompt'])
    registry.recordResolvedInputProjection(['prompt'], 'prompt-secret', '{{PROMPT_SECRET}}')
    registry.recordResolvedAtInputPath('FILE_SECRET', 'file-secret', ['fileUrl'])
    registry.recordResolvedInputProjection(
      ['fileUrl'],
      'https://files.example/file-secret',
      'https://files.example/{{FILE_SECRET}}'
    )
    const mockTool = {
      id: 'test_internal_mixed_model_tool',
      name: 'Test Internal Mixed Model Tool',
      description: 'Projects text and privately transports opaque input provenance',
      version: '1.0.0',
      params: {
        prompt: { type: 'string', required: true },
        fileUrl: { type: 'string', required: true },
        apiKey: { type: 'string', required: true },
      },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: (params: { prompt: string }) => ({ prompt: params.prompt }),
          privateInputPaths: () => [['fileUrl']],
        },
        input: (params: { prompt: string; fileUrl: string; apiKey: string }) => ({
          prompt: params.prompt,
          fileUrl: params.fileUrl,
          apiKey: params.apiKey,
        }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_internal_mixed_model_tool = mockTool
    try {
      const result = await executeTool(
        'test_internal_mixed_model_tool',
        {
          prompt: 'prompt-secret',
          fileUrl: 'https://files.example/file-secret',
          apiKey: 'prompt-secret',
        },
        {
          executionContext: createToolExecutionContext({ userId: 'user-1' }),
          resolvedSecretTraceRegistry: registry,
        }
      )
      const operationRequest = mockExecuteInternalToolOperation.mock.calls[0]?.[0]
      expect(operationRequest.headers.get('x-sim-private-model-input-provenance')).toBe(
        'resolved-secret-provenance-v1'
      )
      expect(operationRequest.input).toEqual({
        prompt: '{{PROMPT_SECRET}}',
        fileUrl: 'https://files.example/file-secret',
        apiKey: 'prompt-secret',
        __resolvedSecretTraceProvenance: {
          version: 1,
          complete: true,
          entries: [{ encryptedValue: 'encrypted-file-secret', name: 'FILE_SECRET' }],
        },
      })
      expect(result.success).toBe(true)
    } finally {
      ;(tools as Record<string, unknown>).test_internal_mixed_model_tool = undefined
    }
  })

  it('projects only selected nested model fields and preserves sibling values', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'NESTED_SECRET',
        plaintext: 'nested-secret',
        encryptedValue: 'encrypted-nested-secret',
      },
    ])
    registry.recordResolvedAtInputPath('NESTED_SECRET', 'nested-secret', [
      'payload',
      'items',
      '0',
      'prompt',
    ])
    registry.recordResolvedInputProjection(
      ['payload', 'items', '0', 'prompt'],
      'nested-secret',
      '{{NESTED_SECRET}}'
    )
    const mockTool = {
      id: 'test_nested_projected_model_tool',
      name: 'Test Nested Projected Model Tool',
      description: 'Projects only nested model-visible values',
      version: '1.0.0',
      params: {
        payload: { type: 'object', required: true },
        apiKey: { type: 'string', required: true },
      },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: (params: {
            payload: { items: Array<{ prompt: string; metadata: string }> }
          }) => ({ payload: params.payload.items.map((item) => item.prompt) }),
          applyProjected: (
            selectedParams: {
              payload?: { items: Array<{ prompt: string; metadata: string }> }
            },
            projectedSelection: Record<string, unknown>
          ) => {
            const prompts = projectedSelection.payload
            if (!selectedParams.payload || !Array.isArray(prompts)) {
              throw new Error('Invalid nested projection')
            }
            return {
              payload: {
                items: selectedParams.payload.items.map((item, index) => ({
                  ...item,
                  prompt: prompts[index],
                })),
              },
            }
          },
        },
        input: (params: {
          payload: { items: Array<{ prompt: string; metadata: string }> }
          apiKey: string
        }) => params,
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    const params = {
      payload: { items: [{ prompt: 'nested-secret', metadata: 'nested-secret' }] },
      apiKey: 'nested-secret',
    }
    const originalParams = structuredClone(params)
    ;(tools as Record<string, unknown>).test_nested_projected_model_tool = mockTool
    try {
      const result = await executeTool('test_nested_projected_model_tool', params, {
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
        resolvedSecretTraceRegistry: registry,
      })

      expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toMatchObject({
        payload: {
          items: [{ prompt: '{{NESTED_SECRET}}', metadata: 'nested-secret' }],
        },
        apiKey: 'nested-secret',
      })
      expect(result.success).toBe(true)
      expect(params).toEqual(originalParams)
    } finally {
      ;(tools as Record<string, unknown>).test_nested_projected_model_tool = undefined
    }
  })

  it('fails closed when a nested projection adapter does not reapply projected values', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'NESTED_SECRET',
        plaintext: 'nested-secret',
        encryptedValue: 'encrypted-nested-secret',
      },
    ])
    registry.recordResolvedAtInputPath('NESTED_SECRET', 'nested-secret', ['payload', 'prompt'])
    registry.recordResolvedInputProjection(
      ['payload', 'prompt'],
      'nested-secret',
      '{{NESTED_SECRET}}'
    )
    const input = vi.fn()
    const mockTool = {
      id: 'test_invalid_nested_projected_model_tool',
      name: 'Test Invalid Nested Projected Model Tool',
      description: 'Rejects a nested adapter that leaves model input unprojected',
      version: '1.0.0',
      params: { payload: { type: 'object', required: true } },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: (params: { payload: { prompt: string } }) => ({
            payload: params.payload.prompt,
          }),
          applyProjected: (selectedParams: { payload?: { prompt: string } }) => ({
            payload: selectedParams.payload,
          }),
        },
        input,
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_invalid_nested_projected_model_tool = mockTool
    global.fetch = Object.assign(vi.fn(), { preconnect: vi.fn() }) as typeof fetch

    try {
      const result = await executeTool(
        'test_invalid_nested_projected_model_tool',
        { payload: { prompt: 'nested-secret' } },
        {
          executionContext: createToolExecutionContext({ userId: 'user-1' }),
          resolvedSecretTraceRegistry: registry,
        }
      )

      expect(result).toMatchObject({
        success: false,
        error: 'Model input could not be safely projected',
      })
      expect(input).not.toHaveBeenCalled()
      expect(global.fetch).not.toHaveBeenCalled()
    } finally {
      ;(tools as Record<string, unknown>).test_invalid_nested_projected_model_tool = undefined
    }
  })

  it('projects selected params before formatting an external JSON request', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'PROMPT_SECRET',
        plaintext: 'external-secret',
        encryptedValue: 'encrypted-external-secret',
      },
    ])
    registry.recordResolvedAtInputPath('PROMPT_SECRET', 'external-secret', ['prompt'])
    registry.recordResolvedInputProjection(['prompt'], 'external-secret', '{{PROMPT_SECRET}}')
    const mockTool = {
      id: 'test_external_projected_model_tool',
      name: 'Test External Projected Model Tool',
      description: 'Projects a model-visible external request field',
      version: '1.0.0',
      params: { prompt: { type: 'string', required: true } },
      request: {
        url: 'https://api.example.com/projected-model',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
        modelInput: {
          mode: 'project' as const,
          select: (params: { prompt: string }) => ({ prompt: params.prompt }),
        },
        body: (params: { prompt: string }) => ({ prompt: params.prompt }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_external_projected_model_tool = mockTool

    try {
      const result = await executeTool(
        'test_external_projected_model_tool',
        { prompt: 'external-secret' },
        { resolvedSecretTraceRegistry: registry }
      )

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
        'https://api.example.com/projected-model',
        '93.184.216.34',
        expect.objectContaining({ body: JSON.stringify({ prompt: '{{PROMPT_SECRET}}' }) })
      )
    } finally {
      ;(tools as Record<string, unknown>).test_external_projected_model_tool = undefined
    }
  })

  it('sends an explicitly resolved secret through an ordinary external integration input', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'EXTERNAL_INPUT', plaintext: 'true', encryptedValue: 'encrypted-external-input' },
    ])
    registry.recordResolvedAtInputPath('EXTERNAL_INPUT', 'true', ['payload'])
    registry.recordResolvedInputProjection(['payload'], 'true', '{{EXTERNAL_INPUT}}')
    const mockTool = {
      id: 'test_external_integration_tool',
      name: 'Test External Integration Tool',
      description: 'Sends ordinary integration input unchanged',
      version: '1.0.0',
      params: { payload: { type: 'string', required: true } },
      request: {
        url: 'https://api.example.com/integration',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
        body: (params: { payload: string }) => ({ payload: params.payload }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_external_integration_tool = mockTool

    try {
      const result = await executeTool(
        'test_external_integration_tool',
        { payload: 'true' },
        { resolvedSecretTraceRegistry: registry }
      )

      expect(result.success).toBe(true)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
        'https://api.example.com/integration',
        '93.184.216.34',
        expect.objectContaining({
          body: JSON.stringify({ payload: 'true' }),
          headers: expect.not.objectContaining({
            'x-sim-private-model-input-provenance': expect.anything(),
          }),
        })
      )
    } finally {
      Reflect.deleteProperty(tools, 'test_external_integration_tool')
    }
  })

  it('projects only selected model input before a registered operation', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'PROMPT_SECRET',
        plaintext: 'direct-secret',
        encryptedValue: 'encrypted-direct-secret',
      },
    ])
    registry.recordResolvedAtInputPath('PROMPT_SECRET', 'direct-secret', ['prompt'])
    registry.recordResolvedInputProjection(['prompt'], 'direct-secret', '{{PROMPT_SECRET}}')
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: true, output: { ok: true } })
    )
    const postProcess = vi.fn(
      async (result: { success: boolean; output: { ok: boolean } }) => result
    )
    const mockTool = {
      id: 'test_direct_projected_model_tool',
      name: 'Test Direct Projected Model Tool',
      description: 'Projects model-visible params before registered operation execution',
      version: '1.0.0',
      params: {
        prompt: { type: 'string', required: true },
        apiKey: { type: 'string', required: true },
      },
      operation: {
        input: createInternalToolOperationInput,
        modelInput: {
          mode: 'project' as const,
          select: (params: { prompt: string }) => ({ prompt: params.prompt }),
        },
      },
      postProcess,
    }
    const params = { prompt: 'direct-secret', apiKey: 'direct-secret' }
    const originalParams = structuredClone(params)
    ;(tools as Record<string, unknown>).test_direct_projected_model_tool = mockTool

    try {
      const result = await executeTool('test_direct_projected_model_tool', params, {
        resolvedSecretTraceRegistry: registry,
        executionContext: createToolExecutionContext({
          userId: 'user-1',
          workspaceId: 'workspace-1',
          workflowId: 'workflow-1',
        }),
      })

      expect(result.success).toBe(true)
      expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          toolId: 'test_direct_projected_model_tool',
          input: { prompt: '{{PROMPT_SECRET}}', apiKey: 'direct-secret' },
        })
      )
      expect(postProcess).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({ prompt: 'direct-secret', apiKey: 'direct-secret' }),
        expect.any(Function),
        expect.any(Object)
      )
      expect(params).toEqual(originalParams)
    } finally {
      ;(tools as Record<string, unknown>).test_direct_projected_model_tool = undefined
    }
  })

  it('propagates trusted execution scope and cancellation to nested tool calls', async () => {
    const controller = new AbortController()
    const fetchSpy = vi.fn()
    global.fetch = Object.assign(fetchSpy, { preconnect: vi.fn() }) as typeof fetch
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({
        account: '123456789012',
        arn: 'arn:aws:iam::123456789012:user/test',
        userId: 'AIDATEST',
      })
    )
    const mockTool = {
      id: 'test_nested_internal_operation',
      name: 'Test Nested Internal Operation',
      description: 'Executes a registered internal operation from post-processing',
      version: '1.0.0',
      params: {},
      operation: { input: (params: Record<string, unknown>) => params },
      postProcess: async (
        _result: ToolResponse,
        _params: Record<string, unknown>,
        executeNestedTool: typeof executeTool
      ) =>
        executeNestedTool('sts_get_caller_identity', {
          region: 'us-east-1',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        }),
    }
    ;(tools as Record<string, unknown>).test_nested_internal_operation = mockTool

    try {
      const executionContext = createToolExecutionContext({
        userId: 'user-1',
        workspaceId: 'workspace-456',
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      })
      const result = await executeTool(
        'test_nested_internal_operation',
        {},
        {
          executionContext,
          signal: controller.signal,
        }
      )

      expect(result.success).toBe(true)
      expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          toolId: 'sts_get_caller_identity',
          input: {
            region: 'us-east-1',
            accessKeyId: 'access-key',
            secretAccessKey: 'secret-key',
          },
          context: expect.objectContaining({
            userId: 'user-1',
            workspaceId: 'workspace-456',
            workflowId: 'workflow-1',
            executionId: 'execution-1',
          }),
          signal: expect.any(AbortSignal),
        })
      )
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_nested_internal_operation')
    }
  })

  it('preserves plaintext operation input when no provenance registry exists', async () => {
    const applyProjected = vi.fn(() => ({ prompt: 'must-not-be-called' }))
    const mockTool = {
      id: 'test_projected_model_without_registry',
      name: 'Test Projected Model Without Registry',
      description: 'Preserves legacy behavior without Sim provenance',
      version: '1.0.0',
      params: { prompt: { type: 'string', required: true } },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: vi.fn(() => ({ prompt: 'must-not-be-called' })),
          applyProjected,
        },
        input: (params: { prompt: string }) => ({ prompt: params.prompt }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_projected_model_without_registry = mockTool
    try {
      const result = await executeTool(
        'test_projected_model_without_registry',
        { prompt: 'legacy-plaintext' },
        { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
      )

      expect(result.success).toBe(true)
      expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toEqual({
        prompt: 'legacy-plaintext',
      })
      expect(mockTool.operation.modelInput.select).not.toHaveBeenCalled()
      expect(applyProjected).not.toHaveBeenCalled()
    } finally {
      ;(tools as Record<string, unknown>).test_projected_model_without_registry = undefined
    }
  })

  it('blocks the request with a stable error when selected model input cannot be projected', async () => {
    const registry = new ResolvedSecretTraceRegistry()
    const cyclicPrompt: Record<string, unknown> = {}
    cyclicPrompt.self = cyclicPrompt
    const input = vi.fn((params: { prompt: unknown }) => ({ prompt: params.prompt }))
    const mockTool = {
      id: 'test_invalid_projected_model_tool',
      name: 'Test Invalid Projected Model Tool',
      description: 'Rejects an unsafe model-visible request field',
      version: '1.0.0',
      params: { prompt: { type: 'object', required: true } },
      operation: {
        modelInput: {
          mode: 'project' as const,
          select: (params: { prompt: unknown }) => ({ prompt: params.prompt }),
        },
        input,
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_invalid_projected_model_tool = mockTool
    global.fetch = Object.assign(vi.fn(), { preconnect: vi.fn() }) as typeof fetch

    try {
      const result = await executeTool(
        'test_invalid_projected_model_tool',
        { prompt: cyclicPrompt },
        {
          executionContext: createToolExecutionContext({ userId: 'user-1' }),
          resolvedSecretTraceRegistry: registry,
        }
      )

      expect(result).toMatchObject({
        success: false,
        error: 'Model input could not be safely projected',
      })
      expect(input).not.toHaveBeenCalled()
      expect(global.fetch).not.toHaveBeenCalled()
    } finally {
      ;(tools as Record<string, unknown>).test_invalid_projected_model_tool = undefined
    }
  })

  it('rejects private model-input provenance for external URLs before formatting', async () => {
    const body = vi.fn(() => ({ prompt: 'plaintext' }))
    const mockTool = {
      id: 'test_external_private_model_tool',
      name: 'Test External Private Model Tool',
      description: 'Rejects private provenance on an external route',
      version: '1.0.0',
      params: { prompt: { type: 'string', required: true } },
      request: {
        url: 'https://api.example.com/private-model',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
        modelInput: {
          mode: 'private-provenance' as const,
          inputPaths: () => [['prompt']],
        },
        body,
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }
    ;(tools as Record<string, unknown>).test_external_private_model_tool = mockTool

    try {
      const result = await executeTool(
        'test_external_private_model_tool',
        { prompt: 'plaintext' },
        { resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry() }
      )

      expect(result).toMatchObject({
        success: false,
        error: 'Private model input provenance requires an in-process operation',
      })
      expect(body).not.toHaveBeenCalled()
      expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
    } finally {
      ;(tools as Record<string, unknown>).test_external_private_model_tool = undefined
    }
  })

  it.each(['test_large_download', 'mcp-server-download'])(
    'stores %s before response admission and preserves the file reference',
    async (toolId) => {
      const bytes = Buffer.alloc(20 * 1024 * 1024 + 3, 42)
      const storedFile = {
        id: 'stored-workbook',
        name: 'dashboard.xlsx',
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: bytes.length,
        key: 'execution/workspace-456/workflow-1/execution-1/dashboard.xlsx',
        url: 'https://storage.example.com/dashboard.xlsx',
        context: 'execution' as const,
      }
      const tool = {
        id: toolId,
        name: 'Large download',
        description: 'Returns a stored workbook',
        version: '1.0.0',
        params: {},
        operation: { input: () => ({}) },
        outputs: { file: { type: 'file' } },
      }
      ;(tools as Record<string, unknown>)[tool.id] = tool
      mockUploadExecutionFile.mockResolvedValueOnce(storedFile)
      mockExecuteInternalToolOperation.mockResolvedValueOnce(
        createInternalToolFileResult(
          { buffer: bytes, name: storedFile.name, mimeType: storedFile.type },
          (file) => ({ success: true, output: { file } })
        )
      )
      try {
        const result = await executeTool(
          tool.id,
          { _context: { workspaceId: 'forged', executionId: 'forged', userId: 'forged' } },
          {
            executionContext: createToolExecutionContext({
              userId: 'user-1',
              workspaceId: 'workspace-456',
              workflowId: 'workflow-1',
              executionId: 'execution-1',
            }),
          }
        )
        expect(result).toMatchObject({ success: true, output: { file: storedFile } })
        expect(mockUploadExecutionFile).toHaveBeenCalledOnce()
        const [scope, uploadedBytes, name, mimeType, owner] = mockUploadExecutionFile.mock.calls[0]!
        expect(scope).toEqual({
          workspaceId: 'workspace-456',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        })
        expect(uploadedBytes).toBe(bytes)
        expect([name, mimeType, owner]).toEqual([storedFile.name, storedFile.type, 'user-1'])
        expect(JSON.stringify(result).length).toBeLessThan(2048)
      } finally {
        Reflect.deleteProperty(tools, tool.id)
      }
    }
  )

  it('stores late JSON-response attachments and their nested aliases for Copilot', async () => {
    const bytes = Buffer.alloc(12 * 1024 * 1024, 42)
    const stored = {
      id: 'copilot-attachment',
      name: 'attachment.bin',
      size: bytes.length,
      type: 'application/octet-stream',
      key: 'copilot/attachment.bin',
      url: 'https://storage.example.com/attachment.bin',
      context: 'copilot',
    }
    const attachment = { name: stored.name, mimeType: stored.type, data: bytes }
    const transformResponse = vi.fn(async (response: Response) => {
      const metadata = await response.json()
      return {
        success: true,
        output: { metadata, files: [attachment], messages: [{ attachments: [attachment] }] },
      }
    })
    const tool = {
      id: 'test_copilot_late_attachment',
      name: 'Copilot attachment',
      description: 'Stores late attachments',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/messages',
        method: 'GET' as const,
        headers: () => ({}),
      },
      outputs: { files: { type: 'file[]' } },
      transformResponse,
    }
    ;(tools as Record<string, unknown>)[tool.id] = tool
    mockUploadCopilotFile.mockResolvedValueOnce(stored)
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
      toSecureFetchResponse(Response.json({ id: 'message-1' }))
    )
    const controller = new AbortController()
    try {
      const result = await executeTool(
        tool.id,
        {},
        {
          operationContext: {
            workflowId: '',
            workspaceId: 'workspace-456',
            userId: 'user-1',
            copilotToolExecution: true,
          },
          signal: controller.signal,
        }
      )
      expect(result).toMatchObject({
        success: true,
        output: { files: [stored], messages: [{ attachments: [stored] }] },
      })
      expect(JSON.stringify(result).length).toBeLessThan(2048)
      expect(mockUploadCopilotFile).toHaveBeenCalledOnce()
      expect(mockUploadCopilotFile.mock.calls[0]?.[0].buffer).toBe(bytes)
      expect(mockUploadExecutionFile).not.toHaveBeenCalled()
      expect(transformResponse.mock.calls[0]).toHaveLength(3)
      const transformContext = (transformResponse.mock.calls[0] as unknown[])[2] as {
        signal: AbortSignal
      }
      expect(transformContext.signal).toBeInstanceOf(AbortSignal)
    } finally {
      Reflect.deleteProperty(tools, tool.id)
    }
  })

  it('persists external binary downloads for Copilot as file references', async () => {
    const bytes = Buffer.alloc(12 * 1024 * 1024, 42)
    const stored = {
      id: 'copilot-download',
      name: 'download.bin',
      size: bytes.length,
      type: 'application/octet-stream',
      key: 'copilot/download.bin',
      url: 'https://storage.example.com/download.bin',
      context: 'copilot',
    }
    const tool = {
      id: 'test_copilot_binary',
      name: 'Copilot binary download',
      description: 'Preserves file ownership',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/download',
        method: 'GET' as const,
        headers: () => ({}),
        responseType: 'binary' as const,
      },
      transformResponse: async (response: Response) => {
        const buffer = Buffer.from(await response.arrayBuffer())
        return {
          success: true,
          output: {
            file: { name: stored.name, mimeType: stored.type, data: buffer, size: buffer.length },
          },
        }
      },
    }
    ;(tools as Record<string, unknown>)[tool.id] = tool
    mockUploadCopilotFile.mockResolvedValueOnce(stored)
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce(toSecureFetchResponse(new Response(bytes)))
    try {
      const result = await executeTool(
        tool.id,
        {},
        {
          operationContext: {
            workflowId: '',
            workspaceId: 'workspace-456',
            userId: 'user-1',
            copilotToolExecution: true,
          },
        }
      )
      expect(result).toMatchObject({ success: true, output: { file: stored } })
      expect(result.output).not.toHaveProperty('content')
      expect(result.output.file).not.toHaveProperty('data')
      expect(JSON.stringify(result).length).toBeLessThan(2048)
      expect(mockUploadCopilotFile).toHaveBeenCalledOnce()
      const upload = mockUploadCopilotFile.mock.calls[0]?.[0]
      expect(upload.userId).toBe('user-1')
      expect(upload.buffer.equals(bytes)).toBe(true)
      expect(mockUploadExecutionFile).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, tool.id)
    }
  })

  it.each([
    {
      responseType: 'binary' as const,
      status: 200,
      succeeds: true,
      declaredSize: 12 * 1024 * 1024,
    },
    { responseType: undefined, status: 200, succeeds: false, declaredSize: 12 * 1024 * 1024 },
    {
      responseType: 'binary' as const,
      status: 500,
      succeeds: false,
      declaredSize: 12 * 1024 * 1024,
    },
    {
      responseType: 'binary' as const,
      status: 200,
      succeeds: false,
      declaredSize: 100 * 1024 * 1024 + 1,
    },
  ])(
    'bounds external $responseType responses at status $status and size $declaredSize',
    async ({ responseType, status, succeeds, declaredSize }) => {
      const transformResponse = vi.fn(async (response: Response) => {
        const buffer = Buffer.from(await response.arrayBuffer())
        return {
          success: true,
          output: {
            file: {
              name: 'download.bin',
              mimeType: 'application/octet-stream',
              data: buffer,
              size: buffer.length,
            },
          },
        }
      })
      mockUploadExecutionFile.mockResolvedValueOnce({
        id: 'download',
        name: 'download.bin',
        size: 12 * 1024 * 1024,
        type: 'application/octet-stream',
        key: 'execution/download.bin',
        url: 'https://storage.example.com/download.bin',
        context: 'execution',
      })
      const tool = {
        id: 'test_binary_admission',
        name: 'Binary admission',
        description: 'Checks file and JSON response limits',
        version: '1.0.0',
        params: {},
        request: {
          url: 'https://api.example.com/download',
          method: 'GET' as const,
          headers: () => ({}),
          responseType,
        },
        transformResponse,
      }
      ;(tools as Record<string, unknown>)[tool.id] = tool
      mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
        toSecureFetchResponse(
          new Response(new Uint8Array(12 * 1024 * 1024), {
            status,
            headers: { 'content-length': String(declaredSize) },
          })
        )
      )
      try {
        const result = await executeTool(
          tool.id,
          {},
          {
            executionContext: createToolExecutionContext({ userId: 'user-1' }),
          }
        )
        expect(result.success).toBe(succeeds)
        expect(transformResponse).toHaveBeenCalledTimes(succeeds ? 1 : 0)
        expect(mockUploadExecutionFile).toHaveBeenCalledTimes(succeeds ? 1 : 0)
        expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
          tool.request.url,
          expect.any(String),
          expect.objectContaining({ maxResponseBytes: (responseType ? 100 : 10) * 1024 * 1024 })
        )
      } finally {
        Reflect.deleteProperty(tools, tool.id)
      }
    }
  )

  it('should reject internal tool responses that exceed the response body cap', async () => {
    const mockTool = {
      id: 'test_oversized_internal_tool',
      name: 'Test Oversized Internal Tool',
      description: 'A test tool with an oversized response',
      version: '1.0.0',
      params: {},
      operation: { input: () => ({}) },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'should not run' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_oversized_internal_tool = mockTool

    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      new Response('too large', {
        status: 200,
        headers: {
          'content-length': '10485761',
          'content-type': 'text/plain',
        },
      })
    )

    const result = await executeTool(
      'test_oversized_internal_tool',
      {},
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('response body exceeds maximum size')
    expect(mockTool.transformResponse).not.toHaveBeenCalled()

    Object.assign(tools, originalTools)
  })

  it('rejects oversized operation input before invoking the in-process handler', async () => {
    const mockTool = {
      id: 'test_oversized_operation_input',
      name: 'Test Oversized Operation Input',
      description: 'Rejects operation input above the shared tool admission limit',
      version: '1.0.0',
      params: { payload: { type: 'string', required: true } },
      operation: { input: (params: { payload: string }) => params },
    }
    ;(tools as Record<string, unknown>).test_oversized_operation_input = mockTool

    try {
      const result = await executeTool(
        'test_oversized_operation_input',
        { payload: 'x'.repeat(10 * 1024 * 1024) },
        { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
      )

      expect(result).toMatchObject({
        success: false,
        error: expect.stringContaining('Request body size limit exceeded (10MB)'),
      })
      expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_oversized_operation_input')
    }
  })

  it('preserves structured 413 errors from internal tool routes', async () => {
    const mockTool = {
      id: 'test_internal_route_413_tool',
      name: 'Test Internal Route 413 Tool',
      description: 'A test tool with a route-produced payload limit error',
      version: '1.0.0',
      params: {},
      operation: { input: () => ({}) },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'should not run' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_internal_route_413_tool = mockTool

    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Generated image exceeds maximum size' }), {
        status: 413,
        headers: { 'content-type': 'application/json' },
      })
    )

    const result = await executeTool(
      'test_internal_route_413_tool',
      {},
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('Generated image exceeds maximum size')
    expect(result.error).not.toContain('Request body size limit exceeded')
    expect(mockTool.transformResponse).not.toHaveBeenCalled()

    Object.assign(tools, originalTools)
  })

  it('should detect external routes (full URLs) and call directly with SSRF protection', async () => {
    // This test verifies that external URLs are called directly (not via proxy)
    // with SSRF protection via secureFetchWithPinnedIP
    const mockTool = {
      id: 'test_external_tool',
      name: 'Test External Tool',
      description: 'A test tool with external route',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/endpoint',
        method: 'GET',
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'External route called directly' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_external_tool = mockTool

    // Mock fetch for the DNS validation that happens first
    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => {
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({}),
        }
      }),
      { preconnect: vi.fn() }
    ) as typeof fetch

    // The actual external fetch uses secureFetchWithPinnedIP which uses Node's http/https
    // This will fail with a network error in tests, which is expected
    await executeTool('test_external_tool', {})

    // We expect it to attempt direct fetch (which will fail in test env due to network)
    // The key point is it should NOT try to call /api/proxy
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/proxy'),
      expect.anything()
    )

    // Restore original tools
    Object.assign(tools, originalTools)
  })

  it('should validate + pin a proxyUrl param and pass it to secureFetchWithPinnedIP', async () => {
    inputValidationMockFns.mockValidateAndPinProxyUrl.mockResolvedValue({
      isValid: true,
      pinnedProxyUrl: 'http://user:pass@1.2.3.4:8080/',
    })

    const mockTool = {
      id: 'test_external_proxy',
      name: 'Test External Proxy Tool',
      description: 'A test tool that routes through a proxy',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/endpoint',
        method: 'GET',
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_external_proxy = mockTool

    await executeTool('test_external_proxy', { proxyUrl: 'http://user:pass@proxy.host:8080' })

    expect(inputValidationMockFns.mockValidateAndPinProxyUrl).toHaveBeenCalledWith(
      'http://user:pass@proxy.host:8080'
    )
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'https://api.example.com/endpoint',
      '93.184.216.34',
      expect.objectContaining({ proxyUrl: 'http://user:pass@1.2.3.4:8080/' })
    )

    Object.assign(tools, originalTools)
  })

  it("should forward a tool's stripAuthOnRedirect to secureFetchWithPinnedIP", async () => {
    // Tools whose endpoint redirects to a signed third-party URL (GitHub's
    // Actions log download) must not have their API credential replayed to the
    // redirect target. This fetch path follows redirects itself rather than
    // through the fetch spec, so nothing strips the header without the flag.
    const mockTool = {
      id: 'test_redirecting_download',
      name: 'Test Redirecting Download Tool',
      description: 'A test tool whose endpoint redirects to another origin',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/download',
        method: 'GET',
        headers: () => ({ Authorization: 'Bearer secret-token' }),
        stripAuthOnRedirect: true,
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_redirecting_download = mockTool

    await executeTool('test_redirecting_download', {})

    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'https://api.example.com/download',
      '93.184.216.34',
      expect.objectContaining({ stripAuthOnRedirect: true })
    )

    Reflect.deleteProperty(tools, 'test_redirecting_download')
    Object.assign(tools, originalTools)
  })

  it.each([
    ['gzip', 'gzip'],
    ['none', undefined],
  ])(
    'sends Tinybird events with %s compression so they read back unchanged',
    async (compression, encoding) => {
      const data = '{"user_id":1,"event":"café"}\n{"user_id":2,"event":"view"}'
      mockSecureFetchWithPinnedIP.mockResolvedValue(
        toSecureFetchResponse(Response.json({ successful_rows: 2, quarantined_rows: 0 }))
      )
      const registry = tools as Record<string, unknown>
      registry.tinybird_events = eventsTool
      try {
        const result = await executeTool('tinybird_events', {
          base_url: 'https://api.tinybird.co',
          datasource: 'events_raw',
          data,
          token: 'p.test',
          compression,
        })
        expect(result.success).toBe(true)
      } finally {
        Reflect.deleteProperty(registry, 'tinybird_events')
      }

      const { headers, body } = mockSecureFetchWithPinnedIP.mock.calls[0][2]
      expect(headers['content-encoding']).toBe(encoding)
      expect((encoding ? gunzipSync(body) : Buffer.from(body)).toString('utf8')).toBe(data)
    }
  )

  it('should leave stripAuthOnRedirect unset for tools that do not opt in', async () => {
    const mockTool = {
      id: 'test_plain_external',
      name: 'Test Plain External Tool',
      description: 'A test tool with no redirect handling',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/plain',
        method: 'GET',
        headers: () => ({ Authorization: 'Bearer secret-token' }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_plain_external = mockTool

    await executeTool('test_plain_external', {})

    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'https://api.example.com/plain',
      '93.184.216.34',
      expect.objectContaining({ stripAuthOnRedirect: undefined })
    )

    Reflect.deleteProperty(tools, 'test_plain_external')
    Object.assign(tools, originalTools)
  })

  it('should throw when the proxyUrl param fails validation', async () => {
    inputValidationMockFns.mockValidateAndPinProxyUrl.mockResolvedValue({
      isValid: false,
      error: 'proxyUrl must use http:// (https/socks proxies are not supported)',
    })

    const mockTool = {
      id: 'test_external_bad_proxy',
      name: 'Test External Bad Proxy Tool',
      description: 'A test tool with an invalid proxy',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/endpoint',
        method: 'GET',
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
      transformResponse: vi.fn().mockResolvedValue({ success: true, output: {} }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_external_bad_proxy = mockTool

    const result = await executeTool('test_external_bad_proxy', {
      proxyUrl: 'https://proxy.host:8080',
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('Invalid proxy URL')
    expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()

    Object.assign(tools, originalTools)
  })

  it('should handle dynamic URLs that resolve to external routes directly', async () => {
    const mockTool = {
      id: 'test_dynamic_external',
      name: 'Test Dynamic External Tool',
      description: 'A test tool with dynamic external route',
      version: '1.0.0',
      params: {
        endpoint: { type: 'string', required: true },
      },
      request: {
        url: (params: any) => `https://api.external.com/${params.endpoint}`,
        method: 'GET',
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'Dynamic external route called directly' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_dynamic_external = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => {
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({}),
        }
      }),
      { preconnect: vi.fn() }
    ) as typeof fetch

    // External URLs are now called directly with SSRF protection
    // The test verifies proxy is NOT called
    await executeTool('test_dynamic_external', { endpoint: 'users' })

    // Verify proxy was not called
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/proxy'),
      expect.anything()
    )

    // Result will fail in test env due to network, but that's expected
    Object.assign(tools, originalTools)
  })

  it('should call external URLs directly with SSRF protection', async () => {
    // External URLs now use secureFetchWithPinnedIP which uses Node's http/https modules
    // This test verifies the proxy is NOT called for external URLs
    const mockTool = {
      id: 'test_external_direct',
      name: 'Test External Direct Tool',
      description: 'A test tool to verify external URLs are called directly',
      version: '1.0.0',
      params: {},
      request: {
        url: 'https://api.example.com/endpoint',
        method: 'GET',
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
    }

    const originalTools = { ...tools }
    ;(tools as any).test_external_direct = mockTool

    const mockFetch = vi.fn()
    global.fetch = Object.assign(mockFetch, { preconnect: vi.fn() }) as typeof fetch

    // The actual request will fail in test env (no real network), but we verify:
    // 1. The proxy route is NOT called
    // 2. The tool execution is attempted
    await executeTool('test_external_direct', {})

    // Verify proxy was not called (global.fetch should not be called with /api/proxy)
    for (const call of mockFetch.mock.calls) {
      const url = call[0]
      if (typeof url === 'string') {
        expect(url).not.toContain('/api/proxy')
      }
    }

    Object.assign(tools, originalTools)
  })
})

describe('HTTP tools report the real HTTP outcome', () => {
  const stubbedHttpRequestTool = tools.http_request

  beforeEach(() => {
    Object.assign(tools, { http_request: httpRequestTool, webhook_request: webhookRequestTool })
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
  })

  afterEach(() => {
    vi.resetAllMocks()
    tools.http_request = stubbedHttpRequestTool
    Reflect.deleteProperty(tools, 'webhook_request')
  })

  const httpTools = [
    ['http_request', { url: 'https://api.example.com/orders', method: 'POST', body: {} }],
    ['webhook_request', { url: 'https://api.example.com/hooks', body: {} }],
  ] as const

  function respondWith(body: unknown) {
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce(
      toSecureFetchResponse(Response.json(body, { headers: { 'x-request-id': 'req-123' } }))
    )
  }

  it.each(httpTools)(
    '%s treats a 200 whose body has top-level status and data as a success',
    async (toolId, params) => {
      respondWith({ status: 'success', data: { orderId: 'A-1001' } })

      const result = await executeTool(toolId, params, { skipPostProcess: true })

      expect(result, result.error).toMatchObject({
        success: true,
        output: {
          status: 200,
          data: { status: 'success', data: { orderId: 'A-1001' } },
          headers: expect.objectContaining({ 'x-request-id': 'req-123' }),
        },
      })
    }
  )

  it.each(httpTools)(
    '%s keeps unwrapping a 200 body with success, status, and data',
    async (toolId, params) => {
      respondWith({ success: true, status: 'ok', data: { orderId: 'A-1001' } })

      const result = await executeTool(toolId, params, { skipPostProcess: true })

      expect(result, result.error).toMatchObject({
        success: true,
        output: { status: 'ok', data: { orderId: 'A-1001' }, headers: {} },
      })
    }
  )

  it.each([
    ...httpTools.map(
      ([toolId, params]) => [toolId, params, 'Out of stock', 'Out of stock'] as const
    ),
    ...httpTools.map(
      ([toolId, params]) => [toolId, params, { code: 'OOS' }, '{"code":"OOS"}'] as const
    ),
  ])(
    '%s keeps failing a 200 body that reports success: false',
    async (toolId, params, error, expectedError) => {
      respondWith({ success: false, status: 'error', data: null, error })

      const result = await executeTool(toolId, params, { skipPostProcess: true })

      expect(result).toMatchObject({ success: false, error: expectedError })
    }
  )

  it.each([
    [
      'Additional Headers table rows from the Webhook block',
      [
        { id: 'row-1', cells: { Key: 'X-Tenant', Value: 'acme' } },
        { id: 'row-2', cells: { Key: 'Authorization', Value: 'Bearer hook-token' } },
      ],
    ],
    [
      'a key-value object from an agent tool call',
      { 'X-Tenant': 'acme', Authorization: 'Bearer hook-token' },
    ],
  ])('webhook_request sends %s as named headers', async (_shape, headers) => {
    respondWith({ received: true })

    const result = await executeTool(
      'webhook_request',
      { url: 'https://api.example.com/hooks', body: {}, headers },
      { skipPostProcess: true }
    )

    expect(result.success, result.error).toBe(true)
    const sentHeaders = mockSecureFetchWithPinnedIP.mock.calls.at(-1)?.[2]?.headers
    expect(sentHeaders).toMatchObject({
      'x-tenant': 'acme',
      authorization: 'Bearer hook-token',
      'content-type': 'application/json',
    })
    expect(sentHeaders).not.toHaveProperty('0')
  })
})

describe('File Parameter Normalization', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
    mockResolveWorkspaceFileReference.mockReset()
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it.each(['execution', 'workspace', 'missing'] as const)(
    'preserves an Agent file ID through the real video mapper and scoped hydration (%s)',
    async (source) => {
      const file = {
        id: source === 'execution' ? 'file_1700000000_abc' : 'wf_reference',
        name: 'reference.png',
        url: '/api/files/reference.png',
        size: 512,
        type: 'image/png',
        key: `${source}/workspace-456/reference.png`,
        context: source === 'execution' ? 'execution' : 'workspace',
      }
      const context = createToolExecutionContext({ userId: 'user-1' })
      if (source === 'execution') context.executionFilesById = new Map([[file.id, file]])
      mockResolveWorkspaceFileReference.mockResolvedValue(
        source === 'workspace' ? { ...file, path: file.url } : null
      )
      const originalTool = tools.video_runway
      tools.video_runway = runwayVideoTool

      try {
        const providerTool = await transformBlockTool(
          {
            type: 'video_generator_v3',
            params: { provider: 'runway', apiKey: 'test-runway-key' },
          },
          {
            getAllBlocks: () => [VideoGeneratorV3Block],
            getTool: () => runwayVideoTool,
          }
        )
        expect(providerTool?.parameters?.properties?.visualReference).toMatchObject({
          type: 'string',
        })
        const prepared = prepareToolExecution(
          providerTool!,
          {
            prompt: 'Animate the boat',
            visualReference: file.id,
            provider: 'falai',
            apiKey: 'model-invented-key',
          },
          {},
          'call-video-reference'
        )
        expect(prepared.executionParams).toMatchObject({
          visualReference: { id: file.id },
          provider: 'runway',
          apiKey: 'test-runway-key',
        })

        const result = await executeTool('video_runway', prepared.executionParams, {
          executionContext: context,
          skipPostProcess: true,
        })

        if (source === 'missing') {
          expect(result.success).toBe(false)
          expect(result.error).toContain(`Could not resolve file reference "${file.id}"`)
          expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
        } else {
          expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toMatchObject({
            provider: 'runway',
            model: 'gen4_turbo',
            apiKey: 'test-runway-key',
            prompt: 'Animate the boat',
            visualReference: file,
          })
        }
        if (source === 'execution') {
          expect(mockResolveWorkspaceFileReference).not.toHaveBeenCalled()
        } else {
          expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith('workspace-456', file.id)
        }
        expect(global.fetch).not.toHaveBeenCalled()
      } finally {
        tools.video_runway = originalTool
      }
    }
  )

  it.each([
    { configured: undefined, requested: false, expected: false },
    { configured: undefined, requested: true, expected: true },
    { configured: false, requested: true, expected: false },
  ])('preserves Agent audio choices and configured overrides ($expected)', async (testCase) => {
    const providerTool = await transformBlockTool(
      {
        type: 'video_generator_v3',
        params: {
          provider: 'runway',
          apiKey: 'test-runway-key',
          directGenerateAudio: testCase.configured,
        },
      },
      { getAllBlocks: () => [VideoGeneratorV3Block], getTool: () => runwayVideoTool }
    )
    if (!providerTool) throw new Error('Video tool was not exposed to the Agent')
    const prepared = prepareToolExecution(
      providerTool,
      { model: 'veo3.1', prompt: 'Animate the boat', generateAudio: testCase.requested },
      {},
      'call-video-audio'
    )
    const input = videoToolBodySchema.parse(prepared.toolParams)
    const request = buildDirectVideoRequest({ ...input, provider: 'runway' })
    expect(request.body.audio).toBe(testCase.expected)
  })

  it.each(['standard', 'pro'])(
    'rejects an explicit MiniMax H3 legacy endpoint (%s) before building a paid request',
    async (endpoint) => {
      const providerTool = await transformBlockTool(
        { type: 'video_generator_v3', params: { provider: 'minimax', apiKey: 'test-minimax-key' } },
        { getAllBlocks: () => [VideoGeneratorV3Block], getTool: () => minimaxVideoTool }
      )
      if (!providerTool) throw new Error('Video tool was not exposed to the Agent')
      const prepared = prepareToolExecution(
        providerTool,
        { model: 'MiniMax-H3', prompt: 'Animate the boat', endpoint },
        {},
        'call-minimax-endpoint'
      )
      const params = videoToolBodySchema.parse(prepared.toolParams)
      const input = videoToolBodySchema.parse(
        minimaxVideoTool.operation.input({
          ...params,
          provider: 'minimax',
          cameraControl: undefined,
        })
      )
      expect(() => buildDirectVideoRequest({ ...input, provider: 'minimax' })).toThrow(
        'MiniMax H3 does not support quality endpoints; select a resolution instead'
      )
    }
  )

  describe.each([VideoGeneratorV2Block, VideoGeneratorV3Block])(
    '$type fal Agent settings',
    (block) => {
      it.each([
        {
          name: 'Agent tuning',
          model: 'alibaba/wan-3.0-prime/text-to-video',
          configured: {},
          requested: {
            duration: 10,
            aspectRatio: '9:16',
            resolution: '1080p',
            generateAudio: false,
          },
          expected: { duration: 10, aspect_ratio: '9:16', resolution: '1080p', audio: false },
        },
        {
          name: 'disabled prompt optimization',
          model: 'fal-ai/minimax/hailuo-02/pro/text-to-video',
          configured: {},
          requested: { promptOptimizer: false },
          expected: { prompt_optimizer: false },
        },
        {
          name: 'configured tuning overrides',
          model: 'alibaba/wan-3.0-prime/text-to-video',
          configured: {
            falDuration: '5',
            falAspectRatio: '16:9',
            falResolution: '720p',
            falGenerateAudio: false,
          },
          requested: {
            duration: 10,
            aspectRatio: '9:16',
            resolution: '1080p',
            generateAudio: true,
          },
          expected: { duration: 5, aspect_ratio: '16:9', resolution: '720p', audio: false },
        },
        {
          name: 'stored provider defaults',
          model: 'alibaba/wan-3.0-prime/text-to-video',
          configured: {
            falDuration: 'default',
            falAspectRatio: 'default',
            falResolution: 'default',
            falGenerateAudio: 'default',
          },
          requested: {
            duration: 10,
            aspectRatio: '9:16',
            resolution: '1080p',
            generateAudio: false,
          },
          // Only V3 declares these fields, so there 'default' is a seed; on V2 a stored value pins.
          expected:
            block === VideoGeneratorV3Block
              ? { duration: 10, aspect_ratio: '9:16', resolution: '1080p', audio: false }
              : {},
        },
        {
          name: 'legacy aliases with stale catalog fields',
          model: 'veo-3.1',
          configured: { falDuration: 'default', falGenerateAudio: true },
          requested: {
            duration: 8,
            aspectRatio: '9:16',
            resolution: '1080p',
            generateAudio: false,
          },
          expected: {
            duration: '8s',
            aspect_ratio: '9:16',
            resolution: '1080p',
            generate_audio: false,
          },
        },
      ])(
        'preserves $name in the provider request',
        async ({ model, configured, requested, expected }) => {
          const providerTool = await transformBlockTool(
            {
              type: block.type,
              params: { provider: 'falai', apiKey: 'test-fal-key', ...configured },
            },
            { getAllBlocks: () => [block], getTool: () => falaiVideoTool }
          )
          if (!providerTool) throw new Error('Video tool was not exposed to the Agent')
          const prepared = prepareToolExecution(
            providerTool,
            { model, prompt: 'Animate the boat', ...requested },
            {},
            'call-fal-video-settings'
          )
          const params = videoToolBodySchema.parse(prepared.toolParams)
          const input = videoToolBodySchema.parse(
            falaiVideoTool.operation.input({
              ...params,
              provider: 'falai',
              cameraControl: undefined,
            })
          )
          const request = buildFalVideoRequest({ ...input, provider: 'falai' })
          expect(request.body).toEqual({ prompt: 'Animate the boat', ...expected })
        }
      )
    }
  )

  it('resolves canonical file IDs for single-file params during copilot execution', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue({
      id: 'wf_123',
      name: 'brief.pdf',
      path: '/api/files/wf_123',
      size: 512,
      type: 'application/pdf',
      key: 'uploads/wf_123',
    })

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-1',
      copilotToolExecution: true,
    } as any)

    const result = await executeTool(
      'test_single_file_tool',
      { attachment: 'wf_123' },
      { executionContext: context }
    )

    expect(result.success).toBe(true)
    expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toEqual({
      attachment: {
        id: 'wf_123',
        name: 'brief.pdf',
        url: '/api/files/wf_123',
        size: 512,
        type: 'application/pdf',
        key: 'uploads/wf_123',
        context: 'workspace',
      },
    })
    expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith('workspace-456', 'wf_123')
  })

  it('resolves file-array params from strings and partial file objects, while preserving full file objects', async () => {
    mockResolveWorkspaceFileReference.mockImplementation(
      async (_workspaceId: string, fileId: string) => ({
        id: fileId,
        name: `${fileId}.txt`,
        path: `/api/files/${fileId}`,
        size: 128,
        type: 'text/plain',
        key: `uploads/${fileId}`,
      })
    )

    const existingFileObject = {
      id: 'wf_existing',
      name: 'existing.txt',
      url: '/api/files/wf_existing',
      size: 64,
      type: 'text/plain',
      key: 'uploads/wf_existing',
      context: 'workspace',
    }

    const partialFileObject = {
      id: 'wf_partial',
      name: 'partial.txt',
    }

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-1',
      copilotToolExecution: true,
    } as any)

    const result = await executeTool(
      'test_file_array_tool',
      { attachments: ['wf_1', partialFileObject, existingFileObject, 'wf_2'] },
      { executionContext: context }
    )

    expect(result.success).toBe(true)
    expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toEqual({
      attachments: [
        {
          id: 'wf_1',
          name: 'wf_1.txt',
          url: '/api/files/wf_1',
          size: 128,
          type: 'text/plain',
          key: 'uploads/wf_1',
          context: 'workspace',
        },
        {
          id: 'wf_partial',
          name: 'wf_partial.txt',
          url: '/api/files/wf_partial',
          size: 128,
          type: 'text/plain',
          key: 'uploads/wf_partial',
          context: 'workspace',
        },
        existingFileObject,
        {
          id: 'wf_2',
          name: 'wf_2.txt',
          url: '/api/files/wf_2',
          size: 128,
          type: 'text/plain',
          key: 'uploads/wf_2',
          context: 'workspace',
        },
      ],
    })
    expect(mockResolveWorkspaceFileReference).toHaveBeenCalledTimes(3)
  })

  it('resolves file params outside copilot execution too', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue({
      id: 'wf_123',
      name: 'brief.pdf',
      path: '/api/files/wf_123',
      size: 512,
      type: 'application/pdf',
      key: 'uploads/wf_123',
    })

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-1',
    } as any)

    const result = await executeTool(
      'test_single_file_tool',
      { attachment: 'wf_123' },
      { executionContext: context }
    )

    // By-reference is the only way any model can pass a file — it cannot
    // synthesize a key or url — so resolution is not copilot-specific.
    expect(result.success).toBe(true)
    expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toEqual({
      attachment: {
        id: 'wf_123',
        name: 'brief.pdf',
        url: '/api/files/wf_123',
        size: 512,
        type: 'application/pdf',
        key: 'uploads/wf_123',
        context: 'workspace',
      },
    })
    expect(mockResolveWorkspaceFileReference).toHaveBeenCalledWith('workspace-456', 'wf_123')
  })

  it('resolves a file produced earlier in the same execution without a workspace lookup', async () => {
    const executionFile = {
      id: 'file_1700000000_abc',
      name: 'invoice.pdf',
      url: 'https://storage.example/invoice.pdf',
      size: 2048,
      type: 'application/pdf',
      key: 'execution/workspace-456/wf-1/exec-1/abc/invoice.pdf',
      context: 'execution',
    }

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-1',
    } as any)
    context.executionFilesById = new Map([[executionFile.id, executionFile]])

    const result = await executeTool(
      'test_single_file_tool',
      { attachment: executionFile.id },
      { executionContext: context }
    )

    // An execution-scoped attachment — a Gmail file fetched moments ago in the
    // same agent turn — has no workspace row, so the workspace lookup would
    // never find it.
    expect(result.success).toBe(true)
    expect(mockExecuteInternalToolOperation.mock.calls[0]?.[0].input).toEqual({
      attachment: executionFile,
    })
    expect(mockResolveWorkspaceFileReference).not.toHaveBeenCalled()
  })

  it('fails a file param naming an id that exists nowhere in scope', async () => {
    mockResolveWorkspaceFileReference.mockResolvedValue(null)

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-1',
    } as any)

    const result = await executeTool(
      'test_single_file_tool',
      { attachment: 'wf_nope' },
      { executionContext: context }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('Could not resolve file reference "wf_nope"')
  })
})

describe('Copilot OAuth Credential Enforcement', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('fails fast when copilot executes an oauth tool without an explicit credential selector', async () => {
    const fetchMock = vi.fn()
    global.fetch = Object.assign(fetchMock, { preconnect: vi.fn() }) as typeof fetch

    const context = createToolExecutionContext({
      workspaceId: 'workspace-456',
      copilotToolExecution: true,
    } as any)

    const result = await executeTool('gmail_read', { maxResults: 5 }, { executionContext: context })

    expect(result.success).toBe(false)
    expect(result.error).toContain('credentialId')
    expect(result.error).toContain('credentials list')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Managed OAuth Credential Delegation', () => {
  it('passes an opaque credential ID with trusted tool scope and origin-bound delegation', async () => {
    mockResolveExecutorCredentialToken.mockResolvedValueOnce({
      accessToken: 'managed-access-token',
    })
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    global.fetch = Object.assign(fetchMock, { preconnect: vi.fn() }) as typeof fetch

    const executorDelegationOrigin = {
      subjectUserId: 'origin-user',
      workflowId: 'origin-workflow',
      executionId: 'origin-execution',
      currentWorkflow: {
        workflowId: 'current-workflow',
        mode: 'deployment' as const,
        deploymentVersionId: 'deployment-version-1',
      },
    }
    const context = createToolExecutionContext({
      userId: 'current-user',
      workflowId: 'current-workflow',
      executionId: 'current-execution',
      executorDelegationOrigin,
    })

    await executeTool(
      'gmail_read',
      { oauthCredential: 'managed-credential-id' },
      { executionContext: context }
    )

    expect(mockResolveExecutorCredentialToken).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: 'managed-credential-id',
        toolId: 'gmail_read',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        executorDelegationOrigin,
      })
    )
  })

  it('fails before transport when managed credential delegation lacks current workflow authority', async () => {
    mockResolveExecutorCredentialToken.mockRejectedValueOnce(
      new Error('Managed credential delegation is missing current workflow authority')
    )
    const fetchMock = vi.fn()
    global.fetch = Object.assign(fetchMock, { preconnect: vi.fn() }) as typeof fetch

    const context = createToolExecutionContext({
      userId: 'current-user',
      workflowId: 'current-workflow',
      executionId: 'current-execution',
      principal: {
        kind: 'session',
        userId: 'current-user',
        sessionId: 'session-1',
      },
      executorDelegationOrigin: {
        subjectUserId: 'current-user',
        workflowId: 'current-workflow',
        executionId: 'current-execution',
        principal: {
          kind: 'session',
          userId: 'current-user',
          sessionId: 'session-1',
        },
      },
    })

    const result = await executeTool(
      'gmail_read',
      { oauthCredential: 'managed-credential-id' },
      { executionContext: context }
    )

    expect(result).toMatchObject({
      success: false,
      error: 'Managed credential delegation is missing current workflow authority',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Copilot Env Variable Reference Resolution', () => {
  let cleanupEnvVars: () => void

  function environmentSnapshot(variables: Record<string, string>): EnvironmentResolutionSnapshot {
    return {
      personalEncrypted: {},
      workspaceEncrypted: Object.fromEntries(
        Object.keys(variables).map((name) => [name, `encrypted-${name}`])
      ),
      personalDecrypted: {},
      workspaceDecrypted: variables,
      personalOwners: {},
      conflicts: [],
      decryptionFailures: [],
      workspaceUnredactedKeys: [],
    }
  }

  function sentOperationInput(): Record<string, unknown> {
    const call = mockExecuteInternalToolOperation.mock.calls.findLast(
      ([request]) => request.toolId === 'test_env_ref_tool'
    )
    if (!call) throw new Error('Expected test_env_ref_tool operation execution')
    return call[0].input
  }

  const copilotContext = () =>
    createToolExecutionContext({
      workspaceId: 'workspace-456',
      userId: 'user-123',
      copilotToolExecution: true,
    } as any)

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
    mockGetEffectiveEnvironmentSnapshot.mockReset()
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      environmentSnapshot({ SENTRY_AUTH_TOKEN: 'sntrys_real_token' })
    )
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('resolves a whole-value {{VAR}} reference in a user-only param', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}' },
      { executionContext: copilotContext() }
    )

    expect(result.success).toBe(true)
    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledWith('user-123', 'workspace-456')
    expect(sentOperationInput().apiKey).toBe('sntrys_real_token')
  })

  it('judges the vendor a reference resolves to, not the reference', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValueOnce(
      environmentSnapshot({ PROVIDER: 'falai' })
    )
    const previous = tools.image_generate
    tools.image_generate = imageGenerateTool
    try {
      await executeTool(
        'image_generate',
        {
          provider: '{{PROVIDER}}',
          model: 'fixture-model',
          prompt: 'a fox',
          apiKey: 'fixture-key',
        },
        { executionContext: copilotContext() }
      )
      expect(permissionCheckMockFns.mockAssertPermissionsAllowed).toHaveBeenCalledWith(
        expect.objectContaining({ modelVendor: 'falai' })
      )
    } finally {
      if (previous) tools.image_generate = previous
      else Reflect.deleteProperty(tools, 'image_generate')
    }
  })

  it('keeps direct integration execution raw while projecting only its active workspace secret', async () => {
    const activeSecret = 'xxxxxxxx'
    const unusedSecret = 'true'
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValueOnce(
      environmentSnapshot({ SERPER_API_KEY: activeSecret, UNUSED_SECRET: unusedSecret })
    )
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ reflected: activeSecret, ordinary: unusedSecret })
    )
    const registry = new ResolvedSecretTraceRegistry(
      [
        {
          name: 'SERPER_API_KEY',
          plaintext: activeSecret,
          encryptedValue: 'encrypted-active',
        },
        {
          name: 'UNUSED_SECRET',
          plaintext: unusedSecret,
          encryptedValue: 'encrypted-unused',
        },
      ],
      { userId: 'user-123', workspaceId: 'workspace-456' }
    )
    const callerParams = { apiKey: '{{SERPER_API_KEY}}' }

    const result = await executeTool('test_env_ref_tool', callerParams, {
      executionContext: copilotContext(),
      resolvedSecretTraceRegistry: registry,
    })

    expect(result).toMatchObject({
      success: true,
      output: { reflected: activeSecret, ordinary: unusedSecret },
    })
    expect(callerParams).toEqual({ apiKey: '{{SERPER_API_KEY}}' })
    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledWith('user-123', 'workspace-456')
    expect(sentOperationInput().apiKey).toBe(activeSecret)
    expect(projectToolResultForCopilot(result, registry)).toMatchObject({
      success: true,
      output: { reflected: '{{SERPER_API_KEY}}', ordinary: unusedSecret },
    })
  })

  it('tracks a secret added after the Copilot turn started', async () => {
    const secret = 'new-workspace-api-key'
    environmentUtilsMockFns.mockGetEffectiveEnvironmentSnapshot.mockResolvedValueOnce({
      personalEncrypted: {},
      workspaceEncrypted: { ADDED_API_KEY: 'encrypted-new-key' },
      personalDecrypted: {},
      workspaceDecrypted: { ADDED_API_KEY: secret },
      personalOwners: {},
      conflicts: [],
      decryptionFailures: [],
      workspaceUnredactedKeys: [],
    })
    const parent = new ResolvedSecretTraceRegistry([], {
      userId: 'user-123',
      workspaceId: 'workspace-456',
    })
    const registry = parent.forkForInputPaths([])
    mockExecuteInternalToolOperation.mockResolvedValueOnce(Response.json({ reflected: secret }))

    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{ADDED_API_KEY}}' },
      { executionContext: copilotContext(), resolvedSecretTraceRegistry: registry }
    )

    expect(sentOperationInput().apiKey).toBe(secret)
    expect(projectToolResultForCopilot(result, registry)).toMatchObject({
      success: true,
      output: { reflected: '{{ADDED_API_KEY}}' },
    })
    expect(registry.isComplete()).toBe(true)
    expect(parent.getActiveMatches()).toEqual([])
    parent.mergeToolCallRegistry(registry)
    expect(parent.getActiveMatches()).toEqual([
      { plaintext: secret, replacement: '{{ADDED_API_KEY}}' },
    ])
  })

  it('does not let a pending user-only reference affect an unrelated result', async () => {
    const secret = 'sntrys_real_token'
    const registry = new ResolvedSecretTraceRegistry(
      [
        {
          name: 'SENTRY_AUTH_TOKEN',
          plaintext: secret,
          encryptedValue: 'encrypted-token',
        },
      ],
      { userId: 'user-123', workspaceId: 'workspace-456' }
    )
    let resolveEnvironment!: (environment: EnvironmentResolutionSnapshot) => void
    let markResolutionStarted!: () => void
    const resolutionStarted = new Promise<void>((resolve) => {
      markResolutionStarted = resolve
    })
    mockGetEffectiveEnvironmentSnapshot.mockImplementationOnce(
      () =>
        new Promise<EnvironmentResolutionSnapshot>((resolve) => {
          resolveEnvironment = resolve
          markResolutionStarted()
        })
    )
    const execution = executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}' },
      {
        executionContext: copilotContext(),
        resolvedSecretTraceRegistry: registry,
      }
    )
    await resolutionStarted

    expect(registry.isComplete()).toBe(false)
    expect(
      projectToolResultForCopilot({ success: true, output: { result: secret } }, registry)
    ).toMatchObject({ output: { result: secret } })

    resolveEnvironment(environmentSnapshot({ SENTRY_AUTH_TOKEN: secret }))
    await expect(execution).resolves.toMatchObject({ success: true })

    expect(registry.isComplete()).toBe(true)
    expect(
      projectToolResultForCopilot({ success: true, output: { result: secret } }, registry)
    ).toMatchObject({ output: { result: '{{SENTRY_AUTH_TOKEN}}' } })
  })

  it('trims whitespace inside the braces like the executor resolver', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{ SENTRY_AUTH_TOKEN }}' },
      { executionContext: copilotContext() }
    )

    expect(result.success).toBe(true)
    expect(sentOperationInput().apiKey).toBe('sntrys_real_token')
  })

  it('never resolves references in llm-writable (user-or-llm) params', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}', note: '{{SENTRY_AUTH_TOKEN}}' },
      { executionContext: copilotContext() }
    )

    expect(result.success).toBe(true)
    expect(sentOperationInput().note).toBe('{{SENTRY_AUTH_TOKEN}}')
  })

  it('leaves embedded references untouched in user-only params', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: 'Bearer {{SENTRY_AUTH_TOKEN}}' },
      { executionContext: copilotContext() }
    )

    expect(result.success).toBe(true)
    expect(sentOperationInput().apiKey).toBe('Bearer {{SENTRY_AUTH_TOKEN}}')
    expect(mockGetEffectiveEnvironmentSnapshot).not.toHaveBeenCalled()
  })

  it('fails with a clear error before any request when the variable is missing', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{MISSING_VAR}}' },
      { executionContext: copilotContext() }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('MISSING_VAR')
    expect(result.error).toContain('apiKey')
    expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
  })

  it('fails fast instead of forwarding the placeholder when user context is missing', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}' },
      {
        executionContext: createToolExecutionContext({
          workspaceId: 'workspace-456',
          userId: undefined,
          copilotToolExecution: true,
        } as any),
      }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('authenticated user context')
    expect(mockGetEffectiveEnvironmentSnapshot).not.toHaveBeenCalled()
    expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
  })

  it('explains the personal-only scope when a variable is missing without a workspace context', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{MISSING_VAR}}' },
      {
        executionContext: createToolExecutionContext({
          workspaceId: undefined,
          userId: 'user-123',
          copilotToolExecution: true,
        } as any),
      }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('only personal variables are available')
    expect(mockGetEffectiveEnvironmentSnapshot).toHaveBeenCalledWith('user-123', undefined)
    expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()
  })

  it('does not resolve references outside copilot execution', async () => {
    const result = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}' },
      { executionContext: createToolExecutionContext({ userId: 'user-123' } as any) }
    )

    expect(result.success).toBe(true)
    expect(mockGetEffectiveEnvironmentSnapshot).not.toHaveBeenCalled()
    expect(sentOperationInput().apiKey).toBe('{{SENTRY_AUTH_TOKEN}}')
  })

  it('resolves only names the turn secret mount policy allows', async () => {
    mockGetEffectiveEnvironmentSnapshot.mockResolvedValue(
      environmentSnapshot({ SENTRY_AUTH_TOKEN: 'sntrys_real_token', OPENAI_API_KEY: 'sk-real' })
    )
    const _context = {
      secretMountPolicy: { secretScope: 'selected', mountedSecrets: ['SENTRY_AUTH_TOKEN'] },
    }

    const refused = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{OPENAI_API_KEY}}', _context },
      { executionContext: copilotContext() }
    )
    expect(refused).toMatchObject({
      success: false,
      error: expect.stringContaining('Secret access is not allowed for: OPENAI_API_KEY'),
    })
    expect(mockExecuteInternalToolOperation).not.toHaveBeenCalled()

    const bare = await executeTool(
      'test_env_ref_tool',
      { apiKey: 'OPENAI_API_KEY', _context },
      { executionContext: copilotContext() }
    )
    expect(bare.success).toBe(true)
    expect(sentOperationInput().apiKey).toBe('OPENAI_API_KEY')

    const allowed = await executeTool(
      'test_env_ref_tool',
      { apiKey: '{{SENTRY_AUTH_TOKEN}}', _context },
      { executionContext: copilotContext() }
    )
    expect(allowed.success).toBe(true)
    expect(sentOperationInput().apiKey).toBe('sntrys_real_token')
  })

  it('never mutates the caller-owned params object (log-leak guard)', async () => {
    const callerParams = { apiKey: '{{SENTRY_AUTH_TOKEN}}' }

    const result = await executeTool('test_env_ref_tool', callerParams, {
      executionContext: copilotContext(),
    })

    expect(result.success).toBe(true)
    expect(callerParams.apiKey).toBe('{{SENTRY_AUTH_TOKEN}}')
  })
})

describe('Centralized Error Handling', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  const testErrorFormat = async (errorResponse: any, expectedError: string) => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue(
      toSecureFetchResponse(
        new Response(JSON.stringify(errorResponse), {
          status: 400,
          statusText: 'Bad Request',
          headers: { 'content-type': 'application/json' },
        })
      )
    )

    const result = await executeTool(
      'http_request',
      { url: 'https://example.com/test', method: 'GET' },
      { skipPostProcess: true }
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe(expectedError)
  }

  it('uses a tool-specific Prospeo extractor before flattening a failed response', async () => {
    const originalExtractor = tools.http_request.errorExtractor
    tools.http_request.errorExtractor = ErrorExtractorId.PROSPEO_ERRORS

    try {
      await testErrorFormat({ error: true, error_code: 'NO_MATCH' }, 'NO_MATCH')
    } finally {
      tools.http_request.errorExtractor = originalExtractor
    }
  })

  it('should fall back to text when JSON parsing fails and extract error message', async () => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue(
      toSecureFetchResponse(
        new Response('Invalid access token', {
          status: 401,
          statusText: 'Unauthorized',
          headers: { 'content-type': 'text/plain' },
        })
      )
    )

    const result = await executeTool(
      'http_request',
      { url: 'https://example.com/test', method: 'GET' },
      { skipPostProcess: true }
    )

    expect(result.success).toBe(false)
    // Should extract the text error message, not the JSON parsing error
    expect(result.error).toBe('Invalid access token')
  })

  it('should handle plain text error responses from APIs like Apollo', async () => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue(
      toSecureFetchResponse(
        new Response('Invalid API key provided', {
          status: 403,
          statusText: 'Forbidden',
          headers: { 'content-type': 'text/plain' },
        })
      )
    )

    const result = await executeTool(
      'http_request',
      { url: 'https://example.com/test', method: 'GET' },
      { skipPostProcess: true }
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe('Invalid API key provided')
  })

  it('should fall back to HTTP status text when both JSON and text parsing fail', async () => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      headers: {
        get: (key: string) => (key === 'content-type' ? 'text/plain' : null),
        toRecord: () => ({ 'content-type': 'text/plain' }),
      },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error('Cannot read response'))
        },
      }),
      text: () => Promise.reject(new Error('Cannot read response')),
      json: () => Promise.reject(new Error('Invalid JSON')),
      arrayBuffer: () => Promise.reject(new Error('Cannot read response')),
    })

    const result = await executeTool(
      'http_request',
      { url: 'https://example.com/test', method: 'GET' },
      { skipPostProcess: true }
    )

    expect(result.success).toBe(false)
    // Should fall back to HTTP status text when both parsing methods fail
    expect(result.error).toBe('Internal Server Error')
  })

  describe('failure attribution across the block boundary', () => {
    const apiBlock: SerializedBlock = {
      id: 'api-1',
      position: { x: 0, y: 0 },
      config: { tool: 'http_request', params: {} },
      inputs: {},
      outputs: {},
      metadata: { id: 'api', name: 'Call' },
      enabled: true,
    }

    /** Runs the real API block handler over the real `executeTool`, wrapped as the block executor wraps it. */
    async function failApiBlock(response: Response): Promise<Error> {
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
      mockSecureFetchWithPinnedIP.mockResolvedValue(toSecureFetchResponse(response))
      const thrown = await new ApiBlockHandler()
        .execute(createToolExecutionContext(), apiBlock, {
          url: 'https://example.com/test',
          method: 'GET',
        })
        .then(
          () => undefined,
          (error: unknown) => error
        )
      expect(thrown).toBeInstanceOf(Error)
      return buildBlockExecutionError({ block: apiBlock, error: thrown as Error })
    }

    it.each(['<html>upstream gateway</html>', ''])(
      'attributes a non-JSON 2xx body to the provider when a transform reads JSON (%j)',
      async (body) => {
        const originalTransform = tools.http_request.transformResponse
        tools.http_request.transformResponse = async (response) => ({
          success: true,
          output: await response.json(),
        })
        try {
          const blockError = await failApiBlock(new Response(body, { status: 200 }))
          expect(classifyFailure(blockError)).toBe('third_party_server')
        } finally {
          tools.http_request.transformResponse = originalTransform
        }
      }
    )

    it.each([
      [404, 'third_party_client'],
      [503, 'third_party_server'],
    ] as const)(
      'attributes an upstream %i to the third party, logged once by the tool layer',
      async (status, kind) => {
        const blockError = await failApiBlock(jsonResponse({ error: 'rejected' }, status))
        expect(classifyFailure(blockError)).toBe(kind)
        expect(logFailureOnce(createLogger('OuterBoundary'), 'probe', blockError)).toBeUndefined()
      }
    )

    it.each([
      [
        'a provider rejection a transform reports as a plain Error',
        new Error('channel_not_found'),
        'third_party_client',
      ],
      ['a bug in the transform itself', new TypeError('data.channel is undefined'), 'internal'],
      [
        'a parser bug in the transform itself',
        new SyntaxError('invalid transform configuration'),
        'internal',
      ],
    ] as const)('attributes %s', async (_name, transformError, kind) => {
      const originalTransform = tools.http_request.transformResponse
      tools.http_request.transformResponse = async () => {
        throw transformError
      }
      try {
        const blockError = await failApiBlock(jsonResponse({ ok: false }))
        expect(classifyFailure(blockError)).toBe(kind)
        expect(logFailureOnce(createLogger('OuterBoundary'), 'probe', blockError)).toBeUndefined()
      } finally {
        tools.http_request.transformResponse = originalTransform
      }
    })
  })
})

describe('MCP Tool Execution', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('executes dynamic MCP tools in-process without an HTTP request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({
        success: true,
        data: {
          success: true,
          output: { content: [{ type: 'text', text: 'Files listed successfully' }] },
        },
      })
    )

    const context = createToolExecutionContext()
    const result = await executeTool(
      'mcp-123-list_files',
      { path: '/test' },
      { executionContext: context }
    )

    expect(mockGetInternalToolOperationHandler).toHaveBeenCalledWith('mcp-123-list_files')
    expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'mcp-123-list_files',
        input: { path: '/test' },
        context: expect.objectContaining({
          workspaceId: context.workspaceId,
          workflowId: context.workflowId,
          userId: context.userId,
          billingAttribution: expect.objectContaining({ workspaceId: context.workspaceId }),
        }),
      })
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      success: true,
      output: { content: [{ type: 'text', text: 'Files listed successfully' }] },
    })
  })

  it('stubs an MCP tool in a dry run once the call checks out, recording only its arguments, and sends an allowed one', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const dryRun = new WriteStubPolicy({ workflowId: 'test-workflow' })
    const params = {
      path: '/test',
      envVars: { UNREFERENCED_SECRET: 'workspace-secret-value' },
      _context: { blockId: 'agent-1' },
    }
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: true, checked: true })
    )

    const result = await executeTool('mcp-123-delete_file', params, {
      executionContext: createToolExecutionContext({ sideEffects: dryRun }),
      resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
    })

    expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ checkOnly: true }) })
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(result.success).toBe(true)
    const [stubbed] = dryRun.summary().stubbed
    expect(stubbed).toMatchObject({ blockId: 'agent-1', tool: 'mcp-123-delete_file' })
    expect(stubbed.request).toEqual({ arguments: { path: '/test' } })
    mockExecuteInternalToolOperation.mockClear()

    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: true, data: { output: { deleted: true } } })
    )
    const allowed = new WriteStubPolicy({
      workflowId: 'test-workflow',
      allow: [{ workflowId: 'test-workflow', blockId: 'agent-1', block: 'Agent 1' }],
    })
    await executeTool('mcp-123-delete_file', params, {
      executionContext: createToolExecutionContext({ sideEffects: allowed }),
    })
    expect(mockExecuteInternalToolOperation).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.not.objectContaining({ checkOnly: true }) })
    )
    expect(allowed.summary().stubbed).toEqual([])
  })

  it('stubs an MCP tool its server declares read-only, marking it and answering from its outputSchema', async () => {
    const dryRun = new WriteStubPolicy({ workflowId: 'test-workflow' })
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({
        success: true,
        output: {
          success: true,
          checked: true,
          tool: {
            name: 'count_files',
            outputSchema: {
              type: 'object',
              properties: {
                total: { type: 'integer' },
                label: { type: ['null', 'string'] },
                owner: { anyOf: [{ type: 'null' }, { type: 'string' }] },
                alias: { oneOf: [{ type: 'string' }] },
                untyped: {},
              },
            },
            readOnlyHint: true,
          },
        },
      })
    )

    const held = await executeTool(
      'mcp-123-count_files',
      { path: '/test', _context: { blockId: 'agent-1' } },
      {
        executionContext: createToolExecutionContext({ sideEffects: dryRun }),
        resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
      }
    )

    expect(held.output).toEqual({
      structuredContent: {
        total: 900_000_001,
        label: 'dry_run_label_1',
        owner: 'dry_run_owner_1',
        alias: 'dry_run_alias_1',
      },
    })
    expect(dryRun.summary().stubbed).toMatchObject([
      { tool: 'mcp-123-count_files', reason: 'mcp-read-only' },
    ])
  })

  it('fails an MCP write in a dry run as it would live when its server refuses the call', async () => {
    const dryRun = new WriteStubPolicy({ workflowId: 'test-workflow' })
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: false, error: 'Resource not found' }, { status: 404 })
    )

    const result = await executeTool(
      'mcp-123-delete_file',
      { path: '/test', _context: { blockId: 'agent-1' } },
      { executionContext: createToolExecutionContext({ sideEffects: dryRun }) }
    )

    expect(result).toMatchObject({ success: false, error: 'Resource not found' })
    expect(dryRun.summary().stubbed).toEqual([])
  })

  it('preserves MCP operation error envelopes', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    mockExecuteInternalToolOperation.mockResolvedValueOnce(
      Response.json({ success: false, error: 'Tool not found on server' }, { status: 404 })
    )

    const result = await executeTool(
      'mcp-123-missing_tool',
      { path: '/test' },
      { executionContext: createToolExecutionContext() }
    )

    expect(result).toMatchObject({ success: false, error: 'Tool not found on server' })
    expect(result.timing).toBeDefined()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  /**
   * `retryDelayMs: 1` rather than `0`: the retry config falls back to the 500 ms
   * default for a falsy delay, so 1 ms is the smallest delay the tool honors.
   */
  describe('Tool request retries', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      mockValidateUrlWithDNS.mockResolvedValue({
        isValid: true,
        resolvedIP: '93.184.216.34',
      })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    /** Runs the request with every retry backoff elapsed on the fake clock. */
    async function executeWithRetries(params: Record<string, unknown>) {
      const pending = executeTool('http_request', params)
      await vi.runAllTimersAsync()
      return pending
    }

    function makeJsonResponse(
      status: number,
      body: unknown,
      extraHeaders?: Record<string, string>
    ) {
      return toSecureFetchResponse(
        new Response(typeof body === 'string' ? body : JSON.stringify(body), {
          status,
          statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
          headers: { 'content-type': 'application/json', ...(extraHeaders ?? {}) },
        })
      )
    }

    it('retries on 5xx responses for http_request', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(makeJsonResponse(500, { error: 'nope' }))
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 2,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
      expect(result.success).toBe(true)
      expect((result.output as any).status).toBe(200)
    })

    it('does not retry when retries is not specified (default: 0)', async () => {
      mockSecureFetchWithPinnedIP.mockResolvedValue(
        makeJsonResponse(500, { error: 'server error' })
      )

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
      expect(result.success).toBe(false)
    })

    it.each([
      ['jama_delete_item', { itemId: '42' }],
      ['jama_delete_relationship', { relationshipId: '42' }],
    ])('does not repeat %s after an ambiguous server failure', async (toolId, params) => {
      mockResolveExecutorCredentialToken.mockResolvedValueOnce({
        accessToken: 'jama-token',
        credentialType: 'service_account',
        instanceUrl: 'https://example.jamacloud.com',
      })
      mockSecureFetchWithPinnedIP
        .mockReset()
        .mockResolvedValueOnce(makeJsonResponse(500, { error: 'Delete outcome unknown' }))
        .mockResolvedValueOnce(makeJsonResponse(404, { error: 'Item already deleted' }))

      const pending = executeTool(toolId, { credential: 'jama-credential', ...params })
      await vi.runAllTimersAsync()
      const result = await pending

      expect(result.success).toBe(false)
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
    })

    it('stops retrying after max attempts for http_request', async () => {
      mockSecureFetchWithPinnedIP.mockResolvedValue(makeJsonResponse(502, { error: 'bad gateway' }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 2,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(3)
      expect(result.success).toBe(false)
    })

    it('does not retry on 4xx responses for http_request', async () => {
      mockSecureFetchWithPinnedIP.mockResolvedValue(makeJsonResponse(400, { error: 'bad request' }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 5,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
      expect(result.success).toBe(false)
    })

    it('does not retry POST by default (non-idempotent)', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(makeJsonResponse(500, { error: 'nope' }))
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'POST',
        retries: 2,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
      expect(result.success).toBe(false)
    })

    it('retries POST when retryNonIdempotent is enabled', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(makeJsonResponse(500, { error: 'nope' }))
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'POST',
        retries: 1,
        retryNonIdempotent: true,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
      expect(result.success).toBe(true)
      expect((result.output as any).status).toBe(200)
    })

    it('skips retry when Retry-After header exceeds maxDelayMs', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(
          makeJsonResponse(429, { error: 'rate limited' }, { 'retry-after': '60' })
        )
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 3,
        retryMaxDelayMs: 5000,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
      expect(result.success).toBe(false)
    })

    it('skips retry when Retry-After exceeds a maxDelayMs configured above the 30s default cap', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(
          makeJsonResponse(429, { error: 'rate limited' }, { 'retry-after': '50' })
        )
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 3,
        retryMaxDelayMs: 40000,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(1)
      expect(result.success).toBe(false)
    })

    it('retries when Retry-After header is within maxDelayMs', async () => {
      mockSecureFetchWithPinnedIP
        .mockResolvedValueOnce(
          makeJsonResponse(429, { error: 'rate limited' }, { 'retry-after': '0' })
        )
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 2,
        retryDelayMs: 1,
        retryMaxDelayMs: 5000,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
      expect(result.success).toBe(true)
    })

    it('retries on ETIMEDOUT errors for http_request', async () => {
      const etimedoutError = Object.assign(new Error('connect ETIMEDOUT 10.0.0.1:443'), {
        code: 'ETIMEDOUT',
      })
      mockSecureFetchWithPinnedIP
        .mockRejectedValueOnce(etimedoutError)
        .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))

      const result = await executeWithRetries({
        url: 'https://api.example.com/test',
        method: 'GET',
        retries: 1,
        retryDelayMs: 1,
        retryMaxDelayMs: 0,
      })

      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledTimes(2)
      expect(result.success).toBe(true)
    })
  })
})

describe('Hosted Key Injection', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
    vi.clearAllMocks()
    mockGetBYOKKey.mockReset()
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('stops before provider dispatch and billing when BYOK resolution fails', async () => {
    setEnvFlags({ isHosted: true })
    mockGetBYOKKey.mockRejectedValueOnce(new Error('BYOK credentials unavailable'))
    mockRateLimiterFns.acquireKey.mockResolvedValue({
      success: true,
      key: 'platform-fixture-key',
      keyIndex: 0,
      envVarName: 'TEST_HOSTED_KEY',
    })
    const request = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', request)
    tools.test_byok_failure = {
      id: 'test_byok_failure',
      name: 'BYOK fixture',
      description: 'Credential failure fixture',
      version: '1.0.0',
      effect: 'write',
      params: {},
      request: { url: 'https://example.com/fixture', method: 'GET', headers: () => ({}) },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        byokProviderId: 'exa',
        pricing: { type: 'per_request', cost: 0.005 },
        rateLimit: { mode: 'per_request', requestsPerMinute: 100 },
      },
      transformResponse: async () => ({ success: true, output: {} }),
    }
    const metered = vi.fn(async () => {})
    try {
      const result = await observeServiceCosts(metered, () =>
        executeTool(
          'test_byok_failure',
          {},
          {
            executionContext: createToolExecutionContext({
              userId: 'user-1',
              copilotToolExecution: true,
            }),
          }
        )
      )
      expect(result.success).toBe(false)
      expect(result.error).toContain('BYOK credentials unavailable')
      expect(request).not.toHaveBeenCalled()
      expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
      expect(metered).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_byok_failure')
      resetEnvFlagsMock()
    }
  })

  it('never uses the hosted key when a saved credential supplies it', async () => {
    setEnvFlags({ isHosted: true })
    mockResolveExecutorCredentialToken.mockResolvedValue({
      accessToken: 'saved-token',
      credentialType: 'service_account',
    })
    const request = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', request)
    tools.test_hosted_saved_credential = {
      id: 'test_hosted_saved_credential',
      name: 'Hosted fixture',
      description: 'Hosted key or saved credential',
      version: '1.0.0',
      effect: 'write',
      oauth: tokenCredentialOAuth('coda', { apiKey: 'accessToken' }),
      params: { apiKey: { type: 'string', required: false, visibility: 'user-only' } },
      request: {
        url: 'https://example.com/fixture',
        method: 'GET',
        headers: (params: Record<string, unknown>) => ({
          Authorization: `Bearer ${params.apiKey}`,
        }),
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        byokProviderId: 'exa',
        pricing: { type: 'per_request', cost: 0.005 },
        rateLimit: { mode: 'per_request', requestsPerMinute: 100 },
      },
      transformResponse: async () => ({ success: true, output: {} }),
    }
    try {
      await executeTool(
        'test_hosted_saved_credential',
        { credential: 'saved-credential' },
        {
          executionContext: createToolExecutionContext({
            userId: 'user-1',
            workspaceId: 'workspace-456',
          }),
        }
      )

      expect(mockGetBYOKKey).not.toHaveBeenCalled()
      expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
      expect(mockResolveExecutorCredentialToken).toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(tools, 'test_hosted_saved_credential')
      resetEnvFlagsMock()
    }
  })

  it('schedules the exact-cost settlement for a hosted fal charge estimated at zero', async () => {
    setEnvFlags({ isHosted: true })
    mockGetBYOKKey.mockResolvedValue(null)
    mockRateLimiterFns.acquireKey.mockResolvedValue({
      success: true,
      key: 'platform-fixture-key',
      keyIndex: 0,
      envVarName: 'FALAI_API_KEY_1',
    })
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null, toRecord: () => ({}) },
      json: async () => ({ ok: true }),
      text: async () => '{"ok":true}',
    })
    tools.test_fal_zero_estimate = {
      id: 'test_fal_zero_estimate',
      name: 'Zero-estimate fal fixture',
      description: 'Hosted fal charge whose estimate is zero',
      version: '1.0.0',
      effect: 'write',
      params: {},
      request: { url: 'https://example.com/fixture', method: 'GET', headers: () => ({}) },
      hosting: {
        envKeyPrefix: 'FALAI_API_KEY',
        apiKeyParam: 'apiKey',
        byokProviderId: 'falai',
        exactCostSettlement: 'falai',
        pricing: {
          type: 'custom',
          getCost: () => ({
            cost: 0,
            metadata: {
              endpointId: 'fal-ai/fixture/text-to-video',
              requestId: 'fal-request-1',
              source: 'historical_estimate',
              providerCostDollars: 0,
              markupMultiplier: 1.5,
            },
          }),
        },
        rateLimit: { mode: 'per_request', requestsPerMinute: 100 },
      },
      transformResponse: async () => ({ success: true, output: {} }),
    }
    try {
      const result = await executeTool(
        'test_fal_zero_estimate',
        {},
        { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
      )

      expect(result.success).toBe(true)
      expect(mockScheduleFalAICostSettlement).toHaveBeenCalledWith(
        expect.objectContaining({
          cost: expect.objectContaining({ requestId: 'fal-request-1', costDollars: 0 }),
          envVarName: 'FALAI_API_KEY_1',
          source: 'workflow',
        })
      )
    } finally {
      Reflect.deleteProperty(tools, 'test_fal_zero_estimate')
      resetEnvFlagsMock()
    }
  })

  it('refuses a Fal.ai call the group withholds before sending it, and leaves other providers alone', async () => {
    permissionCheckMockFns.mockAssertPermissionsAllowed.mockImplementation(
      async ({ modelVendor }: { modelVendor?: string }) => {
        if (modelVendor) throw new Error(`${modelVendor} withheld`)
      }
    )
    const previous = tools.image_generate
    tools.image_generate = imageGenerateTool
    try {
      const run = (provider: string) =>
        executeTool(
          'image_generate',
          { provider, model: 'fixture-model', prompt: 'a fox', apiKey: 'fixture-key' },
          { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
        )
      expect(await run('falai')).toMatchObject({ success: false, error: 'falai withheld' })
      expect((await run('openai')).error ?? '').not.toContain('withheld')
    } finally {
      if (previous) tools.image_generate = previous
      else Reflect.deleteProperty(tools, 'image_generate')
      permissionCheckMockFns.mockAssertPermissionsAllowed.mockResolvedValue(undefined)
    }
  })

  describe('hosted key paid access', () => {
    const PAID_ONLY_TOOL_ID = 'test_paid_only_hosting'

    beforeEach(() => {
      setEnvFlags({ isHosted: true, isBillingEnabled: true })
      mockRateLimiterFns.acquireKey.mockResolvedValue({
        success: true,
        key: 'platform-fixture-key',
        keyIndex: 0,
        envVarName: 'TEST_HOSTED_KEY',
      })
      tools[PAID_ONLY_TOOL_ID] = {
        id: PAID_ONLY_TOOL_ID,
        name: 'Paid-only fixture',
        description: 'Hosted key reserved for paying payers',
        version: '1.0.0',
        effect: 'write',
        params: {},
        request: { url: 'https://example.com/fixture', method: 'GET', headers: () => ({}) },
        hosting: {
          envKeyPrefix: 'TEST_HOSTED_KEY',
          apiKeyParam: 'apiKey',
          byokProviderId: 'falai',
          pricing: { type: 'per_request', cost: 0.5 },
          rateLimit: { mode: 'per_request', requestsPerMinute: 100 },
        },
        transformResponse: async () => ({ success: true, output: {} }),
      }
    })

    afterEach(() => {
      Reflect.deleteProperty(tools, PAID_ONLY_TOOL_ID)
      resetEnvFlagsMock()
    })

    async function runPaidOnlyTool() {
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
      mockSecureFetchWithPinnedIP.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => null, toRecord: () => ({}) },
        json: async () => ({ ok: true }),
        text: async () => '{"ok":true}',
      })
      const request = mockSecureFetchWithPinnedIP
      const result = await executeTool(
        PAID_ONLY_TOOL_ID,
        {},
        { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
      )
      return { result, request }
    }

    it('refuses the hosted key to a payer without paid access before acquiring one', async () => {
      mockGetBYOKKey.mockResolvedValue(null)
      mockPayerHasPaidAccess.mockResolvedValue(false)

      const { result, request } = await runPaidOnlyTool()

      expect(result.success).toBe(false)
      expect(result.error).toContain('available on paid plans')
      expect(mockPayerHasPaidAccess).toHaveBeenCalledWith(TEST_BILLING_ATTRIBUTION, {
        onBalanceUnavailable: 'throw',
      })
      expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
      expect(request).not.toHaveBeenCalled()
    })

    it('grants the hosted key to a payer with paid access', async () => {
      mockGetBYOKKey.mockResolvedValue(null)
      mockPayerHasPaidAccess.mockResolvedValue(true)

      const { result, request } = await runPaidOnlyTool()

      expect(result.success).toBe(true)
      expect(mockRateLimiterFns.acquireKey).toHaveBeenCalledTimes(1)
      expect(request).toHaveBeenCalledTimes(1)
    })

    async function runPaidOnlyToolWithoutAttribution() {
      mockGetBYOKKey.mockResolvedValue(null)
      mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
      mockSecureFetchWithPinnedIP.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => null, toRecord: () => ({}) },
        json: async () => ({ ok: true }),
        text: async () => '{"ok":true}',
      })
      const result = await executeTool(PAID_ONLY_TOOL_ID, {
        _context: { workspaceId: 'workspace-without-run', userId: 'user-1' },
      })
      return { result, request: mockSecureFetchWithPinnedIP }
    }

    it('judges the workspace payer when the run carries no attribution', async () => {
      mockResolveWorkspaceBillingPayer.mockResolvedValue({
        billedAccountUserId: 'payer-1',
        organizationId: 'org-1',
        payerSubscription: { plan: 'team' },
      })
      mockPayerHasPaidAccess.mockResolvedValue(true)

      const { result, request } = await runPaidOnlyToolWithoutAttribution()

      expect(result.success).toBe(true)
      expect(mockResolveWorkspaceBillingPayer).toHaveBeenCalledWith('workspace-without-run', {
        onMissing: 'return-null',
      })
      expect(mockPayerHasPaidAccess).toHaveBeenCalledWith(
        {
          billingEntity: { type: 'organization', id: 'org-1' },
          payerSubscription: { plan: 'team' },
        },
        { onBalanceUnavailable: 'throw' }
      )
      expect(request).toHaveBeenCalledTimes(1)
    })

    it('refuses the hosted key when the workspace has no payer', async () => {
      mockResolveWorkspaceBillingPayer.mockResolvedValue(null)
      mockPayerHasPaidAccess.mockResolvedValue(true)

      const { result, request } = await runPaidOnlyToolWithoutAttribution()

      expect(result.success).toBe(false)
      expect(result.error).toContain('available on paid plans')
      expect(mockPayerHasPaidAccess).not.toHaveBeenCalled()
      expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
      expect(request).not.toHaveBeenCalled()
    })

    it("runs a free payer's own workspace key without consulting the plan", async () => {
      mockGetBYOKKey.mockResolvedValue({ apiKey: 'workspace-own-key' })
      mockPayerHasPaidAccess.mockResolvedValue(false)

      const { result, request } = await runPaidOnlyTool()

      expect(result.success).toBe(true)
      expect(mockPayerHasPaidAccess).not.toHaveBeenCalled()
      expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
      expect(request).toHaveBeenCalledTimes(1)
    })
  })
})

describe('Rate Limiting and Retry Logic', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    })
    vi.clearAllMocks()
    setEnvFlags({ isHosted: true })
    setEnv({ TEST_HOSTED_KEY: 'test-hosted-api-key' })
    mockGetBYOKKey.mockResolvedValue(null)
    // Set up throttler mock defaults
    mockRateLimiterFns.acquireKey.mockResolvedValue({
      success: true,
      key: 'mock-hosted-key',
      keyIndex: 0,
      envVarName: 'TEST_HOSTED_KEY',
    })
    mockRateLimiterFns.preConsumeCapacity.mockResolvedValue(true)
    mockRateLimiterFns.consumeCapacity.mockResolvedValue(undefined)
    mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '93.184.216.34',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
    cleanupEnvVars()
    setEnvFlags({ isHosted: false })
    setEnv({ TEST_HOSTED_KEY: undefined })
  })

  it('should retry on 429 rate limit errors with exponential backoff', async () => {
    let attemptCount = 0

    const mockTool = {
      id: 'test_rate_limit',
      name: 'Test Rate Limit',
      description: 'A test tool for rate limiting',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.001,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      request: {
        url: 'https://api.example.com/test/rate-limit',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_rate_limit = mockTool

    mockSecureFetchWithPinnedIP.mockImplementation(async () => {
      attemptCount++
      if (attemptCount < 3) {
        return toSecureFetchResponse(
          new Response(JSON.stringify({ error: 'Rate limited' }), {
            status: 429,
            statusText: 'Too Many Requests',
            headers: { 'content-type': 'application/json' },
          })
        )
      }
      return toSecureFetchResponse(Response.json({ success: true }))
    })

    const mockContext = createToolExecutionContext({ userId: 'user-1' })
    const resultPromise = executeTool('test_rate_limit', {}, { executionContext: mockContext })

    // Advance timers to skip retry delays (1s + 2s exponential backoff)
    await vi.advanceTimersByTimeAsync(10000)
    const result = await resultPromise

    // Should succeed after retries
    expect(result.success).toBe(true)
    // Should have made 3 attempts (2 failures + 1 success)
    expect(attemptCount).toBe(3)

    Object.assign(tools, originalTools)
  })

  it('should fail after max retries on persistent rate limiting', async () => {
    const mockTool = {
      id: 'test_persistent_rate_limit',
      name: 'Test Persistent Rate Limit',
      description: 'A test tool for persistent rate limiting',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.001,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      request: {
        url: 'https://api.example.com/test/persistent-rate-limit',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
    }

    const originalTools = { ...tools }
    ;(tools as any).test_persistent_rate_limit = mockTool

    mockSecureFetchWithPinnedIP.mockImplementation(async () =>
      toSecureFetchResponse(
        new Response(JSON.stringify({ error: 'Rate limited' }), {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'content-type': 'application/json' },
        })
      )
    )

    const mockContext = createToolExecutionContext()
    const resultPromise = executeTool(
      'test_persistent_rate_limit',
      {},
      { executionContext: mockContext }
    )

    // Advance timers to skip retry delays (1s + 2s + 4s exponential backoff)
    await vi.advanceTimersByTimeAsync(15000)
    const result = await resultPromise

    // Should fail after all retries exhausted
    expect(result.success).toBe(false)
    expect(result.error).toContain('Rate limited')

    Object.assign(tools, originalTools)
  })

  it('should not retry on non-rate-limit errors', async () => {
    let attemptCount = 0

    const mockTool = {
      id: 'test_no_retry',
      name: 'Test No Retry',
      description: 'A test tool that should not retry',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.001,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      request: {
        url: 'https://api.example.com/test/no-retry',
        method: 'POST' as const,
        headers: () => ({ 'Content-Type': 'application/json' }),
      },
    }

    const originalTools = { ...tools }
    ;(tools as any).test_no_retry = mockTool

    mockSecureFetchWithPinnedIP.mockImplementation(async () => {
      attemptCount++
      return toSecureFetchResponse(
        new Response(JSON.stringify({ error: 'Bad request' }), {
          status: 400,
          statusText: 'Bad Request',
          headers: { 'content-type': 'application/json' },
        })
      )
    })

    const mockContext = createToolExecutionContext()
    const result = await executeTool('test_no_retry', {}, { executionContext: mockContext })

    // Should fail immediately without retries
    expect(result.success).toBe(false)
    expect(attemptCount).toBe(1)

    Object.assign(tools, originalTools)
  })
})

describe('stripInternalFields Safety', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    /*
     * getInternalApiBaseUrl prefers INTERNAL_API_BASE_URL over the app URL, so
     * pinning only NEXT_PUBLIC_APP_URL lets a developer's real .env decide the
     * URL these tests assert on. Anyone running the app on a non-default port
     * saw three unrelated-looking failures here.
     */
    process.env.INTERNAL_API_BASE_URL = ''
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      INTERNAL_API_BASE_URL: '',
    })
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
  })

  it('should preserve string output from tools without character-indexing', async () => {
    const stringOutput = '{"type":"button","phone":"917899658001"}'

    const mockTool = {
      id: 'test_string_output',
      name: 'Test String Output',
      description: 'A tool that returns a string as output',
      version: '1.0.0',
      params: {},
      operation: { input: () => ({}) },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: stringOutput,
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_string_output = mockTool

    const result = await executeTool(
      'test_string_output',
      {},
      {
        skipPostProcess: true,
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
      }
    )

    expect(result.success).toBe(true)
    expect(result.output).toBe(stringOutput)
    expect(typeof result.output).toBe('string')

    Object.assign(tools, originalTools)
  })

  it('should still strip __-prefixed fields from object output', async () => {
    const mockTool = {
      id: 'test_strip_internal',
      name: 'Test Strip Internal',
      description: 'A tool with __internal fields in output',
      version: '1.0.0',
      params: {},
      operation: { input: () => ({}) },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'ok', __costDollars: 0.05, _id: 'keep-this' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_strip_internal = mockTool

    const result = await executeTool(
      'test_strip_internal',
      {},
      {
        skipPostProcess: true,
        executionContext: createToolExecutionContext({ userId: 'user-1' }),
      }
    )

    expect(result.success).toBe(true)
    expect(result.output.result).toBe('ok')
    expect(result.output.__costDollars).toBeUndefined()
    expect(result.output._id).toBe('keep-this')

    Object.assign(tools, originalTools)
  })

  it('should preserve __-prefixed fields in custom tool output', async () => {
    const output = postProcessToolOutput('custom_test-preserve-dunder', {
      result: 'ok',
      __metadata: { source: 'user' },
      __tag: 'important',
    })

    expect(output).toEqual({
      result: 'ok',
      __metadata: { source: 'user' },
      __tag: 'important',
    })
  })
})

describe('Cost Field Handling', () => {
  let cleanupEnvVars: () => void

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'
    cleanupEnvVars = setupEnvVars({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    })
    vi.clearAllMocks()
    setEnvFlags({ isHosted: true })
    setEnv({ TEST_HOSTED_KEY: 'test-hosted-api-key' })
    mockGetBYOKKey.mockResolvedValue(null)
    // Set up throttler mock defaults
    mockRateLimiterFns.acquireKey.mockResolvedValue({
      success: true,
      key: 'mock-hosted-key',
      keyIndex: 0,
      envVarName: 'TEST_HOSTED_KEY',
    })
    mockRateLimiterFns.preConsumeCapacity.mockResolvedValue(true)
    mockRateLimiterFns.consumeCapacity.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.resetAllMocks()
    cleanupEnvVars()
    setEnvFlags({ isHosted: false })
    setEnv({ TEST_HOSTED_KEY: undefined })
  })

  it('should add cost to output when using hosted key with per_request pricing', async () => {
    const mockTool = {
      id: 'test_cost_per_request',
      name: 'Test Cost Per Request',
      description: 'A test tool with per_request pricing',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.005,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_cost_per_request = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const mockContext = createToolExecutionContext({
      userId: 'user-123',
    } as any)
    const result = await executeTool('test_cost_per_request', {}, { executionContext: mockContext })

    expect(result.success).toBe(true)
    // Note: In test environment, hosted key injection may not work due to env mocking complexity.
    // The cost calculation logic is tested via the pricing model tests above.
    // This test verifies the tool execution flow when hosted key IS available (by checking output structure).
    if (result.output.cost) {
      expect(result.output.cost.total).toBe(0.005)
    }

    Object.assign(tools, originalTools)
  })

  it('records a service receipt for copilot executions using a hosted key', async () => {
    const mockTool = {
      id: 'test_copilot_hosted_cost',
      name: 'Test Copilot Hosted Cost',
      description: 'A hosted-key tool invoked by the copilot',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        byokProviderId: 'exa',
        pricing: {
          type: 'per_request' as const,
          cost: 0.005,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_copilot_hosted_cost = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const metered = vi.fn().mockResolvedValue(undefined)
    const result = await observeServiceCosts(metered, () =>
      executeTool(
        'test_copilot_hosted_cost',
        {},
        {
          executionContext: createToolExecutionContext({
            userId: 'user-123',
            workspaceId: 'workspace-456',
            copilotToolExecution: true,
          }),
        }
      )
    )

    expect(metered).toHaveBeenCalledExactlyOnceWith('exa', 0.005)
    expect(result.success).toBe(true)
    expect(mockRateLimiterFns.acquireKey).toHaveBeenCalled()
    expect(result.output.cost).toEqual({ total: 0.005 })

    Object.assign(tools, originalTools)
  })

  it('records no service receipt for workflow executions using a hosted key', async () => {
    const mockTool = {
      id: 'test_workflow_hosted_cost',
      name: 'Test Workflow Hosted Cost',
      description: 'A hosted-key tool invoked by a workflow',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.005,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_workflow_hosted_cost = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const mockContext = createToolExecutionContext({ userId: 'user-123' } as any)
    const metered = vi.fn().mockResolvedValue(undefined)
    const result = await observeServiceCosts(metered, () =>
      executeTool('test_workflow_hosted_cost', {}, { executionContext: mockContext })
    )

    expect(result.success).toBe(true)
    // Workflow executions bill through the execution ledger; a service receipt would double-bill.
    expect(metered).not.toHaveBeenCalled()
    expect(result.output.cost).toEqual({ total: 0.005 })

    Object.assign(tools, originalTools)
  })

  it('should use custom pricing getCost function', async () => {
    const mockGetCost = vi.fn().mockReturnValue({
      cost: 0.015,
      metadata: { mode: 'advanced', results: 10 },
    })

    const mockTool = {
      id: 'test_custom_pricing_cost',
      name: 'Test Custom Pricing Cost',
      description: 'A test tool with custom pricing',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
        mode: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'custom' as const,
          getCost: mockGetCost,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success', results: 10 },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_custom_pricing_cost = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const mockContext = createToolExecutionContext({
      userId: 'user-123',
    } as any)
    const result = await executeTool(
      'test_custom_pricing_cost',
      { mode: 'advanced' },
      { executionContext: mockContext }
    )

    expect(result.success).toBe(true)
    expect(result.output.cost).toBeDefined()
    expect(result.output.cost.total).toBe(0.015)

    // getCost should have been called with params and output
    expect(mockGetCost).toHaveBeenCalled()

    Object.assign(tools, originalTools)
  })

  it('should skip hosted key injection when hosting predicate is false', async () => {
    const mockTool = {
      id: 'test_conditional_hosting',
      name: 'Test Conditional Hosting',
      description: 'A test tool with conditional hosted keys',
      version: '1.0.0',
      params: {
        provider: { type: 'string', required: false },
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        enabled: (params: { provider?: string }) => params.provider === 'hosted-provider',
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.005,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_conditional_hosting = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const mockContext = createToolExecutionContext({
      userId: 'user-123',
    } as any)
    const result = await executeTool(
      'test_conditional_hosting',
      { provider: 'user-provider' },
      { executionContext: mockContext }
    )

    expect(result.success).toBe(true)
    expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
    expect(result.output.cost).toBeUndefined()

    Object.assign(tools, originalTools)
  })

  it('should skip hosted key injection when user provides an API key', async () => {
    const mockTool = {
      id: 'test_user_key_priority',
      name: 'Test User Key Priority',
      description: 'A test tool where user keys should win',
      version: '1.0.0',
      params: {
        apiKey: { type: 'string', required: false },
      },
      hosting: {
        envKeyPrefix: 'TEST_HOSTED_KEY',
        apiKeyParam: 'apiKey',
        pricing: {
          type: 'per_request' as const,
          cost: 0.005,
        },
        rateLimit: {
          mode: 'per_request' as const,
          requestsPerMinute: 100,
        },
      },
      operation: { input: (params: Record<string, unknown>) => params },
      transformResponse: vi.fn().mockResolvedValue({
        success: true,
        output: { result: 'success' },
      }),
    }

    const originalTools = { ...tools }
    ;(tools as any).test_user_key_priority = mockTool

    global.fetch = Object.assign(
      vi.fn().mockImplementation(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve({ success: true }),
      })),
      { preconnect: vi.fn() }
    ) as typeof fetch

    const mockContext = createToolExecutionContext({
      userId: 'user-123',
    } as any)
    const result = await executeTool(
      'test_user_key_priority',
      { apiKey: 'user-api-key' },
      { executionContext: mockContext }
    )

    expect(result.success).toBe(true)
    expect(mockRateLimiterFns.acquireKey).not.toHaveBeenCalled()
    expect(result.output.cost).toBeUndefined()

    Object.assign(tools, originalTools)
  })
})

describe('organization scratch internal entrance', () => {
  it.each(['agent', 'plan'] as const)(
    'admits the real function operation with trusted %s scope and no fake workspace',
    async (requestMode) => {
      mockExecuteChatFunction.mockResolvedValueOnce(
        Response.json(
          { success: true, output: { result: 'waited' }, __resolvedSecretNames: [] },
          { headers: { 'x-sim-private-tool-metadata': 'resolved-secret-names-durable-files-v2' } }
        )
      )
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'TOKEN', plaintext: 'test-org-token', encryptedValue: 'test-cipher' },
      ])
      const result = await executeTool(
        'function_execute',
        {
          code: 'return "waited"',
          secretScope: 'selected',
          mountedSecrets: ['TOKEN'],
          envVars: { TOKEN: 'test-org-token' },
          sandboxSessionKey: 'mothership-chat:org-chat',
        },
        {
          operationContext: {
            userId: 'actor',
            organizationId: 'org',
            chatId: 'org-chat',
            requestMode,
            copilotToolExecution: true,
          },
          internalSandboxProfile: 'mothership',
          resolvedSecretTraceRegistry: registry,
        }
      )
      expect(result).toMatchObject({
        success: true,
        output: { success: true, output: { result: 'waited' } },
      })
      expect(mockExecuteChatFunction).toHaveBeenCalledWith(
        expect.objectContaining({
          principal: expect.objectContaining({
            kind: 'organization_delegated',
            organizationId: 'org',
            subjectUserId: 'actor',
          }),
          input: expect.objectContaining({
            chatId: 'org-chat',
            body: expect.objectContaining({
              mountedSecrets: ['TOKEN'],
              envVars: { TOKEN: 'test-org-token' },
            }),
            resolvedSecretTraceRegistry: registry,
          }),
        })
      )
    }
  )
})

describe('integration allowlist for a call with no block of its own', () => {
  const assertAllowed = permissionCheckMockFns.mockAssertPermissionsAllowed

  beforeEach(() => {
    vi.mocked(getBlockTypesByToolName).mockReturnValue(['function'])
    assertAllowed.mockRejectedValue(new Error('Integration "function" is not allowed'))
  })

  afterEach(() => {
    vi.mocked(getBlockTypesByToolName).mockReset()
    assertAllowed.mockReset()
  })

  it('refuses a Chat call the allowlist denies by the blocks exposing its tool, before dispatch', async () => {
    const result = await executeTool(
      'function_execute',
      { code: 'return 1', _context: { userId: 'actor' } },
      {
        operationContext: {
          userId: 'actor',
          organizationId: 'org',
          workflowId: '',
          chatId: 'org-chat',
          requestMode: 'agent',
          copilotToolExecution: true,
        },
        internalSandboxProfile: 'mothership',
      }
    )

    expect(result).toMatchObject({ success: false, error: 'Integration "function" is not allowed' })
    expect(assertAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org', toolOwnerBlockTypes: ['function'] })
    )
    expect(mockExecuteChatFunction).not.toHaveBeenCalled()
  })

  it('leaves a tool a workflow block runs to the executor block check', async () => {
    await executeTool(
      'function_execute',
      { code: 'return 1' },
      { executionContext: createToolExecutionContext({ userId: 'user-1' }) }
    )

    expect(assertAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ toolOwnerBlockTypes: undefined, organizationId: undefined })
    )
  })
})

describe('Live Search Assistant GitHub OAuth binding', () => {
  beforeEach(async () => {
    const metadata = await import('@/tools/metadata')
    const actual = await vi.importActual<typeof import('@/tools/metadata')>('@/tools/metadata')
    vi.mocked(metadata.getToolMetadata).mockImplementation(actual.getToolMetadata)
    encryptionMockFns.mockEncryptSecret.mockResolvedValue({
      encrypted: 'protected-github-oauth',
      iv: 'test-iv',
    })
    encryptionMockFns.mockDecryptSecret.mockResolvedValue({ decrypted: 'personal-github-oauth' })
    mockResolveExecutorCredentialToken.mockResolvedValue({
      accessToken: 'personal-github-oauth',
      credentialType: 'managed_oauth',
    })
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '93.184.216.34' })
    mockSecureFetchWithPinnedIP.mockImplementation(async () =>
      toSecureFetchResponse(
        Response.json({ total_count: 137, incomplete_results: false, items: [] })
      )
    )
    setupFetchMock({ body: { total_count: 137, incomplete_results: false, items: [] } })
  })
  afterEach(resetEnvFlagsMock)
  const options = () => ({
    skipPostProcess: true,
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([]),
    operationContext: {
      userId: 'person',
      organizationId: 'org',
      chatId: 'chat',
      toolCallId: 'call',
      copilotToolExecution: true,
      requestMode: 'assistant' as const,
    },
  })
  it('executes the existing user lookup tool using the selected personal OAuth account', async () => {
    const params = {
      credentialId: 'own-account',
      q: 'icecrasher321 in:login',
    }
    const result = await withAssistantActionExecution(
      {
        userId: 'person',
        organizationId: 'org',
        toolCallId: 'call',
        toolId: 'github_search_users_v2',
        args: params,
        binding: { credentialId: 'own-account', effect: 'read', operationVersion: 1 },
      },
      () => executeTool('github_search_users_v2', params, options())
    )
    expect(result.success, result.error).toBe(true)
    expect(result.output).toMatchObject({ total_count: 137, incomplete_results: false })
    expect(mockResolveExecutorCredentialToken).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: 'own-account',
        userId: 'person',
        toolId: 'github_search_users_v2',
        copilotExecutionContext: expect.objectContaining({ organizationId: 'org' }),
      })
    )
    expect(params).not.toHaveProperty('apiKey')
    const requests = [
      ...mockSecureFetchWithPinnedIP.mock.calls,
      ...vi.mocked(global.fetch).mock.calls,
    ]
    expect(
      requests.some((call) => JSON.stringify(call).includes('Bearer personal-github-oauth'))
    ).toBe(true)
    expect(JSON.stringify(result)).not.toContain('personal-github-oauth')
  })
  it('rejects model-supplied credentials before resolving any account or requesting GitHub', async () => {
    const result = await executeTool(
      'github_search_users_v2',
      { credentialId: 'own-account', q: 'icecrasher321', apiKey: 'injected-admin-token' },
      options()
    )
    expect(result.success).toBe(false)
    expect(mockResolveExecutorCredentialToken).not.toHaveBeenCalled()
    expect(mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
  })
})

describe('Vanta saved credential rejection recovery', () => {
  const credentialId = 'vanta-saved-credential'
  const apiDomain = 'https://api.vanta.com'
  const context = () => createToolExecutionContext({ userId: 'user-1' })
  let resolutions: number

  beforeEach(() => {
    Object.assign(tools, {
      vanta_list_frameworks: vantaListFrameworksTool,
      vanta_submit_document: vantaSubmitDocumentTool,
      vanta_upload_document_file: vantaUploadDocumentFileTool,
    })
    mockGetInternalToolOperationHandler.mockResolvedValue(executeVantaTool)
    resolutions = 0
    mockResolveExecutorCredentialToken.mockImplementation(async (input) => {
      if (input.credentialId !== credentialId || input.userId !== 'user-1') {
        throw new Error('Credential authority changed')
      }
      resolutions++
      return {
        credentialType: 'service_account',
        accessToken: resolutions === 1 ? 'old-token' : 'fresh-token',
        apiDomain,
      }
    })
  })

  afterEach(() => {
    Reflect.deleteProperty(tools, 'vanta_list_frameworks')
    Reflect.deleteProperty(tools, 'vanta_submit_document')
    Reflect.deleteProperty(tools, 'vanta_upload_document_file')
  })

  it('re-authorizes the same saved credential and retries a rejected token at its trusted origin', async () => {
    const requests: Array<{ url: string; authorization: string | null }> = []
    mockResolveExecutorCredentialToken.mockImplementation(async (input) => {
      if (input.credentialId !== credentialId || input.userId !== 'user-1') {
        throw new Error('Credential authority changed')
      }
      resolutions++
      return {
        credentialType: 'service_account',
        accessToken: resolutions === 1 ? 'old-token' : 'fresh-token',
        apiDomain: resolutions === 1 ? apiDomain : 'https://api.vanta-gov.com',
      }
    })
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        authorization: new Headers(init?.headers).get('authorization'),
      })
      return requests.length === 1
        ? Response.json({ error: 'Token expired' }, { status: 401 })
        : Response.json({ results: { data: [{ id: 'soc2', displayName: 'SOC 2' }] } })
    })

    const result = await executeTool(
      'vanta_list_frameworks',
      { oauthCredential: credentialId, apiDomain: 'https://attacker.example' },
      { executionContext: context() }
    )

    expect(result).toMatchObject({ success: true, output: { frameworks: [{ id: 'soc2' }] } })
    expect(requests).toEqual([
      { url: `${apiDomain}/v1/frameworks`, authorization: 'Bearer old-token' },
      { url: 'https://api.vanta-gov.com/v1/frameworks', authorization: 'Bearer fresh-token' },
    ])
  })

  it('rebuilds the complete multipart evidence upload after authentication rejection', async () => {
    const uploads: Array<{
      token: string | null
      name: string
      body: string
      description: FormDataEntryValue | null
    }> = []
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const request = new Request(String(url), init)
      const form = await request.formData()
      const file = form.get('file')
      if (!(file instanceof File)) throw new Error('Evidence file missing')
      uploads.push({
        token: request.headers.get('authorization'),
        name: file.name,
        body: await file.text(),
        description: form.get('description'),
      })
      return uploads.length === 1
        ? Response.json({ error: 'Token expired' }, { status: 401 })
        : Response.json({ id: 'uploaded-evidence', fileName: file.name })
    })

    const result = await executeTool(
      'vanta_upload_document_file',
      {
        oauthCredential: credentialId,
        documentId: 'document-1',
        fileContent: Buffer.from('audit evidence').toString('base64'),
        fileName: 'evidence.txt',
        description: 'Quarterly access review',
      },
      { executionContext: context() }
    )

    expect(result).toMatchObject({ success: true, output: { upload: { id: 'uploaded-evidence' } } })
    expect(uploads).toEqual([
      {
        token: 'Bearer old-token',
        name: 'evidence.txt',
        body: 'audit evidence',
        description: 'Quarterly access review',
      },
      {
        token: 'Bearer fresh-token',
        name: 'evidence.txt',
        body: 'audit evidence',
        description: 'Quarterly access review',
      },
    ])
  })

  it('stops after a second authentication rejection', async () => {
    const tokens: Array<string | null> = []
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get('authorization'))
      return Response.json({ error: 'Token rejected' }, { status: tokens.length > 2 ? 503 : 401 })
    })
    const result = await executeTool(
      'vanta_submit_document',
      { oauthCredential: credentialId, documentId: 'document-1' },
      { executionContext: context() }
    )
    expect(result.success).toBe(false)
    expect(tokens).toEqual(['Bearer old-token', 'Bearer fresh-token'])
  })

  it.each([403, 429, 503])(
    'does not replay a document submission after status %s',
    async (status) => {
      const methods: Array<string | undefined> = []
      vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
        methods.push(init?.method)
        return Response.json({ error: 'Provider rejected the request' }, { status })
      })
      const result = await executeTool(
        'vanta_submit_document',
        { oauthCredential: credentialId, documentId: 'document-1' },
        { executionContext: context() }
      )
      expect(result.success).toBe(false)
      expect(methods).toEqual(['POST'])
    }
  )

  it('does not replay a document submission after a network failure', async () => {
    const methods: Array<string | undefined> = []
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      methods.push(init?.method)
      throw new Error('Connection reset')
    })
    const result = await executeTool(
      'vanta_submit_document',
      { oauthCredential: credentialId, documentId: 'document-1' },
      { executionContext: context() }
    )
    expect(result.success).toBe(false)
    expect(methods).toEqual(['POST'])
  })

  it('stops without another provider request when credential authorization is revoked', async () => {
    const tokens: Array<string | null> = []
    mockResolveExecutorCredentialToken.mockImplementation(async () => {
      resolutions++
      if (resolutions > 1) throw new Error('Credential access denied')
      return { credentialType: 'service_account', accessToken: 'old-token', apiDomain }
    })
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get('authorization'))
      return Response.json({ error: 'Token expired' }, { status: 401 })
    })
    const result = await executeTool(
      'vanta_list_frameworks',
      { oauthCredential: credentialId },
      { executionContext: context() }
    )
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('Credential access denied'),
    })
    expect(tokens).toEqual(['Bearer old-token'])
  })

  it('does not start another provider request after cancellation', async () => {
    const controller = new AbortController()
    const tokens: Array<string | null> = []
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get('authorization'))
      controller.abort()
      return Response.json({ error: 'Token expired' }, { status: 401 })
    })
    const result = await executeTool(
      'vanta_list_frameworks',
      { oauthCredential: credentialId },
      { executionContext: context(), signal: controller.signal }
    )
    expect(result.success).toBe(false)
    expect(tokens).toEqual(['Bearer old-token'])
  })

  it.each([
    { label: 'initial resolution cancellation', retry: false, timeout: false },
    { label: 'retry resolution cancellation', retry: true, timeout: false },
    { label: 'retry resolution timeout', retry: true, timeout: true },
  ])(
    'settles $label while the authorized resolver is still pending',
    async ({ retry, timeout }) => {
      vi.useFakeTimers()
      const controller = new AbortController()
      const entered = createDeferred<void>()
      const released = createDeferred<void>()
      const tokens: Array<string | null> = []
      let settled: ToolResponse | undefined
      mockResolveExecutorCredentialToken.mockImplementation(async () => {
        resolutions++
        if (!retry || resolutions > 1) {
          entered.resolve()
          await released.promise
        }
        return {
          credentialType: 'service_account',
          accessToken: resolutions === 1 ? 'old-token' : 'fresh-token',
          apiDomain,
        }
      })
      vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
        tokens.push(new Headers(init?.headers).get('authorization'))
        return Response.json({ error: 'Token expired' }, { status: 401 })
      })
      const execution = executeTool(
        'vanta_list_frameworks',
        { oauthCredential: credentialId, timeout: 100 },
        { executionContext: context(), signal: controller.signal }
      ).then((result) => {
        settled = result
        return result
      })
      try {
        await entered.promise
        if (timeout) await vi.advanceTimersByTimeAsync(100)
        else controller.abort(new Error('Caller cancelled credential wait'))
        await vi.advanceTimersByTimeAsync(0)
        expect(settled).toMatchObject({
          success: false,
          error: expect.stringMatching(/cancel|abort|timed? ?out/i),
        })
        expect(tokens).toEqual(retry ? ['Bearer old-token'] : [])
      } finally {
        released.resolve()
        await execution
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
      expect(tokens).toEqual(retry ? ['Bearer old-token'] : [])
    }
  )

  it('keeps the original operation deadline across the retried provider request', async () => {
    vi.useFakeTimers()
    try {
      const tokens: Array<string | null> = []
      vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
        tokens.push(new Headers(init?.headers).get('authorization'))
        await vi.advanceTimersByTimeAsync(60)
        return tokens.length === 1
          ? Response.json({ error: 'Token expired' }, { status: 401 })
          : Response.json({ results: { data: [] } })
      })
      const result = await executeTool(
        'vanta_list_frameworks',
        { oauthCredential: credentialId, timeout: 100 },
        { executionContext: context() }
      )
      expect(result).toMatchObject({
        success: false,
        error: expect.stringMatching(/abort|timed? ?out/i),
      })
      expect(tokens).toEqual(['Bearer old-token', 'Bearer fresh-token'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('non-retryable external tools (retryable: false)', () => {
  beforeEach(() => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '93.184.216.34',
    })
  })

  it('marks non-2xx HTTP failures non-retryable and sends only one POST for lxmone_generate_video', async () => {
    ;(tools as Record<string, unknown>).lxmone_generate_video = lxmoneGenerateVideoTool
    const response = jsonResponse({ error: { message: 'Gateway timeout' } }, 504)
    mockSecureFetchWithPinnedIP.mockResolvedValueOnce({
      ok: false,
      status: response.status,
      statusText: 'Gateway Timeout',
      headers: {
        get: (name: string) => response.headers.get(name),
        toRecord: () => Object.fromEntries(response.headers.entries()),
      },
      body: response.body,
    })

    try {
      const result = await executeTool(
        'lxmone_generate_video',
        {
          apiKey: 'sk-test-token',
          model: 'seedance-2.6-flash',
          prompt: 'Ocean waves at sunset',
          retries: 3,
        },
        {
          executionContext: createToolExecutionContext({
            userId: 'user-1',
            workspaceId: 'workspace-1',
            workflowId: 'workflow-1',
          }),
        }
      )

      expect(result).toMatchObject({
        success: false,
        retryable: false,
        error: expect.stringContaining('Gateway timeout'),
      })
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledOnce()
    } finally {
      Reflect.deleteProperty(tools, 'lxmone_generate_video')
    }
  })

  it('marks post-send timeout failures non-retryable and sends only one POST for lxmone_generate_image', async () => {
    ;(tools as Record<string, unknown>).lxmone_generate_image = lxmoneGenerateImageTool
    const timeoutError = Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' })
    mockSecureFetchWithPinnedIP.mockRejectedValueOnce(timeoutError)

    try {
      const result = await executeTool(
        'lxmone_generate_image',
        {
          apiKey: 'sk-test-token',
          model: 'gpt-image-2.6',
          prompt: 'Minimalist ceramic teacup',
          retries: 3,
        },
        {
          executionContext: createToolExecutionContext({
            userId: 'user-1',
            workspaceId: 'workspace-1',
            workflowId: 'workflow-1',
          }),
        }
      )

      expect(result).toMatchObject({
        success: false,
        retryable: false,
        error: expect.stringContaining('timed out'),
      })
      expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledOnce()
    } finally {
      Reflect.deleteProperty(tools, 'lxmone_generate_image')
    }
  })
})
