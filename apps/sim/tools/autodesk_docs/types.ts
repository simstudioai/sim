import type { UserFile } from '@/executor/types'
import type { ToolResponse } from '@/tools/types'

/** Params every Autodesk Docs tool takes: the token, the app credential's region, and `x-user-id`. */
interface AutodeskDocsBaseParams {
  accessToken: string
  credentialRegion?: string
  userId?: string
}

/** The `filters` param: field to value, as `buildFilterQuery` reads it. */
type AutodeskDocsFilters = string | Record<string, unknown>

/** Paging params of the Data Management list endpoints (`page[number]`, `page[limit]`). */
interface AutodeskDocsPageParams {
  pageNumber?: number
  pageLimit?: number
}

export interface AutodeskDocsHub {
  id: string
  name: string | null
  region: string | null
  extensionType: string | null
}

export interface AutodeskDocsProject {
  id: string
  name: string | null
  scopes: string[]
  extensionType: string | null
  projectType: string | null
  hubId: string | null
  rootFolderId: string | null
  webViewUrl: string | null
}

export interface AutodeskDocsFolder {
  id: string
  name: string | null
  objectCount: number | null
  createTime: string | null
  createUserId: string | null
  createUserName: string | null
  lastModifiedTime: string | null
  lastModifiedUserId: string | null
  lastModifiedUserName: string | null
  lastModifiedTimeRollup: string | null
  hidden: boolean | null
  path: string | null
  extensionType: string | null
  folderType: string | null
  parentFolderId: string | null
  webViewUrl: string | null
}

export interface AutodeskDocsVersion {
  id: string
  name: string | null
  displayName: string | null
  versionNumber: number | null
  mimeType: string | null
  fileType: string | null
  storageSize: number | null
  createTime: string | null
  createUserId: string | null
  createUserName: string | null
  lastModifiedTime: string | null
  lastModifiedUserId: string | null
  lastModifiedUserName: string | null
  extensionType: string | null
  extensionData: Record<string, unknown> | null
  itemId: string | null
  storageId: string | null
  derivativesId: string | null
  webViewUrl: string | null
}

export interface AutodeskDocsItem {
  id: string
  name: string | null
  displayName: string | null
  createTime: string | null
  createUserId: string | null
  createUserName: string | null
  lastModifiedTime: string | null
  lastModifiedUserId: string | null
  lastModifiedUserName: string | null
  lastModifiedTimeRollup: string | null
  hidden: boolean | null
  reserved: boolean | null
  reservedTime: string | null
  reservedUserId: string | null
  reservedUserName: string | null
  extensionType: string | null
  description: string | null
  reviewState: string | null
  pathInProject: string | null
  parentFolderId: string | null
  tipVersionId: string | null
  webViewUrl: string | null
  tipVersion: AutodeskDocsVersion | null
}

export interface AutodeskDocsPageOutput {
  hasMore: boolean
  nextPageNumber: number | null
}

export interface AutodeskDocsListHubsParams extends AutodeskDocsBaseParams {
  filters?: AutodeskDocsFilters
}

export interface AutodeskDocsListHubsResponse extends ToolResponse {
  output: { hubs: AutodeskDocsHub[] }
}

export interface AutodeskDocsGetHubParams extends AutodeskDocsBaseParams {
  hubId: string
}

export interface AutodeskDocsGetHubResponse extends ToolResponse {
  output: { hub: AutodeskDocsHub }
}

export interface AutodeskDocsListProjectsParams
  extends AutodeskDocsBaseParams,
    AutodeskDocsPageParams {
  hubId: string
  filters?: AutodeskDocsFilters
}

export interface AutodeskDocsListProjectsResponse extends ToolResponse {
  output: AutodeskDocsPageOutput & { projects: AutodeskDocsProject[] }
}

export interface AutodeskDocsGetProjectParams extends AutodeskDocsBaseParams {
  hubId: string
  projectId: string
}

export interface AutodeskDocsGetProjectResponse extends ToolResponse {
  output: { project: AutodeskDocsProject }
}

export interface AutodeskDocsListTopFoldersParams extends AutodeskDocsBaseParams {
  hubId: string
  projectId: string
  excludeDeleted?: boolean
  projectFilesOnly?: boolean
}

export interface AutodeskDocsListTopFoldersResponse extends ToolResponse {
  output: { folders: AutodeskDocsFolder[] }
}

export interface AutodeskDocsGetFolderParams extends AutodeskDocsBaseParams {
  projectId: string
  folderId: string
}

export interface AutodeskDocsGetFolderResponse extends ToolResponse {
  output: { folder: AutodeskDocsFolder }
}

export interface AutodeskDocsListFolderContentsParams
  extends AutodeskDocsBaseParams,
    AutodeskDocsPageParams {
  projectId: string
  folderId: string
  contentType?: string
  extensionType?: string
  filters?: AutodeskDocsFilters
  includeHidden?: boolean
}

export interface AutodeskDocsListFolderContentsResponse extends ToolResponse {
  output: AutodeskDocsPageOutput & {
    folders: AutodeskDocsFolder[]
    items: AutodeskDocsItem[]
  }
}

export interface AutodeskDocsSearchFolderParams extends AutodeskDocsBaseParams {
  projectId: string
  folderId: string
  fileType?: string
  nameContains?: string
  filters?: AutodeskDocsFilters
  pageNumber?: number
}

export interface AutodeskDocsSearchFolderResponse extends ToolResponse {
  output: AutodeskDocsPageOutput & {
    versions: AutodeskDocsVersion[]
    items: AutodeskDocsItem[]
    approximateNumberOfPages: number | null
  }
}

export interface AutodeskDocsGetItemParams extends AutodeskDocsBaseParams {
  projectId: string
  itemId: string
  includePathInProject?: boolean
}

export interface AutodeskDocsGetItemResponse extends ToolResponse {
  output: { item: AutodeskDocsItem }
}

export interface AutodeskDocsListItemVersionsParams
  extends AutodeskDocsBaseParams,
    AutodeskDocsPageParams {
  projectId: string
  itemId: string
  filters?: AutodeskDocsFilters
}

export interface AutodeskDocsListItemVersionsResponse extends ToolResponse {
  output: AutodeskDocsPageOutput & { versions: AutodeskDocsVersion[] }
}

export interface AutodeskDocsGetItemTipParams extends AutodeskDocsBaseParams {
  projectId: string
  itemId: string
}

export interface AutodeskDocsGetVersionParams extends AutodeskDocsBaseParams {
  projectId: string
  versionId: string
}

export interface AutodeskDocsVersionResponse extends ToolResponse {
  output: { version: AutodeskDocsVersion }
}

/** `auto` picks the BIM 360 / ACC type for a `b.` project and the core type otherwise. */
export type AutodeskDocsFolderKind = 'auto' | 'bim360' | 'core'

export interface AutodeskDocsCreateFolderParams extends AutodeskDocsBaseParams {
  projectId: string
  parentFolderId: string
  folderName: string
  folderKind?: AutodeskDocsFolderKind
}

export interface AutodeskDocsCreateFolderResponse extends ToolResponse {
  output: { folder: AutodeskDocsFolder }
}

export interface AutodeskDocsUploadFileParams extends AutodeskDocsBaseParams {
  projectId: string
  folderId?: string
  itemId?: string
  file?: unknown
  fileName?: string
  folderKind?: AutodeskDocsFolderKind
}

export interface AutodeskDocsUploadFileResponse extends ToolResponse {
  output: {
    item: AutodeskDocsItem | null
    version: AutodeskDocsVersion | null
    objectId: string
  }
}

export interface AutodeskDocsDownloadFileParams extends AutodeskDocsBaseParams {
  projectId: string
  versionId?: string
  itemId?: string
  fileName?: string
}

export interface AutodeskDocsDownloadFileResponse extends ToolResponse {
  output: {
    file: UserFile
    version: AutodeskDocsVersion
  }
}

export interface AutodeskDocsRenameItemParams extends AutodeskDocsBaseParams {
  projectId: string
  itemId: string
  displayName: string
}

export interface AutodeskDocsRenameItemResponse extends ToolResponse {
  output: { item: AutodeskDocsItem }
}

export interface AutodeskDocsUpdateFolderParams extends AutodeskDocsBaseParams {
  projectId: string
  folderId: string
  folderName?: string
  parentFolderId?: string
  /** `true` deletes, `false` restores; a tool call may send `"true"` / `"false"`. */
  hidden?: boolean | string
}

export interface AutodeskDocsUpdateFolderResponse extends ToolResponse {
  output: { folder: AutodeskDocsFolder }
}

export interface AutodeskDocsGetItemParentParams extends AutodeskDocsBaseParams {
  projectId: string
  itemId: string
}

export interface AutodeskDocsGetItemParentResponse extends ToolResponse {
  output: { folder: AutodeskDocsFolder }
}

export interface AutodeskDocsCopyFileParams extends AutodeskDocsBaseParams {
  projectId: string
  versionId: string
  folderId: string
  fileName?: string
}

export interface AutodeskDocsCopyFileResponse extends ToolResponse {
  output: { item: AutodeskDocsItem }
}

export interface AutodeskDocsGetFolderParentParams extends AutodeskDocsBaseParams {
  projectId: string
  folderId: string
}

export interface AutodeskDocsGetFolderParentResponse extends ToolResponse {
  output: { folder: AutodeskDocsFolder }
}

export interface AutodeskDocsCopyVersionParams extends AutodeskDocsBaseParams {
  projectId: string
  versionId: string
  itemId: string
  fileName?: string
}

export interface AutodeskDocsCopyVersionResponse extends ToolResponse {
  output: { item: AutodeskDocsItem | null; version: AutodeskDocsVersion }
}
