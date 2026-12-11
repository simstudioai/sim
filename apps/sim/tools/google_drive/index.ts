import { copyTool } from '@/tools/google_drive/copy'
import { createCommentTool } from '@/tools/google_drive/create_comment'
import { createDriveTool } from '@/tools/google_drive/create_drive'
import { createFolderTool } from '@/tools/google_drive/create_folder'
import { deleteTool } from '@/tools/google_drive/delete'
import { deleteCommentTool } from '@/tools/google_drive/delete_comment'
import { downloadTool } from '@/tools/google_drive/download'
import { exportTool } from '@/tools/google_drive/export'
import { getAboutTool } from '@/tools/google_drive/get_about'
import { getContentTool } from '@/tools/google_drive/get_content'
import { getFileTool } from '@/tools/google_drive/get_file'
import { getRevisionTool } from '@/tools/google_drive/get_revision'
import { listTool } from '@/tools/google_drive/list'
import { listAccessProposalsTool } from '@/tools/google_drive/list_access_proposals'
import { listCommentsTool } from '@/tools/google_drive/list_comments'
import { listDrivesTool } from '@/tools/google_drive/list_drives'
import { listLabelsTool } from '@/tools/google_drive/list_labels'
import { listPermissionsTool } from '@/tools/google_drive/list_permissions'
import { listRevisionsTool } from '@/tools/google_drive/list_revisions'
import { modifyLabelsTool } from '@/tools/google_drive/modify_labels'
import { moveTool } from '@/tools/google_drive/move'
import { replyCommentTool } from '@/tools/google_drive/reply_comment'
import { resolveAccessProposalTool } from '@/tools/google_drive/resolve_access_proposal'
import { resolveCommentTool } from '@/tools/google_drive/resolve_comment'
import { searchTool } from '@/tools/google_drive/search'
import { shareTool } from '@/tools/google_drive/share'
import { trashTool } from '@/tools/google_drive/trash'
import { unshareTool } from '@/tools/google_drive/unshare'
import { untrashTool } from '@/tools/google_drive/untrash'
import { updateTool } from '@/tools/google_drive/update'
import { updatePermissionTool } from '@/tools/google_drive/update_permission'
import { uploadTool } from '@/tools/google_drive/upload'

export const googleDriveCopyTool = copyTool
export const googleDriveCreateCommentTool = createCommentTool
export const googleDriveCreateDriveTool = createDriveTool
export const googleDriveCreateFolderTool = createFolderTool
export const googleDriveDeleteCommentTool = deleteCommentTool
export const googleDriveDeleteTool = deleteTool
export const googleDriveDownloadTool = downloadTool
export const googleDriveExportTool = exportTool
export const googleDriveGetAboutTool = getAboutTool
export const googleDriveGetContentTool = getContentTool
export const googleDriveGetFileTool = getFileTool
export const googleDriveGetRevisionTool = getRevisionTool
export const googleDriveListAccessProposalsTool = listAccessProposalsTool
export const googleDriveListCommentsTool = listCommentsTool
export const googleDriveListDrivesTool = listDrivesTool
export const googleDriveListLabelsTool = listLabelsTool
export const googleDriveListPermissionsTool = listPermissionsTool
export const googleDriveListRevisionsTool = listRevisionsTool
export const googleDriveListTool = listTool
export const googleDriveModifyLabelsTool = modifyLabelsTool
export const googleDriveMoveTool = moveTool
export const googleDriveReplyCommentTool = replyCommentTool
export const googleDriveResolveAccessProposalTool = resolveAccessProposalTool
export const googleDriveResolveCommentTool = resolveCommentTool
export const googleDriveSearchTool = searchTool
export const googleDriveShareTool = shareTool
export const googleDriveTrashTool = trashTool
export const googleDriveUnshareTool = unshareTool
export const googleDriveUntrashTool = untrashTool
export const googleDriveUpdatePermissionTool = updatePermissionTool
export const googleDriveUpdateTool = updateTool
export const googleDriveUploadTool = uploadTool
