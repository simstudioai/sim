'use client'

import {
  useWorkspaceCapabilities,
  useWorkspaceRole,
} from '@/app/(product)/_lib/data/workspace-capabilities'

/** The permission-group flag that hides a resource tab. */
type ResourceTabGate = 'hideTablesTab' | 'hideFilesTab' | 'hideKnowledgeBaseTab'

/**
 * What the viewer may do on a workspace resource page (Tables, Files, Knowledge bases, their lists
 * and their records): edit or administer from their workspace role, the permission group's
 * capability gates, and whether the group hides the tab. Hiding is navigation; every write behind
 * these flags is authorized again by its API.
 */
export function useResourceListAccess(workspaceId: string, configKey: ResourceTabGate) {
  const role = useWorkspaceRole(workspaceId)
  const { policy, config, isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  return {
    canEdit: role.canEdit,
    canAdmin: role.canAdmin,
    hidden: config[configKey],
    /** Whether the permission group allows an action, so a withheld one is left out. */
    isCapabilityAllowed,
    /** The policy has answered, so a hidden tab never shows its content first. */
    settled: !policy.isPending,
    /** Reads the policy again, once an administrator may have restored access. */
    refresh: () => void policy.refetch(),
  }
}
