import { vi } from 'vitest'

/**
 * Faithful copy of `AuditAction` from `@sim/audit` (packages/audit/src/types.ts).
 * Copied rather than imported: `@sim/audit` depends on `@sim/testing`, so an import
 * would make the workspace graph cyclic. Keep it in sync when an action is added.
 */
const AuditAction = {
  ACCOUNT_DELETED: 'account.deleted',
  AUTH_LOGIN_SUCCEEDED: 'auth.login_succeeded',
  AUTH_LOGIN_FAILED: 'auth.login_failed',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_IMPERSONATION_STARTED: 'auth.impersonation_started',
  AUTH_IMPERSONATION_ENDED: 'auth.impersonation_ended',
  AUTH_SESSIONS_REVOKED: 'auth.sessions_revoked',
  AUDIT_LOGS_EXPORTED: 'audit_logs.exported',
  AWS_MARKETPLACE_LICENSE_LINKED: 'aws_marketplace_license.linked',
  AWS_MARKETPLACE_LICENSE_REGISTERED: 'aws_marketplace_license.registered',
  API_KEY_CREATED: 'api_key.created',
  API_KEY_UPDATED: 'api_key.updated',
  API_KEY_REVOKED: 'api_key.revoked',
  PERSONAL_API_KEY_CREATED: 'personal_api_key.created',
  PERSONAL_API_KEY_REVOKED: 'personal_api_key.revoked',
  OAUTH_APP_REVOKED: 'oauth_app.revoked',
  BYOK_KEY_CREATED: 'byok_key.created',
  BYOK_KEY_UPDATED: 'byok_key.updated',
  BYOK_KEY_DELETED: 'byok_key.deleted',
  CHAT_DEPLOYED: 'chat.deployed',
  CHAT_UPDATED: 'chat.updated',
  CHAT_DELETED: 'chat.deleted',
  CHAT_PASSWORD_VIEWED: 'chat.password_viewed',
  CUSTOM_BLOCK_PUBLISHED: 'custom_block.published',
  CUSTOM_BLOCK_UPDATED: 'custom_block.updated',
  CUSTOM_BLOCK_DELETED: 'custom_block.deleted',
  CUSTOM_TOOL_CREATED: 'custom_tool.created',
  CUSTOM_TOOL_UPDATED: 'custom_tool.updated',
  CUSTOM_TOOL_DELETED: 'custom_tool.deleted',
  DATA_DRAIN_CREATED: 'data_drain.created',
  DATA_DRAIN_UPDATED: 'data_drain.updated',
  DATA_DRAIN_DELETED: 'data_drain.deleted',
  DATA_DRAIN_RAN: 'data_drain.ran',
  DATA_DRAIN_TESTED: 'data_drain.tested',
  CREDIT_PURCHASED: 'credit.purchased',
  CREDIT_ISSUED: 'credit.issued',
  INVOICE_PAYMENT_SUCCEEDED: 'invoice.payment_succeeded',
  INVOICE_PAYMENT_FAILED: 'invoice.payment_failed',
  OVERAGE_BILLED: 'billing.overage_billed',
  BILLING_SYNC_RESOLVED: 'billing.sync_resolved',
  CHARGE_DISPUTE_OPENED: 'charge.dispute_opened',
  CHARGE_DISPUTE_CLOSED: 'charge.dispute_closed',
  SUBSCRIPTION_CREATED: 'subscription.created',
  SUBSCRIPTION_CANCELLED: 'subscription.cancelled',
  SUBSCRIPTION_REFUNDED: 'subscription.refunded',
  SUBSCRIPTION_TRANSFERRED: 'subscription.transferred',
  ENTERPRISE_SUBSCRIPTION_PROVISIONED: 'subscription.enterprise_provisioned',
  CONNECTOR_DOCUMENT_RESTORED: 'connector_document.restored',
  CONNECTOR_DOCUMENT_EXCLUDED: 'connector_document.excluded',
  TOOL_EXECUTED: 'tool.executed',
  DOCUMENT_UPLOADED: 'document.uploaded',
  DOCUMENT_UPDATED: 'document.updated',
  DOCUMENT_DELETED: 'document.deleted',
  ENVIRONMENT_UPDATED: 'environment.updated',
  ENVIRONMENT_DELETED: 'environment.deleted',
  /**
   * Secret provenance
   *
   * Recorded when a run proceeded on data whose secret provenance nobody wrote down. The value
   * crossing into a model could not be checked against the workspace's secrets, so a secret it
   * carries would not have been redacted. Deliberately an audit entry rather than a refusal:
   * blocking the run would strand the workspace on data it can no longer read, so the risk is
   * surfaced to the people who own the secrets instead.
   */
  SECRET_PROVENANCE_UNRECORDED: 'secret_provenance.unrecorded',
  FILE_UPLOADED: 'file.uploaded',
  FILE_UPDATED: 'file.updated',
  FILE_DELETED: 'file.deleted',
  /**
   * Irreversible destruction of a file's row and stored bytes. Deliberately not
   * a reuse of {@link FILE_DELETED}, which records the recoverable archive step.
   */
  FILE_RESTORED: 'file.restored',
  FILE_MOVED: 'file.moved',
  FILE_SHARED: 'file.shared',
  FILE_SHARE_DISABLED: 'file.share_disabled',
  FILE_DOWNLOADED: 'file.downloaded',
  FILE_REVERTED: 'file.reverted',
  FILE_VERSION_DELETED: 'file.version_deleted',
  FOLDER_CREATED: 'folder.created',
  FOLDER_UPDATED: 'folder.updated',
  FOLDER_DELETED: 'folder.deleted',
  FOLDER_MOVED: 'folder.moved',
  FOLDER_DUPLICATED: 'folder.duplicated',
  FOLDER_RESTORED: 'folder.restored',
  INVITATION_ACCEPTED: 'invitation.accepted',
  INVITATION_REJECTED: 'invitation.rejected',
  INVITATION_RESENT: 'invitation.resent',
  INVITATION_REVOKED: 'invitation.revoked',
  INVITATION_UPDATED: 'invitation.updated',
  CONNECTOR_CREATED: 'connector.created',
  CONNECTOR_UPDATED: 'connector.updated',
  CONNECTOR_DELETED: 'connector.deleted',
  CONNECTOR_SYNCED: 'connector.synced',
  KNOWLEDGE_BASE_CREATED: 'knowledge_base.created',
  KNOWLEDGE_BASE_UPDATED: 'knowledge_base.updated',
  KNOWLEDGE_BASE_DELETED: 'knowledge_base.deleted',
  KNOWLEDGE_BASE_RESTORED: 'knowledge_base.restored',
  KNOWLEDGE_BASE_EXPORTED: 'knowledge_base.exported',
  KNOWLEDGE_BASE_IMPORT_STARTED: 'knowledge_base.import_started',
  MCP_SERVER_ADDED: 'mcp_server.added',
  MCP_SERVER_UPDATED: 'mcp_server.updated',
  MCP_SERVER_REMOVED: 'mcp_server.removed',
  MEMBER_INVITED: 'member.invited',
  MEMBER_ADDED: 'member.added',
  MEMBER_REMOVED: 'member.removed',
  MEMBER_ROLE_CHANGED: 'member.role_changed',
  OAUTH_DISCONNECTED: 'oauth.disconnected',
  CREDENTIAL_CREATED: 'credential.created',
  CREDENTIAL_UPDATED: 'credential.updated',
  CREDENTIAL_RENAMED: 'credential.renamed',
  CREDENTIAL_RECONNECTED: 'credential.reconnected',
  CREDENTIAL_DELETED: 'credential.deleted',
  CREDENTIAL_ACCESSED: 'credential.accessed',
  CREDENTIAL_MEMBER_ADDED: 'credential_member.added',
  CREDENTIAL_MEMBER_REMOVED: 'credential_member.removed',
  CREDENTIAL_MEMBER_ROLE_CHANGED: 'credential_member.role_changed',
  CREDENTIAL_GROUP_UPDATED: 'credential_group.updated',
  CREDENTIAL_KEY_BOUND: 'credential_key.bound',
  CREDENTIAL_KEY_RELEASED: 'credential_key.released',
  PASSWORD_RESET_REQUESTED: 'password.reset_requested',
  PASSWORD_RESET: 'password.reset',
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_UPDATED: 'organization.updated',
  ORGANIZATION_DELETED: 'organization.deleted',
  ORGANIZATION_SESSION_POLICY_UPDATED: 'organization.session_policy.updated',
  ORGANIZATION_SSO_POLICY_UPDATED: 'organization.sso_policy.updated',
  ORGANIZATION_SSO_PROVIDER_CREATED: 'organization.sso_provider.created',
  ORGANIZATION_SSO_PROVIDER_UPDATED: 'organization.sso_provider.updated',
  ORGANIZATION_SSO_PROVIDER_DELETED: 'organization.sso_provider.deleted',
  ORGANIZATION_SESSIONS_REVOKED: 'organization.sessions.revoked',
  ORGANIZATION_DOMAIN_ADDED: 'organization.domain.added',
  ORGANIZATION_DOMAIN_VERIFIED: 'organization.domain.verified',
  ORGANIZATION_DOMAIN_REMOVED: 'organization.domain.removed',
  ORGANIZATION_SSO_PRIMARY_PROVIDER_CHANGED: 'organization.sso.primary_provider_changed',
  ORG_MEMBER_ADDED: 'org_member.added',
  ORG_MEMBER_REMOVED: 'org_member.removed',
  ORG_MEMBER_ROLE_CHANGED: 'org_member.role_changed',
  ORG_MEMBER_USAGE_LIMIT_CHANGED: 'org_member.usage_limit_changed',
  ORG_MEMBER_PROFILE_UPDATED: 'org_member.profile_updated',
  ORG_PEOPLE_IMPORTED: 'org_people.imported',
  ORG_PEOPLE_SYNC_CONFIGURED: 'org_people.sync_configured',
  ORG_PEOPLE_SYNC_REQUESTED: 'org_people.sync_requested',
  ORG_PEOPLE_SYNC_DISCONNECTED: 'org_people.sync_disconnected',
  ORG_PEOPLE_SYNC_ISSUES_EXPORTED: 'org_people.sync_issues_exported',
  ORG_INVITATION_CREATED: 'org_invitation.created',
  ORG_INVITATION_UPDATED: 'org_invitation.updated',
  ORG_INVITATION_ACCEPTED: 'org_invitation.accepted',
  ORG_INVITATION_REJECTED: 'org_invitation.rejected',
  ORG_INVITATION_CANCELLED: 'org_invitation.cancelled',
  ORG_INVITATION_REVOKED: 'org_invitation.revoked',
  ORG_INVITATION_RESENT: 'org_invitation.resent',
  ORG_SEAT_PROVISIONED: 'org_seat.provisioned',
  ORG_SEAT_DEPROVISIONED: 'org_seat.deprovisioned',
  ORG_PLAN_CONVERTED: 'org_plan.converted',
  PERMISSION_GROUP_CREATED: 'permission_group.created',
  PERMISSION_GROUP_UPDATED: 'permission_group.updated',
  PERMISSION_GROUP_DELETED: 'permission_group.deleted',
  PERMISSION_GROUP_MEMBER_ADDED: 'permission_group_member.added',
  PERMISSION_GROUP_MEMBER_REMOVED: 'permission_group_member.removed',
  PERMISSION_ACCESS_REQUEST_CREATED: 'permission_access_request.created',
  PERMISSION_ACCESS_REQUEST_FULFILLED: 'permission_access_request.fulfilled',
  PERMISSION_ACCESS_REQUEST_DECLINED: 'permission_access_request.declined',
  PERMISSION_ACCESS_REQUEST_CANCELLED: 'permission_access_request.cancelled',
  PERMISSION_ACCESS_REQUEST_CLOSED: 'permission_access_request.closed',
  PERMISSION_ACCESS_REQUEST_SETTINGS_CHANGED: 'permission_access_request.settings_changed',

  PROJECT_CREATED: 'project.created',
  PROJECT_UPDATED: 'project.updated',
  PROJECT_ARCHIVED: 'project.archived',
  SANDBOX_CREATED: 'sandbox.created',
  SANDBOX_UPDATED: 'sandbox.updated',
  SANDBOX_DELETED: 'sandbox.deleted',
  SKILL_CREATED: 'skill.created',
  SKILL_UPDATED: 'skill.updated',
  SKILL_DELETED: 'skill.deleted',
  SKILL_MEMBER_ADDED: 'skill_member.added',
  SKILL_MEMBER_REMOVED: 'skill_member.removed',
  SCHEDULE_CREATED: 'schedule.created',
  SCHEDULE_UPDATED: 'schedule.updated',
  SCHEDULE_DELETED: 'schedule.deleted',
  SIM_LINK_CREATED: 'sim_link.created',
  SIM_LINK_UPDATED: 'sim_link.updated',
  SIM_LINK_DELETED: 'sim_link.deleted',
  TABLE_CREATED: 'table.created',
  TABLE_UPDATED: 'table.updated',
  TABLE_DELETED: 'table.deleted',
  TABLE_RESTORED: 'table.restored',
  TABLE_EXPORTED: 'table.exported',
  WEBHOOK_CREATED: 'webhook.created',
  WEBHOOK_DELETED: 'webhook.deleted',
  WEBHOOK_UPDATED: 'webhook.updated',
  WORKFLOW_CREATED: 'workflow.created',
  WORKFLOW_UPDATED: 'workflow.updated',
  WORKFLOW_DELETED: 'workflow.deleted',
  WORKFLOW_RESTORED: 'workflow.restored',
  WORKFLOW_DEPLOYED: 'workflow.deployed',
  WORKFLOW_UNDEPLOYED: 'workflow.undeployed',
  WORKFLOW_DUPLICATED: 'workflow.duplicated',
  WORKFLOW_DEPLOYMENT_ACTIVATED: 'workflow.deployment_activated',
  WORKFLOW_DEPLOYMENT_REVERTED: 'workflow.deployment_reverted',
  WORKFLOW_LOCKED: 'workflow.locked',
  WORKFLOW_UNLOCKED: 'workflow.unlocked',
  WORKFLOW_FORK_SYNC_EXCLUDED: 'workflow.fork_sync_excluded',
  WORKFLOW_FORK_SYNC_INCLUDED: 'workflow.fork_sync_included',
  WORKFLOW_VARIABLES_UPDATED: 'workflow.variables_updated',
  WORKFLOW_PUBLIC_API_TOGGLED: 'workflow.public_api_toggled',
  WORKFLOW_EXPORTED: 'workflow.exported',
  WORKSPACE_CREATED: 'workspace.created',
  WORKSPACE_UPDATED: 'workspace.updated',
  WORKSPACE_DELETED: 'workspace.deleted',
  WORKSPACE_DUPLICATED: 'workspace.duplicated',
  WORKSPACE_FORKED: 'workspace.forked',
  WORKSPACE_FORK_PROMOTED: 'workspace.fork_promoted',
  WORKSPACE_FORK_ROLLED_BACK: 'workspace.fork_rolled_back',
  WORKSPACE_FORK_UNLINKED: 'workspace.fork_unlinked',
  WORKSPACE_FORK_SYNC_DEFAULT_CHANGED: 'workspace.fork_sync_default_changed',
  WORKSPACE_EXPORTED: 'workspace.exported',
  SCIM_CONNECTION_ENABLED: 'scim_connection.enabled',
  SCIM_CONNECTION_DISABLED: 'scim_connection.disabled',
  SCIM_CONNECTION_SETTINGS_UPDATED: 'scim_connection.settings_updated',
  SCIM_CREDENTIAL_ISSUED: 'scim_credential.issued',
  SCIM_CREDENTIAL_REVOKED: 'scim_credential.revoked',
  SCIM_USER_PROVISIONED: 'scim_user.provisioned',
  SCIM_USER_UPDATED: 'scim_user.updated',
  SCIM_USER_DEACTIVATED: 'scim_user.deactivated',
  SCIM_USER_REACTIVATED: 'scim_user.reactivated',
  SCIM_USER_DEPROVISIONED: 'scim_user.deprovisioned',
  SCIM_GROUP_CREATED: 'scim_group.created',
  SCIM_GROUP_UPDATED: 'scim_group.updated',
  SCIM_GROUP_MEMBERSHIP_CHANGED: 'scim_group.membership_changed',
  SCIM_GROUP_DELETED: 'scim_group.deleted',
  SCIM_GROUP_MAPPING_UPSERTED: 'scim_group_mapping.upserted',
  SCIM_GROUP_MAPPING_DELETED: 'scim_group_mapping.deleted',
} as const

/**
 * Faithful copy of `AuditResourceType` from `@sim/audit` (packages/audit/src/types.ts).
 */
const AuditResourceType = {
  ACCOUNT: 'account',
  API_KEY: 'api_key',
  AWS_MARKETPLACE_LICENSE: 'aws_marketplace_license',
  BILLING: 'billing',
  BYOK_KEY: 'byok_key',
  CHAT: 'chat',
  CONNECTOR: 'connector',
  CREDENTIAL: 'credential',
  CREDENTIAL_GROUP: 'credential_group',
  CUSTOM_BLOCK: 'custom_block',
  CUSTOM_TOOL: 'custom_tool',
  DATA_DRAIN: 'data_drain',
  DOCUMENT: 'document',
  ENVIRONMENT: 'environment',
  FILE: 'file',
  FOLDER: 'folder',
  KNOWLEDGE_BASE: 'knowledge_base',
  MCP_SERVER: 'mcp_server',
  OAUTH: 'oauth',
  OAUTH_CLIENT: 'oauth_client',
  ORGANIZATION: 'organization',
  PASSWORD: 'password',
  PERMISSION_GROUP: 'permission_group',
  PERMISSION_ACCESS_REQUEST: 'permission_access_request',
  PROJECT: 'project',
  SANDBOX: 'sandbox',
  SCHEDULE: 'schedule',
  SCIM_CONNECTION: 'scim_connection',
  SCIM_GROUP: 'scim_group',
  SECRET_PROVENANCE: 'secret_provenance',
  SIM_LINK: 'sim_link',
  SKILL: 'skill',
  SUBSCRIPTION: 'subscription',
  TABLE: 'table',
  TOOL: 'tool',
  USER: 'user',
  WEBHOOK: 'webhook',
  WORKFLOW: 'workflow',
  WORKSPACE: 'workspace',
} as const

/**
 * Controllable mock functions for `@sim/audit`.
 *
 * `mockRecordAuditOnce` resolves `undefined` by default, like the real awaited insert.
 * `mockWithAuditRollupScope` runs the work it is given, like the real scope.
 *
 * @example
 * ```ts
 * import { auditMockFns } from '@sim/testing/mocks/audit.mock'
 *
 * expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
 *   expect.objectContaining({ action: 'folder.deleted' })
 * )
 * auditMockFns.mockRecordAudit.mockImplementationOnce(() => {
 *   throw new Error('audit failed')
 * })
 * ```
 */
export const auditMockFns = {
  mockRecordAudit: vi.fn(),
  mockRecordAuditBatch: vi.fn(),
  mockRecordAuditOnce: vi.fn(async (_id: string, _params: unknown): Promise<void> => undefined),
  mockRecordAuditRollup: vi.fn(),
  mockWithAuditRollupScope: vi.fn(<T>(work: () => Promise<T>): Promise<T> => work()),
}

/**
 * Static mock module for `@sim/audit`. The enums carry the real values, so tests
 * assert the production action strings (`'folder.deleted'`), never invented ones.
 *
 * @example
 * ```ts
 * vi.mock('@sim/audit', () => auditMock)
 * ```
 */
export const auditMock = {
  recordAudit: auditMockFns.mockRecordAudit,
  recordAuditBatch: auditMockFns.mockRecordAuditBatch,
  recordAuditOnce: auditMockFns.mockRecordAuditOnce,
  recordAuditRollup: auditMockFns.mockRecordAuditRollup,
  withAuditRollupScope: auditMockFns.mockWithAuditRollupScope,
  /**
   * Real implementation, not a stub: callers under test derive their audit
   * metadata through it, so stubbing it would erase what the test asserts.
   */
  auditUpdatedFields: (updateValues: object): string[] =>
    Object.keys(updateValues).filter((key) => key !== 'updatedAt'),
  AuditAction,
  AuditResourceType,
}
