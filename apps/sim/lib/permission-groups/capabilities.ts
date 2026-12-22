import type { ForbiddenDetailCode } from '@/lib/core/application/forbidden'
import { isLiveSearchProviderId } from '@/lib/knowledge/search/live-provider-catalog'
import { PermissionGroupCapabilityError } from '@/lib/permission-groups/capability-error'
import type {
  PermissionGroupConfig,
  PermissionGroupConfigKey,
} from '@/lib/permission-groups/fields'
import {
  isOAuthRedirectAllowed,
  type OAuthClientCallback,
} from '@/lib/permission-groups/oauth-apps'

/**
 * Every capability a permission group can withhold.
 *
 * Domain-shaped, because the declaration site is an operation
 * (`tables.rows.create`) while the config is surface-shaped (`hideTablesTab`).
 * {@link CAPABILITY_RULES} is the only place the two vocabularies meet — without
 * it every domain's operations module would restate a config key, and the
 * mapping would drift the first time one was renamed.
 *
 * A closed union rather than a predicate on the operation: operations are
 * frozen policy data, and a closure cannot be logged, compared, or read by
 * `check:permission-group-enforcement`. Fifty table operations naming one
 * capability is fifty identical strings, not fifty identical functions.
 */
export const CAPABILITY_IDS = [
  'knowledge.use',
  'tables.use',
  'files.use',
  'inbox.use',
  'copilot.use',
  'secrets.manage',
  'api_keys.manage',
  'integrations.manage',
  'deploy.api',
  'deploy.mcp',
  'deploy.chat',
  'deploy.chat.auth_mode',
  'file_share.publish',
  'file_share.auth_mode',
  'public_api.use',
  'invitations.send',
  'mcp_tools.use',
  'custom_tools.use',
  'skills.use',
  'logs.trace_spans',
  'personal_api_key.use',
  'logs.export',
  'logs.cost',
  'knowledge.create',
  'knowledge.upload',
  'knowledge.connectors',
  'tables.create',
  'tables.export',
  'files.bulk_download',
  'credentials.personal',
  'workspace.create',
  'organization.member_directory',
  'cli.use',
  'oauth_apps.use',
  'triggers.webhook',
  'copilot.tool_auto_approval',
  'sandboxes.use',
  'knowledge.export',
  'project_issues.use',
  'computer_use.use',
  'oauth_apps.client',
  'meetings.record',
  'invitations.workspace',
  'telemetry.browser',
  'browser.saved_logins',
  'search.sources',
] as const

export type PermissionGroupCapability = (typeof CAPABILITY_IDS)[number]

interface CapabilityRuleBase {
  /** The config keys this rule reads, so the audit can prove a key is enforced. */
  readonly configKeys: readonly PermissionGroupConfigKey[]
  readonly detailCode: ForbiddenDetailCode
  /**
   * The subject of the shared refusal sentence — `<describe> is not available
   * under your organization's permission group` — so it is written as a
   * singular noun or gerund phrase that agrees with the verb.
   */
  readonly describe: string
}

/**
 * Decidable from the config alone, so the authorization funnel can apply it
 * knowing only the principal, the workspace, and the operation.
 */
export interface StaticCapabilityRule extends CapabilityRuleBase {
  readonly kind: 'static'
  deniedBy(config: PermissionGroupConfig): boolean
}

/**
 * Needs a value only the request carries. The funnel never sees request input,
 * and widening the authorization context to carry it would reach every use case
 * for the sake of two keys, so these are asserted from inside `execute` and held
 * to account by the audit's annotation rule instead. They are not valid as an
 * operation's declared capability.
 */
export interface ParameterizedCapabilityRule<TParameter = unknown> extends CapabilityRuleBase {
  readonly kind: 'parameterized'
  deniedBy(config: PermissionGroupConfig, parameter: TParameter): boolean
}

export type CapabilityRule = StaticCapabilityRule | ParameterizedCapabilityRule

/**
 * The one sentence every capability refusal uses, wherever it is raised.
 *
 * Shared so the funnel, a raw route gating inline, and a parameterized rule
 * asserted from a use case cannot word the same refusal three ways. Each rule's
 * `describe` is written to read as this sentence's subject.
 */
export function capabilityRefusal(capability: PermissionGroupCapability): string {
  return `${CAPABILITY_RULES[capability].describe} is not available under your organization's permission group`
}

/**
 * {@link capabilityRefusal} as the error the surfaces project, for a caller
 * that must hold the refusal before raising it.
 */
export function capabilityRefusalError(
  capability: PermissionGroupCapability
): PermissionGroupCapabilityError {
  return new PermissionGroupCapabilityError(
    capability,
    CAPABILITY_RULES[capability].detailCode,
    capabilityRefusal(capability)
  )
}

/**
 * Throws {@link capabilityRefusal} as the error the surfaces project.
 *
 * Accepts any capability, static or parameterized, because a parameterized one
 * is refused from a call site rather than by the funnel and still has to read
 * identically.
 */
export function refuseCapability(capability: PermissionGroupCapability): never {
  throw capabilityRefusalError(capability)
}

/** An allowlist denies a member when it is set and does not name it; `null` names everything. */
export function allowlistDenies(allowed: readonly string[] | null, member: string): boolean {
  return allowed !== null && !allowed.includes(member)
}

/**
 * What each capability means in terms of the stored config.
 *
 * `satisfies` rather than an annotation, so adding a capability still fails to
 * compile until it is given a rule while each entry keeps its own `kind`.
 * Annotating would widen every entry to `CapabilityRule`, and
 * {@link StaticPermissionGroupCapability} would then resolve to `never`,
 * silently rejecting every capability an operation tried to declare.
 */
export const CAPABILITY_RULES = {
  'knowledge.use': {
    kind: 'static',
    configKeys: ['hideKnowledgeBaseTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The Knowledge Base module',
    deniedBy: (config) => config.hideKnowledgeBaseTab,
  },
  'tables.use': {
    kind: 'static',
    configKeys: ['hideTablesTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The Tables module',
    deniedBy: (config) => config.hideTablesTab,
  },
  'files.use': {
    kind: 'static',
    configKeys: ['hideFilesTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The Files module',
    deniedBy: (config) => config.hideFilesTab,
  },
  'inbox.use': {
    kind: 'static',
    configKeys: ['hideInboxTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The inbox',
    deniedBy: (config) => config.hideInboxTab,
  },
  'copilot.use': {
    kind: 'static',
    configKeys: ['hideCopilot'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Chat',
    deniedBy: (config) => config.hideCopilot,
  },
  'secrets.manage': {
    kind: 'static',
    configKeys: ['hideSecretsTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Managing secrets',
    deniedBy: (config) => config.hideSecretsTab,
  },
  'api_keys.manage': {
    kind: 'static',
    configKeys: ['hideApiKeysTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Managing API keys',
    deniedBy: (config) => config.hideApiKeysTab,
  },
  'integrations.manage': {
    kind: 'static',
    configKeys: ['hideIntegrationsTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Managing integrations',
    deniedBy: (config) => config.hideIntegrationsTab,
  },
  'deploy.api': {
    kind: 'static',
    configKeys: ['hideDeployApi'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'API deployment',
    deniedBy: (config) => config.hideDeployApi,
  },
  'deploy.mcp': {
    kind: 'static',
    configKeys: ['hideDeployMcp'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'MCP server deployment',
    deniedBy: (config) => config.hideDeployMcp,
  },
  'deploy.chat': {
    kind: 'static',
    configKeys: ['hideDeployChatbot'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Chat deployment',
    deniedBy: (config) => config.hideDeployChatbot,
  },
  'deploy.chat.auth_mode': {
    kind: 'parameterized',
    configKeys: ['allowedChatDeployAuthTypes'],
    detailCode: 'CHAT_AUTH_MODE_NOT_PERMITTED',
    describe: 'This chat authentication mode',
    deniedBy: (config: PermissionGroupConfig, mode: string) =>
      allowlistDenies(config.allowedChatDeployAuthTypes, mode),
  },
  'file_share.publish': {
    kind: 'static',
    configKeys: ['disablePublicFileSharing'],
    detailCode: 'PUBLIC_SHARING_NOT_ALLOWED',
    describe: 'Public file sharing',
    deniedBy: (config) => config.disablePublicFileSharing,
  },
  'file_share.auth_mode': {
    kind: 'parameterized',
    configKeys: ['allowedFileShareAuthTypes'],
    detailCode: 'PUBLIC_SHARING_NOT_ALLOWED',
    describe: 'This file-share authentication mode',
    deniedBy: (config: PermissionGroupConfig, mode: string) =>
      allowlistDenies(config.allowedFileShareAuthTypes, mode),
  },
  'public_api.use': {
    kind: 'static',
    configKeys: ['disablePublicApi'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Public API access',
    deniedBy: (config) => config.disablePublicApi,
  },
  'invitations.send': {
    kind: 'static',
    configKeys: ['disableInvitations'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Sending invitations',
    deniedBy: (config) => config.disableInvitations,
  },
  /**
   * Inviting people to a workspace, which a group requiring invitation approval still allows
   * while withholding invitations: each invitation then becomes a request an organization admin
   * approves. Organization-level invitations stay on `invitations.send`.
   */
  'invitations.workspace': {
    kind: 'static',
    configKeys: ['disableInvitations', 'invitationApproval'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Sending workspace invitations',
    deniedBy: (config) => config.invitationApproval !== 'required' && config.disableInvitations,
  },
  'mcp_tools.use': {
    kind: 'static',
    configKeys: ['disableMcpTools'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Calling MCP tools',
    deniedBy: (config) => config.disableMcpTools,
  },
  'custom_tools.use': {
    kind: 'static',
    configKeys: ['disableCustomTools'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Calling custom tools',
    deniedBy: (config) => config.disableCustomTools,
  },
  'skills.use': {
    kind: 'static',
    configKeys: ['disableSkills'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Loading skills',
    deniedBy: (config) => config.disableSkills,
  },
  'logs.trace_spans': {
    kind: 'static',
    configKeys: ['hideTraceSpans'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The per-block execution trace',
    deniedBy: (config) => config.hideTraceSpans,
  },
  /**
   * Not declarable on an operation: it refuses a *principal kind* rather than a
   * capability of the resource, so it applies to every operation a personal key
   * could reach. Asserted in the authorization funnel's personal-key branch.
   */
  'personal_api_key.use': {
    kind: 'static',
    configKeys: ['disablePersonalApiKeys'],
    detailCode: 'PERSONAL_API_KEYS_DISABLED',
    describe: 'Using a personal API key',
    deniedBy: (config) => config.disablePersonalApiKeys,
  },
  'logs.export': {
    kind: 'static',
    configKeys: ['disableLogExport'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Exporting execution logs',
    deniedBy: (config) => config.disableLogExport,
  },
  'logs.cost': {
    kind: 'static',
    configKeys: ['hideCostInfo'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Execution cost',
    deniedBy: (config) => config.hideCostInfo,
  },
  /**
   * Also reads `hideKnowledgeBaseTab`, because an operation declares exactly one
   * capability: moving knowledge-base creation off `knowledge.use` would
   * otherwise let a group that withheld the whole module still create one
   * through the API. The narrower capability has to subsume the broader.
   */
  'knowledge.create': {
    kind: 'static',
    configKeys: ['disableKnowledgeBaseCreation', 'hideKnowledgeBaseTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Creating a knowledge base',
    deniedBy: (config) => config.disableKnowledgeBaseCreation || config.hideKnowledgeBaseTab,
  },
  /** Subsumes `knowledge.use` for the same reason as `knowledge.create`. */
  'knowledge.upload': {
    kind: 'static',
    configKeys: ['disableKnowledgeBaseFileUpload', 'hideKnowledgeBaseTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Uploading documents to a knowledge base',
    deniedBy: (config) => config.disableKnowledgeBaseFileUpload || config.hideKnowledgeBaseTab,
  },
  /**
   * Parameterized on the connector id, because the decision is which source a
   * member may sync — a connector pulls a whole external corpus into the
   * workspace, and an organization that sanctions Drive rarely sanctions every
   * one of the other sixty.
   */
  'knowledge.connectors': {
    kind: 'parameterized',
    configKeys: ['allowedKnowledgeConnectors'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'This knowledge base connector',
    deniedBy: (config: PermissionGroupConfig, connectorType: string) =>
      allowlistDenies(config.allowedKnowledgeConnectors, connectorType),
  },
  /**
   * Also reads `hideTablesTab`, for the reason `knowledge.create` does: an
   * operation declares exactly one capability, so the narrower one replacing the
   * broader one on `tables.create` would otherwise let a group that withholds
   * the whole module still create tables through the API.
   */
  'tables.create': {
    kind: 'static',
    configKeys: ['disableTableCreation', 'hideTablesTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Creating a table',
    deniedBy: (config) => config.disableTableCreation || config.hideTablesTab,
  },
  /** Subsumes `tables.use` for the same reason as `tables.create`. */
  'tables.export': {
    kind: 'static',
    configKeys: ['disableTableExport', 'hideTablesTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Exporting a table',
    deniedBy: (config) => config.disableTableExport || config.hideTablesTab,
  },
  'files.bulk_download': {
    kind: 'static',
    configKeys: ['disableBulkFileDownload'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Downloading files in bulk',
    deniedBy: (config) => config.disableBulkFileDownload,
  },
  'credentials.personal': {
    kind: 'static',
    configKeys: ['disablePersonalCredentials'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Connecting personal credentials',
    deniedBy: (config) => config.disablePersonalCredentials,
  },
  'workspace.create': {
    kind: 'static',
    configKeys: ['disableWorkspaceCreation'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Creating a workspace',
    deniedBy: (config) => config.disableWorkspaceCreation,
  },
  'organization.member_directory': {
    kind: 'static',
    configKeys: ['hideOrgMemberDirectory'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The organization member directory',
    deniedBy: (config) => config.hideOrgMemberDirectory,
  },
  'meetings.record': {
    kind: 'static',
    configKeys: ['disableMeetingRecording'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Recording a meeting',
    deniedBy: (config) => config.disableMeetingRecording,
  },
  /** Subsumes `copilot.use`: only Chat fills a saved login. */
  'browser.saved_logins': {
    kind: 'static',
    configKeys: ['disableBrowserSavedLogins', 'hideCopilot'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Agent sign-in with saved logins',
    deniedBy: (config) => config.disableBrowserSavedLogins || config.hideCopilot,
  },
  'telemetry.browser': {
    kind: 'static',
    configKeys: ['disableBrowserTelemetry'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Browser telemetry',
    deniedBy: (config) => config.disableBrowserTelemetry,
  },
  'oauth_apps.use': {
    kind: 'static',
    configKeys: ['disableOAuthAppAccess'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'OAuth app access',
    deniedBy: (config) => config.disableOAuthAppAccess,
  },
  'cli.use': {
    kind: 'static',
    configKeys: ['disableCliAccess'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'CLI access',
    deniedBy: (config) => config.disableCliAccess,
  },
  'triggers.webhook': {
    kind: 'static',
    configKeys: ['disableWebhookTriggers'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Creating a generic webhook trigger',
    deniedBy: (config) => config.disableWebhookTriggers,
  },
  'copilot.tool_auto_approval': {
    kind: 'static',
    configKeys: ['disableToolAutoApproval'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Silencing a tool confirmation',
    deniedBy: (config) => config.disableToolAutoApproval,
  },
  'sandboxes.use': {
    kind: 'static',
    configKeys: ['hideSandboxesTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'The Sandboxes module',
    deniedBy: (config) => config.hideSandboxesTab,
  },
  /** Subsumes `knowledge.use` for the same reason as `knowledge.create`. */
  'knowledge.export': {
    kind: 'static',
    configKeys: ['disableKnowledgeBaseExport', 'hideKnowledgeBaseTab'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Exporting a knowledge base',
    deniedBy: (config) => config.disableKnowledgeBaseExport || config.hideKnowledgeBaseTab,
  },
  'project_issues.use': {
    kind: 'parameterized',
    configKeys: ['deniedPartialAccessProjectIssues'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Project Issues access',
    deniedBy: (config: PermissionGroupConfig, projectId: string) =>
      config.deniedPartialAccessProjectIssues.includes(projectId),
  },
  /** Subsumes `copilot.use`: only Chat issues computer actions. */
  'computer_use.use': {
    kind: 'static',
    configKeys: ['disableComputerUse', 'hideCopilot'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Computer use',
    deniedBy: (config) => config.disableComputerUse || config.hideCopilot,
  },
  /**
   * Decided per callback the app registered, with its client id and the name
   * it registered, which tell loopback callbacks apart. Nothing records which callback a grant
   * used, so an app passes only when all of them pass: an app listing an allowed
   * origin beside a loopback callback is refused unless the list also allows
   * that loopback callback by the app's name.
   */
  'oauth_apps.client': {
    kind: 'parameterized',
    configKeys: ['allowedOAuthApps'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'This OAuth app',
    deniedBy: (config: PermissionGroupConfig, callback: OAuthClientCallback) =>
      config.allowedOAuthApps !== null &&
      !isOAuthRedirectAllowed(config.allowedOAuthApps, callback),
  },
  /**
   * Decided per source. An indexed-only connector is not in the catalog the list and grants name,
   * so nothing could ever allow it again: the organization's approval alone decides those.
   */
  'search.sources': {
    kind: 'parameterized',
    configKeys: ['allowedSearchSources'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'This Sim Search source',
    deniedBy: (config: PermissionGroupConfig, source: string) =>
      allowlistDenies(config.allowedSearchSources, source) && isLiveSearchProviderId(source),
  },
} satisfies { readonly [K in PermissionGroupCapability]: CapabilityRule }

/**
 * The capabilities an operation may declare — the static ones. A parameterized
 * rule needs a request value the funnel cannot see, so naming one on an
 * operation would silently never fire.
 */
export type StaticPermissionGroupCapability = {
  [K in PermissionGroupCapability]: (typeof CAPABILITY_RULES)[K] extends StaticCapabilityRule
    ? K
    : never
}[PermissionGroupCapability]

/** The request value a parameterized capability is decided on; a static one takes none. */
type CapabilityParameter<C extends PermissionGroupCapability> =
  C extends StaticPermissionGroupCapability
    ? []
    : [parameter: Parameters<(typeof CAPABILITY_RULES)[C]['deniedBy']>[1]]

/**
 * The one way to ask whether a permission group withholds a capability.
 *
 * The authorization funnel decides from the operation alone, which is right when
 * the capability describes the whole operation. Everything else asks here: a
 * decision that depends on request input, a raw route that predates the
 * operation boundary, an organization-level action with no workspace, and a page
 * deciding whether to offer the action at all. The decision always reads
 * {@link CAPABILITY_RULES} rather than a config key spelled out at a call site,
 * where a renamed key would silently stop denying anything.
 */
export function capabilityDeniedBy<C extends PermissionGroupCapability>(
  capability: C,
  config: PermissionGroupConfig | null,
  ...[parameter]: CapabilityParameter<C>
): boolean {
  if (!config) return false
  const rule: CapabilityRule = CAPABILITY_RULES[capability]
  if (rule.kind === 'static') return rule.deniedBy(config)
  return parameter === undefined || rule.deniedBy(config, parameter)
}

/** Decides whether the viewer's permission group allows a capability. */
export type IsCapabilityAllowed = <C extends PermissionGroupCapability>(
  capability: C,
  ...parameter: CapabilityParameter<C>
) => boolean

/** The capability gate for one resolved config, for a page choosing what to offer. */
export function createCapabilityGate(config: PermissionGroupConfig | null): IsCapabilityAllowed {
  return (capability, ...parameter) => !capabilityDeniedBy(capability, config, ...parameter)
}

/**
 * Proof that the static/parameterized split resolves.
 *
 * `StaticPermissionGroupCapability` reads each rule's own `kind`, so annotating
 * {@link CAPABILITY_RULES} instead of using `satisfies` would widen every entry
 * and collapse this type to `never` — at which point no operation could declare
 * any capability and every gate would silently never fire. Nothing at runtime
 * would look wrong, so it is asserted here.
 *
 * The constraint on {@link Assert} is checked where each alias below is
 * declared. They are exported only so the unused-variable lint treats them as
 * live; nothing imports them, and deleting one deletes the proof.
 */
type Assert<T extends true> = T

export type AssertsStaticCapabilityResolves = Assert<
  'tables.use' extends StaticPermissionGroupCapability ? true : false
>
export type AssertsParameterizedCapabilityIsExcluded = Assert<
  'deploy.chat.auth_mode' extends StaticPermissionGroupCapability ? false : true
>
