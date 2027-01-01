/**
 * All auditable actions in the platform, grouped by resource type.
 */
export const AuditAction = {
  /** A signed-in person or a key was refused something. Repeats are merged: see `recordAccessDenied`. */
  ACCESS_DENIED: 'access.denied',
  ACCESS_EXEMPTION_USED: 'access.exemption_used',

  ACCOUNT_DELETED: 'account.deleted',
  AUTH_LOGIN_SUCCEEDED: 'auth.login_succeeded',
  AUTH_LOGIN_FAILED: 'auth.login_failed',
  AUTH_LOGOUT: 'auth.logout',
  /** A sign-in identity (Google, GitHub, SSO) was attached to an existing account. */
  AUTH_IDENTITY_LINKED: 'auth.identity_linked',
  /** A refresh token that was already used was presented again, a sign that it was stolen. */
  AUTH_REFRESH_TOKEN_REUSED: 'auth.refresh_token_reused',
  /** A correct password that still needs a second factor; without a login after it, it went no further. */
  AUTH_SECOND_FACTOR_REQUIRED: 'auth.second_factor_required',
  AUTH_IMPERSONATION_STARTED: 'auth.impersonation_started',
  AUTH_IMPERSONATION_ENDED: 'auth.impersonation_ended',
  AUTH_SESSIONS_REVOKED: 'auth.sessions_revoked',
  AUTH_TWO_FACTOR_ENABLED: 'auth.two_factor_enabled',
  AUTH_TWO_FACTOR_CHANGED: 'auth.two_factor_changed',
  AUTH_TWO_FACTOR_DISABLED: 'auth.two_factor_disabled',
  AUTH_TWO_FACTOR_BACKUP_CODES_REGENERATED: 'auth.two_factor_backup_codes_regenerated',
  AUTH_TWO_FACTOR_RESET: 'auth.two_factor_reset',
  AUTH_TWO_FACTOR_LOCKED: 'auth.two_factor_locked',
  AUDIT_LOGS_EXPORTED: 'audit_logs.exported',

  AWS_MARKETPLACE_LICENSE_LINKED: 'aws_marketplace_license.linked',
  AWS_MARKETPLACE_LICENSE_REGISTERED: 'aws_marketplace_license.registered',

  API_KEY_CREATED: 'api_key.created',
  API_KEY_UPDATED: 'api_key.updated',
  API_KEY_REVOKED: 'api_key.revoked',
  /** A known key was refused because it expired or its owner may no longer use it. */
  API_KEY_REJECTED: 'api_key.rejected',
  PERSONAL_API_KEY_CREATED: 'personal_api_key.created',
  PERSONAL_API_KEY_REVOKED: 'personal_api_key.revoked',
  ORGANIZATION_API_KEY_CREATED: 'organization_api_key.created',
  ORGANIZATION_API_KEY_REVOKED: 'organization_api_key.revoked',
  ORGANIZATION_WEBHOOK_CREATED: 'organization_webhook.created',
  ORGANIZATION_WEBHOOK_UPDATED: 'organization_webhook.updated',
  ORGANIZATION_WEBHOOK_DELETED: 'organization_webhook.deleted',
  /** Sim turned the webhook off after repeated delivery failures. */
  ORGANIZATION_WEBHOOK_DISABLED: 'organization_webhook.disabled',
  ORGANIZATION_WEBHOOK_SECRET_ROTATED: 'organization_webhook.secret_rotated',
  ORGANIZATION_WEBHOOK_REDELIVERY_REQUESTED: 'organization_webhook.redelivery_requested',

  // OAuth apps (Sim as the authorization server)
  OAUTH_APP_AUTHORIZED: 'oauth_app.authorized',
  OAUTH_APP_REVOKED: 'oauth_app.revoked',

  BYOK_KEY_CREATED: 'byok_key.created',
  BYOK_KEY_UPDATED: 'byok_key.updated',
  BYOK_KEY_DELETED: 'byok_key.deleted',

  CHAT_DEPLOYED: 'chat.deployed',
  CHAT_UPDATED: 'chat.updated',
  ASSISTANT_ACTION_REVIEWED: 'assistant_action.reviewed',
  CHAT_DELETED: 'chat.deleted',
  CHAT_PASSWORD_VIEWED: 'chat.password_viewed',
  /** Someone failed the password, email code, or sign-in a deployed chat asks for. */
  CHAT_ACCESS_FAILED: 'chat.access_failed',

  CHANGELOG_RELEASE_PUBLISHED: 'changelog_release.published',
  CHANGELOG_RELEASE_UPDATED: 'changelog_release.updated',

  // Custom Blocks (deploy-as-block)
  CUSTOM_BLOCK_PUBLISHED: 'custom_block.published',
  CUSTOM_BLOCK_UPDATED: 'custom_block.updated',
  CUSTOM_BLOCK_DELETED: 'custom_block.deleted',

  DASHBOARD_CREATED: 'dashboard.created',
  DASHBOARD_UPDATED: 'dashboard.updated',

  CUSTOM_TOOL_CREATED: 'custom_tool.created',
  CUSTOM_TOOL_UPDATED: 'custom_tool.updated',
  CUSTOM_TOOL_DELETED: 'custom_tool.deleted',

  DATA_DRAIN_CREATED: 'data_drain.created',
  DATA_DRAIN_UPDATED: 'data_drain.updated',
  DATA_DRAIN_DELETED: 'data_drain.deleted',
  DATA_DRAIN_RAN: 'data_drain.ran',
  DATA_DRAIN_TESTED: 'data_drain.tested',
  /** A drain started failing; the runs that keep failing after it record nothing. */
  DATA_DRAIN_FAILED: 'data_drain.failed',
  DATA_DRAIN_RECOVERED: 'data_drain.recovered',

  /** Data was permanently deleted because the organization's retention period ended. */
  DATA_RETENTION_APPLIED: 'data_retention.applied',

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
  SPONSORED_SUBSCRIPTION_ISSUED: 'subscription.sponsored_issued',
  SUBSCRIPTION_OFFERED: 'subscription.offered',
  SPONSORSHIP_EXTENDED: 'subscription.sponsorship_extended',
  SPONSORSHIP_ENDED: 'subscription.sponsorship_ended',
  SPONSORSHIP_CONTINUATION_SCHEDULED: 'subscription.sponsorship_continuation_scheduled',
  SPONSORSHIP_CONTINUATION_WITHDRAWN: 'subscription.sponsorship_continuation_withdrawn',
  SPONSORSHIP_CONVERTED: 'subscription.sponsorship_converted',

  CONNECTOR_DOCUMENT_RESTORED: 'connector_document.restored',
  CONNECTOR_DOCUMENT_EXCLUDED: 'connector_document.excluded',

  /** A desktop's background executor taking, then reporting on, a chat's action on the machine. */
  DESKTOP_TOOL_CALL_CLAIMED: 'desktop_tool_call.claimed',
  DESKTOP_TOOL_CALL_COMPLETED: 'desktop_tool_call.completed',

  /**
   * A built-in integration tool run directly for a person, through the v2 API or Sim's MCP
   * server, outside any workflow or chat. Recorded for reads and writes alike.
   */
  TOOL_EXECUTED: 'tool.executed',
  /** A person allowed or refused a tool call the Assistant asked to make. */
  TOOL_PERMISSION_DECIDED: 'tool.permission_decided',
  /** Organization Search or the Assistant called with a personal API key. */
  SEARCH_API_CALLED: 'search_api.called',

  DOCUMENT_UPLOADED: 'document.uploaded',
  DOCUMENT_DOWNLOADED: 'document.downloaded',
  DOCUMENT_UPDATED: 'document.updated',
  DOCUMENT_DELETED: 'document.deleted',
  DOCUMENT_KEPT: 'document.kept',
  DOCUMENT_ARCHIVED: 'document.archived',
  DOCUMENT_RESTORED: 'document.restored',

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
  /** Someone failed the password, email code, or sign-in a shared link asks for. */
  FILE_SHARE_ACCESS_FAILED: 'file.share_access_failed',
  FILE_DOWNLOADED: 'file.downloaded',
  /** A file's content was set back to one of its previous versions. */
  FILE_REVERTED: 'file.reverted',
  /** A superseded version of a file's content was permanently deleted. */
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

  /** The workspace's email inbox: its address, whether it is on, and what an emailed task may use. */
  INBOX_UPDATED: 'inbox.updated',
  INBOX_SENDER_ADDED: 'inbox.sender_added',
  INBOX_SENDER_REMOVED: 'inbox.sender_removed',

  CONNECTOR_CREATED: 'connector.created',
  CONNECTOR_UPDATED: 'connector.updated',
  CONNECTOR_DELETED: 'connector.deleted',
  CONNECTOR_SYNCED: 'connector.synced',
  CONNECTOR_RESTORED: 'connector.restored',

  GLEAN_IMPORT_STARTED: 'glean_import.started',

  KNOWLEDGE_BASE_CREATED: 'knowledge_base.created',
  KNOWLEDGE_BASE_UPDATED: 'knowledge_base.updated',
  KNOWLEDGE_BASE_DELETED: 'knowledge_base.deleted',
  KNOWLEDGE_BASE_RESTORED: 'knowledge_base.restored',
  KNOWLEDGE_BASE_EXPORTED: 'knowledge_base.exported',
  KNOWLEDGE_BASE_IMPORT_STARTED: 'knowledge_base.import_started',

  MCP_SERVER_ADDED: 'mcp_server.added',
  MCP_SERVER_UPDATED: 'mcp_server.updated',
  MCP_SERVER_REMOVED: 'mcp_server.removed',

  MEETING_CALENDAR_EVENT_LINKED: 'meeting.calendar_event_linked',
  MEETING_CALENDAR_EVENT_UNLINKED: 'meeting.calendar_event_unlinked',
  MEETING_DELETED: 'meeting.deleted',
  MEETING_RESTORED: 'meeting.restored',
  MEETING_SHARED: 'meeting.shared',
  MEETING_UNSHARED: 'meeting.unshared',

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
  /** The provider refused to renew the credential, so it needs reconnecting. */
  CREDENTIAL_REFRESH_FAILED: 'credential.refresh_failed',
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
  /** Usage or member activity was downloaded as a file. */
  ORGANIZATION_USAGE_EXPORTED: 'organization.usage_exported',
  ORGANIZATION_SESSION_POLICY_UPDATED: 'organization.session_policy.updated',
  ORGANIZATION_SSO_POLICY_UPDATED: 'organization.sso_policy.updated',
  ORGANIZATION_TWO_FACTOR_POLICY_UPDATED: 'organization.two_factor_policy.updated',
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
  ORG_MEMBER_SEAT_CLASS_CHANGED: 'org_member.seat_class_changed',
  ORG_MEMBER_USAGE_LIMIT_CHANGED: 'org_member.usage_limit_changed',
  ORG_DEFAULT_MEMBER_USAGE_LIMIT_CHANGED: 'organization.default_member_usage_limit_changed',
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

  ACCESS_GRANT_CREATED: 'access_grant.created',
  ACCESS_GRANT_UPDATED: 'access_grant.updated',
  ACCESS_GRANT_DELETED: 'access_grant.deleted',
  ACCESS_GRANT_MEMBER_ADDED: 'access_grant_member.added',
  ACCESS_GRANT_MEMBER_REMOVED: 'access_grant_member.removed',
  ACCESS_GRANT_MEMBER_UPDATED: 'access_grant_member.updated',

  PERMISSION_GROUP_CREATED: 'permission_group.created',
  PERMISSION_GROUP_UPDATED: 'permission_group.updated',
  PERMISSION_GROUP_DELETED: 'permission_group.deleted',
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
  /** An incoming request failed the webhook's signature, token, or IP allowlist. */
  WEBHOOK_REQUEST_REJECTED: 'webhook.request_rejected',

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
  WORKFLOW_RUN_LOGS_EXPORTED: 'workflow.run_logs_exported',
  WORKFLOW_RUN_LOGS_PURGED: 'workflow.run_logs_purged',
  /** Someone answered a step that paused a run for a person's decision. */
  WORKFLOW_RUN_RESUMED: 'workflow.run_resumed',

  /** A platform admin changed an account. */
  USER_BANNED: 'user.banned',
  USER_UNBANNED: 'user.unbanned',
  USER_CREATED: 'user.created',
  USER_PLATFORM_ROLE_CHANGED: 'user.platform_role_changed',

  WORKSPACE_CREATED: 'workspace.created',
  WORKSPACE_UPDATED: 'workspace.updated',
  WORKSPACE_DELETED: 'workspace.deleted',
  WORKSPACE_DUPLICATED: 'workspace.duplicated',
  WORKSPACE_FORKED: 'workspace.forked',
  WORKSPACE_FORK_PROMOTED: 'workspace.fork_promoted',
  WORKSPACE_FORK_ROLLED_BACK: 'workspace.fork_rolled_back',
  WORKSPACE_FORK_UNLINKED: 'workspace.fork_unlinked',
  WORKSPACE_FORK_SYNC_DEFAULT_CHANGED: 'workspace.fork_sync_default_changed',
  WORKSPACE_FORK_MAPPINGS_UPDATED: 'workspace.fork_mappings_updated',
  WORKSPACE_EXPORTED: 'workspace.exported',
  WORKSPACE_USAGE_BUDGET_CHANGED: 'workspace.usage_budget_changed',
  SCIM_CONNECTION_ENABLED: 'scim_connection.enabled',
  SCIM_CONNECTION_DISABLED: 'scim_connection.disabled',
  SCIM_CONNECTION_SETTINGS_UPDATED: 'scim_connection.settings_updated',
  SCIM_CREDENTIAL_ISSUED: 'scim_credential.issued',
  SCIM_CREDENTIAL_REVOKED: 'scim_credential.revoked',
  SCIM_CREDENTIAL_REJECTED: 'scim_credential.rejected',
  /** A reconciliation corrected access that had drifted from the directory. */
  SCIM_RECONCILED: 'scim_connection.reconciled',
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

export type AuditActionType = (typeof AuditAction)[keyof typeof AuditAction]

/**
 * All resource types that can appear in audit log entries.
 */
export const AuditResourceType = {
  ACCESS_GRANT: 'access_grant',
  ACCOUNT: 'account',
  API_KEY: 'api_key',
  AWS_MARKETPLACE_LICENSE: 'aws_marketplace_license',
  BILLING: 'billing',
  BYOK_KEY: 'byok_key',
  CHANGELOG_RELEASE: 'changelog_release',
  CHAT: 'chat',
  CONNECTOR: 'connector',
  CREDENTIAL: 'credential',
  CREDENTIAL_GROUP: 'credential_group',
  CUSTOM_BLOCK: 'custom_block',
  CUSTOM_TOOL: 'custom_tool',
  DASHBOARD: 'dashboard',
  DATA_DRAIN: 'data_drain',
  DESKTOP_DEVICE: 'desktop_device',
  DOCUMENT: 'document',
  ENVIRONMENT: 'environment',
  FILE: 'file',
  FOLDER: 'folder',
  KNOWLEDGE_BASE: 'knowledge_base',
  MCP_SERVER: 'mcp_server',
  MEETING: 'meeting',
  OAUTH: 'oauth',
  OAUTH_CLIENT: 'oauth_client',
  ORGANIZATION: 'organization',
  ORGANIZATION_WEBHOOK: 'organization_webhook',
  PASSWORD: 'password',
  PERMISSION_GROUP: 'permission_group',
  PERMISSION_ACCESS_REQUEST: 'permission_access_request',
  PROJECT: 'project',
  SANDBOX: 'sandbox',
  SCHEDULE: 'schedule',
  SCIM_CONNECTION: 'scim_connection',
  SCIM_GROUP: 'scim_group',
  /** Not a stored resource: the workspace's secrets, as the thing put at risk. */
  SECRET_PROVENANCE: 'secret_provenance',
  SIM_LINK: 'sim_link',
  SKILL: 'skill',
  SUBSCRIPTION: 'subscription',
  TABLE: 'table',
  /** Not a stored resource: a built-in integration tool, identified by its tool id. */
  TOOL: 'tool',
  USER: 'user',
  WEBHOOK: 'webhook',
  WORKFLOW: 'workflow',
  WORKSPACE: 'workspace',
} as const

export type AuditResourceTypeValue = (typeof AuditResourceType)[keyof typeof AuditResourceType]
