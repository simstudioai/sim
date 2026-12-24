import { z } from 'zod'
import type { FeatureFlagName } from '@/lib/core/config/feature-flags'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/knowledge/search/live-provider-catalog'
import { MODEL_VENDOR_IDS } from '@/lib/permission-groups/model-vendors'
import { isOAuthAppOrigin, OAUTH_APP_IDS } from '@/lib/permission-groups/oauth-apps'

/**
 * Auth modes a public file share or a chat deployment can use; admins may
 * restrict the allowed subset. The two surfaces share the same four modes.
 */
export const FILE_SHARE_AUTH_TYPES = ['public', 'password', 'email', 'sso'] as const

const shareAuthType = z.enum(FILE_SHARE_AUTH_TYPES)

/** An app an admin allows by name, or the HTTPS origin of a custom app, such as `https://example.com`. */
const oauthApp = z.union([
  z.enum(OAUTH_APP_IDS),
  z
    .string()
    .regex(/^https:\/\/[^/?#\s]+$/)
    .refine(isOAuthAppOrigin, 'Enter an app name or an HTTPS origin, such as https://example.com.'),
])

/**
 * How this key controls access or initializes a resource.
 *
 * - `capability`: an operation declares a capability whose rule reads the key,
 *   so the authorization funnel refuses before the use case runs.
 * - `executor`: the key is read per block, tool or model at execution time by
 *   `assertPermissionsAllowed`. It governs what a run may *do*, which no
 *   operation-level gate can express.
 * - `ui-only`: the key hides a surface without withholding it, so a caller that
 *   skips the UI still reaches the API.
 * - `request`: controls access-request admission and approval, without granting use.
 * - `default`: a preference used when initializing a resource, without restricting access.
 * - `grant`: gives access that is withheld until a group gives it, where every other key withholds
 *   access that is given until then. A person holds it when any one group gives it to them, so no
 *   capability rule, which decides from one group's config, can read it.
 *
 * Declared rather than inferred, because `ui-only` is the value an admin is
 * most likely to mistake for a control — twelve keys shipped that way.
 *
 * Not derived from the capability rules, which also name config keys, and not
 * worth collapsing into them: `capabilities.ts` imports this module for
 * `PermissionGroupConfigKey`, so the dependency runs one way only, and the two
 * are different facts anyway — a field is storage plus admin UI, a rule is a
 * decision — related many-to-many (`knowledge.create` reads two keys;
 * `hideKnowledgeBaseTab` is read by three rules). This value is the single fact
 * they share, and `check:permission-group-enforcement` is what keeps it honest
 * in both directions.
 */
type PermissionGroupEnforcement =
  'capability' | 'executor' | 'ui-only' | 'default' | 'request' | 'grant'

/**
 * Which group a key's capability is actually read from when it is enforced.
 *
 * - `workspace`: resolved from the group governing the caller in the workspace
 *   the request names, so the group being edited is the group that applies.
 * - `organization`: resolved from the organization's *default* group, because
 *   the act names no workspace (creating one, reading the member directory).
 *   Setting it on any other group changes nothing at all.
 * - `workspace-or-organization`: both, on different paths — a workspace-scoped
 *   act reads this group, and the same capability's account-level path
 *   (approving a CLI sign-in, an organization-wide invitation) falls back to
 *   the default group. API Keys' account-level path, creating a personal key,
 *   reads the default group plus grants that apply everywhere (`resolvePersonalKeyAccess`).
 *
 * Declared because the editor renders every key on every group, and two of them
 * are read from one group no matter which is open. That was disclosed only in a
 * hint an admin has to hover, so the checkbox looked like it did something on
 * the group in front of them; `scope` is what lets the editor say so in the row
 * itself. Required rather than optional so the next organization-scoped key
 * ships marked instead of inheriting the majority answer by omission.
 */
export type PermissionGroupCapabilityScope =
  'workspace' | 'organization' | 'workspace-or-organization'

/** The admin-editor descriptor for a boolean key, rendered from the registry. */
export interface PlatformFeatureMeta {
  readonly id: string
  readonly label: string
  readonly category: string
  /** See {@link PermissionGroupCapabilityScope}. */
  readonly scope: PermissionGroupCapabilityScope
  /**
   * What the key withholds, in one or two short sentences, shown as the
   * editor's hint. It states the restriction rather than what remains permitted.
   *
   * It must describe the *access* withheld, never a surface hidden. Every key
   * with `enforcement: 'capability'` refuses at the API, so a hint that says
   * "hide from the sidebar" tells an admin they are tidying a nav bar when they
   * are revoking a module. Twelve keys shipped worded that way while they were
   * genuinely cosmetic; the wording outlived the behavior.
   */
  readonly hint: string
  /** The feature flag this belongs to. An organization without it is not offered the key. */
  readonly flag?: FeatureFlagName
}

/** Prose for an allowlist, which reads differently narrowed than emptied. */
interface AllowlistPhrasing {
  readonly limited: string
  readonly empty: string
}

/**
 * Coerces an untrusted value into an array of `item`, element by element.
 *
 * Deliberately not `z.array(item).catch(fallback)`: `.catch` is whole-value
 * tolerant, so one bad member would discard every good one. For an allowlist
 * that is also a fail-open change, because the fallback is `null` and `null`
 * means unrestricted — a partially corrupt allowlist would stop restricting
 * anything. Filtering keeps the surviving members and fails closed.
 */
function tolerantArray<TItem extends z.ZodType, TFallback extends z.infer<TItem>[] | null>(
  item: TItem,
  fallback: TFallback
): z.ZodType<z.infer<TItem>[] | TFallback> {
  return z.unknown().transform((raw) => {
    if (!Array.isArray(raw)) return fallback
    return raw.flatMap((entry) => {
      const parsed = item.safeParse(entry)
      return parsed.success ? [parsed.data as z.infer<TItem>] : []
    })
  })
}

interface BooleanRestrictionField<TFeature extends PlatformFeatureMeta> {
  readonly kind: 'boolean-restriction'
  readonly writeSchema: z.ZodOptional<z.ZodBoolean>
  readonly readSchema: z.ZodBoolean
  readonly tolerantSchema: z.ZodType<boolean>
  readonly default: boolean
  readonly enforcement: PermissionGroupEnforcement
  readonly feature: TFeature
}

interface AllowlistField<TItem extends z.ZodType = z.ZodType> {
  readonly kind: 'allowlist'
  readonly writeSchema: z.ZodOptional<z.ZodNullable<z.ZodArray<TItem>>>
  readonly readSchema: z.ZodNullable<z.ZodArray<TItem>>
  readonly tolerantSchema: z.ZodType<z.infer<TItem>[] | null>
  readonly default: null
  readonly enforcement: PermissionGroupEnforcement
  readonly phrasing: AllowlistPhrasing
}

interface DenylistField<TItem extends z.ZodType = z.ZodType> {
  readonly kind: 'denylist'
  readonly writeSchema: z.ZodOptional<z.ZodArray<TItem>>
  readonly readSchema: z.ZodDefault<z.ZodArray<TItem>>
  readonly tolerantSchema: z.ZodType<z.infer<TItem>[]>
  readonly default: never[]
  readonly enforcement: PermissionGroupEnforcement
  readonly phrasing: string
}

/**
 * The structural shape every entry satisfies. Deliberately loose in its schema
 * members: a concrete `AllowlistField<ZodString>` is not reliably assignable to
 * `AllowlistField<ZodType>` through zod's internals, and widening the registry
 * to this type would erase the per-key output types the config depends on. It
 * exists for `satisfies`, never as an annotation.
 */
type PermissionGroupField = {
  readonly kind: 'boolean-restriction' | 'allowlist' | 'denylist' | 'preference' | 'grant'
  readonly writeSchema: z.ZodType
  readonly readSchema: z.ZodType
  readonly tolerantSchema: z.ZodType
  readonly default: unknown
  readonly enforcement: PermissionGroupEnforcement
}

function booleanRestriction<const TFeature extends PlatformFeatureMeta>(
  enforcement: PermissionGroupEnforcement,
  feature: TFeature
): BooleanRestrictionField<TFeature> {
  const schema = z.boolean().describe(feature.hint)
  return {
    kind: 'boolean-restriction',
    writeSchema: schema.optional(),
    readSchema: schema,
    tolerantSchema: schema.catch(false),
    default: false,
    enforcement,
    feature,
  }
}

function allowlist<TItem extends z.ZodType>(
  item: TItem,
  enforcement: PermissionGroupEnforcement,
  phrasing: AllowlistPhrasing
): AllowlistField<TItem> {
  const schema = z
    .array(item)
    .nullable()
    .describe(
      `${phrasing.limited.replace(/effectiveConfig\.\w+/g, 'this list')} Null permits every value; an empty list permits none.`
    )
  return {
    kind: 'allowlist',
    writeSchema: schema.optional(),
    readSchema: schema,
    tolerantSchema: tolerantArray(item, null),
    default: null,
    enforcement,
    phrasing,
  }
}

function denylist<TItem extends z.ZodType, TEnforcement extends PermissionGroupEnforcement>(
  item: TItem,
  enforcement: TEnforcement,
  phrasing: string
): DenylistField<TItem> & { readonly enforcement: TEnforcement } {
  const schema = z.array(item).describe(phrasing.replace(/effectiveConfig\.\w+/g, 'this list'))
  return {
    kind: 'denylist',
    writeSchema: schema.optional(),
    readSchema: schema.default([]),
    tolerantSchema: tolerantArray(item, [] as never[]),
    default: [],
    enforcement,
    phrasing,
  }
}

const invitationApprovalSchema = z
  .enum(['none', 'required'])
  .describe(
    'Whether a workspace admin who is not an organization owner or admin needs an organization admin to approve each person they add to a workspace. `required` turns each invitation of an organization member into a request in the organization queue.'
  )

const searchApiGrantSchema = z
  .boolean()
  .describe(
    'Whether people can use organization Search and the Assistant with their own API keys. Read only from the default group, where it covers every organization member; a grant gives it to named people. Off on the default group and in every grant, no one can.'
  )

const agentDefaultModelSchema = z
  .string()
  .trim()
  .min(1)
  .nullable()
  .describe('Default model for new Agent blocks. Null uses the platform default.')

/**
 * Every permission-group config key, in wire order.
 *
 * Declaration order here is the key order of `PermissionGroupConfig`, of both
 * zod schemas, and of every config JSON that crosses the API boundary. The
 * group editor's dirty check compares stringified configs, so reordering
 * entries is a breaking change.
 *
 * Adding a key here adds it to the write schema, the read schema, the type, the
 * defaults, the tolerant parser and — for a boolean — the admin editor. It does
 * not add enforcement: `enforcement` names how the key applies, and
 * `check:permission-group-enforcement` refuses a key that claims a capability
 * mechanism it does not have.
 */
export const PERMISSION_GROUP_FIELDS = {
  allowedIntegrations: allowlist(z.string(), 'executor', {
    limited: 'Integrations and blocks are limited to effectiveConfig.allowedIntegrations.',
    empty: 'No non-exempt integrations or blocks are allowed.',
  }),
  allowedModelProviders: allowlist(z.string(), 'executor', {
    limited: 'Model providers are limited to effectiveConfig.allowedModelProviders.',
    empty: 'No model providers are allowed.',
  }),
  deniedModels: denylist(
    z.string(),
    'executor',
    'Models listed in effectiveConfig.deniedModels are blocked.'
  ),
  deniedTools: denylist(
    z.string(),
    'executor',
    'Integration tools listed in effectiveConfig.deniedTools are blocked.'
  ),
  hideTraceSpans: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-trace-spans',
    label: 'Trace Spans',
    category: 'Logs',
    hint: 'Prevent members from seeing run inputs, outputs, and trace spans.',
  }),
  hideKnowledgeBaseTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-knowledge-base',
    label: 'Knowledge Base',
    category: 'Knowledge Base',
    hint: 'Prevent members from using knowledge bases.',
  }),
  hideTablesTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-tables',
    label: 'Tables',
    category: 'Tables',
    hint: 'Prevent members from using tables.',
  }),
  hideCopilot: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-copilot',
    label: 'Chat',
    category: 'Modules',
    hint: 'Prevent members from using Chat.',
  }),
  hideIntegrationsTab: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'hide-integrations',
    label: 'Integrations',
    category: 'Credentials & Access',
    hint: 'Prevent members from viewing, adding, or removing integrations.',
  }),
  hideSecretsTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-secrets',
    label: 'Secrets',
    category: 'Credentials & Access',
    hint: 'Prevent members from viewing, adding, or changing secrets.',
  }),
  hideApiKeysTab: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'hide-api-keys',
    label: 'API Keys',
    category: 'Credentials & Access',
    hint: 'Prevent members from managing workspace API keys. In the default group, also prevents creating personal API keys unless a grant allows it.',
  }),
  hideInboxTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-inbox',
    label: 'Sim Mailer',
    category: 'Modules',
    hint: 'Prevent members from using Sim Mailer.',
  }),
  hideFilesTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-files',
    label: 'Files',
    category: 'Files',
    hint: 'Prevent members from viewing, uploading, or downloading files.',
  }),
  disableMcpTools: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-mcp',
    label: 'MCP Tools',
    category: 'Tools',
    hint: 'Prevent agents from calling MCP tools.',
  }),
  disableCustomTools: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-custom-tools',
    label: 'Custom Tools',
    category: 'Tools',
    hint: 'Prevent agents from calling custom tools.',
  }),
  disableSkills: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-skills',
    label: 'Skills',
    category: 'Tools',
    hint: 'Prevent agents from loading skills.',
  }),
  disableInvitations: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-invitations',
    label: 'Invitations',
    category: 'Collaboration',
    hint: 'Prevent members from inviting people.',
  }),
  disablePublicApi: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-public-api',
    label: 'Public API',
    category: 'Deployment',
    hint: 'Prevent public API calls to deployed workflows.',
  }),
  disablePublicFileSharing: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-public-file-sharing',
    label: 'Public Sharing',
    category: 'Files',
    hint: 'Prevent members from sharing files publicly.',
  }),
  allowedFileShareAuthTypes: allowlist(shareAuthType, 'capability', {
    limited:
      'Public file-share authentication is limited to effectiveConfig.allowedFileShareAuthTypes.',
    empty: 'No public file-share authentication modes are allowed.',
  }),
  hideDeployApi: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-deploy-api',
    label: 'API Deployment',
    category: 'Deployment',
    hint: 'Prevent members from deploying workflows as APIs.',
  }),
  hideDeployMcp: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-deploy-mcp',
    label: 'MCP Server',
    category: 'Deployment',
    hint: 'Prevent members from deploying workflows as MCP servers.',
  }),
  hideDeployChatbot: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-deploy-chatbot',
    label: 'Chat Deployment',
    category: 'Deployment',
    hint: 'Prevent members from deploying workflows as chats.',
  }),
  allowedChatDeployAuthTypes: allowlist(shareAuthType, 'capability', {
    limited:
      'Chat deployment authentication is limited to effectiveConfig.allowedChatDeployAuthTypes.',
    empty: 'No chat deployment authentication modes are allowed.',
  }),
  /**
   * Appended rather than grouped with the other restrictions: declaration order
   * is the wire order, and moving an existing key would read as an unsaved
   * change in every open group editor.
   */
  disablePersonalApiKeys: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-personal-api-keys',
    label: 'Personal API Keys',
    category: 'Credentials & Access',
    hint: "Prevent members from using personal API keys in this group's workspaces.",
  }),
  disableLogExport: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-log-export',
    label: 'Log Export',
    category: 'Logs',
    hint: 'Prevent members from exporting logs.',
  }),
  hideCostInfo: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-cost-info',
    label: 'Execution Cost',
    category: 'Logs',
    hint: 'Prevent members from seeing cost and token usage.',
  }),
  disableKnowledgeBaseCreation: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-knowledge-base-creation',
    label: 'Knowledge Base Creation',
    category: 'Knowledge Base',
    hint: 'Prevent members from creating knowledge bases.',
  }),
  disableKnowledgeBaseFileUpload: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-knowledge-base-upload',
    label: 'Knowledge Base Uploads',
    category: 'Knowledge Base',
    hint: 'Prevent members from uploading documents to knowledge bases.',
  }),
  allowedKnowledgeConnectors: allowlist(z.string(), 'capability', {
    limited: 'Knowledge base connectors are limited to effectiveConfig.allowedKnowledgeConnectors.',
    empty: 'No knowledge base connectors are allowed.',
  }),
  disableTableCreation: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-table-creation',
    label: 'Table Creation',
    category: 'Tables',
    hint: 'Prevent members from creating tables.',
  }),
  disableTableExport: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-table-export',
    label: 'Table Export',
    category: 'Tables',
    hint: 'Prevent members from exporting tables.',
  }),
  disableBulkFileDownload: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-bulk-file-download',
    label: 'Bulk Download',
    category: 'Files',
    hint: 'Prevent members from downloading folders as archives.',
  }),
  disablePersonalCredentials: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-personal-credentials',
    label: 'Personal Credentials',
    category: 'Credentials & Access',
    hint: 'Prevent members from connecting personal credentials.',
  }),
  disableWorkspaceCreation: booleanRestriction('capability', {
    scope: 'organization',
    id: 'disable-workspace-creation',
    label: 'Workspace Creation',
    category: 'Collaboration',
    hint: 'Prevent members from creating workspaces.',
  }),
  hideOrgMemberDirectory: booleanRestriction('capability', {
    scope: 'organization',
    id: 'hide-org-member-directory',
    label: 'Member Directory',
    category: 'Collaboration',
    hint: "Prevent members from seeing the organization's member list.",
  }),
  disableCliAccess: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-cli-access',
    label: 'CLI Access',
    category: 'Credentials & Access',
    hint: 'Prevent members from signing in to the Sim CLI or using an existing sign-in.',
  }),
  disableWebhookTriggers: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-webhook-triggers',
    label: 'Generic Webhook Triggers',
    category: 'Deployment',
    hint: 'Prevent members from exposing workflows through generic webhook triggers.',
  }),
  disableToolAutoApproval: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-tool-auto-approval',
    label: 'Tool Auto-Approval',
    category: 'Tools',
    hint: 'Prevent members from skipping tool confirmations.',
  }),
  hideSandboxesTab: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'hide-sandboxes',
    label: 'Sandboxes',
    category: 'Modules',
    hint: 'Prevent members from viewing, creating, or changing sandboxes.',
  }),
  disableOAuthAppAccess: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-oauth-app-access',
    label: 'OAuth App Access',
    category: 'Credentials & Access',
    hint: "Prevent OAuth apps from accessing this group's workspaces.",
  }),
  disableKnowledgeBaseExport: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-knowledge-base-export',
    label: 'Knowledge Base Export',
    category: 'Knowledge Base',
    hint: 'Prevent members from exporting knowledge bases.',
  }),
  deniedPartialAccessProjectIssues: denylist(
    z.string().min(1).max(255),
    'capability',
    'Issues in the listed Projects are unavailable to teammates without access to every active environment.'
  ),
  defaultAgentModel: {
    kind: 'preference',
    writeSchema: agentDefaultModelSchema.optional(),
    readSchema: agentDefaultModelSchema.default(null),
    tolerantSchema: agentDefaultModelSchema.catch(null),
    default: null,
    enforcement: 'default',
  },
  deniedAccessRequests: denylist(
    z.string().min(1).max(1024),
    'request',
    'Access requests are unavailable for the listed canonical target keys when access is restricted.'
  ),
  disableComputerUse: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-computer-use',
    label: 'Computer Use',
    category: 'Tools',
    hint: "Prevent Chat from operating apps on members' Macs.",
  }),
  allowedOAuthApps: allowlist(oauthApp, 'capability', {
    limited:
      'OAuth apps are limited to those whose every callback matches an app or HTTPS origin in effectiveConfig.allowedOAuthApps. A loopback callback matches a command-line app by the name the client registered, and the Sim CLI by its client ID.',
    empty: 'No OAuth apps are allowed.',
  }),
  disableMeetingRecording: booleanRestriction('capability', {
    scope: 'organization',
    id: 'disable-meeting-recording',
    label: 'Meeting Notes',
    category: 'Modules',
    hint: 'Prevent members from recording meetings.',
    flag: 'meetings',
  }),
  /**
   * A denylist beside `allowedModelProviders` rather than members of it: an allowlist written
   * before a vendor could be named, or by a client that does not know it, would block the vendor.
   */
  deniedModelVendors: denylist(
    z.enum(MODEL_VENDOR_IDS),
    'executor',
    'Model vendors listed in effectiveConfig.deniedModelVendors are blocked.'
  ),
  /**
   * Turns a workspace admin's invitation into a request an organization admin approves per
   * person. The `invitations.workspace` capability reads it: a group that withholds invitations
   * still lets its workspace admins invite when each invitation becomes a request.
   */
  invitationApproval: {
    kind: 'preference',
    writeSchema: invitationApprovalSchema.optional(),
    readSchema: invitationApprovalSchema.default('none'),
    tolerantSchema: invitationApprovalSchema.catch('none'),
    default: 'none' as const,
    enforcement: 'request',
  },
  disableBrowserTelemetry: booleanRestriction('capability', {
    scope: 'organization',
    id: 'disable-browser-telemetry',
    label: 'Browser Telemetry',
    category: 'Privacy',
    hint: "Stop members' browsers from sending performance and error diagnostics to Sim.",
  }),
  /**
   * A grant rather than a restriction: off unless a group turns it on. Read by
   * `resolvePersonalKeyAccess` from the account-level config, so only the default group's
   * value and grants that apply everywhere count.
   */
  allowSearchApi: {
    kind: 'grant',
    writeSchema: searchApiGrantSchema.optional(),
    readSchema: searchApiGrantSchema.default(false),
    tolerantSchema: searchApiGrantSchema.catch(false),
    default: false as boolean,
    enforcement: 'grant',
  },
  disableBrowserSavedLogins: booleanRestriction('capability', {
    scope: 'workspace-or-organization',
    id: 'disable-browser-saved-logins',
    label: 'Agent Sign-In',
    category: 'Credentials & Access',
    hint: "Prevent Chat from filling logins members saved in Sim's desktop browser.",
  }),
  allowedSearchSources: allowlist(z.enum(LIVE_SEARCH_PROVIDER_IDS), 'capability', {
    limited:
      'Sim Search sources are limited to effectiveConfig.allowedSearchSources. Only the default group and grants that apply everywhere decide them.',
    empty: 'No Sim Search sources are allowed.',
  }),
} satisfies Record<string, PermissionGroupField>

export type PermissionGroupFields = typeof PERMISSION_GROUP_FIELDS
export type PermissionGroupConfigKey = keyof PermissionGroupFields

const ORGANIZATION_LEVEL_KEYS: ReadonlySet<PermissionGroupConfigKey> = new Set([
  'allowSearchApi',
  'allowedSearchSources',
])

/**
 * Whether only the default group and grants that apply everywhere decide `key`, inside a workspace
 * too. Features declare it as their `scope`; no other kind of field has one. OAuth apps are not one:
 * a workspace's own group limits them there as well.
 */
export function isOrganizationLevelKey(key: PermissionGroupConfigKey): boolean {
  const field = PERMISSION_GROUP_FIELDS[key]
  return 'feature' in field
    ? field.feature.scope === 'organization'
    : ORGANIZATION_LEVEL_KEYS.has(key)
}

/** Whether two values of one setting are the same. A list's order does not count. */
export function sameSetting(before: unknown, after: unknown): boolean {
  if (!Array.isArray(before) || !Array.isArray(after)) return before === after
  const members = new Set(before)
  const others = new Set(after)
  return members.size === others.size && [...members].every((member) => others.has(member))
}

export type PermissionGroupRestrictionKey = {
  [K in PermissionGroupConfigKey]: PermissionGroupFields[K]['enforcement'] extends
    'default' | 'request' | 'grant'
    ? never
    : K
}[PermissionGroupConfigKey]

/** Restriction fields that access-request approvals may change. */
export const PERMISSION_GROUP_RESTRICTION_KEYS = (
  Object.keys(PERMISSION_GROUP_FIELDS) as PermissionGroupConfigKey[]
).filter(
  (key): key is PermissionGroupRestrictionKey =>
    PERMISSION_GROUP_FIELDS[key].enforcement !== 'default' &&
    PERMISSION_GROUP_FIELDS[key].enforcement !== 'request' &&
    PERMISSION_GROUP_FIELDS[key].enforcement !== 'grant'
)

type DerivedPermissionGroupConfig = {
  [K in PermissionGroupConfigKey]: z.infer<PermissionGroupFields[K]['readSchema']>
}

/**
 * The effective permission-group configuration.
 *
 * Declared as an interface over the derived shape so it keeps a stable name in
 * errors and hovers rather than expanding to a mapped type at every use site.
 */
export interface PermissionGroupConfig extends DerivedPermissionGroupConfig {}

/** The per-field properties that each project into one whole-config shape. */
type FieldProjection = 'writeSchema' | 'readSchema' | 'tolerantSchema' | 'default'

/**
 * Collects one property from every field, preserving declaration order.
 *
 * `Object.fromEntries` widens to an index signature, so the result is asserted
 * back to the mapped type. The assertion is safe by construction — the value at
 * each key is that key's own entry read at a fixed property — but TypeScript
 * cannot follow that correspondence through a union of field kinds, so it is
 * stated once here rather than at each of the four shapes.
 */
function collectFieldProperty<P extends FieldProjection>(
  property: P
): { [K in PermissionGroupConfigKey]: PermissionGroupFields[K][P] } {
  const entries = Object.entries(PERMISSION_GROUP_FIELDS).map(([key, field]) => [
    key,
    field[property],
  ])
  return Object.fromEntries(entries) as {
    [K in PermissionGroupConfigKey]: PermissionGroupFields[K][P]
  }
}

/** The PATCH shape: every key optional, so a partial config is a legal write. */
export const permissionGroupWriteShape = collectFieldProperty('writeSchema')

/**
 * The config a create or update body may carry: every key optional, so a caller
 * patches only what it means to change. The route merges the result over the
 * group's stored config, which is what heals a row written before a key
 * existed.
 */
export const permissionGroupConfigSchema = z.object(permissionGroupWriteShape)

/** The wire shape: every key present, denylists defaulted. */
export const permissionGroupReadShape = collectFieldProperty('readSchema')

/** The keys of features still behind a feature flag, which the public API does not name. */
type UnreleasedConfigKey = {
  [K in PermissionGroupConfigKey]: PermissionGroupFields[K] extends {
    feature: { flag: FeatureFlagName }
  }
    ? K
    : never
}[PermissionGroupConfigKey]

export function isReleasedConfigKey(key: PermissionGroupConfigKey): boolean {
  const field = PERMISSION_GROUP_FIELDS[key]
  return !('feature' in field && 'flag' in field.feature)
}

/**
 * A config shape as the public API has it. Typed by {@link UnreleasedConfigKey} and filtered by
 * {@link isReleasedConfigKey}, which read the same property.
 */
function releasedShape<S extends Record<PermissionGroupConfigKey, z.ZodType>>(
  shape: S
): Omit<S, UnreleasedConfigKey> {
  const entries = Object.entries(shape).filter(([key]) =>
    isReleasedConfigKey(key as PermissionGroupConfigKey)
  )
  return Object.fromEntries(entries) as Omit<S, UnreleasedConfigKey>
}

export const releasedPermissionGroupWriteShape = releasedShape(permissionGroupWriteShape)
export const releasedPermissionGroupReadShape = releasedShape(permissionGroupReadShape)

const tolerantConfigSchema = z.object(collectFieldProperty('tolerantSchema'))

/**
 * The unrestricted config: allowlists `null` (everything permitted), denylists
 * empty, restrictions off. Assigned rather than asserted, so each field's
 * declared default has to actually satisfy that key's config type.
 */
export const DEFAULT_PERMISSION_GROUP_CONFIG: PermissionGroupConfig =
  collectFieldProperty('default')

/**
 * Coerces an untrusted stored config into a complete, well-typed one.
 *
 * Never throws: every field is total, and the guard covers the shapes a `jsonb`
 * column can hold that `z.object()` refuses. `Array.isArray` is load-bearing —
 * `typeof [] === 'object'`, so an array-valued column would otherwise reach
 * `.parse` and throw where it used to coerce to defaults.
 */
export function parsePermissionGroupConfig(config: unknown): PermissionGroupConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return DEFAULT_PERMISSION_GROUP_CONFIG
  }
  return tolerantConfigSchema.parse(config)
}

/**
 * Compile-time proof that deriving the config from the registry did not widen
 * it. Every consumer reads these keys expecting a precise type, and a zod
 * generic that degraded to `unknown` would be invisible at runtime — the values
 * would still be right, so no test would fail, while every call site quietly
 * lost its narrowing. Declared here rather than in a `.test.ts` because
 * type-check excludes test files.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

/**
 * Fails to compile unless `T` is exactly `true`, which is what makes the aliases
 * below load-bearing. The constraint is checked where each alias is declared;
 * they are exported only so the unused-variable lint treats them as live.
 * Nothing imports them, and deleting one deletes the proof.
 */
type Assert<T extends true> = T

export type AssertsAllowlistStaysPrecise = Assert<
  Exact<PermissionGroupConfig['allowedIntegrations'], string[] | null>
>
export type AssertsDenylistStaysPrecise = Assert<
  Exact<PermissionGroupConfig['deniedTools'], string[]>
>
export type AssertsRestrictionStaysPrecise = Assert<
  Exact<PermissionGroupConfig['hideCopilot'], boolean>
>
export type AssertsAuthTypesStayPrecise = Assert<
  Exact<
    PermissionGroupConfig['allowedFileShareAuthTypes'],
    (typeof FILE_SHARE_AUTH_TYPES)[number][] | null
  >
>
export type AssertsParserReturnsTheConfig = Assert<
  Exact<z.output<typeof tolerantConfigSchema>, PermissionGroupConfig>
>
