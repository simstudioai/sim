import type { MothershipSettingsScope } from '@/lib/api/contracts/mothership-settings'

export interface SettingsSection {
  id: string
  label: string
  uiSection?: string
  cli?: string[]
  userSetup?: string
  /** How the section's settings behave, for an agent acting on them. */
  guidance?: string
}

/** Navigation hints are not grants. Each selected operation rechecks its actual role and entitlement. */
export const settingsSections: Record<MothershipSettingsScope, readonly SettingsSection[]> = {
  account: [
    { id: 'profile', label: 'Profile', uiSection: 'general' },
    { id: 'preferences', label: 'Preferences', uiSection: 'general' },
    {
      id: 'billing',
      label: 'Subscription and payments',
      uiSection: 'billing',
      cli: ['billing status', 'billing logs'],
      userSetup:
        'Spending caps are available here. Subscription and payment changes use the billing UI.',
    },
    {
      id: 'api-keys',
      label: 'Personal API keys',
      uiSection: 'personal-api-keys',
      userSetup: 'Key creation and secure one-time display use the API key UI.',
    },
    {
      id: 'security',
      label: 'Password, authorized apps and account deletion',
      uiSection: 'general',
      userSetup: 'Account security and deletion require the existing authenticated user flow.',
    },
  ],
  organization: [
    { id: 'general', label: 'Organization identity', uiSection: 'members' },
    { id: 'members', label: 'Members and invitations', uiSection: 'members' },
    {
      id: 'workspaces',
      label: 'Organization workspaces and what departed members left',
      uiSection: 'workspaces',
    },
    { id: 'billing', label: 'Organization billing', uiSection: 'billing' },
    { id: 'usage', label: 'Usage tracking', uiSection: 'usage' },
    {
      id: 'byok',
      label: 'Organization provider keys',
      userSetup:
        'Organization provider secrets are configured from an accessible workspace’s BYOK settings by selecting Organization scope. Use settings open for that explicit workspace; there is no separate organization BYOK page.',
    },
    {
      id: 'audit-logs',
      label: 'Audit logs',
      uiSection: 'audit-logs',
      cli: ['audit-logs list', 'audit-logs get'],
    },
    {
      id: 'access-control',
      label: 'Permission groups',
      uiSection: 'access-control',
      guidance:
        'A workspace follows the one non-default group that lists it, else the default group, else no restrictions. A group governs everyone in its workspaces except organization owners and Admins acting for themselves, and names no people: to give someone more, use a grant. A workspace can be in one non-default group, so move it by removing it from the other group first. Updating workspaceIds replaces the whole list, so read the group’s workspaces first and send every one to keep. For everyone else, creating personal API keys, Search API, and signing in to OAuth apps or the CLI follow the default group plus grants that apply everywhere; using those credentials in a workspace is also checked against that workspace’s group, its grants, and the person’s grants there.',
    },
    {
      id: 'grants',
      label: 'Access grants and who has what',
      uiSection: 'grants',
      guidance:
        'A grant gives more access, optionally until an end date, and turns on only items a workspace’s group marks Can request. A `people` grant is for the people it names or a directory group’s members, everywhere or in chosen workspaces, and counts only when that person is the one acting. A `workspaces` grant is for everyone working in its workspaces and every run there; it is the only kind schedule, webhook, workspace API key and public chat runs use, so give trigger blocks such as Schedule, and the public API, with one. Its audience cannot change once created. Account items such as Search API and OAuth apps need a people grant that applies everywhere. To explain what someone can use and what decided it, read their effective access.',
    },
    {
      id: 'requests',
      label: 'Access requests',
      uiSection: 'requests',
      guidance:
        'Preview and approve a permission request with the same outcome. Use `grant`, which gives only the requester the item and is what Settings offers first, unless the admin asks to change the group for everyone it governs (`policy`, which applies when outcome is omitted).',
    },
    {
      id: 'sim-links',
      label: 'Links',
      userSetup:
        'Members browse and follow links on the organization Links page. Available only where Links are enabled for the organization.',
    },
    {
      id: 'sso',
      label: 'Single sign-on and provisioning',
      uiSection: 'sso',
      userSetup:
        'Domain metadata, claims, verification checks and removal are available here. DNS challenges, provider credentials and provisioning tokens use the SSO setup UI.',
    },
    {
      id: 'security',
      label: 'Session policy',
      uiSection: 'security',
      userSetup:
        'Revoking sessions uses the authenticated Settings flow so it can preserve your current browser session.',
    },
    { id: 'data-retention', label: 'Retention policies', uiSection: 'data-retention' },
    {
      id: 'data-drains',
      label: 'Data drains',
      uiSection: 'data-drains',
      userSetup:
        'Create drains and change destination credentials in the secure Settings form. Existing drains support status, scheduling, testing, runs and deletion here.',
    },
    {
      id: 'api-keys',
      label: 'Organization API keys',
      uiSection: 'api-keys',
      userSetup: 'Create keys in the Settings form, which shows each secret once.',
    },
    {
      id: 'connected-accounts',
      label: 'Connected account groups',
      uiSection: 'connected-accounts',
    },
    { id: 'integrations', label: 'Search sources', uiSection: 'integrations' },
    {
      id: 'search-mcp',
      label: 'Search MCP',
      uiSection: 'search-mcp',
      userSetup: 'Use the existing Search MCP connection UI to authorize a client.',
    },
    {
      id: 'search-slack',
      label: 'Search in Slack',
      uiSection: 'search-slack',
      userSetup: 'Slack installation requires its OAuth setup UI.',
    },
    {
      id: 'glean-import',
      label: 'Import',
      uiSection: 'glean-import',
      userSetup: 'Each person signs in to their own Glean and chooses what comes over.',
    },
    {
      id: 'recently-deleted',
      label: 'Recently deleted organization chats',
      uiSection: 'recently-deleted',
    },
  ],
  workspace: [
    { id: 'general', label: 'Workspace name and logo' },
    {
      id: 'teammates',
      label: 'Teammates',
      uiSection: 'teammates',
      cli: [
        'workspaces members list',
        'workspaces members update',
        'workspaces members remove',
        'workspaces invitations create',
      ],
    },
    {
      id: 'secrets',
      label: 'Environment variables',
      uiSection: 'secrets',
      cli: ['secrets list', 'secrets set', 'secrets delete'],
    },
    {
      id: 'byok',
      label: 'Provider API keys',
      uiSection: 'byok',
      userSetup: 'Secret values are collected by the provider-key setup UI.',
    },
    {
      id: 'sandboxes',
      label: 'Sandboxes',
      uiSection: 'sandboxes',
      cli: [
        'sandboxes list',
        'sandboxes get',
        'sandboxes create',
        'sandboxes update',
        'sandboxes delete',
      ],
    },
    {
      id: 'custom-tools',
      label: 'Custom tools',
      uiSection: 'custom-tools',
      cli: [
        'custom-tools list',
        'custom-tools get',
        'custom-tools create',
        'custom-tools update',
        'custom-tools delete',
      ],
    },
    {
      id: 'mcp',
      label: 'MCP connections',
      uiSection: 'mcp',
      cli: [
        'mcp-servers list',
        'mcp-servers get',
        'mcp-servers create',
        'mcp-servers update',
        'mcp-servers delete',
      ],
    },
    {
      id: 'workflow-mcp-servers',
      label: 'Workflow MCP servers',
      uiSection: 'workflow-mcp-servers',
      cli: [
        'workflow-mcp-servers list',
        'workflow-mcp-servers get',
        'workflow-mcp-servers create',
        'workflow-mcp-servers update',
        'workflow-mcp-servers delete',
      ],
    },
    {
      id: 'api-keys',
      label: 'Workspace API keys',
      uiSection: 'api-keys',
      userSetup:
        'Use generate_api_key to create a workspace key with its existing secure one-time display. This section lists, renames and revokes keys.',
    },
    { id: 'inbox', label: 'Email inbox', uiSection: 'inbox' },
    {
      id: 'recently-deleted',
      label: 'Recently deleted resources',
      uiSection: 'recently-deleted',
      cli: [
        'workflows list',
        'workflows restore',
        'files list',
        'files restore',
        'knowledge list',
        'knowledge restore',
        'tables list',
        'tables restore',
        'files folders restore',
        'tables folders restore',
      ],
      userSetup:
        'Chat listing and restoration are available here. For other resource families, read their CLI reference, list with scope archived, then restore the selected ID in the explicit workspace.',
    },
    {
      id: 'forks',
      label: 'Workspace forks',
      uiSection: 'forks',
      cli: ['workspaces lineage', 'workspaces fork', 'workspaces pull', 'workspaces push'],
    },
    { id: 'custom-blocks', label: 'Custom blocks', uiSection: 'custom-blocks' },
    {
      id: 'self-host',
      label: 'Self-hosting',
      uiSection: 'self-host',
      userSetup: 'Managed deployment changes use the existing setup UI.',
    },
  ],
}
