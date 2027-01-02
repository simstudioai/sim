import type { ContentUseDeclaration } from '@/lib/content-use/declaration'
import type { HostedKeyRateLimitConfig } from '@/lib/core/rate-limiter'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import type { PrivateSecretProvenanceSelection } from '@/lib/execution/model-input-provenance'
import type { MothershipResource } from '@/lib/mothership/resources/types'
import type { OAuthService } from '@/lib/oauth'
import type { ExecutorDelegationOrigin } from '@/executor/types'
import type { ResolvedSecretInputPath } from '@/executor/utils/resolved-secret-trace-registry'

export type BYOKProviderId =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'mistral'
  | 'zai'
  | 'kimi'
  | 'typesafe'
  | 'xai'
  | 'fireworks'
  | 'together'
  | 'baseten'
  | 'nebius'
  | 'ollama-cloud'
  | 'kie'
  | 'vercel-ai-gateway'
  | 'litellm'
  | 'thinkingmachines'
  | 'minimax'
  | 'alibaba'
  | 'falai'
  | 'firecrawl'
  | 'exa'
  | 'context_dev'
  | 'tinyfish'
  | 'serper'
  | 'jina'
  | 'perplexity'
  | 'google_cloud'
  | 'linkup'
  | 'brandfetch'
  | 'parallel_ai'
  | 'cohere'
  | 'hunter'
  | 'peopledatalabs'
  | 'findymail'
  | 'prospeo'
  | 'wiza'
  | 'zerobounce'
  | 'neverbounce'
  | 'millionverifier'
  | 'datagma'
  | 'dropcontact'
  | 'leadmagic'
  | 'icypeas'
  | 'enrow'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD'

/**
 * Minimal execution context injected into tool params at runtime.
 * This is a subset of the full ExecutionContext from executor/types.ts.
 */
export type WorkflowToolExecutionContext = {
  workspaceId?: string
  workflowId?: string
  executionId?: string
  userId?: string
  executorDelegationOrigin?: ExecutorDelegationOrigin
}

export type OutputType =
  'string' | 'number' | 'boolean' | 'json' | 'file' | 'file[]' | 'array' | 'object'

export interface OutputProperty {
  type: OutputType
  description?: string
  optional?: boolean
  nullable?: boolean
  properties?: Record<string, OutputProperty>
  /** Fields beyond `properties` are valid references; an internal hint the public catalog omits. */
  open?: boolean
  items?: {
    type: OutputType
    description?: string
    nullable?: boolean
    properties?: Record<string, OutputProperty>
    /** Any sub-path of an item is a valid reference; an internal hint the public catalog omits. */
    open?: boolean
  }
}

export interface ToolOutputProperty extends OutputProperty {
  fileConfig?: {
    mimeType?: string
    extension?: string
  }
  /**
   * An output the tool never returns, kept out of the output picker, the catalog, agents' tool
   * schemas and the docs. Declared only so saved references to it resolve empty rather than fail
   * the run.
   */
  hiddenFromDisplay?: true
}

export type ParameterVisibility =
  | 'user-or-llm' // User can provide OR LLM must generate
  | 'user-only' // Only user can provide (required/optional determined by required field)
  | 'llm-only' // Only LLM provides (computed values)
  | 'hidden' // Not shown to user or LLM

export interface ToolResponseContext {
  signal?: AbortSignal
}

export interface ToolResponse {
  success: boolean // Whether the tool execution was successful
  output: Record<string, any> // The structured output from the tool
  error?: string // Error message if success is false
  /** False when replaying the operation could duplicate external side effects. */
  retryable?: boolean
  /**
   * HTTP status owned by SIM itself (e.g. hosted-key rate limiting or
   * exhaustion), carried so it survives the throw → `ToolResponse` flattening
   * and can reach the API caller. Deliberately NOT the upstream provider's
   * status — a provider's 404 must never become the workflow API's status.
   */
  statusCode?: number
  /** How long the provider that refused a call asked to be left alone, from its rate-limit headers. */
  retryAfterMs?: number
  /**
   * Which of its limits a provider said the refused call went over, from its `RateLimit-Reason`
   * header, as Atlassian names an app's quota apart from a site's.
   */
  rateLimitReason?: string
  resources?: MothershipResource[] // Resources to auto-open/show in UI
  largeValueKeys?: string[]
  fileKeys?: string[]
  timing?: {
    startTime: string // ISO timestamp when the tool execution started
    endTime: string // ISO timestamp when the tool execution ended
    duration: number // Duration in milliseconds
  }
}

/** A field of a resolved saved credential that can fill a tool param. */
export type CredentialParamSource =
  | 'accessToken'
  | 'domain'
  | 'providerWorkspaceId'
  /** Datadog's application key, a secret sent beside the API key. */
  | 'applicationKey'

export interface OAuthConfig {
  required: boolean // Whether this tool requires OAuth authentication
  provider: OAuthService // The service that needs to be authorized
  requiredScopes?: string[] // Specific scopes this tool needs (for granular scope validation)
  /** False for provider operations that only accept app or bot identities. */
  personalTokenSupported?: false
  /** Restricts execution to one stored credential kind after authorized token resolution. */
  credentialKind?: 'oauth' | 'service-account'
  /** What to tell a caller whose credential `credentialKind` refuses: which credential to select instead. */
  credentialKindHint?: string
  /** Retry one rejected internal operation after re-authorizing its saved credential. */
  retryOnUnauthorized?: boolean
  /**
   * Inline params a saved credential supplies instead, on a tool that accepts
   * either (`required: false`). A block that offers only the credential has no
   * field for them, so required-field validation does not ask for them.
   */
  credentialSuppliedParams?: readonly string[]
  /**
   * Where each credential-supplied param comes from in the resolved saved
   * credential. The executor fills these after authorization, overriding any
   * caller-supplied value, and fails closed when the credential lacks a field.
   * Built by `tokenCredentialOAuth`; providers that resolve inside their own
   * operation instead (AWS session keys) leave it unset.
   */
  credentialParams?: Readonly<Record<string, CredentialParamSource>>
  /**
   * Mapped params a credential of this provider may lack because one of its sign-in modes has no
   * such field (a ServiceNow client-credentials connection has no username). The executor clears
   * such a param instead of failing, so it is never left to the caller either.
   */
  optionalCredentialParams?: readonly string[]
  /**
   * Inline secrets a saved client-credential account replaces with the token
   * it mints (`credentialParams.accessToken`): the tool authenticates with the
   * token and never reads them. Listed in `credentialSuppliedParams` too.
   * Built by `clientCredentialOAuth`.
   */
  tokenReplacesParams?: readonly string[]
  /** Token-response fields that must replace any caller-supplied tool parameter of the same name. */
  authoritativeParams?: readonly (
    | 'apiDomain'
    | 'authStyle'
    | 'cloudId'
    | 'credentialType'
    | 'domain'
    | 'providerWorkspaceId'
    | 'idToken'
    | 'instanceUrl'
    | 'realmId'
    | 'quickBooksEnvironment'
  )[]
}

/** Maps a user-owned provider token and its bound host into an integration's existing parameters. */
export interface PersonalTokenConfig {
  provider: string
  tokenParam: string
  hostParam: string
}

export interface ToolRetryConfig {
  enabled: boolean
  maxRetries?: number
  initialDelayMs?: number
  maxDelayMs?: number
  retryIdempotentOnly?: boolean
}

/** JSON Schema subset supported for a tool parameter's array items or full model-facing schema. */
export interface ToolParameterItemSchema {
  readonly type?: string
  readonly description?: string
  readonly const?: string | number | boolean
  readonly minimum?: number
  readonly maximum?: number
  readonly minItems?: number
  readonly maxItems?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly format?: string
  readonly pattern?: string
  readonly additionalProperties?: boolean
  readonly required?: readonly string[]
  readonly properties?: Readonly<Record<string, ToolParameterItemSchema>>
  readonly items?: ToolParameterItemSchema
  readonly anyOf?: readonly ToolParameterItemSchema[]
}

/**
 * What running a tool does outside Sim. `read` means the call changes nothing outside Sim: it
 * creates, updates, deletes, sends, posts, triggers, enqueues, consumes, and marks read nothing,
 * starts no asynchronous provider job or query execution (one with its own id that can keep
 * running, even briefly; a synchronous read-only query is fine), leaves no run, conversation,
 * history item, or other resource in an account, reveals no
 * contact data for credits, and delivers nothing elsewhere. Usage billing for the call itself does
 * not count. `write` is anything else, including an effect that depends on the params.
 *
 * Revealing a person's contact data (email, phone) for credits is `write`; company/firmographic
 * lookups and verifications that only spend lookup credits are `read`.
 *
 * Public catalog metadata, audited by `check:tool-effects`. Full rules: the `add-tools` skill →
 * Declaring the effect.
 */
export type ToolEffect = 'read' | 'write'

/** Serializable policy and review contract for an operation available to Assistant. */
export interface AssistantOperationMetadata {
  version: number
  reviewFields?: readonly {
    name: string
    label: string
    format?: 'text' | 'multiline' | 'json'
    target?: boolean
    editable?: boolean
  }[]
}

export interface ToolConfig<P = any, R = any> {
  // Basic tool identification
  id: string
  name: string
  description: string
  version: string
  effect: ToolEffect
  /**
   * False when replaying a failed call could duplicate external side effects or billable jobs
   * (for example, an unkeyed POST to a paid generation API). Suppresses transport retries and
   * marks every tool failure `retryable: false` so block retries do not resend the request.
   */
  retryable?: false
  /**
   * Whether the tool returns knowledge base document or workspace file content and records it as
   * used. Required on every `knowledge_*` and `file_*` tool (`check:content-use`).
   */
  contentUse?: ContentUseDeclaration

  // Parameter schema - what this tool accepts
  params: Record<
    string,
    {
      type: string
      required?: boolean
      visibility?: ParameterVisibility
      default?: any
      description?: string
      items?: ToolParameterItemSchema
      minItems?: number
      maxItems?: number
      /**
       * The JSON Schema the model receives for this param, in place of the one built from `type`,
       * `items`, `minItems` and `maxItems`; its description is still `description`. For a tool whose
       * input is already a JSON Schema, so the model sees every enum, bound, format and nested field
       * the input is validated against.
       */
      schema?: ToolParameterItemSchema
    }
  >
  // Output schema - what this tool produces
  outputs?: Record<string, ToolOutputProperty>
  /**
   * Pure: the outputs a dry run's unsent write derives from its request alone, never a guess at
   * what the provider or stored state would add. `params` have every secret masked, and the result
   * is redacted like `sideEffects.stubbed[].request`. It is laid over the sample of {@link outputs}
   * by their declared schema, one rule at every level: field by field where an output declares
   * `properties` (a field it does not declare is dropped), item by item where it declares array
   * `items`, and anywhere else the value replaces the sample whole, so a hook returns an undeclared
   * shape (a `json` row) complete, with placeholders for what the request cannot know. Whatever it
   * leaves out keeps the sample. An id the provider would assign is `dryRunId` (`@/tools/dry-run`),
   * and a value the request builder normalises (parsed JSON, rows built from objects) comes from a
   * named helper the builder and the hook share, never a second copy of the builder's logic.
   */
  dryRunOutput?: (params: P) => Record<string, unknown>
  /**
   * Pure and total (never throws): whether this call of a `write` tool only reads (an HTTP
   * request whose method is GET, HEAD or OPTIONS with no method-override header), so a dry run
   * sends it like a `read` tool instead of stubbing it. Consulted only by a run with a side-effect
   * policy; {@link effect} stays the catalog's conservative label for the tool as a whole.
   */
  readsWhen?: (params: P) => boolean

  // OAuth configuration for this tool (if it requires authentication)
  oauth?: OAuthConfig
  personalToken?: PersonalTokenConfig
  assistant?: AssistantOperationMetadata

  // Error extractor to use for this tool's error responses
  // If specified, only this extractor will be used (deterministic)
  // If not specified, will try all extractors in order (fallback)
  errorExtractor?: string

  // Request configuration
  request: {
    url: string | ((params: P) => string)
    method: HttpMethod | ((params: P) => HttpMethod)
    headers: (params: P) => Record<string, string>
    body?: (params: P) => Record<string, any> | string | FormData | undefined
    /**
     * Compresses the body on the wire and sets `Content-Encoding` to match. `body` still returns
     * the readable text, so the size limit, secret redaction and dry-run records all see it.
     */
    bodyEncoding?: (params: P) => 'gzip' | undefined
    /** Raw binary downloads use the bounded file-transfer budget before file processing. */
    responseType?: 'binary'
    /**
     * Allows the resolved request URL to target this Sim instance. Reserved for generic,
     * user-directed HTTP capabilities; integration tools must use an in-process operation.
     */
    allowSameOrigin?: true
    /** Defines the exact request fields that may become model-visible. */
    modelInput?:
      | {
          /**
           * Projects selected top-level params to canonical placeholders before formatting the
           * request. The selector must return a plain partial params record.
           */
          mode: 'project'
          select: (params: P) => Record<string, unknown>
          /**
           * Rebuilds selected top-level params when only nested leaves are model-visible. The
           * first argument is a structured clone containing the original selected params. The
           * returned patch must contain exactly the selected keys, and selecting from the patched
           * params must reproduce the projected selection exactly.
           */
          applyProjected?: (
            selectedParams: Partial<P>,
            projectedSelection: Record<string, unknown>
          ) => Record<string, unknown>
          /**
           * Selects inline model-bound values that must not be rewritten, such as file bytes or
           * data URLs. Storage keys, paths, signed URLs, and remote URLs are locators rather than
           * byte provenance. Metadata is delivered only to an in-process operation that owns the
           * final allow/reject decision.
           */
          privateInputPaths?: (params: P) => readonly ResolvedSecretInputPath[]
        }
      | {
          /**
           * Sends encrypted provenance out-of-band to an in-process operation that owns the
           * corresponding projection boundary.
           */
          mode: 'private-provenance'
          inputPaths: (params: P) => readonly ResolvedSecretInputPath[]
        }
    /**
     * Transports encrypted secret provenance across an in-process tool boundary without
     * rewriting the selected value.
     */
    secretProvenance?: {
      /** Selects the exact value whose provenance is persisted by the operation. */
      request?: (params: P) => PrivateSecretProvenanceSelection[]
      /** Imports provenance returned for the operation's functional response. */
      response?: {
        /** Whether a valid incomplete report fails this call or taints later model egress. */
        incomplete: 'reject' | 'propagate'
      }
    }
    retry?: ToolRetryConfig
    /** Selects redirect compatibility and cross-origin credential behavior for this request. */
    redirectPolicy?: (params: P) => HttpRedirectPolicy
    /**
     * Drop the `Authorization` header when following a redirect. Set this on any
     * tool whose endpoint redirects to a different origin carrying its own
     * signed URL — GitHub's Actions log and artifact downloads are the canonical
     * case — so the API credential is never sent to the storage host.
     */
    stripAuthOnRedirect?: boolean
  }

  /** Internal operations use {@link InternalToolConfig} instead of an HTTP request. */
  operation?: never

  // Post-processing (optional) - allows additional processing after the initial request
  postProcess?: (
    result: R extends ToolResponse ? R : ToolResponse,
    params: P,
    executeTool: (toolId: string, params: Record<string, any>) => Promise<ToolResponse>,
    /** The run's abort signal, the same one the tool's own request used. */
    context?: { signal?: AbortSignal }
  ) => Promise<R extends ToolResponse ? R : ToolResponse>

  // Response handling
  transformResponse?: (response: Response, params?: P, context?: ToolResponseContext) => Promise<R>

  /**
   * Optional dynamic schema enrichment for specific params.
   * Maps param IDs to their enrichment configuration.
   */
  schemaEnrichment?: Record<string, SchemaEnrichmentConfig>
  /**
   * Optional tool-level enrichment that modifies description and all parameters.
   * Use when multiple params depend on a single runtime value.
   */
  toolEnrichment?: ToolEnrichmentConfig

  /**
   * Hosted API key configuration for this tool.
   * When configured, the tool can use Sim's hosted API keys if user doesn't provide their own.
   * Usage is billed according to the pricing config.
   */
  hosting?: ToolHostingConfig<P>

  /**
   * Set on a tool without {@link hosting} whose own handler spends Sim's money and only reports it,
   * on `output.cost`. A workflow run bills that through its execution ledger. A surface without
   * one, such as a direct API call, must check the payer's usage limit before the call and record
   * the cost after it, including on a failed call that reports one.
   */
  callerBillsCost?: boolean

  /**
   * Makes this tool's declared `timeout` param the execution deadline, in milliseconds.
   *
   * A caller may pass `params.timeout` to bound any tool that does not declare one. A tool that
   * declares its own `timeout` param owns that value instead — usually a provider field in
   * seconds or a duration string, which as a millisecond deadline would abort the request almost
   * immediately — so the executor treats it as the deadline only when this is set.
   */
  timeoutParamIsDeadline?: true
}

export interface TableRow {
  id: string
  cells: {
    Key: string
    Value: any
  }
}

/**
 * File data that tools can return for file-typed outputs
 */
export interface ToolFileData {
  name: string
  mimeType: string
  data?: Buffer | string // Buffer or base64 string
  url?: string // URL to download file from
  size?: number
}

/**
 * Configuration for dynamically enriching a parameter's schema at runtime.
 * Used when a parameter's schema depends on runtime values (e.g., KB tags, workflow inputs).
 */
interface SchemaEnrichmentConfig {
  /** The param ID that this enrichment depends on (e.g., 'knowledgeBaseId', 'workflowId') */
  dependsOn: string
  /** Function to fetch and build dynamic schema based on the dependency value */
  enrichSchema: (
    dependencyValue: string,
    context: WorkflowToolExecutionContext
  ) => Promise<{
    type: string
    properties?: Record<string, { type: string; description?: string }>
    description?: string
    required?: string[]
  } | null>
}

/**
 * Configuration for enriching an entire tool (description + all parameters) at runtime.
 * Used when multiple parameters and the description depend on a single runtime value (e.g., tableId).
 */
interface ToolEnrichmentConfig {
  /** The param ID that this enrichment depends on (e.g., 'tableId') */
  dependsOn: string
  /** Function to enrich the tool's description and parameter schema */
  enrichTool: (
    dependencyValue: string,
    originalSchema: {
      type: 'object'
      properties: Record<string, unknown>
      required: string[]
    },
    originalDescription: string,
    context: WorkflowToolExecutionContext
  ) => Promise<{
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required: string[]
    }
  } | null>
}

/**
 * Pricing models for hosted API key usage
 */
/** Flat fee per API call (e.g., Serper search) */
interface PerRequestPricing {
  type: 'per_request'
  /** Cost per request in dollars */
  cost: number
}

/** Result from custom pricing calculation */
interface CustomPricingResult {
  /** Cost in dollars */
  cost: number
  /** Optional metadata about the cost calculation (e.g., breakdown from API) */
  metadata?: Record<string, unknown>
}

/** Custom pricing calculated from params and response (e.g., Exa with different modes/result counts) */
interface CustomPricing<P = Record<string, unknown>> {
  type: 'custom'
  /** Calculate cost based on request params and response output. Fields starting with _ are internal. */
  getCost: (params: P, output: Record<string, unknown>) => number | CustomPricingResult
}

/** Union of all pricing models */
export type ToolHostingPricing<P = Record<string, unknown>> = PerRequestPricing | CustomPricing<P>

export type ToolHostingCondition =
  | {
      field: string
      operator: 'equals'
      value: string | number | boolean | null
    }
  | {
      field: string
      operator: 'one_of'
      values: Array<string | number | boolean | null>
    }

export type ToolHostingPredicate<P> = ((params: P) => boolean) & {
  /** Serializable equivalent of this predicate for VFS consumers. */
  condition?: ToolHostingCondition
}

/**
 * Configuration for hosted API key support.
 * When configured, the tool can use Sim's hosted API keys if user doesn't provide their own.
 *
 * ### Hosted key env var convention
 *
 * Keys follow a numbered naming convention driven by a count env var:
 *
 * 1. Set `{envKeyPrefix}_COUNT` to the number of keys available.
 * 2. Provide each key as `{envKeyPrefix}_1`, `{envKeyPrefix}_2`, ..., `{envKeyPrefix}_N`.
 *
 * **Example** — for `envKeyPrefix: 'EXA_API_KEY'` with 5 keys:
 * ```
 * EXA_API_KEY_COUNT=5
 * EXA_API_KEY_1=sk-...
 * EXA_API_KEY_2=sk-...
 * EXA_API_KEY_3=sk-...
 * EXA_API_KEY_4=sk-...
 * EXA_API_KEY_5=sk-...
 * ```
 *
 * For a single-key deployment, `{envKeyPrefix}` is also supported when no
 * `{envKeyPrefix}_COUNT` is configured.
 *
 * Adding more keys only requires updating the count and adding the new env var —
 * no code changes needed.
 */
export interface ToolHostingConfig<P = Record<string, unknown>> {
  /** Optional predicate for tools where hosted keys only apply to some parameter combinations. */
  enabled?: ToolHostingPredicate<P>
  /**
   * Env var name prefix for hosted keys.
   * At runtime, `{envKeyPrefix}_COUNT` is read to determine how many keys exist,
   * then `{envKeyPrefix}_1` through `{envKeyPrefix}_N` are resolved. If no count
   * is configured, a singular `{envKeyPrefix}` is used when present.
   */
  envKeyPrefix: string
  /** The parameter name that receives the API key */
  apiKeyParam: string
  /** BYOK provider ID for workspace key lookup */
  byokProviderId?: BYOKProviderId
  /**
   * Bills the hosted charge again from the provider's exact receipt once it is recorded, for a
   * provider whose receipt arrives after the result. `falai` settles through fal's billing events.
   */
  exactCostSettlement?: 'falai'
  /** Withholds the hosted key during a trial as well as on the free plan ({@link mayUseHostedKey}). */
  refuseTrials?: boolean
  /** Pricing when using hosted key */
  pricing: ToolHostingPricing<P>
  /** Hosted key rate limit configuration (required for hosted key distribution) */
  rateLimit: HostedKeyRateLimitConfig
}

export interface InternalToolOperationConfig<P> {
  /** Materializes the typed input consumed by the server-side operation handler. */
  input: (params: P) => unknown
  /** Defines model-visible fields and private model-input provenance for this operation. */
  modelInput?: ToolConfig<P>['request']['modelInput']
  /** Preserves resolved-secret provenance across the in-process operation boundary. */
  secretProvenance?: ToolConfig<P>['request']['secretProvenance']
}

/** Tool metadata shared by network-backed and in-process tools. */
export type ToolDefinition<P = any, R = any> = Omit<ToolConfig<P, R>, 'request' | 'operation'>

/**
 * In-process tool definition. Internal operations deliberately have no URL, HTTP method, or
 * request headers; trusted authority and cancellation are supplied by the executor at runtime.
 */
export type InternalToolConfig<P = any, R = any> = ToolDefinition<P, R> & {
  operation: InternalToolOperationConfig<P>
  request?: never
}

export type ExecutableToolConfig<P = any, R = any> = ToolConfig<P, R> | InternalToolConfig<P, R>

export function isInternalToolConfig(tool: ExecutableToolConfig): tool is InternalToolConfig {
  return tool.operation !== undefined
}
