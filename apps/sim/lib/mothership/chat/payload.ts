import type { Principal } from '@sim/auth/principal'
import type { BrowserKnownSession } from '@sim/browser-protocol'
import type { DesktopPlatform } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { isPermissionType, permissionSatisfies } from '@sim/platform-authz/predicates'
import { toError } from '@sim/utils/errors'
import { LRUCache } from 'lru-cache'
import { assistantSearchSourceForProvider } from '@/lib/assistant-actions/providers'
import { getSubscriptionInOrganization } from '@/lib/billing/core/member-plan'
import { isPaid } from '@/lib/billing/plan-helpers'
import { isHosted } from '@/lib/core/config/env-flags'
import { yieldWhenSliceExpires } from '@/lib/core/utils/event-loop'
import { OrganizationAccountsSetupRequiredError } from '@/lib/credential-groups/organization-setup'
import { findCredentialGroupProviderFromProviderId } from '@/lib/credential-groups/providers'
import { getOrganizationAccountsGroup } from '@/lib/credential-groups/service'
import { desktopAvailabilityFor } from '@/lib/desktop/application/availability'
import { isOAuthServiceDeploymentAvailable } from '@/lib/integrations/availability.server'
import { getExposedIntegrationTools } from '@/lib/integrations/tool-catalog'
import {
  type IntegrationGateConfig,
  projectIntegrationToolsForViewer,
} from '@/lib/integrations/tool-projection'
import { requiresScopedRetrieval } from '@/lib/knowledge/live/policy-schema'
import { livePolicyFor, loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import type { WorkspaceSearchFilters } from '@/lib/knowledge/search/filters'
import { listOrganizationSearchApprovals } from '@/lib/knowledge/search/integration-policy'
import { executeOrganizationSecretUseCase } from '@/lib/mothership/application/execute-organization-secret-use-case'
import { projectAssistantConnectedAccountTool } from '@/lib/mothership/assistant/connected-account-tool'
import {
  isAssistantIntegrationParameter,
  isAssistantIntegrationTool,
} from '@/lib/mothership/assistant/tool-policy'
import { createTrustedOrganizationCopilotPrincipal } from '@/lib/mothership/auth/application-delegation'
import { getBlockVisibilityForCopilot } from '@/lib/mothership/block-visibility'
import type { AssistantImageContent } from '@/lib/mothership/chat/assistant-images'
import { ASSISTANT_CONTEXT_KINDS } from '@/lib/mothership/chat/context-limits'
import { readOrganizationName } from '@/lib/mothership/chat/organization-name'
import { buildUploadedFileContext } from '@/lib/mothership/chat/upload-context'
import { buildWorkspaceInventory } from '@/lib/mothership/chat/workspace-inventory'
import { computeEntitlements } from '@/lib/mothership/entitlements'
import type { AssistantSearchLevel } from '@/lib/mothership/generated/assistant'
import {
  type ChatRequest,
  type ModelSelection,
  TOOL_DEADLINE_CAPABILITY,
  WORKFLOW_RUN_WAIT_TIMEOUT_CAPABILITY,
  WORKFLOW_TOOL_WAIT_TIMEOUT_CAPABILITY,
} from '@/lib/mothership/generated/protocol'
import { getToolEntry } from '@/lib/mothership/tool-executor/router'
import { getCopilotToolDescription } from '@/lib/mothership/tools/descriptions'
import { listOrganizationSecretNames } from '@/lib/organization-secrets/application/use-cases'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'
import { trackChatUpload } from '@/lib/uploads/contexts/workspace/file-manager'
import { getUserProfile } from '@/lib/users/queries'
import { isHiddenFromDisplay } from '@/blocks/types'
import { deriveHostedApiKeySupport } from '@/tools/hosted-api-key'
import { getToolMetadata } from '@/tools/metadata'

const logger = createLogger('CopilotChatPayload')
const EMAIL_TAGLINE_CACHE_TTL_MS = 5_000
const EMAIL_TAGLINE_CACHE_MAX_ENTRIES = 20_000
/** One per schema surface and personal-accounts mode; the cap only backstops a new surface. */
const INTEGRATION_TOOL_SCHEMA_VARIANT_MAX_ENTRIES = 8

interface BuildPayloadParams {
  message: string
  workflowId?: string
  workflowName?: string
  workspaceId?: string
  organizationId?: string
  userId: string
  /** The turn's `TurnSecretAuthority.userIsActing`. */
  userIsActing: boolean
  /** The caller's principal — lets the request carry a workspace inventory read under the caller's own authorization. */
  principal?: Principal
  userMessageId: string
  mode: string
  model: string
  provider?: string
  contexts?: Array<{ type: string; content: string; tag?: string; path?: string }>
  /**
   * MCP servers tagged on this or any earlier turn of the chat. Every usable
   * workspace server is discoverable without a tag; tagged ones rank first.
   */
  mcpServerIds?: string[]
  fileAttachments?: Array<{ id: string; key: string; size: number; [key: string]: unknown }>
  assistantImages?: AssistantImageContent[]
  commands?: string[]
  chatId?: string
  prefetch?: boolean
  implicitFeedback?: string
  assistantSearchLevel?: AssistantSearchLevel
  assistantFast?: boolean
  assistantSearch?: WorkspaceSearchFilters
  workspaceContext?: string
  userPermission?: string
  /** Plan/flag-gated org capabilities (e.g. "custom-blocks") the mothership gates tools/prompts on. */
  userTimezone?: string
  /** Per-turn model effort dial (user-selected in the composer). */
  effort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  modelSelection?: ModelSelection
  desktopLocalFiles?: boolean
  desktopLocalFilesystem?: boolean
  browser?: boolean
  terminalCapable?: boolean
  computerUse?: boolean
  /** The desktop shell's operating system, so commands and paths are written for it. */
  desktopPlatform?: DesktopPlatform
  computerUseAppCommands?: boolean
  /** The desktop shell runs `browser_fill_saved_login`. */
  browserSavedLogins?: boolean
  terminals?: Array<{
    id: string
    cwd?: string
    running?: string
    interactive?: boolean
    active?: boolean
    shell?: string
  }>
  browserSessions?: BrowserKnownSession[]
}

export interface ToolSchema {
  name: string
  description: string
  input_schema: Record<string, unknown>
  /** JSON Schema of the structured reply, for an MCP operation that declares one. */
  output_schema?: Record<string, unknown>
  outputs?: Record<string, unknown>
  defer_loading?: boolean
  executeLocally?: boolean
  params?: Record<string, unknown>
  /** Canonical integration service/folder (e.g. "slack"), for server-side grouping. */
  service?: string
  /**
   * Operation stem within the service — the VFS doc filename without `.json`
   * (e.g. "list_users" for id "slack_list_users"). Stamped so the server can
   * hand agents the exact `components/integrations/{service}/{operation}.json`
   * path instead of making them derive it from the id (deriving is how the id
   * gets guessed as the filename).
   */
  operation?: string
  oauth?: { required: boolean; provider: string }
  assistant?: { effect: 'read' | 'write'; version: number }
}

interface BuildIntegrationToolSchemasOptions {
  schemaSurface?: 'default' | 'copilot'
  personalAccountsOnly?: boolean
  organizationId?: string
  /** Whether the viewer's access grants count: only when they are the one acting. */
  grants: boolean
}

type IntegrationToolSchemaVariantOptions = Required<
  Omit<BuildIntegrationToolSchemasOptions, 'organizationId' | 'grants'>
>

/**
 * Every exposed integration tool's schema for one surface and mode, by tool id.
 *
 * Depends only on the tool registry and deployment config (`isHosted`, OAuth availability),
 * fixed for the process's life, never on the viewer, so it is built once per process and
 * shared: the entries are frozen and must not be mutated.
 * Viewer gating (block visibility, permission groups, the deployment allowlist) picks
 * which entries a request returns. Tools whose description gains the free-plan email
 * tagline also get a tagged copy in `withEmailTagline`, sharing the same input schema.
 */
interface IntegrationToolSchemaVariant {
  schemas: ReadonlyMap<string, ToolSchema>
  withEmailTagline: ReadonlyMap<string, ToolSchema>
}

const integrationToolSchemaVariants = new LRUCache<
  string,
  IntegrationToolSchemaVariant,
  IntegrationToolSchemaVariantOptions
>({
  max: INTEGRATION_TOOL_SCHEMA_VARIANT_MAX_ENTRIES,
  ignoreFetchAbort: true,
  fetchMethod: async (_key, _staleValue, { context }) => buildIntegrationToolSchemaVariant(context),
})

/** Whether the viewer's plan adds the email tagline; as fresh as the subscription read it caches. */
const emailTaglineCache = new LRUCache<
  string,
  boolean,
  { userId: string; organizationId: string | undefined }
>({
  max: EMAIL_TAGLINE_CACHE_MAX_ENTRIES,
  ttl: EMAIL_TAGLINE_CACHE_TTL_MS,
  ignoreFetchAbort: true,
  fetchMethod: async (_key, _staleValue, { context }) => {
    const subscription = await getSubscriptionInOrganization(context.userId, context.organizationId)
    return !subscription || !isPaid(subscription.plan)
  },
})

export function clearIntegrationToolSchemaCacheForTests(): void {
  integrationToolSchemaVariants.clear()
  emailTaglineCache.clear()
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value)) deepFreeze(child)
  Object.freeze(value)
  return value
}

/**
 * Build deferred integration tool schemas from the Sim tool registry.
 * The on-demand catalog uses this canonical projection; schemas never ride
 * the initial chat request or its recovery configuration.
 *
 * When `workspaceId` is provided the user's workspace permission config is
 * loaded once and used to skip any tool whose owning block is not in the
 * workspace's `allowedIntegrations` allowlist.
 *
 * The returned array is the caller's own, but its schemas are shared across
 * requests and frozen: copy one before changing it.
 */
export async function buildIntegrationToolSchemas(
  userId: string,
  options: BuildIntegrationToolSchemasOptions,
  workspaceId?: string
): Promise<ToolSchema[]> {
  const schemaSurface = options.schemaSurface ?? 'copilot'
  const personalAccountsOnly = options.personalAccountsOnly ?? false
  const vis = await getBlockVisibilityForCopilot(userId, workspaceId, options.organizationId)
  let permissionConfig: IntegrationGateConfig | null = null
  if (workspaceId) {
    const { resolvePermissionGroupConfig } =
      await import('@/lib/permission-groups/config-scope.server')
    permissionConfig = await resolvePermissionGroupConfig(userId, workspaceId, undefined, {
      grants: options.grants,
    })
  } else if (options.organizationId) {
    const organizationConfig = await getUserPermissionConfigForOrganization(
      options.organizationId,
      options.grants ? userId : null
    )
    if (personalAccountsOnly && capabilityDeniedBy('integrations.manage', organizationConfig))
      return []
    permissionConfig = organizationConfig
  }
  const [variant, appendEmailTagline] = await Promise.all([
    integrationToolSchemaVariants.fetch(JSON.stringify([schemaSurface, personalAccountsOnly]), {
      context: { schemaSurface, personalAccountsOnly },
    }),
    emailTaglineCache.fetch(JSON.stringify([userId, options.organizationId]), {
      context: { userId, organizationId: options.organizationId },
    }),
  ])
  if (!variant || appendEmailTagline === undefined)
    throw new Error('Integration tool catalog is unavailable')

  const schemas: ToolSchema[] = []
  for (const { toolId, service } of projectIntegrationToolsForViewer(vis, permissionConfig).tools) {
    const schema =
      (appendEmailTagline ? variant.withEmailTagline.get(toolId) : undefined) ??
      variant.schemas.get(toolId)
    if (!schema) continue
    // The viewer's visible owning block can be a different service than the canonical one.
    schemas.push(schema.service === service ? schema : Object.freeze({ ...schema, service }))
  }

  if (options.organizationId && personalAccountsOnly) {
    const [approvals, group, policies] = await Promise.all([
      listOrganizationSearchApprovals(options.organizationId),
      getOrganizationAccountsGroup(options.organizationId).catch((error) => {
        if (error instanceof OrganizationAccountsSetupRequiredError) return null
        throw error
      }),
      loadLiveSearchPolicies({ organizationId: options.organizationId }),
    ])
    const configured = new Set(
      group?.status === 'active'
        ? group.options
            .filter((option) => option.status === 'active')
            .map((option) => option.provider)
        : []
    )
    return schemas.filter((schema) => {
      const original = getToolMetadata(schema.name)
      const metadata = original ? projectAssistantConnectedAccountTool(original) : undefined
      if (!metadata?.oauth?.required || metadata.personalToken) return false
      const oauthProvider = metadata.oauth.provider
      const provider = findCredentialGroupProviderFromProviderId(oauthProvider)
      if (!provider || !configured.has(provider)) return false
      const source = assistantSearchSourceForProvider(oauthProvider)
      return (
        !source ||
        (approvals.get(source) === true &&
          !requiresScopedRetrieval(source, livePolicyFor(policies, source)))
      )
    })
  }

  return personalAccountsOnly
    ? schemas.filter((schema) => schema.assistant?.effect === 'read')
    : schemas
}

async function buildIntegrationToolSchemaVariant(
  options: IntegrationToolSchemaVariantOptions
): Promise<IntegrationToolSchemaVariant> {
  const schemas = new Map<string, ToolSchema>()
  const withEmailTagline = new Map<string, ToolSchema>()
  const { createUserToolSchema } = await import('@/tools/params')

  for (const { toolId, config: toolConfig, service, operation } of getExposedIntegrationTools()) {
    await yieldWhenSliceExpires()
    const metadata = getToolMetadata(toolId)
    if (options.personalAccountsOnly && !isAssistantIntegrationTool(metadata)) continue
    const projectedTool = options.personalAccountsOnly
      ? projectAssistantConnectedAccountTool(toolConfig)
      : toolConfig
    const userSchema = createUserToolSchema(projectedTool, {
      surface: options.schemaSurface,
      // On hosted deployments the executor injects hosted keys server-side,
      // so the gateway schema must not force the model to supply one (the
      // model never sees the key either way).
      hostedKeySupport: isHosted,
    })
    if (options.personalAccountsOnly && metadata) {
      for (const name of Object.keys(userSchema.properties ?? {})) {
        if (!isAssistantIntegrationParameter(metadata, name)) {
          delete userSchema.properties?.[name]
          userSchema.required = userSchema.required?.filter((key: string) => key !== name)
        }
      }
      if (metadata.personalToken) {
        userSchema.properties ??= {}
        userSchema.properties.credentialId = {
          type: 'string',
          description:
            'ID of your connected personal account. Its token and GitLab host are supplied securely.',
        }
        userSchema.required = [...new Set([...(userSchema.required ?? []), 'credentialId'])]
      }
    }
    const catalogEntry = getToolEntry(toolId)
    const describe = (appendEmailTagline: boolean) =>
      getCopilotToolDescription(toolConfig, {
        isHosted,
        hostedApiKey: deriveHostedApiKeySupport(toolConfig.hosting),
        fallbackName: toolId,
        appendEmailTagline,
      })
    const description = describe(false)
    // Cloned so freezing the shared schema never freezes registry objects it was built from.
    const schema = deepFreeze(
      structuredClone<ToolSchema>({
        name: toolId,
        service,
        operation,
        description,
        ...(options.personalAccountsOnly && toolConfig.assistant
          ? {
              assistant: {
                effect: toolConfig.effect,
                version: toolConfig.assistant.version,
              },
            }
          : {}),
        input_schema: { ...userSchema },
        ...(toolConfig.outputs && {
          outputs: Object.fromEntries(
            Object.entries(toolConfig.outputs)
              .filter(([, output]) => output != null && !isHiddenFromDisplay(output))
              .map(([key, output]) => [key, { type: output.type, description: output.description }])
          ),
        }),
        defer_loading: true,
        executeLocally: catalogEntry?.clientExecutable === true || catalogEntry?.route === 'client',
        ...(projectedTool.oauth?.required &&
          isOAuthServiceDeploymentAvailable(projectedTool.oauth.provider) && {
            oauth: {
              required: true,
              provider: projectedTool.oauth.provider,
            },
          }),
      })
    )
    schemas.set(toolId, schema)
    const taggedDescription = describe(true)
    if (taggedDescription !== description)
      withEmailTagline.set(toolId, Object.freeze({ ...schema, description: taggedDescription }))
  }

  return { schemas, withEmailTagline }
}

/**
 * Build the request payload for the copilot backend.
 */
export async function buildCopilotRequestPayload(params: BuildPayloadParams): Promise<ChatRequest> {
  const { message, workflowId, userId, userMessageId, mode, contexts, fileAttachments, chatId } =
    params
  const effectiveMode = mode === 'agent' ? 'build' : mode
  const isAssistant = effectiveMode === 'assistant'
  const wantsComputerUse = !isAssistant && params.computerUse === true
  // The agent's saved-login tool is offered only where the chat's permission group allows it.
  const wantsSavedLogins = params.browser === true && params.browserSavedLogins === true
  const desktopAvailability =
    (wantsComputerUse || wantsSavedLogins) && params.principal !== undefined
      ? await desktopAvailabilityFor(params.principal, params)
      : null
  const computerUse = wantsComputerUse && desktopAvailability?.computerUse === true
  const browserSavedLogins = wantsSavedLogins && desktopAvailability?.savedLoginSignIn === true

  // Track uploaded files in the DB and build context tags instead of base64 inlining.
  // Tracking writes `workspace_files` rows, so it needs the same write grant the
  // upload routes that issue these keys already require — reaching the chat
  // endpoint with `read` must not confer a file-write capability.
  const uploadContexts: Array<{ type: string; content: string; tag?: string; path?: string }> = []
  // `userPermission` is typed `string` for legacy reasons, so narrow it before
  // comparing — an unrecognized value must fail the gate, not rank below it.
  const canWriteWorkspaceFiles =
    isPermissionType(params.userPermission) && permissionSatisfies(params.userPermission, 'write')
  if (
    !isAssistant &&
    chatId &&
    params.workspaceId &&
    fileAttachments &&
    fileAttachments.length > 0
  ) {
    if (!canWriteWorkspaceFiles) {
      logger.warn('Dropping chat file attachments without workspace write access', {
        chatId,
        workspaceId: params.workspaceId,
        attachmentCount: fileAttachments.length,
      })
    }
    const trackableAttachments = canWriteWorkspaceFiles ? fileAttachments : []
    for (const f of trackableAttachments) {
      const filename = (f.filename ?? f.name ?? 'file') as string
      const mediaType = (f.media_type ?? f.mimeType ?? 'application/octet-stream') as string
      try {
        const { displayName } = await trackChatUpload(
          params.workspaceId,
          userId,
          chatId,
          f.key,
          filename,
          mediaType,
          f.size,
          userMessageId
        )
        uploadContexts.push(buildUploadedFileContext(displayName, mediaType, f.size))
      } catch (err) {
        const cause = toError(err)
        logger.warn('Failed to track chat upload', {
          filename,
          chatId,
          error: cause.message,
        })
        // Isolate failures by entry. Aborting here discarded every valid
        // sibling attachment in the request, even ones already tracked. Give
        // the model a local marker for this file and continue preparing the
        // rest of the batch.
        uploadContexts.push({
          type: 'uploaded_file',
          content: `File "${filename}" could not be prepared for Copilot and was omitted. Other attached files remain available.`,
        })
      }
    }
  }

  if (params.organizationId && !isAssistant) {
    for (const attachment of params.fileAttachments ?? []) {
      uploadContexts.push(
        buildUploadedFileContext(
          typeof attachment.filename === 'string' ? attachment.filename : attachment.id,
          typeof attachment.media_type === 'string'
            ? attachment.media_type
            : 'application/octet-stream',
          attachment.size,
          attachment.id
        )
      )
    }
  }

  const allContexts = isAssistant
    ? [
        ...(contexts ?? []).filter((context) => ASSISTANT_CONTEXT_KINDS.has(context.type)),
        ...(params.workspaceContext
          ? [
              {
                type: params.organizationId ? 'search_integrations' : 'connected_accounts',
                content: params.workspaceContext,
              },
            ]
          : []),
      ]
    : [
        ...(contexts ?? []),
        ...uploadContexts,
        ...(params.organizationId && params.workspaceContext
          ? [{ type: 'search_integrations', content: params.workspaceContext }]
          : []),
      ]

  if ((effectiveMode === 'build' || effectiveMode === 'plan') && params.organizationId && chatId) {
    const { names } = await executeOrganizationSecretUseCase(
      {
        userId,
        userIsActing: params.userIsActing,
        organizationId: params.organizationId,
        chatId,
        toolCallId: userMessageId,
        copilotToolExecution: true,
        requestMode: effectiveMode === 'plan' ? 'plan' : 'agent',
      },
      listOrganizationSecretNames,
      {}
    )
    if (names.length)
      allContexts.push({
        type: 'generic_secrets',
        content: JSON.stringify({
          names,
          usage:
            'Mount only needed names with the secrets argument of run_code or run_function. Read values from environment variables for curl or code. Generic Secrets are available in Build and Plan. In organization chats these names take precedence over same-named workspace secrets.',
        }),
      })
  }

  /**
   * Who is asking, so the Assistant says "you" when a source names them. A turn nobody is asking
   * for themselves names no one. A restricted chat drops every context (`restrictTurn`).
   */
  if (isAssistant && params.userIsActing) {
    const name = (await getUserProfile(userId))?.name?.trim()
    if (name) allContexts.push({ type: 'person', content: JSON.stringify({ name }) })
  }

  /** Assistant sends its trusted mode and prepared context; Build may include authorized workspace inventory. */
  const inventory =
    !isAssistant && params.principal && params.workspaceId
      ? await buildWorkspaceInventory(params.principal, params.workspaceId)
      : undefined
  const [entitlements, organizationName] = await Promise.all([
    computeEntitlements({
      principal: params.principal,
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      assistant: isAssistant,
    }),
    params.organizationId && chatId
      ? readOrganizationName(
          createTrustedOrganizationCopilotPrincipal(
            {
              userId,
              userIsActing: params.userIsActing,
              organizationId: params.organizationId,
              chatId,
              delegationId: `chat-organization:${userMessageId}`,
            },
            { audience: 'sim:settings', ttlMs: 60_000 }
          ),
          params.organizationId
        )
      : undefined,
  ])
  /** Quoted as JSON, so a name made of quotes and line breaks still reads as one name. */
  if (organizationName)
    allContexts.push({
      type: 'organization',
      content: `This conversation belongs to the organization ${JSON.stringify(organizationName)}.`,
    })
  return {
    entitlements,
    message,
    ...(!isAssistant && workflowId ? { workflowId } : {}),
    ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
    ...(params.organizationId ? { organizationId: params.organizationId } : {}),
    userId,
    mode: isAssistant ? 'assistant' : mode === 'plan' ? 'plan' : 'agent',
    ...(isAssistant && params.assistantSearchLevel !== undefined
      ? { assistantSearchLevel: params.assistantSearchLevel }
      : {}),
    ...(isAssistant && params.assistantFast !== undefined
      ? { assistantFast: params.assistantFast }
      : {}),
    ...((isAssistant || params.organizationId) && params.assistantSearch
      ? { assistantSearch: params.assistantSearch }
      : {}),
    ...(params.organizationId && params.assistantImages?.length
      ? { assistantImages: params.assistantImages }
      : {}),
    messageId: userMessageId,
    ...(chatId ? { chatId } : {}),
    ...(allContexts.length > 0 ? { context: allContexts } : {}),
    integrationCatalog: {
      mcpServerIds: isAssistant ? [] : [...new Set(params.mcpServerIds ?? [])],
    },
    ...(params.userTimezone ? { userTimezone: params.userTimezone } : {}),
    ...(params.effort ? { effort: params.effort } : {}),
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
    ...(inventory ? { inventory } : {}),
    ...(!isAssistant &&
    (params.desktopLocalFiles || params.browser || params.terminalCapable || computerUse)
      ? {
          desktop: {
            ...(params.desktopLocalFiles ? { localFiles: true } : {}),
            browser: params.browser === true,
            terminal: params.terminalCapable === true,
            computerUse,
            ...(params.desktopPlatform ? { platform: params.desktopPlatform } : {}),
            computerUseAppCommands: computerUse && params.computerUseAppCommands === true,
            ...(browserSavedLogins ? { browserSavedLogins: true } : {}),
            terminals: params.terminalCapable ? (params.terminals ?? []).slice(0, 20) : [],
            browserSessions: params.browser ? (params.browserSessions ?? []).slice(0, 20) : [],
          },
        }
      : {}),
    // The mounted chat view executes client-routed workflow tools (run panel UX), so the
    // UI declares that capability explicitly; headless callers omit it and the server runs
    // those tools immediately. The deadline and wait tokens are this server's own: it
    // bounds every handed call by the deadline its frame names, its CLI lets a synchronous
    // `workflows run` outlast `--wait-timeout`, and a workflow tool's run outlasts the
    // `waitTimeoutMs` its frame names.
    clientCapabilities: [
      ...(isAssistant ? [] : ['workflow-tool-pickup']),
      TOOL_DEADLINE_CAPABILITY,
      WORKFLOW_RUN_WAIT_TIMEOUT_CAPABILITY,
      WORKFLOW_TOOL_WAIT_TIMEOUT_CAPABILITY,
    ],
  }
}
