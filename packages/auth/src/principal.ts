import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'

export type Principal =
  | AdminPrincipal
  | SessionPrincipal
  | PersonalApiKeyPrincipal
  | OAuthAccessTokenPrincipal
  | WorkspaceApiKeyPrincipal
  | DelegatedPrincipal
  | ResourceDelegatedPrincipal
  | OrganizationDelegatedPrincipal
  | SystemPrincipal
  | CredentialGroupEnrollmentPrincipal
  | ScimConnectionPrincipal
  | OrganizationApiKeyPrincipal
  | SlackInstallationPrincipal
  | SlackAppPrincipal

/** Platform administration access, separate from workspace ownership. */
type AdminCredentialAccess = 'read' | 'write'

/** Authenticated platform operator or service, never a fabricated human identity. */
export interface AdminPrincipal {
  kind: 'admin'
  credential:
    { kind: 'environment'; humanEmail?: string } | { kind: 'service'; credentialId: string }
  access: AdminCredentialAccess
}

/** Verified app-wide ingress authority; installation lookup grants no human access. */
interface SlackAppPrincipal {
  kind: 'slack_app'
  appId: string
  appRevision: string
  receivedAt: Date
}

/** Authority from a verified Slack request; it grants no human or workspace access. */
export interface SlackInstallationPrincipal {
  kind: 'slack_installation'
  credentialId: string
  credentialVersion: string
  appId: string
  teamId: string
  eventId: string
  receivedAt: Date
}

export interface SessionPrincipal {
  kind: 'session'
  userId: string
  sessionId: string
}

/**
 * What an API key may do. A `read` key is held to the operations the `api:read`
 * OAuth scope reaches and refused everything else, including any operation
 * that declares no scope at all.
 */
export type ApiKeyAccess = 'read' | 'write'

export interface PersonalApiKeyPrincipal {
  kind: 'personal_api_key'
  userId: string
  keyId: string
  access: ApiKeyAccess
  /** Absent on a principal restored from a workflow run: the General API at `access`, nothing else. */
  scopes?: readonly PersonalApiKeyScope[]
  /** Admission-time display metadata for the audit trail; never grants authority. */
  keyName?: string
}

/**
 * A person acting through an OAuth access token a registered client obtained
 * with their consent. The same authorization class as a personal API key — a
 * human subject, governed by their permission group's OAuth app settings and by
 * the workspace's personal-key setting — narrowed by `scopes` and bounded by
 * `expiresAt`.
 */
export interface OAuthAccessTokenPrincipal {
  kind: 'oauth_access_token'
  userId: string
  clientId: string
  /** Admission-time display metadata only; never grants authority or enters workflow payloads. */
  clientName?: string
  /** The `oauth_access_token` row id, never the token itself. */
  tokenId: string
  scopes: readonly string[]
  expiresAt: Date
}

export interface WorkspaceApiKeyPrincipal {
  kind: 'workspace_api_key'
  workspaceId: string
  keyId: string
  access: ApiKeyAccess
}

/** Operations a SCIM bearer credential may perform. Mirrors `ScimScope` in the schema. */
export type ScimCredentialScope = 'users:read' | 'users:write' | 'groups:read' | 'groups:write'

/**
 * An organization's identity provider, authenticated by a SCIM bearer credential.
 *
 * It represents no human: a directory synchronizes on its own schedule, so
 * attributing its writes to whoever last configured the connection would put a
 * name on the audit trail that did not perform the change. The organization is
 * carried by the credential rather than by the request, which is what keeps one
 * tenant's directory from addressing another tenant's users.
 */
export interface ScimConnectionPrincipal {
  kind: 'scim_connection'
  organizationId: string
  connectionId: string
  credentialId: string
  scopes: readonly ScimCredentialScope[]
}

/**
 * An organization's automation, authenticated by a key the organization owns.
 *
 * Like {@link ScimConnectionPrincipal} it represents no human, so it outlives
 * the administrator who created it and never borrows anyone's grants: it reaches
 * only operations that admit it, within its own organization and `scopes`.
 * `keyName` is admission-time display metadata for the audit trail; it never
 * grants authority.
 */
export interface OrganizationApiKeyPrincipal {
  kind: 'organization_api_key'
  organizationId: string
  keyId: string
  keyName: string
  scopes: readonly OrganizationApiKeyScope[]
}

export interface ExternalUserSubject {
  kind: 'external_user'
  provider: string
  tenantId: string
  subjectId: string
}

/** Email address proven by a deployment's OTP or SSO authentication gate. */
interface AuthenticatedEmailSubject {
  kind: 'authenticated_email'
  email: string
}

interface ActorlessSystemPrincipal {
  kind: 'system'
  serviceId: 'public_api' | 'schedule' | 'internal' | 'table'
  workspaceId: string
  workflowId: string
}

interface ChatSystemPrincipal {
  kind: 'system'
  serviceId: 'chat'
  workspaceId: string
  workflowId: string
  subject?: AuthenticatedEmailSubject
}

export interface WebhookSystemPrincipal {
  kind: 'system'
  serviceId: 'webhook'
  workspaceId: string
  workflowId: string
  webhookId: string
  provider: string
  subject?: ExternalUserSubject
}

type SystemPrincipal = ActorlessSystemPrincipal | ChatSystemPrincipal | WebhookSystemPrincipal

interface DelegatedPrincipalBase {
  kind: 'delegated'
  workspaceId: string
  delegationId: string
  audience: string
  issuedAt: Date
  expiresAt: Date
  resourceScope?: {
    fileId?: string
    tableId?: string
    chatId?: string
    executionId?: string
    credentialId?: string
    credentialGroupId?: string
    mcpServerId?: string
    mcpBlockId?: string
  }
}

/**
 * Whether the Chat turn a Copilot principal was minted for is its subject's own request, so the
 * subject's access grants count. False for a stand-in turn: one a schedule, webhook, workspace API
 * key, public chat or unattributed message started under someone's identity.
 */
interface CopilotTurnAuthority {
  userIsActing: boolean
}

export type SubjectDelegatedPrincipal = DelegatedPrincipalBase & { subjectUserId: string } & (
    ({ serviceId: 'copilot' } & CopilotTurnAuthority) | { serviceId: 'realtime' }
  )

interface WorkflowExecutionDelegationContext {
  kind: 'workflow_execution'
  workflowId: string
  executionId?: string
  principal?: WorkflowExecutionPrincipal
  currentWorkflow?: WorkflowExecutionAuthority
  /**
   * The trusted Sim user ID legacy executor routes ran as before principal wiring.
   *
   * This is compatibility policy, not the authenticated subject: workspace
   * authorization and audit identity continue to use the principal itself.
   */
  compatibilityActor?: {
    kind: 'legacy_execution_user'
    userId: string
  }
  /**
   * The person the run's own group gates decide about, `null` for an actorless run, and whether
   * their access grants count, as the run resolved them. Bound from the run's trusted in-process
   * context, or from the signed delegation token the executor minted for one hop; never from a
   * stored payload. Without it (a token minted before the claim, or a binding outside a run's tool
   * loop) the run is decided about its actor, counting grants only when the principal that
   * started the run is that person, and refused when it has no actor: never left ungated.
   */
  governedSubject?: ExecutorGovernedSubject
}

/** {@link WorkflowExecutionDelegationContext.governedSubject}. */
export interface ExecutorGovernedSubject {
  userId: string | null
  holdsGrants: boolean
}

export type WorkflowExecutionAuthority =
  | { workflowId: string; mode: 'draft' }
  | { workflowId: string; mode: 'deployment'; deploymentVersionId: string }

export interface WorkflowExecutionDelegatedPrincipal extends DelegatedPrincipalBase {
  serviceId: 'executor'
  subjectUserId?: string
  delegationContext?: WorkflowExecutionDelegationContext
}

export type BoundWorkflowExecutionDelegatedPrincipal = WorkflowExecutionDelegatedPrincipal & {
  delegationContext: WorkflowExecutionDelegationContext
}

export type DelegatedPrincipal = SubjectDelegatedPrincipal | WorkflowExecutionDelegatedPrincipal

export type ResourceEntityType = 'workspace' | 'project' | 'organization' | 'user'

/** An owner grant may be narrowed to a single file, but never widened to another owner. */
interface ResourceEntityScope {
  kind: 'entity'
  entityType: ResourceEntityType
  entityId: string
  fileId?: string
}

/** Observing a Project collection grants no authority to address or mutate an individual file. */
interface ResourceFileCollectionObservationScope {
  kind: 'file_collection_observation'
  entityType: 'project'
  entityId: string
}

/** One compound copy grant binds the exact requested source selection and destination. */
export interface ResourceFileCopyScope {
  kind: 'file_copy'
  source: {
    owner: { entityType: 'workspace' | 'project'; entityId: string }
    fileIds: readonly string[]
    folderIds: readonly string[]
  }
  destination: {
    owner: { entityType: 'workspace' | 'project'; entityId: string }
    folderId: string | null
  }
}

export type ResourceDelegationScope =
  | { kind: 'project_discovery' }
  | ResourceEntityScope
  | ResourceFileCopyScope
  | ResourceFileCollectionObservationScope

interface ResourceDelegatedPrincipalBase {
  kind: 'resource_delegated'
  subjectUserId: string
  delegationId: string
  audience: string
  issuedAt: Date
  expiresAt: Date
}

/** Human authority for entity-owned resources; never a workflow execution principal. */
export type ResourceDelegatedPrincipal = ResourceDelegatedPrincipalBase &
  (
    | ({
        serviceId: 'copilot'
        scope: ResourceDelegationScope
        invocation: { kind: 'chat'; chatId: string } | { kind: 'workspace'; workspaceId: string }
      } & CopilotTurnAuthority)
    | {
        serviceId: 'realtime'
        scope: (ResourceEntityScope & { fileId: string }) | ResourceFileCollectionObservationScope
        invocation: { kind: 'realtime'; connectionId: string }
      }
  )

/** Authority delegated by a current organization member, for what its `resourceScope` names. */
interface OrganizationDelegatedPrincipalBase {
  kind: 'organization_delegated'
  organizationId: string
  subjectUserId: string
  delegationId: string
  audience: string
  issuedAt: Date
  expiresAt: Date
}

export type OrganizationDelegatedPrincipal = OrganizationDelegatedPrincipalBase &
  (
    | ({ serviceId: 'copilot'; resourceScope: { chatId: string } } & CopilotTurnAuthority)
    | {
        serviceId: 'slack-search'
        resourceScope: { installationId: string; eventId: string }
      }
    | {
        /** A workflow run acting for its person, minted in-process from a bound executor delegation. */
        serviceId: 'executor'
        resourceScope: { workflowId: string; workspaceId: string; executionId?: string }
        /** The bound delegation's run, whose starting principal decides whether grants count. */
        delegationContext: WorkflowExecutionDelegationContext
      }
    | {
        /** The realtime relay acting for one socket's person, on one document of one meeting. */
        serviceId: 'realtime'
        resourceScope: { meetingId: string; part: 'notes' | 'summary'; connectionId: string }
      }
  )

/** A workflow run's organization authority, acting as the run's person. */
export type ExecutorOrganizationDelegatedPrincipal = Extract<
  OrganizationDelegatedPrincipal,
  { serviceId: 'executor' }
>

/** The realtime relay's authority over one document of a meeting. */
export type RealtimeOrganizationDelegatedPrincipal = Extract<
  OrganizationDelegatedPrincipal,
  { serviceId: 'realtime' }
>

/** How long an executor delegation, workspace or organization, may live. */
export const EXECUTOR_DELEGATION_TTL_MS = 5 * 60 * 1000

/** Bearer identity established by a currently valid Credential Group invitation. */
interface CredentialGroupEnrollmentIdentity {
  kind: 'credential_group_enrollment'
  userId: string
  credentialGroupId: string
  enrollmentId: string
  email: string
  invitationTokenHash: string
}

export type CredentialGroupEnrollmentPrincipal = CredentialGroupEnrollmentIdentity &
  (
    | { workspaceId: string; organizationId?: never }
    | { organizationId: string; workspaceId?: never }
  )

export type DelegatedServiceId = DelegatedPrincipal['serviceId']

/** An API key created read-only, which every surface must hold to reads. */
export function isReadOnlyApiKeyPrincipal(
  principal: Principal
): principal is (PersonalApiKeyPrincipal | WorkspaceApiKeyPrincipal) & { access: 'read' } {
  return (
    (principal.kind === 'personal_api_key' || principal.kind === 'workspace_api_key') &&
    principal.access === 'read'
  )
}

/**
 * A person reaching the API through a bearer credential of their own — a
 * personal API key or an OAuth access token. The two are one authorization
 * class, so a surface that distinguishes "a user is here" from "a workspace
 * or service is here" asks this rather than naming either kind.
 */
export function isUserCredentialPrincipal(
  principal: Principal
): principal is PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal {
  return principal.kind === 'personal_api_key' || principal.kind === 'oauth_access_token'
}

export class PrincipalSubjectUserRequiredError extends Error {
  constructor(principalKind: Principal['kind']) {
    super(`Principal kind ${principalKind} does not represent a human subject`)
    this.name = 'PrincipalSubjectUserRequiredError'
  }
}

/**
 * The Sim user a principal represents, or `undefined` when it represents none.
 *
 * Actorless callers are ordinary, not exceptional: a scheduled or webhook run, a
 * workspace API key, and a Credential Group enrollment all act with real authority
 * and no human behind them. Use this wherever the user is attribution — a name to
 * record a read or write under — and {@link requirePrincipalSubjectUserId} only
 * where the operation's meaning genuinely collapses without one, so that choice is
 * visible at the call site instead of hidden in a ternary.
 */
export function resolvePrincipalSubjectUserId(principal: Principal): string | undefined {
  const subject = resolvePrincipalSubject(principal)
  return subject?.kind === 'sim_user' ? subject.userId : undefined
}

/** Resolves the real human subject represented by a principal or fails fast. */
export function requirePrincipalSubjectUserId(principal: Principal): string {
  const userId = resolvePrincipalSubjectUserId(principal)
  if (userId !== undefined) return userId
  throw new PrincipalSubjectUserRequiredError(principal.kind)
}

/**
 * Resolves the principal's Sim user subject or its principal-bound legacy
 * execution actor.
 *
 * Only operations that deliberately preserve pre-principal executor behavior
 * should use this helper. It never changes the principal subject, workspace
 * authorization, or audit actor.
 */
export function resolvePrincipalExecutionActorUserId(principal: Principal): string | undefined {
  const subjectUserId = resolvePrincipalSubjectUserId(principal)
  if (subjectUserId) return subjectUserId
  if (principal.kind !== 'delegated' || principal.serviceId !== 'executor') return undefined
  if (principal.delegationContext?.currentWorkflow?.mode !== 'deployment') return undefined
  return principal.delegationContext?.compatibilityActor?.userId
}

export type WorkflowExecutionPrincipal =
  | SessionPrincipal
  | PersonalApiKeyPrincipal
  | OAuthAccessTokenPrincipal
  | WorkspaceApiKeyPrincipal
  | SubjectDelegatedPrincipal
  | SystemPrincipal

/**
 * A write key serializes without `access`, the shape every deployed parser
 * accepts; only a read key carries it. A personal key's scopes are never
 * serialized: a deployed parser refuses a field it does not know.
 */
type SerializedApiKeyPrincipal<P extends PersonalApiKeyPrincipal | WorkspaceApiKeyPrincipal> = Omit<
  P,
  'access' | 'scopes' | 'keyName'
> & { access?: 'read' }

type SerializedWorkflowExecutionPrincipal =
  | SessionPrincipal
  | SerializedApiKeyPrincipal<PersonalApiKeyPrincipal>
  | (Omit<OAuthAccessTokenPrincipal, 'expiresAt' | 'clientName'> & { expiresAt: string })
  | SerializedApiKeyPrincipal<WorkspaceApiKeyPrincipal>
  | SystemPrincipal
  | (Omit<SubjectDelegatedPrincipal, 'issuedAt' | 'expiresAt'> & {
      issuedAt: string
      expiresAt: string
    })

export interface SerializedPrincipalV1 {
  version: 1
  principal: SerializedWorkflowExecutionPrincipal
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object`)
  }
  return value as Record<string, unknown>
}

function requireExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): void {
  const allowed = new Set([...required, ...optional])
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw new Error(`Serialized principal is missing ${key}`)
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Serialized principal contains unsupported field ${key}`)
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Serialized principal ${field} must be a non-empty string`)
  }
  return value
}

function requireDate(value: unknown, field: string): Date {
  const serialized = requireString(value, field)
  const date = new Date(serialized)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== serialized) {
    throw new Error(`Serialized principal ${field} must be an ISO timestamp`)
  }
  return date
}

function parseResourceScope(value: unknown): DelegatedPrincipal['resourceScope'] {
  const scope = requireRecord(value, 'Serialized principal resourceScope')
  const keys = [
    'fileId',
    'tableId',
    'chatId',
    'executionId',
    'credentialId',
    'credentialGroupId',
    'mcpServerId',
    'mcpBlockId',
  ] as const
  requireExactKeys(scope, [], keys)
  const parsed: NonNullable<DelegatedPrincipal['resourceScope']> = {}
  for (const key of keys) {
    if (scope[key] !== undefined) parsed[key] = requireString(scope[key], key)
  }
  return parsed
}

function parseExternalUserSubject(value: unknown): ExternalUserSubject {
  const subject = requireRecord(value, 'Serialized principal subject')
  requireExactKeys(subject, ['kind', 'provider', 'tenantId', 'subjectId'])
  if (subject.kind !== 'external_user') {
    throw new Error(`Unsupported serialized principal subject kind ${String(subject.kind)}`)
  }
  return {
    kind: 'external_user',
    provider: requireString(subject.provider, 'subject.provider'),
    tenantId: requireString(subject.tenantId, 'subject.tenantId'),
    subjectId: requireString(subject.subjectId, 'subject.subjectId'),
  }
}

function parseAuthenticatedEmailSubject(value: unknown): AuthenticatedEmailSubject {
  const subject = requireRecord(value, 'Serialized principal subject')
  if (subject.kind !== 'authenticated_email') {
    throw new Error(`Unsupported serialized principal subject kind ${String(subject.kind)}`)
  }
  requireExactKeys(subject, ['kind', 'email'])
  return {
    kind: 'authenticated_email',
    email: requireString(subject.email, 'subject.email'),
  }
}

/** A principal persisted before keys had an access level was a write key. */
function parseApiKeyAccess(value: unknown): ApiKeyAccess {
  if (value === undefined || value === 'write') return 'write'
  if (value === 'read') return 'read'
  throw new Error('Serialized principal access must be read or write')
}

/** Encodes a workflow caller without persisting bearer credentials or invitation proofs. */
export function serializePrincipal(principal: WorkflowExecutionPrincipal): SerializedPrincipalV1 {
  switch (principal.kind) {
    case 'session':
      return { version: 1, principal: { ...principal } }
    case 'personal_api_key': {
      const { access, scopes: _scopes, keyName: _keyName, ...rest } = principal
      return { version: 1, principal: access === 'read' ? { ...rest, access } : rest }
    }
    case 'workspace_api_key': {
      const { access, ...rest } = principal
      return { version: 1, principal: access === 'read' ? { ...rest, access } : rest }
    }
    case 'oauth_access_token':
      return {
        version: 1,
        principal: {
          kind: principal.kind,
          userId: principal.userId,
          clientId: principal.clientId,
          tokenId: principal.tokenId,
          scopes: [...principal.scopes],
          expiresAt: principal.expiresAt.toISOString(),
        },
      }
    case 'system':
      if (principal.serviceId === 'webhook') {
        if (principal.subject && principal.subject.provider !== principal.provider) {
          throw new Error('Webhook system principal subject provider must match its provider')
        }
      }
      return { version: 1, principal: { ...principal } }
    case 'delegated': {
      /** Written field by field so `userIsActing` never enters the strictly parsed principal. */
      const { kind, serviceId, subjectUserId, workspaceId, delegationId, audience, resourceScope } =
        principal
      return {
        version: 1,
        principal: {
          kind,
          serviceId,
          subjectUserId,
          workspaceId,
          delegationId,
          audience,
          issuedAt: principal.issuedAt.toISOString(),
          expiresAt: principal.expiresAt.toISOString(),
          ...(resourceScope ? { resourceScope } : {}),
        },
      }
    }
    default:
      throw new Error('Principal cannot be persisted for workflow execution')
  }
}

/** Strictly validates a persisted workflow caller and restores delegated-principal dates. */
export function parsePrincipal(value: unknown): WorkflowExecutionPrincipal {
  const envelope = requireRecord(value, 'Serialized principal')
  requireExactKeys(envelope, ['version', 'principal'])
  if (envelope.version !== 1) throw new Error('Unsupported serialized principal version')

  const principal = requireRecord(envelope.principal, 'Serialized principal value')
  const kind = requireString(principal.kind, 'kind')
  switch (kind) {
    case 'session':
      requireExactKeys(principal, ['kind', 'userId', 'sessionId'])
      return {
        kind,
        userId: requireString(principal.userId, 'userId'),
        sessionId: requireString(principal.sessionId, 'sessionId'),
      }
    case 'personal_api_key':
      requireExactKeys(principal, ['kind', 'userId', 'keyId'], ['access'])
      return {
        kind,
        userId: requireString(principal.userId, 'userId'),
        keyId: requireString(principal.keyId, 'keyId'),
        access: parseApiKeyAccess(principal.access),
      }
    case 'workspace_api_key':
      requireExactKeys(principal, ['kind', 'workspaceId', 'keyId'], ['access'])
      return {
        kind,
        workspaceId: requireString(principal.workspaceId, 'workspaceId'),
        keyId: requireString(principal.keyId, 'keyId'),
        access: parseApiKeyAccess(principal.access),
      }
    case 'oauth_access_token': {
      requireExactKeys(principal, ['kind', 'userId', 'clientId', 'tokenId', 'scopes', 'expiresAt'])
      if (!Array.isArray(principal.scopes)) {
        throw new Error('Serialized principal scopes must be an array')
      }
      return {
        kind,
        userId: requireString(principal.userId, 'userId'),
        clientId: requireString(principal.clientId, 'clientId'),
        tokenId: requireString(principal.tokenId, 'tokenId'),
        scopes: principal.scopes.map((scope, index) => requireString(scope, `scopes[${index}]`)),
        expiresAt: requireDate(principal.expiresAt, 'expiresAt'),
      }
    }
    case 'system': {
      requireExactKeys(
        principal,
        ['kind', 'serviceId', 'workspaceId', 'workflowId'],
        ['webhookId', 'provider', 'subject']
      )
      const serviceId = requireString(principal.serviceId, 'serviceId')
      if (!['public_api', 'schedule', 'webhook', 'internal', 'table', 'chat'].includes(serviceId)) {
        throw new Error(`Unsupported system principal service ${serviceId}`)
      }
      const webhookId =
        principal.webhookId === undefined
          ? undefined
          : requireString(principal.webhookId, 'webhookId')
      const provider =
        principal.provider === undefined ? undefined : requireString(principal.provider, 'provider')
      if (serviceId === 'webhook') {
        if (!webhookId || !provider) {
          throw new Error('Webhook system principals require webhookId and provider')
        }
        const subject =
          principal.subject === undefined ? undefined : parseExternalUserSubject(principal.subject)
        if (subject && subject.provider !== provider) {
          throw new Error('Webhook system principal subject provider must match its provider')
        }
        return {
          kind,
          serviceId,
          workspaceId: requireString(principal.workspaceId, 'workspaceId'),
          workflowId: requireString(principal.workflowId, 'workflowId'),
          webhookId,
          provider,
          ...(subject ? { subject } : {}),
        }
      }
      if (serviceId === 'chat') {
        if (webhookId || provider) {
          throw new Error('Chat system principals cannot carry webhook identity')
        }
        const subject =
          principal.subject === undefined
            ? undefined
            : parseAuthenticatedEmailSubject(principal.subject)
        return {
          kind,
          serviceId,
          workspaceId: requireString(principal.workspaceId, 'workspaceId'),
          workflowId: requireString(principal.workflowId, 'workflowId'),
          ...(subject ? { subject } : {}),
        }
      }
      if (webhookId || provider || principal.subject !== undefined) {
        throw new Error(
          `System principal service ${serviceId} cannot carry a subject or webhook identity`
        )
      }
      return {
        kind,
        serviceId: serviceId as ActorlessSystemPrincipal['serviceId'],
        workspaceId: requireString(principal.workspaceId, 'workspaceId'),
        workflowId: requireString(principal.workflowId, 'workflowId'),
      }
    }
    case 'delegated': {
      requireExactKeys(
        principal,
        [
          'kind',
          'serviceId',
          'subjectUserId',
          'workspaceId',
          'delegationId',
          'audience',
          'issuedAt',
          'expiresAt',
        ],
        ['resourceScope']
      )
      const serviceId = requireString(principal.serviceId, 'serviceId')
      if (serviceId !== 'copilot' && serviceId !== 'realtime') {
        throw new Error(`Unsupported delegated principal service ${serviceId}`)
      }
      const delegated = {
        kind,
        subjectUserId: requireString(principal.subjectUserId, 'subjectUserId'),
        workspaceId: requireString(principal.workspaceId, 'workspaceId'),
        delegationId: requireString(principal.delegationId, 'delegationId'),
        audience: requireString(principal.audience, 'audience'),
        issuedAt: requireDate(principal.issuedAt, 'issuedAt'),
        expiresAt: requireDate(principal.expiresAt, 'expiresAt'),
        ...(principal.resourceScope === undefined
          ? {}
          : { resourceScope: parseResourceScope(principal.resourceScope) }),
      }
      /** Whether it was its subject's own turn travels beside it: {@link parsePrincipalFields}. */
      return serviceId === 'realtime'
        ? { ...delegated, serviceId }
        : { ...delegated, serviceId, userIsActing: false }
    }
    case 'resource_delegated':
      throw new Error('Resource delegation cannot be persisted for workflow execution')
    case 'credential_group_enrollment':
      throw new Error('Credential Group enrollment principals cannot be persisted for execution')
    default:
      throw new Error(`Unsupported serialized principal kind ${kind}`)
  }
}

/**
 * A serialized principal and whether its Copilot turn was its subject's own, as sibling fields of
 * whatever carries them (a token's claims, a job payload, a snapshot's metadata).
 *
 * The bit stays outside the principal because every deployed {@link parsePrincipal} refuses a field
 * it does not know, while every carrier ignores an unknown sibling: a reader on the previous
 * version still parses the principal, as a stand-in, rather than failing the run.
 */
export interface SerializedPrincipalFields {
  principal: SerializedPrincipalV1
  principalUserIsActing?: true
}

export function serializePrincipalFields(
  principal: WorkflowExecutionPrincipal
): SerializedPrincipalFields {
  const acting =
    principal.kind === 'delegated' && principal.serviceId === 'copilot' && principal.userIsActing
  return {
    principal: serializePrincipal(principal),
    ...(acting ? { principalUserIsActing: true } : {}),
  }
}

/** Reads {@link SerializedPrincipalFields}; a carrier without the bit holds a stand-in. */
export function parsePrincipalFields(fields: {
  principal?: unknown
  principalUserIsActing?: unknown
}): WorkflowExecutionPrincipal {
  const principal = parsePrincipal(fields.principal)
  if (fields.principalUserIsActing === undefined) return principal
  if (
    fields.principalUserIsActing !== true ||
    principal.kind !== 'delegated' ||
    principal.serviceId !== 'copilot'
  ) {
    throw new Error('Only a serialized Copilot principal can be recorded as acting')
  }
  return { ...principal, userIsActing: true }
}

export type PrincipalActor =
  | Pick<AdminPrincipal, 'kind' | 'credential'>
  | Omit<SlackAppPrincipal, 'receivedAt'>
  | {
      kind: 'resource_delegated'
      serviceId: ResourceDelegatedPrincipal['serviceId']
      subjectUserId: string
      delegationId: string
      /** The chat a Copilot delegation acted in. */
      chatId?: string
    }
  | {
      kind: 'organization_delegated'
      serviceId: OrganizationDelegatedPrincipal['serviceId']
      subjectUserId: string
      organizationId: string
      delegationId: string
      /** The chat a Copilot delegation acted in. */
      chatId?: string
    }
  | { kind: 'session'; userId: string }
  | Omit<SlackInstallationPrincipal, 'receivedAt' | 'credentialVersion'>
  | { kind: 'personal_api_key'; keyId: string; userId: string }
  | { kind: 'oauth_access_token'; tokenId: string; clientId: string; userId: string }
  | { kind: 'workspace_api_key'; keyId: string; workspaceId: string }
  | {
      kind: 'system'
      serviceId: SystemPrincipal['serviceId']
      workspaceId: string
      workflowId: string
      webhookId?: string
      provider?: string
      subject?: ExternalUserSubject | AuthenticatedEmailSubject
    }
  | {
      kind: 'delegated'
      serviceId: DelegatedPrincipal['serviceId']
      subjectUserId?: string
      delegationId: string
      /** The workflow, and the run of it, an executor delegation acted for. */
      workflowId?: string
      executionId?: string
      /** The chat, and the execution of its turn, a Copilot delegation acted for. */
      chatId?: string
      chatExecutionId?: string
    }
  | {
      kind: 'credential_group_enrollment'
      workspaceId?: string
      organizationId?: string
      credentialGroupId: string
      enrollmentId: string
      email: string
    }
  | {
      kind: 'scim_connection'
      organizationId: string
      connectionId: string
      credentialId: string
    }
  | {
      kind: 'organization_api_key'
      organizationId: string
      keyId: string
      keyName: string
    }

export interface PrincipalAttribution {
  actor: PrincipalActor
  attributedUserId: string
  /**
   * True when `attributedUserId` did not act: the workspace billing owner filling in for nobody, or
   * the subject of a Chat turn that only runs under their identity ({@link hasStandInSubject}).
   */
  isStandIn: boolean
}

/**
 * The audit actor for an authenticated operation.
 *
 * `actorId` is only populated when the principal represents a real user. A
 * workspace API key is deliberately actor-less in the audit table: its key and
 * workspace identity remain available in `actor`, while `actorName` keeps the
 * row readable without pretending the billing owner performed the action.
 */
export interface PrincipalAuditAttribution {
  actor: PrincipalActor
  actorId: string | null
  actorName?: string
}

export interface PrincipalAttributionContext {
  workspaceBillingOwnerUserId?: string
}

export type PrincipalSubject =
  { kind: 'sim_user'; userId: string } | ExternalUserSubject | AuthenticatedEmailSubject

/** Resolves a stable human or provider subject without inventing one for actorless callers. */
export function resolvePrincipalSubject(principal: Principal): PrincipalSubject | null {
  switch (principal.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return { kind: 'sim_user', userId: principal.userId }
    case 'resource_delegated':
    case 'organization_delegated':
      return { kind: 'sim_user', userId: principal.subjectUserId }
    case 'delegated':
      if (principal.serviceId !== 'executor') {
        return { kind: 'sim_user', userId: principal.subjectUserId }
      }
      if (principal.delegationContext?.principal) {
        return resolvePrincipalSubject(principal.delegationContext.principal)
      }
      return principal.subjectUserId ? { kind: 'sim_user', userId: principal.subjectUserId } : null
    case 'system':
      return principal.serviceId === 'webhook' || principal.serviceId === 'chat'
        ? (principal.subject ?? null)
        : null
    case 'workspace_api_key':
    case 'credential_group_enrollment':
    case 'scim_connection':
    case 'organization_api_key':
    case 'slack_installation':
    case 'slack_app':
    case 'admin':
      return null
  }
}

export function toPrincipalActor(principal: Principal): PrincipalActor {
  switch (principal.kind) {
    case 'admin':
      return { kind: principal.kind, credential: { ...principal.credential } }
    case 'slack_app':
      return { kind: principal.kind, appId: principal.appId, appRevision: principal.appRevision }
    case 'slack_installation':
      return {
        kind: principal.kind,
        credentialId: principal.credentialId,
        appId: principal.appId,
        teamId: principal.teamId,
        eventId: principal.eventId,
      }
    case 'session':
      return { kind: principal.kind, userId: principal.userId }
    case 'personal_api_key':
      return { kind: principal.kind, keyId: principal.keyId, userId: principal.userId }
    case 'oauth_access_token':
      return {
        kind: principal.kind,
        tokenId: principal.tokenId,
        clientId: principal.clientId,
        userId: principal.userId,
      }
    case 'workspace_api_key':
      return {
        kind: principal.kind,
        keyId: principal.keyId,
        workspaceId: principal.workspaceId,
      }
    case 'system':
      return {
        kind: principal.kind,
        serviceId: principal.serviceId,
        workspaceId: principal.workspaceId,
        workflowId: principal.workflowId,
        ...(principal.serviceId === 'webhook'
          ? {
              webhookId: principal.webhookId,
              provider: principal.provider,
              ...(principal.subject ? { subject: principal.subject } : {}),
            }
          : principal.serviceId === 'chat' && principal.subject
            ? { subject: principal.subject }
            : {}),
      }
    case 'delegated': {
      const execution = principal.serviceId === 'executor' ? principal.delegationContext : undefined
      const chat = principal.serviceId === 'copilot' ? principal.resourceScope : undefined
      return {
        kind: principal.kind,
        serviceId: principal.serviceId,
        ...(principal.subjectUserId ? { subjectUserId: principal.subjectUserId } : {}),
        delegationId: principal.delegationId,
        ...(execution ? { workflowId: execution.workflowId } : {}),
        ...(execution?.executionId ? { executionId: execution.executionId } : {}),
        ...(chat?.chatId ? { chatId: chat.chatId } : {}),
        ...(chat?.executionId ? { chatExecutionId: chat.executionId } : {}),
      }
    }
    case 'resource_delegated':
      return {
        kind: principal.kind,
        serviceId: principal.serviceId,
        subjectUserId: principal.subjectUserId,
        delegationId: principal.delegationId,
        ...(principal.invocation.kind === 'chat' ? { chatId: principal.invocation.chatId } : {}),
      }
    case 'organization_delegated':
      return {
        kind: principal.kind,
        serviceId: principal.serviceId,
        subjectUserId: principal.subjectUserId,
        organizationId: principal.organizationId,
        delegationId: principal.delegationId,
        ...(principal.serviceId === 'copilot' ? { chatId: principal.resourceScope.chatId } : {}),
      }
    case 'credential_group_enrollment':
      return {
        kind: principal.kind,
        ...(principal.organizationId
          ? { organizationId: principal.organizationId }
          : { workspaceId: principal.workspaceId }),
        credentialGroupId: principal.credentialGroupId,
        enrollmentId: principal.enrollmentId,
        email: principal.email,
      }
    case 'scim_connection':
      return {
        kind: principal.kind,
        organizationId: principal.organizationId,
        connectionId: principal.connectionId,
        credentialId: principal.credentialId,
      }
    case 'organization_api_key':
      return {
        kind: principal.kind,
        organizationId: principal.organizationId,
        keyId: principal.keyId,
        keyName: principal.keyName,
      }
  }
}

/**
 * How a principal was authenticated, for request logs and analytics: its kind,
 * plus the service behind a delegated or system principal and the OAuth client
 * behind an access token. Identifiers that name a person, key, or token are
 * deliberately left out — this describes the credential's kind, not the actor.
 */
export interface PrincipalAuthDescriptor {
  kind: Principal['kind']
  service?: string
  clientId?: string
}

export function describePrincipalAuth(principal: Principal): PrincipalAuthDescriptor {
  const actor = toPrincipalActor(principal)
  return {
    kind: actor.kind,
    ...('serviceId' in actor ? { service: actor.serviceId } : {}),
    ...('clientId' in actor ? { clientId: actor.clientId } : {}),
  }
}

/** What an audit entry calls a Chat turn that answered someone Sim could not identify. */
export const UNATTRIBUTED_TURN_ACTOR_NAME = 'Unattributed chat turn'

/**
 * Whether a principal's subject only stands in for whoever a Chat turn answered, on the turn itself
 * or on a run or tool call it started. A run that decided its subject is the person acting outranks
 * the principal that started it, which a carrier may have restored without `userIsActing`.
 */
export function hasStandInSubject(principal: Principal): boolean {
  if (
    principal.kind !== 'delegated' &&
    principal.kind !== 'resource_delegated' &&
    principal.kind !== 'organization_delegated'
  ) {
    return false
  }
  if (principal.serviceId === 'copilot') return !principal.userIsActing
  if (principal.serviceId !== 'executor' || !principal.delegationContext) return false
  const { principal: startedBy, governedSubject } = principal.delegationContext
  const isDecided =
    governedSubject !== undefined && governedSubject.userId === principal.subjectUserId
  if (isDecided && governedSubject.holdsGrants) return false
  return startedBy ? hasStandInSubject(startedBy) : isDecided
}

/**
 * Who a principal's work is recorded under. `actorId` is null when no identified person did it,
 * including when the principal's subject is a stand-in.
 */
export function resolvePrincipalAuditAttribution(principal: Principal): PrincipalAuditAttribution {
  const actor = toPrincipalActor(principal)
  if (hasStandInSubject(principal)) {
    return { actor, actorId: null, actorName: UNATTRIBUTED_TURN_ACTOR_NAME }
  }

  switch (actor.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return { actor, actorId: actor.userId }
    case 'resource_delegated':
    case 'organization_delegated':
      return { actor, actorId: actor.subjectUserId }
    case 'delegated':
      return actor.subjectUserId
        ? { actor, actorId: actor.subjectUserId }
        : { actor, actorId: null, actorName: 'Workflow execution' }
    case 'workspace_api_key':
      return { actor, actorId: null, actorName: 'Workspace API key' }
    case 'system':
      return { actor, actorId: null, actorName: `System: ${actor.serviceId}` }
    case 'credential_group_enrollment':
      return { actor, actorId: null, actorName: actor.email }
    case 'scim_connection':
      return { actor, actorId: null, actorName: 'SCIM provisioning' }
    case 'organization_api_key':
      return { actor, actorId: null, actorName: actor.keyName }
    case 'slack_installation':
      return { actor, actorId: null, actorName: 'Slack Search' }
    case 'slack_app':
      return { actor, actorId: null, actorName: 'Slack app' }
    case 'admin':
      return {
        actor,
        actorId: null,
        actorName:
          actor.credential.kind === 'service'
            ? 'Admin service credential'
            : 'Admin environment credential',
      }
  }
}

/**
 * Projects an already-authorized principal into a legacy user attribution field.
 * A workspace billing owner may fill that field for actorless delegated execution,
 * but never changes the principal, audit actor, or authorization decision.
 */
export function resolvePrincipalAttribution(
  principal: Principal,
  context: PrincipalAttributionContext = {}
): PrincipalAttribution {
  const actor = toPrincipalActor(principal)

  switch (actor.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return { actor, attributedUserId: actor.userId, isStandIn: false }
    case 'workspace_api_key': {
      const attributedUserId = context.workspaceBillingOwnerUserId
      if (!attributedUserId) {
        throw new Error('Workspace API key attribution requires a workspace billing owner')
      }
      return { actor, attributedUserId, isStandIn: true }
    }
    case 'system':
      throw new Error('System principals do not support user attribution')
    case 'resource_delegated':
    case 'organization_delegated':
      return {
        actor,
        attributedUserId: actor.subjectUserId,
        isStandIn: hasStandInSubject(principal),
      }
    case 'delegated': {
      if (actor.subjectUserId) {
        return {
          actor,
          attributedUserId: actor.subjectUserId,
          isStandIn: hasStandInSubject(principal),
        }
      }
      if (actor.serviceId !== 'executor') throw new PrincipalSubjectUserRequiredError(actor.kind)
      const attributedUserId = context.workspaceBillingOwnerUserId
      if (!attributedUserId) throw new PrincipalSubjectUserRequiredError(actor.kind)
      return { actor, attributedUserId, isStandIn: true }
    }
    case 'credential_group_enrollment':
    case 'scim_connection':
    case 'organization_api_key':
    case 'slack_installation':
    case 'slack_app':
    case 'admin':
      throw new PrincipalSubjectUserRequiredError(actor.kind)
  }
}

/** User ID every request acts as when `DISABLE_AUTH` is enabled. */
export const ANONYMOUS_USER_ID = '00000000-0000-0000-0000-000000000000'

/** The user record behind {@link ANONYMOUS_USER_ID}, shared by the app and the realtime server. */
export const ANONYMOUS_USER = {
  id: ANONYMOUS_USER_ID,
  name: 'Anonymous',
  email: 'anonymous@localhost',
  emailVerified: true,
  image: null,
} as const
