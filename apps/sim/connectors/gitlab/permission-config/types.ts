import { connectorPermissionGroupToken } from '@/lib/knowledge/connectors/permission-tokens'

export const GITLAB_CSV_MAX_BYTES = 8 * 1024 * 1024
export const GITLAB_CSV_MAX_ROWS = 500_000
export const GITLAB_PERMISSION_MODES = ['administrator', 'csv'] as const

type GitLabPermissionMode = (typeof GITLAB_PERMISSION_MODES)[number]
export type GitLabCsvKind = 'userMapping' | 'projectPermissions'

export interface GitLabCsvUpload {
  filename: string
  content: string
}

export interface GitLabPermissionInput {
  mode: GitLabPermissionMode
  /** Required on replacement; zero identifies a legacy administrator connection. */
  expectedRevision?: number
  discoveryId?: string
  userMapping?: GitLabCsvUpload
  projectPermissions?: GitLabCsvUpload
}

interface GitLabCsvFileSummary {
  filename: string
  uploadedAt: string
  rowCount: number
}

export interface GitLabPermissionSummary {
  mode: GitLabPermissionMode
  revision: number
  userMapping: GitLabCsvFileSummary | null
  projectPermissions: GitLabCsvFileSummary | null
}

/**
 * Both CSV files may be left out together until a source first saves them; a CSV source without
 * them grants nobody until its first permission import.
 */
export function gitLabCsvFilesOptional(
  saved: Pick<GitLabPermissionSummary, 'mode' | 'userMapping'> | null | undefined
): boolean {
  return !saved || (saved.mode === 'csv' && !saved.userMapping)
}

/** Contains no user identities; only server-loaded configuration may populate this context. */
export interface GitLabCsvSyncContext {
  connectorId: string
  host: string
  projectId: number
  projectPath: string
}

const syncContexts = new WeakMap<Record<string, unknown>, GitLabCsvSyncContext>()

export function setGitLabCsvContext(
  context: Record<string, unknown>,
  configuration: GitLabCsvSyncContext
): void {
  syncContexts.set(context, configuration)
}

export function getGitLabCsvContext(
  context?: Record<string, unknown>
): GitLabCsvSyncContext | undefined {
  return context ? syncContexts.get(context) : undefined
}

/** A connector-local audience prevents another connector's CSV from granting access. */
export function gitLabCsvGroupToken(connectorId: string): string {
  return connectorPermissionGroupToken(connectorId, 'project')
}
