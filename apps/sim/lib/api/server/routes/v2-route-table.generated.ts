/**
 * GENERATED — do not edit. Source of truth: the route files under apps/sim/app/api/v2.
 * Regenerate with `bun run generate:v2-route-table`; `check:v2-route-table` fails on drift.
 */

export interface V2RouteEntry {
  /** The URL pattern, with `{name}` for each dynamic segment. */
  pattern: string
  load: () => Promise<object>
}

export const V2_ROUTES: readonly V2RouteEntry[] = [
  {
    pattern: '/api/v2/audit-logs',
    load: () => import('@/app/api/v2/audit-logs/route'),
  },
  {
    pattern: '/api/v2/audit-logs/{auditLogId}',
    load: () => import('@/app/api/v2/audit-logs/[auditLogId]/route'),
  },
  {
    pattern: '/api/v2/billing/logs',
    load: () => import('@/app/api/v2/billing/logs/route'),
  },
  {
    pattern: '/api/v2/billing/status',
    load: () => import('@/app/api/v2/billing/status/route'),
  },
  {
    pattern: '/api/v2/blocks',
    load: () => import('@/app/api/v2/blocks/route'),
  },
  {
    pattern: '/api/v2/blocks/{blockId}',
    load: () => import('@/app/api/v2/blocks/[blockId]/route'),
  },
  {
    pattern: '/api/v2/chat',
    load: () => import('@/app/api/v2/chat/route'),
  },
  {
    pattern: '/api/v2/chat-deployments',
    load: () => import('@/app/api/v2/chat-deployments/route'),
  },
  {
    pattern: '/api/v2/connector-types',
    load: () => import('@/app/api/v2/connector-types/route'),
  },
  {
    pattern: '/api/v2/credentials',
    load: () => import('@/app/api/v2/credentials/route'),
  },
  {
    pattern: '/api/v2/credentials/{credentialId}',
    load: () => import('@/app/api/v2/credentials/[credentialId]/route'),
  },
  {
    pattern: '/api/v2/credentials/{credentialId}/members',
    load: () => import('@/app/api/v2/credentials/[credentialId]/members/route'),
  },
  {
    pattern: '/api/v2/credentials/{credentialId}/members/{userId}',
    load: () => import('@/app/api/v2/credentials/[credentialId]/members/[userId]/route'),
  },
  {
    pattern: '/api/v2/credentials/connections',
    load: () => import('@/app/api/v2/credentials/connections/route'),
  },
  {
    pattern: '/api/v2/credentials/providers',
    load: () => import('@/app/api/v2/credentials/providers/route'),
  },
  {
    pattern: '/api/v2/credentials/workload-identity/subjects',
    load: () => import('@/app/api/v2/credentials/workload-identity/subjects/route'),
  },
  {
    pattern: '/api/v2/custom-tools',
    load: () => import('@/app/api/v2/custom-tools/route'),
  },
  {
    pattern: '/api/v2/custom-tools/{customToolId}',
    load: () => import('@/app/api/v2/custom-tools/[customToolId]/route'),
  },
  {
    pattern: '/api/v2/files',
    load: () => import('@/app/api/v2/files/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}',
    load: () => import('@/app/api/v2/files/[fileId]/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/content',
    load: () => import('@/app/api/v2/files/[fileId]/content/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/metadata',
    load: () => import('@/app/api/v2/files/[fileId]/metadata/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/restore',
    load: () => import('@/app/api/v2/files/[fileId]/restore/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/share',
    load: () => import('@/app/api/v2/files/[fileId]/share/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/text',
    load: () => import('@/app/api/v2/files/[fileId]/text/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/unzip',
    load: () => import('@/app/api/v2/files/[fileId]/unzip/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/versions',
    load: () => import('@/app/api/v2/files/[fileId]/versions/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/versions/{version}',
    load: () => import('@/app/api/v2/files/[fileId]/versions/[version]/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/versions/{version}/content',
    load: () => import('@/app/api/v2/files/[fileId]/versions/[version]/content/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/versions/{version}/revert',
    load: () => import('@/app/api/v2/files/[fileId]/versions/[version]/revert/route'),
  },
  {
    pattern: '/api/v2/files/{fileId}/versions/{version}/text',
    load: () => import('@/app/api/v2/files/[fileId]/versions/[version]/text/route'),
  },
  {
    pattern: '/api/v2/files/bulk-delete',
    load: () => import('@/app/api/v2/files/bulk-delete/route'),
  },
  {
    pattern: '/api/v2/files/bulk-download',
    load: () => import('@/app/api/v2/files/bulk-download/route'),
  },
  {
    pattern: '/api/v2/files/copy',
    load: () => import('@/app/api/v2/files/copy/route'),
  },
  {
    pattern: '/api/v2/files/folders',
    load: () => import('@/app/api/v2/files/folders/route'),
  },
  {
    pattern: '/api/v2/files/folders/restore',
    load: () => import('@/app/api/v2/files/folders/restore/route'),
  },
  {
    pattern: '/api/v2/files/move',
    load: () => import('@/app/api/v2/files/move/route'),
  },
  {
    pattern: '/api/v2/files/search',
    load: () => import('@/app/api/v2/files/search/route'),
  },
  {
    pattern: '/api/v2/files/uploads',
    load: () => import('@/app/api/v2/files/uploads/route'),
  },
  {
    pattern: '/api/v2/files/uploads/{uploadId}',
    load: () => import('@/app/api/v2/files/uploads/[uploadId]/route'),
  },
  {
    pattern: '/api/v2/files/uploads/{uploadId}/complete',
    load: () => import('@/app/api/v2/files/uploads/[uploadId]/complete/route'),
  },
  {
    pattern: '/api/v2/files/uploads/{uploadId}/parts',
    load: () => import('@/app/api/v2/files/uploads/[uploadId]/parts/route'),
  },
  {
    pattern: '/api/v2/knowledge',
    load: () => import('@/app/api/v2/knowledge/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/connectors',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/connectors/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/connectors/{connectorId}',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/connectors/{connectorId}/documents',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/documents/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/connectors/{connectorId}/restore',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/restore/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/connectors/{connectorId}/sync',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/sync/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/{documentId}',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/{documentId}/chunks',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/{documentId}/chunks/{chunkId}',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/{documentId}/content',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/content/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/from-workspace-files',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/from-workspace-files/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/uploads',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/uploads/{uploadId}',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/uploads/{uploadId}/complete',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/complete/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/documents/uploads/{uploadId}/parts',
    load: () =>
      import('@/app/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/parts/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/export',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/export/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/restore',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/restore/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/tags',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/tags/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/tags/{tagId}',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/tags/[tagId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/tags/next-slot',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/tags/next-slot/route'),
  },
  {
    pattern: '/api/v2/knowledge/{knowledgeBaseId}/tags/usage',
    load: () => import('@/app/api/v2/knowledge/[knowledgeBaseId]/tags/usage/route'),
  },
  {
    pattern: '/api/v2/knowledge/folders',
    load: () => import('@/app/api/v2/knowledge/folders/route'),
  },
  {
    pattern: '/api/v2/knowledge/imports',
    load: () => import('@/app/api/v2/knowledge/imports/route'),
  },
  {
    pattern: '/api/v2/knowledge/imports/{importId}',
    load: () => import('@/app/api/v2/knowledge/imports/[importId]/route'),
  },
  {
    pattern: '/api/v2/knowledge/imports/{importId}/complete',
    load: () => import('@/app/api/v2/knowledge/imports/[importId]/complete/route'),
  },
  {
    pattern: '/api/v2/knowledge/imports/{importId}/parts',
    load: () => import('@/app/api/v2/knowledge/imports/[importId]/parts/route'),
  },
  {
    pattern: '/api/v2/knowledge/search',
    load: () => import('@/app/api/v2/knowledge/search/route'),
  },
  {
    pattern: '/api/v2/logs',
    load: () => import('@/app/api/v2/logs/route'),
  },
  {
    pattern: '/api/v2/logs/{runId}',
    load: () => import('@/app/api/v2/logs/[runId]/route'),
  },
  {
    pattern: '/api/v2/logs/stats',
    load: () => import('@/app/api/v2/logs/stats/route'),
  },
  {
    pattern: '/api/v2/mcp-servers',
    load: () => import('@/app/api/v2/mcp-servers/route'),
  },
  {
    pattern: '/api/v2/mcp-servers/{mcpServerId}',
    load: () => import('@/app/api/v2/mcp-servers/[mcpServerId]/route'),
  },
  {
    pattern: '/api/v2/mcp-servers/{mcpServerId}/tools',
    load: () => import('@/app/api/v2/mcp-servers/[mcpServerId]/tools/route'),
  },
  {
    pattern: '/api/v2/meta',
    load: () => import('@/app/api/v2/meta/route'),
  },
  {
    pattern: '/api/v2/organizations',
    load: () => import('@/app/api/v2/organizations/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-grants',
    load: () => import('@/app/api/v2/organizations/[organizationId]/access-grants/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-grants/{grantId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/access-grants/[grantId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-grants/{grantId}/members',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-grants/[grantId]/members/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-grants/{grantId}/members/{userId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-grants/holders',
    load: () => import('@/app/api/v2/organizations/[organizationId]/access-grants/holders/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests',
    load: () => import('@/app/api/v2/organizations/[organizationId]/access-requests/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/{requestId}/cancel',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-requests/[requestId]/cancel/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/{requestId}/preview',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-requests/[requestId]/preview/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/{requestId}/resolve',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/discovery',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-requests/discovery/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/mine',
    load: () => import('@/app/api/v2/organizations/[organizationId]/access-requests/mine/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/access-requests/settings',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/access-requests/settings/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/assistant',
    load: () => import('@/app/api/v2/organizations/[organizationId]/assistant/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/domains',
    load: () => import('@/app/api/v2/organizations/[organizationId]/domains/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/domains/{domainId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/domains/[domainId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/domains/{domainId}/verify',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/domains/[domainId]/verify/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/invitations',
    load: () => import('@/app/api/v2/organizations/[organizationId]/invitations/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/invitations/{invitationId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/invitations/[invitationId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/invitations/{invitationId}/resend',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/invitations/[invitationId]/resend/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/invitations/{invitationId}/workspaces',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/invitations/[invitationId]/workspaces/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/meetings',
    load: () => import('@/app/api/v2/organizations/[organizationId]/meetings/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/meetings/{meetingId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/meetings/[meetingId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/meetings/{meetingId}/transcript',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/meetings/[meetingId]/transcript/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/members',
    load: () => import('@/app/api/v2/organizations/[organizationId]/members/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/members/{userId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/members/[userId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/members/{userId}/effective-access',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/members/[userId]/effective-access/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/members/{userId}/usage-limit',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/members/[userId]/usage-limit/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/permission-groups',
    load: () => import('@/app/api/v2/organizations/[organizationId]/permission-groups/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/permission-groups/{groupId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/permission-groups/[groupId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/retired-workspaces/{workspaceId}/move',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/move/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/retired-workspaces/{workspaceId}/report',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/retired-workspaces/{workspaceId}/report/items',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/items/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search',
    load: () => import('@/app/api/v2/organizations/[organizationId]/search/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources',
    load: () => import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/disable',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/disable/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/enable',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/enable/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/setup',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/setup/try',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup/try/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/tools',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/tools/call',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/call/route'),
  },
  {
    pattern:
      '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/tools/describe',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/describe/route'),
  },
  {
    pattern:
      '/api/v2/organizations/{organizationId}/search/custom-sources/{sourceId}/tools/refresh',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/refresh/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/custom-sources/inspect',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/custom-sources/inspect/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/integrations',
    load: () => import('@/app/api/v2/organizations/[organizationId]/search/integrations/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/integrations/{connectorType}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/integrations/[connectorType]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources',
    load: () => import('@/app/api/v2/organizations/[organizationId]/search/sources/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/{sourceId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/[sourceId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/{sourceId}/permissions',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/{sourceId}/permissions/imports',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/route'),
  },
  {
    pattern:
      '/api/v2/organizations/{organizationId}/search/sources/{sourceId}/permissions/imports/{importId}/complete',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/complete/route'),
  },
  {
    pattern:
      '/api/v2/organizations/{organizationId}/search/sources/{sourceId}/permissions/imports/{importId}/parts/{partNumber}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/parts/[partNumber]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/discoveries',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/discoveries/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/discoveries/{discoveryId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/search/sources/discoveries/[discoveryId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/search/sources/prepare',
    load: () => import('@/app/api/v2/organizations/[organizationId]/search/sources/prepare/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/sso/policy',
    load: () => import('@/app/api/v2/organizations/[organizationId]/sso/policy/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/sso/providers',
    load: () => import('@/app/api/v2/organizations/[organizationId]/sso/providers/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/sso/providers/{providerId}',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/sso/providers/[providerId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/sso/providers/{providerId}/primary',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/sso/providers/[providerId]/primary/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/usage-limits/default',
    load: () => import('@/app/api/v2/organizations/[organizationId]/usage-limits/default/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/usage/breakdown',
    load: () => import('@/app/api/v2/organizations/[organizationId]/usage/breakdown/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/usage/events',
    load: () => import('@/app/api/v2/organizations/[organizationId]/usage/events/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/usage/search-requests',
    load: () => import('@/app/api/v2/organizations/[organizationId]/usage/search-requests/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/usage/summary',
    load: () => import('@/app/api/v2/organizations/[organizationId]/usage/summary/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/webhooks',
    load: () => import('@/app/api/v2/organizations/[organizationId]/webhooks/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/webhooks/{webhookId}',
    load: () => import('@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/webhooks/{webhookId}/deliveries',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/route'),
  },
  {
    pattern:
      '/api/v2/organizations/{organizationId}/webhooks/{webhookId}/deliveries/{deliveryId}/redeliver',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/[deliveryId]/redeliver/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/webhooks/{webhookId}/rotate-secret',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/webhooks/[webhookId]/rotate-secret/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/workspaces',
    load: () => import('@/app/api/v2/organizations/[organizationId]/workspaces/route'),
  },
  {
    pattern: '/api/v2/organizations/{organizationId}/workspaces/{workspaceId}/usage-limit',
    load: () =>
      import('@/app/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files',
    load: () => import('@/app/api/v2/projects/[projectId]/files/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/content',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/content/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/export',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/export/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/metadata',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/metadata/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/restore',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/restore/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/share',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/share/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/unzip',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/unzip/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/versions',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/versions/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/versions/{version}',
    load: () => import('@/app/api/v2/projects/[projectId]/files/[fileId]/versions/[version]/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/versions/{version}/content',
    load: () =>
      import('@/app/api/v2/projects/[projectId]/files/[fileId]/versions/[version]/content/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/{fileId}/versions/{version}/revert',
    load: () =>
      import('@/app/api/v2/projects/[projectId]/files/[fileId]/versions/[version]/revert/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/archive',
    load: () => import('@/app/api/v2/projects/[projectId]/files/archive/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/bulk-download',
    load: () => import('@/app/api/v2/projects/[projectId]/files/bulk-download/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/folders',
    load: () => import('@/app/api/v2/projects/[projectId]/files/folders/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/folders/{folderId}',
    load: () => import('@/app/api/v2/projects/[projectId]/files/folders/[folderId]/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/folders/{folderId}/restore',
    load: () => import('@/app/api/v2/projects/[projectId]/files/folders/[folderId]/restore/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/move',
    load: () => import('@/app/api/v2/projects/[projectId]/files/move/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/search',
    load: () => import('@/app/api/v2/projects/[projectId]/files/search/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/uploads',
    load: () => import('@/app/api/v2/projects/[projectId]/files/uploads/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/uploads/{uploadId}',
    load: () => import('@/app/api/v2/projects/[projectId]/files/uploads/[uploadId]/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/uploads/{uploadId}/complete',
    load: () => import('@/app/api/v2/projects/[projectId]/files/uploads/[uploadId]/complete/route'),
  },
  {
    pattern: '/api/v2/projects/{projectId}/files/uploads/{uploadId}/parts',
    load: () => import('@/app/api/v2/projects/[projectId]/files/uploads/[uploadId]/parts/route'),
  },
  {
    pattern: '/api/v2/sandboxes',
    load: () => import('@/app/api/v2/sandboxes/route'),
  },
  {
    pattern: '/api/v2/sandboxes/{sandboxId}',
    load: () => import('@/app/api/v2/sandboxes/[sandboxId]/route'),
  },
  {
    pattern: '/api/v2/schedules',
    load: () => import('@/app/api/v2/schedules/route'),
  },
  {
    pattern: '/api/v2/secrets',
    load: () => import('@/app/api/v2/secrets/route'),
  },
  {
    pattern: '/api/v2/secrets/{name}',
    load: () => import('@/app/api/v2/secrets/[name]/route'),
  },
  {
    pattern: '/api/v2/selectors/get',
    load: () => import('@/app/api/v2/selectors/get/route'),
  },
  {
    pattern: '/api/v2/selectors/list',
    load: () => import('@/app/api/v2/selectors/list/route'),
  },
  {
    pattern: '/api/v2/skills',
    load: () => import('@/app/api/v2/skills/route'),
  },
  {
    pattern: '/api/v2/skills/{skillId}',
    load: () => import('@/app/api/v2/skills/[skillId]/route'),
  },
  {
    pattern: '/api/v2/skills/{skillId}/editors',
    load: () => import('@/app/api/v2/skills/[skillId]/editors/route'),
  },
  {
    pattern: '/api/v2/tables',
    load: () => import('@/app/api/v2/tables/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}',
    load: () => import('@/app/api/v2/tables/[tableId]/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/cancel-runs',
    load: () => import('@/app/api/v2/tables/[tableId]/cancel-runs/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/columns',
    load: () => import('@/app/api/v2/tables/[tableId]/columns/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/dispatches',
    load: () => import('@/app/api/v2/tables/[tableId]/dispatches/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/dispatches/{dispatchId}',
    load: () => import('@/app/api/v2/tables/[tableId]/dispatches/[dispatchId]/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/exports',
    load: () => import('@/app/api/v2/tables/[tableId]/exports/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/exports/{exportId}',
    load: () => import('@/app/api/v2/tables/[tableId]/exports/[exportId]/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/exports/{exportId}/download',
    load: () => import('@/app/api/v2/tables/[tableId]/exports/[exportId]/download/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/groups',
    load: () => import('@/app/api/v2/tables/[tableId]/groups/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/query',
    load: () => import('@/app/api/v2/tables/[tableId]/query/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/query/count',
    load: () => import('@/app/api/v2/tables/[tableId]/query/count/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/restore',
    load: () => import('@/app/api/v2/tables/[tableId]/restore/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows/{rowId}',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/[rowId]/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows/{rowId}/enrichment/{groupId}',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/[rowId]/enrichment/[groupId]/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows/bulk-update',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/bulk-update/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows/search',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/search/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/rows/upsert',
    load: () => import('@/app/api/v2/tables/[tableId]/rows/upsert/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/views',
    load: () => import('@/app/api/v2/tables/[tableId]/views/route'),
  },
  {
    pattern: '/api/v2/tables/{tableId}/views/{viewId}',
    load: () => import('@/app/api/v2/tables/[tableId]/views/[viewId]/route'),
  },
  {
    pattern: '/api/v2/tables/bulk-delete',
    load: () => import('@/app/api/v2/tables/bulk-delete/route'),
  },
  {
    pattern: '/api/v2/tables/folders',
    load: () => import('@/app/api/v2/tables/folders/route'),
  },
  {
    pattern: '/api/v2/tables/folders/restore',
    load: () => import('@/app/api/v2/tables/folders/restore/route'),
  },
  {
    pattern: '/api/v2/tables/imports',
    load: () => import('@/app/api/v2/tables/imports/route'),
  },
  {
    pattern: '/api/v2/tables/imports/{importId}',
    load: () => import('@/app/api/v2/tables/imports/[importId]/route'),
  },
  {
    pattern: '/api/v2/tables/imports/{importId}/complete',
    load: () => import('@/app/api/v2/tables/imports/[importId]/complete/route'),
  },
  {
    pattern: '/api/v2/tables/imports/{importId}/parts',
    load: () => import('@/app/api/v2/tables/imports/[importId]/parts/route'),
  },
  {
    pattern: '/api/v2/tables/move',
    load: () => import('@/app/api/v2/tables/move/route'),
  },
  {
    pattern: '/api/v2/tools',
    load: () => import('@/app/api/v2/tools/route'),
  },
  {
    pattern: '/api/v2/tools/{toolId}',
    load: () => import('@/app/api/v2/tools/[toolId]/route'),
  },
  {
    pattern: '/api/v2/tools/{toolId}/execute',
    load: () => import('@/app/api/v2/tools/[toolId]/execute/route'),
  },
  {
    pattern: '/api/v2/uploads/{uploadId}',
    load: () => import('@/app/api/v2/uploads/[uploadId]/route'),
  },
  {
    pattern: '/api/v2/uploads/{uploadId}/parts/{partNumber}',
    load: () => import('@/app/api/v2/uploads/[uploadId]/parts/[partNumber]/route'),
  },
  {
    pattern: '/api/v2/workflow-mcp-servers',
    load: () => import('@/app/api/v2/workflow-mcp-servers/route'),
  },
  {
    pattern: '/api/v2/workflow-mcp-servers/{serverId}',
    load: () => import('@/app/api/v2/workflow-mcp-servers/[serverId]/route'),
  },
  {
    pattern: '/api/v2/workflow-mcp-servers/{serverId}/tools',
    load: () => import('@/app/api/v2/workflow-mcp-servers/[serverId]/tools/route'),
  },
  {
    pattern: '/api/v2/workflow-mcp-servers/{serverId}/tools/{workflowId}',
    load: () => import('@/app/api/v2/workflow-mcp-servers/[serverId]/tools/[workflowId]/route'),
  },
  {
    pattern: '/api/v2/workflows',
    load: () => import('@/app/api/v2/workflows/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}',
    load: () => import('@/app/api/v2/workflows/[workflowId]/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/deploy',
    load: () => import('@/app/api/v2/workflows/[workflowId]/deploy/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/deployment',
    load: () => import('@/app/api/v2/workflows/[workflowId]/deployment/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/deployments/chat',
    load: () => import('@/app/api/v2/workflows/[workflowId]/deployments/chat/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/duplicate',
    load: () => import('@/app/api/v2/workflows/[workflowId]/duplicate/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/execute',
    load: () => import('@/app/api/v2/workflows/[workflowId]/execute/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/export',
    load: () => import('@/app/api/v2/workflows/[workflowId]/export/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/operations',
    load: () => import('@/app/api/v2/workflows/[workflowId]/operations/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/outline',
    load: () => import('@/app/api/v2/workflows/[workflowId]/outline/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/restore',
    load: () => import('@/app/api/v2/workflows/[workflowId]/restore/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/rollback',
    load: () => import('@/app/api/v2/workflows/[workflowId]/rollback/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/runs',
    load: () => import('@/app/api/v2/workflows/[workflowId]/runs/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/runs/{runId}',
    load: () => import('@/app/api/v2/workflows/[workflowId]/runs/[runId]/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/runs/{runId}/cancel',
    load: () => import('@/app/api/v2/workflows/[workflowId]/runs/[runId]/cancel/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/runs/{runId}/files/{fileId}',
    load: () => import('@/app/api/v2/workflows/[workflowId]/runs/[runId]/files/[fileId]/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/runs/{runId}/resume',
    load: () => import('@/app/api/v2/workflows/[workflowId]/runs/[runId]/resume/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/source',
    load: () => import('@/app/api/v2/workflows/[workflowId]/source/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/source/plan',
    load: () => import('@/app/api/v2/workflows/[workflowId]/source/plan/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/state',
    load: () => import('@/app/api/v2/workflows/[workflowId]/state/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/triggers',
    load: () => import('@/app/api/v2/workflows/[workflowId]/triggers/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/triggers/{blockId}',
    load: () => import('@/app/api/v2/workflows/[workflowId]/triggers/[blockId]/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/variables',
    load: () => import('@/app/api/v2/workflows/[workflowId]/variables/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/versions',
    load: () => import('@/app/api/v2/workflows/[workflowId]/versions/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/versions/{version}',
    load: () => import('@/app/api/v2/workflows/[workflowId]/versions/[version]/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/versions/{version}/activate',
    load: () => import('@/app/api/v2/workflows/[workflowId]/versions/[version]/activate/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/versions/{version}/revert',
    load: () => import('@/app/api/v2/workflows/[workflowId]/versions/[version]/revert/route'),
  },
  {
    pattern: '/api/v2/workflows/{workflowId}/versions/compare',
    load: () => import('@/app/api/v2/workflows/[workflowId]/versions/compare/route'),
  },
  {
    pattern: '/api/v2/workflows/folders',
    load: () => import('@/app/api/v2/workflows/folders/route'),
  },
  {
    pattern: '/api/v2/workflows/import',
    load: () => import('@/app/api/v2/workflows/import/route'),
  },
  {
    pattern: '/api/v2/workflows/import/preview',
    load: () => import('@/app/api/v2/workflows/import/preview/route'),
  },
  {
    pattern: '/api/v2/workflows/move',
    load: () => import('@/app/api/v2/workflows/move/route'),
  },
  {
    pattern: '/api/v2/workflows/runs/paused',
    load: () => import('@/app/api/v2/workflows/runs/paused/route'),
  },
  {
    pattern: '/api/v2/workspaces',
    load: () => import('@/app/api/v2/workspaces/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/access-requests',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/access-requests/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/access-requests/{requestId}/cancel',
    load: () =>
      import('@/app/api/v2/workspaces/[workspaceId]/access-requests/[requestId]/cancel/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/access-requests/discovery',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/access-requests/discovery/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/availability',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/availability/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/children',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/children/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/exclusions',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/exclusions/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/lineage',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/lineage/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/mappings',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/mappings/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/preview',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/preview/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/pull',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/pull/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/pull/preview',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/pull/preview/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/push',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/push/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/push/preview',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/push/preview/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/resources',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/resources/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/rollback',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/rollback/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/fork/unlink',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/fork/unlink/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/invitations',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/invitations/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/members',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/members/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/members/{userId}',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/members/[userId]/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/operations',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/operations/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/operations/{operationId}',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/operations/[operationId]/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/permission-config',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/permission-config/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/source',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/source/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/source/blobs',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/source/blobs/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/source/blobs/missing',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/source/blobs/missing/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/source/plan',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/source/plan/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/usage-limit',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/usage-limit/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/workflows/source',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/workflows/source/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/workflows/source/catalog',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/workflows/source/catalog/route'),
  },
  {
    pattern: '/api/v2/workspaces/{workspaceId}/workflows/source/resources',
    load: () => import('@/app/api/v2/workspaces/[workspaceId]/workflows/source/resources/route'),
  },
]
