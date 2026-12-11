import { checkinTool } from '@/tools/onedrive/checkin'
import { checkoutTool } from '@/tools/onedrive/checkout'
import { copyTool } from '@/tools/onedrive/copy'
import { createFolderTool } from '@/tools/onedrive/create_folder'
import { createShareLinkTool } from '@/tools/onedrive/create_share_link'
import { deleteTool } from '@/tools/onedrive/delete'
import { downloadTool } from '@/tools/onedrive/download'
import { getCopyStatusTool } from '@/tools/onedrive/get_copy_status'
import { getDriveInfoTool } from '@/tools/onedrive/get_drive_info'
import { getItemTool } from '@/tools/onedrive/get_item'
import { inviteTool } from '@/tools/onedrive/invite'
import { listTool } from '@/tools/onedrive/list'
import { listChangesTool } from '@/tools/onedrive/list_changes'
import { listPermissionsTool } from '@/tools/onedrive/list_permissions'
import { listVersionsTool } from '@/tools/onedrive/list_versions'
import { moveTool } from '@/tools/onedrive/move'
import { removePermissionTool } from '@/tools/onedrive/remove_permission'
import { restoreVersionTool } from '@/tools/onedrive/restore_version'
import { searchTool } from '@/tools/onedrive/search'
import { uploadTool } from '@/tools/onedrive/upload'

export const onedriveCheckinTool = checkinTool
export const onedriveCheckoutTool = checkoutTool
export const onedriveCopyTool = copyTool
export const onedriveCreateFolderTool = createFolderTool
export const onedriveCreateShareLinkTool = createShareLinkTool
export const onedriveDeleteTool = deleteTool
export const onedriveDownloadTool = downloadTool
export const onedriveGetCopyStatusTool = getCopyStatusTool
export const onedriveGetDriveInfoTool = getDriveInfoTool
export const onedriveGetItemTool = getItemTool
export const onedriveInviteTool = inviteTool
export const onedriveListTool = listTool
export const onedriveListChangesTool = listChangesTool
export const onedriveListPermissionsTool = listPermissionsTool
export const onedriveListVersionsTool = listVersionsTool
export const onedriveMoveTool = moveTool
export const onedriveRemovePermissionTool = removePermissionTool
export const onedriveRestoreVersionTool = restoreVersionTool
export const onedriveSearchTool = searchTool
export const onedriveUploadTool = uploadTool
