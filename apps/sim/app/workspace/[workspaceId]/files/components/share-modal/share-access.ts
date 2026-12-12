import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import type { PermissionConfigResult } from '@/hooks/use-permission-config'

/**
 * Whether to offer sharing for a file. A file that is already shared keeps the
 * entry point when publishing is withheld, so its link can still be turned off.
 */
export function canOpenFileShare(
  file: Pick<WorkspaceFileRecord, 'share'>,
  isCapabilityAllowed: PermissionConfigResult['isCapabilityAllowed']
): boolean {
  return Boolean(file.share?.isActive) || isCapabilityAllowed('file_share.publish')
}
