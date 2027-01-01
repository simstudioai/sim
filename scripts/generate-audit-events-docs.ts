#!/usr/bin/env bun
/**
 * Generates the audit event reference (`platform/enterprise/audit-events.mdx`) from `AuditAction`,
 * so every action of a released feature is listed and none is listed that does not exist.
 *
 * The meaning of each action is written below, from the code that records it. Adding an action to
 * `@sim/audit` fails `check:audit-events-docs` until it has one here. Actions in `RETIRED_ACTIONS`
 * are listed separately, because stored entries still carry them.
 *
 * Usage:
 *   bun run generate:audit-events-docs   # write
 *   bun run check:audit-events-docs      # fail when the page is stale or an action has no meaning
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { AuditAction } from '../packages/audit/src/types'
import { RETIRED_ACTIONS } from './check-audit-coverage'

const ROOT = path.resolve(import.meta.dir, '..')
const OUTPUT = path.join(ROOT, 'apps/docs/content/docs/platform/enterprise/audit-events.mdx')

type Action = keyof typeof AuditAction

/** What each action means to someone reading the log, by the category the page lists it under. */
const EVENTS: Readonly<Record<string, Partial<Record<Action, string>>>> = {
  'Sign-in and sessions': {
    AUTH_LOGIN_SUCCEEDED: 'A person signed in.',
    AUTH_LOGIN_FAILED: 'A sign-in attempt was rejected.',
    AUTH_SECOND_FACTOR_REQUIRED:
      'A sign-in was accepted and is waiting for a second factor. Without a later `auth.login_succeeded`, it went no further.',
    AUTH_LOGOUT: 'A person signed out.',
    AUTH_SESSIONS_REVOKED:
      "One or more of a person's sessions were ended, by the person, an administrator, or a two-factor requirement.",
    AUTH_IDENTITY_LINKED:
      'A sign-in identity, such as Google or SSO, was linked to an existing account.',
    AUTH_IMPERSONATION_STARTED: 'A Sim operator started acting as a user.',
    AUTH_IMPERSONATION_ENDED: 'A Sim operator stopped acting as a user.',
    AUTH_TWO_FACTOR_ENABLED: 'A person turned on two-factor authentication.',
    AUTH_TWO_FACTOR_CHANGED: 'A person changed their authenticator app.',
    AUTH_TWO_FACTOR_DISABLED: 'A person turned off two-factor authentication.',
    AUTH_TWO_FACTOR_BACKUP_CODES_REGENERATED: 'A person regenerated their backup codes.',
    AUTH_TWO_FACTOR_RESET: "An administrator reset a person's two-factor authentication.",
    AUTH_TWO_FACTOR_LOCKED: 'Two-factor codes were locked after repeated failures.',
    PASSWORD_RESET_REQUESTED: 'A password reset was requested.',
    PASSWORD_RESET: 'A password was reset.',
    ACCOUNT_DELETED: 'A person deleted their account.',
  },
  'Admin exemptions': {
    ACCESS_EXEMPTION_USED:
      'An organization owner or Admin did something their permission group blocks for members. `metadata.restriction` names the restriction and the resource is the group.',
  },
  'Refused access': {
    ACCESS_DENIED:
      'A signed-in person, an API key, or an app was refused an operation for lack of access. `metadata.operation` names the operation and `metadata.reason` the reason.',
    API_KEY_REJECTED:
      'A known API key was refused, for example because it expired or its owner is suspended.',
    AUTH_REFRESH_TOKEN_REUSED:
      "A connected app's refresh token was used twice, a sign that it was copied. Sim revoked the app's access.",
    SCIM_CREDENTIAL_REJECTED: 'A SCIM request used a token that is no longer valid.',
    WEBHOOK_REQUEST_REJECTED: 'An incoming webhook request failed its authentication.',
    CHAT_ACCESS_FAILED:
      'A visitor to a deployed chat failed its password, email code, or sign-in check.',
    FILE_SHARE_ACCESS_FAILED:
      'A visitor to a shared file failed its password, email code, or sign-in check.',
  },
  'API keys and connected apps': {
    API_KEY_CREATED: 'A workspace API key was created.',
    API_KEY_UPDATED: 'A workspace API key was renamed.',
    API_KEY_REVOKED: 'A workspace API key was revoked.',
    PERSONAL_API_KEY_CREATED: 'A person created a personal API key.',
    PERSONAL_API_KEY_REVOKED: 'A person revoked a personal API key.',
    ORGANIZATION_API_KEY_CREATED: 'An organization API key was created.',
    ORGANIZATION_API_KEY_REVOKED: 'An organization API key was revoked.',
    OAUTH_APP_AUTHORIZED: 'A person gave an app access to their Sim account.',
    OAUTH_APP_REVOKED: "An app's access to one or more Sim accounts ended.",
    BYOK_KEY_CREATED: 'A model or service provider key was added.',
    BYOK_KEY_UPDATED: 'A model or service provider key was changed.',
    BYOK_KEY_DELETED: 'A model or service provider key was removed.',
  },
  'Organization settings': {
    ORGANIZATION_CREATED: 'An organization was created.',
    ORGANIZATION_UPDATED:
      'An organization setting changed. The description says which, such as Search sources or Slack installation.',
    ORGANIZATION_DELETED: 'An organization was deleted.',
    ORGANIZATION_SESSION_POLICY_UPDATED: 'The session policy changed.',
    ORGANIZATION_SESSIONS_REVOKED: "Members' sessions were ended for the whole organization.",
    ORGANIZATION_TWO_FACTOR_POLICY_UPDATED: 'The two-factor requirement was turned on or off.',
    ORGANIZATION_SSO_POLICY_UPDATED: 'The SSO requirement was turned on or off.',
    ORGANIZATION_SSO_PROVIDER_CREATED: 'An SSO provider was added.',
    ORGANIZATION_SSO_PROVIDER_UPDATED: 'An SSO provider was changed.',
    ORGANIZATION_SSO_PROVIDER_DELETED: 'An SSO provider was deleted.',
    ORGANIZATION_SSO_PRIMARY_PROVIDER_CHANGED: "A domain's primary SSO provider changed.",
    ORGANIZATION_DOMAIN_ADDED: 'A domain was added for verification.',
    ORGANIZATION_DOMAIN_VERIFIED: 'A domain was verified.',
    ORGANIZATION_DOMAIN_REMOVED: 'A domain was removed.',
    ORGANIZATION_WEBHOOK_CREATED: 'An organization webhook was registered.',
    ORGANIZATION_WEBHOOK_UPDATED: 'An organization webhook was changed.',
    ORGANIZATION_WEBHOOK_DELETED: 'An organization webhook was deleted.',
    ORGANIZATION_WEBHOOK_DISABLED:
      'Sim turned off an organization webhook after repeated delivery failures.',
    ORGANIZATION_WEBHOOK_SECRET_ROTATED: "An organization webhook's signing secret was rotated.",
    ORGANIZATION_WEBHOOK_REDELIVERY_REQUESTED: 'A person asked for a delivery to be sent again.',
  },
  'Members and invitations': {
    ORG_MEMBER_ADDED: 'A person joined the organization.',
    ORG_MEMBER_REMOVED: 'A person left or was removed from the organization.',
    ORG_MEMBER_ROLE_CHANGED: "A member's organization role changed, or ownership was transferred.",
    ORG_MEMBER_SEAT_CLASS_CHANGED: 'A member was made Search-only, or given Platform access again.',
    ORG_MEMBER_PROFILE_UPDATED: "A member's directory profile was changed.",
    ORG_INVITATION_UPDATED: 'An organization invitation was changed.',
    ORG_INVITATION_RESENT: 'An organization invitation was sent again.',
    ORG_INVITATION_ACCEPTED: 'An organization invitation was accepted.',
    ORG_INVITATION_REJECTED: 'An organization invitation was declined.',
    ORG_INVITATION_REVOKED: 'An organization invitation was cancelled.',
    MEMBER_INVITED: 'A person was invited to the organization or a workspace.',
    MEMBER_ADDED: 'A person was added to a workspace.',
    MEMBER_REMOVED: 'A person left or was removed from a workspace.',
    MEMBER_ROLE_CHANGED: "A person's workspace permission changed.",
    INVITATION_UPDATED: 'A workspace invitation was changed.',
    INVITATION_RESENT: 'A workspace invitation or a plan offer was sent again.',
    INVITATION_ACCEPTED: 'A workspace invitation was accepted.',
    INVITATION_REJECTED: 'A workspace invitation was declined.',
    INVITATION_REVOKED: 'A workspace invitation or a plan offer was cancelled.',
    ORG_PEOPLE_IMPORTED: 'People data was imported from a file.',
    ORG_PEOPLE_SYNC_CONFIGURED: 'People directory sync was set up or changed.',
    ORG_PEOPLE_SYNC_REQUESTED: 'A people directory sync was requested.',
    ORG_PEOPLE_SYNC_DISCONNECTED: 'People directory sync was disconnected.',
    ORG_PEOPLE_SYNC_ISSUES_EXPORTED: 'The warnings of a people directory sync were downloaded.',
  },
  'Directory provisioning (SCIM)': {
    SCIM_CONNECTION_ENABLED: 'SCIM provisioning was turned on.',
    SCIM_CONNECTION_DISABLED: 'SCIM provisioning was turned off.',
    SCIM_CONNECTION_SETTINGS_UPDATED: 'SCIM provisioning settings changed.',
    SCIM_RECONCILED: 'Sim corrected access that had drifted from the directory.',
    SCIM_CREDENTIAL_ISSUED: 'A SCIM token was created.',
    SCIM_CREDENTIAL_REVOKED: 'A SCIM token was revoked.',
    SCIM_USER_PROVISIONED: 'The directory added a person.',
    SCIM_USER_UPDATED: "The directory changed a person's details.",
    SCIM_USER_DEACTIVATED: 'The directory deactivated a person.',
    SCIM_USER_REACTIVATED: 'The directory reactivated a person.',
    SCIM_USER_DEPROVISIONED: 'The directory removed a person.',
    SCIM_GROUP_CREATED: 'The directory created a group.',
    SCIM_GROUP_UPDATED: 'The directory changed a group.',
    SCIM_GROUP_MEMBERSHIP_CHANGED: 'The directory changed who is in a group.',
    SCIM_GROUP_DELETED: 'The directory deleted a group.',
    SCIM_GROUP_MAPPING_UPSERTED: 'What a directory group gives in Sim was set or changed.',
    SCIM_GROUP_MAPPING_DELETED: 'What a directory group gives in Sim was removed.',
  },
  'Permission groups and access': {
    PERMISSION_GROUP_CREATED: 'A permission group was created.',
    PERMISSION_GROUP_UPDATED: 'A permission group was changed.',
    PERMISSION_GROUP_DELETED: 'A permission group was deleted.',
    ACCESS_GRANT_CREATED: 'An access grant was created.',
    ACCESS_GRANT_UPDATED: 'An access grant was changed.',
    ACCESS_GRANT_DELETED: 'An access grant was deleted.',
    ACCESS_GRANT_MEMBER_ADDED: 'One or more people were added to an access grant.',
    ACCESS_GRANT_MEMBER_REMOVED: 'A person was removed from an access grant.',
    ACCESS_GRANT_MEMBER_UPDATED: "The date a person's access through a grant ends was changed.",
    PERMISSION_ACCESS_REQUEST_CREATED: 'Access was requested.',
    PERMISSION_ACCESS_REQUEST_FULFILLED: 'An access request was approved.',
    PERMISSION_ACCESS_REQUEST_DECLINED: 'An access request was declined.',
    PERMISSION_ACCESS_REQUEST_CANCELLED: 'An access request was cancelled.',
    PERMISSION_ACCESS_REQUEST_CLOSED: 'An access request was closed without a decision.',
    PERMISSION_ACCESS_REQUEST_SETTINGS_CHANGED: 'The access request settings changed.',
  },
  'Credentials and secrets': {
    CREDENTIAL_CREATED: 'An account or credential was connected.',
    CREDENTIAL_UPDATED: 'A credential or its settings changed.',
    CREDENTIAL_RECONNECTED: 'A credential was reconnected.',
    CREDENTIAL_DELETED: 'A credential was deleted.',
    CREDENTIAL_ACCESSED:
      'A credential was used to reach its provider, for example by a workflow run or a knowledge connector.',
    CREDENTIAL_REFRESH_FAILED:
      'The provider refused to renew a credential, so it needs to be reconnected.',
    OAUTH_DISCONNECTED: 'A person disconnected a provider account.',
    CREDENTIAL_MEMBER_ADDED: 'A person was given access to a credential.',
    CREDENTIAL_MEMBER_REMOVED: "A person's access to a credential was removed.",
    CREDENTIAL_MEMBER_ROLE_CHANGED: "A person's role on a credential changed.",
    CREDENTIAL_GROUP_UPDATED: 'A connected-accounts group or what may use it changed.',
    CREDENTIAL_KEY_BOUND: 'A credential key was pointed at a credential.',
    CREDENTIAL_KEY_RELEASED: 'A credential key was detached from its credential.',
    ENVIRONMENT_UPDATED: 'Personal, workspace, or organization secrets were added or changed.',
    ENVIRONMENT_DELETED: 'Personal, workspace, or organization secrets were deleted.',
    SECRET_PROVENANCE_UNRECORDED:
      'A run used content without a record of which secrets it may contain, so Sim could not check it for them.',
  },
  Workspaces: {
    WORKSPACE_CREATED: 'A workspace was created.',
    WORKSPACE_UPDATED:
      "A workspace's settings changed, or it moved into or out of the organization.",
    WORKSPACE_DELETED: 'A workspace was archived or deleted.',
    WORKSPACE_EXPORTED: 'A workspace was exported.',
    WORKSPACE_USAGE_BUDGET_CHANGED: "A workspace's credit budget was set, changed, or removed.",
    WORKSPACE_FORKED: 'A workspace was forked.',
    WORKSPACE_FORK_PROMOTED: 'Changes were synced between a workspace and its fork.',
    WORKSPACE_FORK_ROLLED_BACK: 'The last sync into a workspace was rolled back.',
    WORKSPACE_FORK_UNLINKED: 'A fork was unlinked from its workspace.',
    WORKSPACE_FORK_SYNC_DEFAULT_CHANGED:
      'Whether new workflows are included in fork sync was changed.',
    WORKSPACE_FORK_MAPPINGS_UPDATED:
      "What a fork's resources map to in the other workspace changed.",
    INBOX_UPDATED: "The workspace's email inbox settings changed.",
    INBOX_SENDER_ADDED: 'An address was allowed to email the workspace inbox.',
    INBOX_SENDER_REMOVED: 'An address was no longer allowed to email the workspace inbox.',
  },
  'Workflows and deployments': {
    WORKFLOW_CREATED: 'A workflow was created or imported.',
    WORKFLOW_UPDATED:
      "A workflow was edited, renamed, or moved. One person's canvas edits within about five minutes share an entry.",
    WORKFLOW_DELETED: 'A workflow was archived.',
    WORKFLOW_RESTORED: 'A workflow was restored.',
    WORKFLOW_DUPLICATED: 'A workflow was duplicated.',
    WORKFLOW_EXPORTED: 'A workflow was exported.',
    WORKFLOW_VARIABLES_UPDATED: "A workflow's variables changed.",
    WORKFLOW_LOCKED: 'A workflow was locked.',
    WORKFLOW_UNLOCKED: 'A workflow was unlocked.',
    WORKFLOW_DEPLOYED: 'A workflow was deployed.',
    WORKFLOW_UNDEPLOYED: 'A workflow was undeployed.',
    WORKFLOW_DEPLOYMENT_ACTIVATED: 'A chosen deployment version was made live.',
    WORKFLOW_DEPLOYMENT_REVERTED: "A workflow's draft was set back to a deployment version.",
    WORKFLOW_PUBLIC_API_TOGGLED:
      'Running a workflow through the API without a key was turned on or off.',
    WORKFLOW_FORK_SYNC_EXCLUDED: 'A workflow was left out of fork sync.',
    WORKFLOW_FORK_SYNC_INCLUDED: 'A workflow was included in fork sync.',
    WORKFLOW_RUN_RESUMED: 'A person or API caller answered a step that had paused a run.',
    WORKFLOW_RUN_LOGS_EXPORTED: 'Workflow run logs were exported.',
    WORKFLOW_RUN_LOGS_PURGED:
      'Workflow run logs were permanently purged, or a purge of them started and could not finish.',
    SCHEDULE_UPDATED: "A workflow's schedule was turned on or off, by a person or by Sim.",
    WEBHOOK_UPDATED:
      "A workflow's webhook trigger was turned on or off, by a person or by Sim, or could not be removed from its provider.",
    CHAT_DEPLOYED: 'A chat was deployed.',
    CHAT_UPDATED: 'A deployed chat was changed.',
    CHAT_DELETED: 'A deployed chat was deleted.',
    CHAT_PASSWORD_VIEWED: "A person viewed a deployed chat's password.",
  },
  'Tools and Assistant activity': {
    TOOL_EXECUTED:
      'An integration or MCP tool was run. See [which runs are recorded](/platform/enterprise/audit-logs#tool-runs).',
    TOOL_PERMISSION_DECIDED: 'A person allowed or refused a tool the Assistant asked to run.',
    ASSISTANT_ACTION_REVIEWED: 'A person reviewed an account action the Assistant proposed.',
    SEARCH_API_CALLED:
      'Search or the Assistant was called with a personal API key or an OAuth app.',
    DESKTOP_TOOL_CALL_CLAIMED: 'The desktop app started an action on a computer for a chat.',
    DESKTOP_TOOL_CALL_COMPLETED: 'The desktop app reported the result of an action for a chat.',
    MCP_SERVER_ADDED: 'An MCP server was added, or workflows were published as one.',
    MCP_SERVER_UPDATED: 'An MCP server was changed.',
    MCP_SERVER_REMOVED: 'An MCP server was removed.',
    CUSTOM_TOOL_CREATED: 'A custom tool was created.',
    CUSTOM_TOOL_UPDATED: 'A custom tool was changed.',
    CUSTOM_TOOL_DELETED: 'A custom tool was deleted.',
    CUSTOM_BLOCK_PUBLISHED: 'A custom block was published.',
    CUSTOM_BLOCK_UPDATED: 'A custom block was changed.',
    CUSTOM_BLOCK_DELETED: 'A custom block was unpublished.',
    SKILL_CREATED: 'A skill was created.',
    SKILL_UPDATED: 'A skill was changed.',
    SKILL_DELETED: 'A skill was deleted.',
    SKILL_MEMBER_ADDED: 'A person was made an editor of a skill.',
    SKILL_MEMBER_REMOVED: 'A person was removed as an editor of a skill.',
    SANDBOX_CREATED: 'A sandbox was created.',
    SANDBOX_UPDATED: 'A sandbox was changed.',
    SANDBOX_DELETED: 'A sandbox was deleted.',
  },
  'Knowledge bases': {
    KNOWLEDGE_BASE_CREATED: 'A knowledge base was created.',
    KNOWLEDGE_BASE_UPDATED: 'A knowledge base was changed.',
    KNOWLEDGE_BASE_DELETED: 'A knowledge base was deleted.',
    KNOWLEDGE_BASE_RESTORED: 'A knowledge base was restored.',
    KNOWLEDGE_BASE_EXPORTED: 'A knowledge base was exported.',
    KNOWLEDGE_BASE_IMPORT_STARTED: 'A knowledge base import was started from a file.',
    DOCUMENT_UPLOADED: 'A document was added.',
    DOCUMENT_DOWNLOADED: "A document's original file was downloaded.",
    DOCUMENT_UPDATED: 'A document or its chunks changed.',
    DOCUMENT_DELETED: 'One or more documents were deleted.',
    DOCUMENT_KEPT: 'A document flagged for review was kept.',
    DOCUMENT_ARCHIVED: 'A document flagged for review was archived.',
    DOCUMENT_RESTORED: 'A document archived in review was restored.',
    CONNECTOR_CREATED: 'A connector was added.',
    CONNECTOR_UPDATED: 'A connector, its account, or its source permissions changed.',
    CONNECTOR_DELETED: 'A connector was deleted.',
    CONNECTOR_RESTORED: 'A connector was restored.',
    CONNECTOR_SYNCED: 'A person started a connector sync. Scheduled syncs are not recorded.',
    CONNECTOR_DOCUMENT_EXCLUDED: 'Synced documents were excluded from a connector.',
    CONNECTOR_DOCUMENT_RESTORED: 'Excluded connector documents were restored.',
    GLEAN_IMPORT_STARTED: 'An import from Glean was started.',
  },
  'Files, folders, and tables': {
    FILE_UPLOADED: 'A file was uploaded.',
    FILE_UPDATED: 'A file was renamed or its content changed.',
    FILE_MOVED: 'One or more files were moved.',
    FILE_DELETED: 'One or more files were deleted.',
    FILE_RESTORED: 'A file was restored.',
    FILE_DOWNLOADED: 'One or more files were downloaded or exported.',
    FILE_SHARED: "A file's public link was turned on or changed.",
    FILE_SHARE_DISABLED: "A file's public link was turned off.",
    FILE_REVERTED: 'A file was set back to an earlier version.',
    FILE_VERSION_DELETED: 'An earlier version of a file was permanently deleted.',
    FOLDER_CREATED: 'A folder was created.',
    FOLDER_UPDATED: 'A folder was changed.',
    FOLDER_MOVED: 'A folder was moved or renamed.',
    FOLDER_DUPLICATED: 'A folder was duplicated.',
    FOLDER_DELETED: 'One or more folders were deleted.',
    FOLDER_RESTORED: 'A folder was restored.',
    TABLE_CREATED: 'A table was created.',
    TABLE_UPDATED: "A table's rows, columns, or settings changed.",
    TABLE_DELETED: 'A table was archived.',
    TABLE_RESTORED: 'A table was restored.',
    TABLE_EXPORTED: 'A table was exported.',
    DASHBOARD_CREATED: 'A dashboard was created.',
    DASHBOARD_UPDATED: 'A dashboard was changed.',
  },
  'Meetings and links': {
    MEETING_SHARED: 'A meeting was shared.',
    MEETING_UNSHARED: 'A meeting was no longer shared.',
    MEETING_DELETED: 'A meeting was deleted.',
    MEETING_RESTORED: 'A deleted meeting was restored.',
    MEETING_CALENDAR_EVENT_LINKED: 'A meeting was linked to a calendar event.',
    MEETING_CALENDAR_EVENT_UNLINKED: 'A meeting was unlinked from its calendar event.',
    SIM_LINK_CREATED: 'A Sim Link was created.',
    SIM_LINK_UPDATED: 'A Sim Link was changed.',
    SIM_LINK_DELETED: 'A Sim Link was deleted.',
  },
  'Exports, drains, and retention': {
    AUDIT_LOGS_EXPORTED: 'The audit log was exported as CSV.',
    ORGANIZATION_USAGE_EXPORTED: 'Usage or member activity was exported.',
    DATA_DRAIN_CREATED: 'A data drain was created.',
    DATA_DRAIN_UPDATED: 'A data drain was changed.',
    DATA_DRAIN_DELETED: 'A data drain was deleted.',
    DATA_DRAIN_RAN: 'A person started a data drain run. Scheduled runs are not recorded.',
    DATA_DRAIN_TESTED: "A data drain's connection was tested.",
    DATA_DRAIN_FAILED:
      'A data drain started failing. It is recorded once until the drain recovers.',
    DATA_DRAIN_RECOVERED: 'A failing data drain delivered again.',
    DATA_RETENTION_APPLIED:
      "Data was permanently deleted because the organization's retention period ended. `metadata.deleted` counts what was deleted.",
  },
  'Billing and usage limits': {
    SUBSCRIPTION_CREATED: 'A subscription started.',
    SUBSCRIPTION_CANCELLED: 'A subscription was cancelled or its cancellation was requested.',
    SUBSCRIPTION_REFUNDED: 'A payment was refunded.',
    SUBSCRIPTION_TRANSFERRED: 'A subscription was moved to an organization.',
    SUBSCRIPTION_OFFERED: 'Sim offered a plan to a person.',
    ENTERPRISE_SUBSCRIPTION_PROVISIONED: 'An Enterprise subscription was requested or set up.',
    SPONSORED_SUBSCRIPTION_ISSUED: 'Sim gave the organization a sponsored subscription.',
    SPONSORSHIP_EXTENDED: "A sponsorship's end date was moved.",
    SPONSORSHIP_ENDED: 'A sponsorship was ended.',
    SPONSORSHIP_CONVERTED: 'A sponsorship was set to become a paid subscription.',
    SPONSORSHIP_CONTINUATION_SCHEDULED:
      'An owner chose to continue on a paid plan after a sponsorship.',
    SPONSORSHIP_CONTINUATION_WITHDRAWN: 'An owner withdrew that choice.',
    ORG_PLAN_CONVERTED: 'A subscription changed to another plan.',
    ORG_SEAT_PROVISIONED: 'Seats were added.',
    ORG_SEAT_DEPROVISIONED: 'Seats were removed.',
    ORG_MEMBER_USAGE_LIMIT_CHANGED: "A member's usage limit was set, changed, or cleared.",
    ORG_DEFAULT_MEMBER_USAGE_LIMIT_CHANGED: 'The default member usage limit changed.',
    CREDIT_PURCHASED: 'Credits were bought.',
    CREDIT_ISSUED: 'Sim added credits or a prepaid balance.',
    INVOICE_PAYMENT_SUCCEEDED: 'An invoice was paid.',
    INVOICE_PAYMENT_FAILED: 'An invoice payment failed.',
    OVERAGE_BILLED: 'Usage beyond the plan was billed.',
    BILLING_SYNC_RESOLVED: 'Sim support resolved a billing update that had failed.',
    CHARGE_DISPUTE_OPENED: 'A charge was disputed.',
    CHARGE_DISPUTE_CLOSED: 'A charge dispute was closed.',
    AWS_MARKETPLACE_LICENSE_REGISTERED: 'An AWS Marketplace subscription was registered.',
    AWS_MARKETPLACE_LICENSE_LINKED:
      'An AWS Marketplace subscription was linked to an organization.',
  },
  'Accounts changed by Sim operators': {
    USER_CREATED: 'An operator created a user account.',
    USER_BANNED: 'An operator banned a user.',
    USER_UNBANNED: "An operator lifted a user's ban.",
    USER_PLATFORM_ROLE_CHANGED: "An operator changed a user's role on the Sim deployment.",
  },
}

/** Events of features the docs do not cover yet. Move one into {@link EVENTS} when its feature ships. */
const UNRELEASED: ReadonlySet<string> = new Set<Action>([
  'CHANGELOG_RELEASE_PUBLISHED',
  'CHANGELOG_RELEASE_UPDATED',
  'PROJECT_ARCHIVED',
  'PROJECT_CREATED',
  'PROJECT_UPDATED',
])

/** Actions listed under no category, more than one, or although they are retired. */
function findProblems(): string[] {
  const listed = Object.values(EVENTS).flatMap((events) => Object.keys(events))
  const counts = new Map<string, number>()
  for (const action of listed) counts.set(action, (counts.get(action) ?? 0) + 1)
  return Object.keys(AuditAction).flatMap((action) => {
    const count = counts.get(action) ?? 0
    if (UNRELEASED.has(action)) {
      return count > 0 ? [`${action} has a meaning; remove it from UNRELEASED`] : []
    }
    const isRetired = RETIRED_ACTIONS.includes(action)
    if (isRetired && count > 0) return [`${action} is retired; remove its meaning`]
    if (!isRetired && count === 0) return [`${action} has no meaning; add one from its call sites`]
    return count > 1 ? [`${action} is listed under ${count} categories`] : []
  })
}

function table(events: Partial<Record<Action, string>>): string {
  const rows = (Object.entries(events) as Array<[Action, string]>).map(
    ([action, meaning]) => `| \`${AuditAction[action]}\` | ${meaning} |`
  )
  return ['| Event | Meaning |', '| --- | --- |', ...rows].join('\n')
}

function render(): string {
  const sections = Object.entries(EVENTS).map(
    ([category, events]) => `## ${category}\n\n${table(events)}`
  )
  const retired = Object.entries(AuditAction)
    .filter(([action]) => RETIRED_ACTIONS.includes(action))
    .map(([, value]) => `- \`${value}\``)
  return `---
title: Audit events
description: The events Sim records in the audit log, and what each one means
---

{/* Generated by scripts/generate-audit-events-docs.ts. Edit the meanings there, then run: bun run generate:audit-events-docs */}

Each [audit log](/platform/enterprise/audit-logs) entry has an \`action\` from this list. Use these names to filter the log, call the API, or write detection rules in your [SIEM](/platform/enterprise/siem).

The list covers the events Sim records, not every operation in Sim. An entry can stand for several repeats of the same event: see [Merged entries](/platform/enterprise/audit-logs#merged-entries).

${sections.join('\n\n')}

## Retired events

Sim no longer records these events. Entries recorded earlier keep them.

${retired.join('\n')}
`
}

const problems = findProblems()
if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`)
  console.error('\nEdit EVENTS or UNRELEASED in scripts/generate-audit-events-docs.ts.')
  process.exit(1)
}

const page = render()
const file = path.relative(ROOT, OUTPUT)
if (!process.argv.includes('--check')) {
  writeFileSync(OUTPUT, page)
  console.log(`Wrote ${file}`)
} else if (!existsSync(OUTPUT) || readFileSync(OUTPUT, 'utf8') !== page) {
  console.error(`✗ ${file} is stale. Run: bun run generate:audit-events-docs`)
  process.exit(1)
} else {
  console.log(`✓ ${file} lists every audit event`)
}
