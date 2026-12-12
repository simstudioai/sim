import { FILE_SHARE_AUTH_TYPES } from '@/lib/permission-groups/fields'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { useFileShare } from '@/hooks/queries/public-shares'
import { type PermissionConfigResult, usePermissionConfig } from '@/hooks/use-permission-config'

function canPublishFile(isCapabilityAllowed: PermissionConfigResult['isCapabilityAllowed']) {
  return (
    isCapabilityAllowed('file_share.publish') &&
    FILE_SHARE_AUTH_TYPES.some((mode) => isCapabilityAllowed('file_share.auth_mode', mode))
  )
}

/**
 * Whether to offer sharing for a listed file. A file that is already shared keeps the entry point
 * when publishing is withheld, so its link can still be turned off.
 */
export function canOpenFileShare(
  file: Pick<WorkspaceFileRecord, 'share'>,
  isCapabilityAllowed: PermissionConfigResult['isCapabilityAllowed']
): boolean {
  return Boolean(file.share?.isActive) || canPublishFile(isCapabilityAllowed)
}

/**
 * {@link canOpenFileShare} for one opened file, whose record does not carry its share. The share is
 * read only when publishing is withheld, the one case where it decides anything.
 */
export function useCanOpenFileShare(workspaceId: string, fileId: string | undefined): boolean {
  const { isCapabilityAllowed } = usePermissionConfig()
  const canPublish = canPublishFile(isCapabilityAllowed)
  const { data: share } = useFileShare(workspaceId, fileId ?? '', { enabled: !canPublish })
  return canPublish || Boolean(share?.isActive)
}
