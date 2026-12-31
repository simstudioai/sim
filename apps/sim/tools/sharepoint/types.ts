import type { UserFile } from '@/executor/types'
import type { ToolResponse } from '@/tools/types'

export interface SharepointSite {
  id: string
  name: string
  displayName: string
  webUrl: string
  description?: string | null
  createdDateTime?: string
  lastModifiedDateTime?: string
}

export interface SharepointPage {
  '@odata.type'?: string
  id?: string
  name?: string
  title?: string
  description?: string | null
  webUrl?: string
  pageLayout?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  publishingState?: SharepointPublishingState | null
  createdBy?: SharepointIdentitySet | null
  lastModifiedBy?: SharepointIdentitySet | null
  canvasLayout?: CanvasLayout
}

interface SharepointPublishingState {
  level: string
  versionId?: string
  checkedOutBy?: SharepointIdentitySet
}

export interface SharepointPageContent {
  content: string
  canvasLayout?: CanvasLayout | null
}

interface SharepointColumn {
  id?: string
  name?: string
  displayName?: string
  description?: string
  indexed?: boolean
  enforcedUniqueValues?: boolean
  hidden?: boolean
  readOnly?: boolean
  required?: boolean
  columnGroup?: string
  [key: string]: unknown
}

interface SharepointIdentitySet {
  user?: { id?: string; displayName?: string; email?: string }
  [key: string]: unknown
}

export interface SharepointListItem {
  id: string
  fields?: Record<string, unknown>
  webUrl?: string | null
  createdDateTime?: string | null
  lastModifiedDateTime?: string | null
  createdBy?: SharepointIdentitySet | null
  lastModifiedBy?: SharepointIdentitySet | null
}

export interface SharepointList {
  id: string
  displayName?: string
  name?: string
  webUrl?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  list?: {
    template?: string
  }
  columns?: SharepointColumn[]
  items?: SharepointListItem[]
}

export interface SharepointCreatePageResponse extends ToolResponse {
  output: {
    page: SharepointPage
  }
}

interface SharepointPageWithContent {
  page: SharepointPage
  content: SharepointPageContent
}

export interface SharepointReadPageResponse extends ToolResponse {
  output: {
    page?: SharepointPage
    pages?: SharepointPageWithContent[]
    content?: SharepointPageContent
    totalPages?: number
    nextPageUrl?: string
  }
}

export interface SharepointReadSiteResponse extends ToolResponse {
  output: {
    site?: {
      id: string
      name: string
      displayName: string
      webUrl: string
      description?: string | null
      createdDateTime?: string
      lastModifiedDateTime?: string
      isPersonalSite?: boolean
      // Graph returns an empty object marker (not a URL) when this site is the root of its site collection
      root?: Record<string, never>
      siteCollection?: {
        hostname: string
      }
    }
    sites?: Array<{
      id: string
      name: string
      displayName: string
      webUrl: string
      description?: string | null
      createdDateTime?: string
      lastModifiedDateTime?: string
    }>
    nextPageUrl?: string
  }
}

export interface SharepointToolParams {
  accessToken: string
  siteId?: string
  siteSelector?: string
  pageId?: string
  pageName?: string
  pageContent?: string | unknown[] | { columns?: unknown[] }
  pageTitle?: string
  publishingState?: string
  query?: string
  pageSize?: number
  nextPageUrl?: string
  hostname?: string
  serverRelativePath?: string
  groupId?: string
  maxPages?: number
  // Lists
  listId?: string
  listTitle?: string
  includeColumns?: boolean
  includeItems?: boolean
  filter?: string
  top?: number
  selectFields?: string
  searchQuery?: string
  // Create List
  listDisplayName?: string
  listDescription?: string
  listTemplate?: string
  // Update List Item / Delete List Item / Get List Item
  itemId?: string
  listItemFields?: Record<string, unknown>
  // Upload File / Download File / Delete File / Get Drive Item
  driveId?: string
  folderPath?: string
  fileName?: string
  files?: UserFile[]
  driveItemId?: string
  // Library browsing, search, changes, sharing, versions, copy/move, columns
  searchText?: string
  folderId?: string
  entityTypes?: string
  region?: string
  from?: number
  size?: number
  deltaLink?: string
  startFromLatest?: boolean
  linkType?: string
  linkScope?: string
  expirationDateTime?: string
  recipients?: string
  roles?: string
  requireSignIn?: boolean
  sendInvitation?: boolean
  message?: string
  permissionId?: string
  comment?: string
  publish?: boolean
  versionId?: string
  destinationDriveId?: string
  destinationFolderId?: string
  newName?: string
  conflictBehavior?: string
  columnDefinition?: Record<string, unknown>
}

export interface GraphApiResponse extends GraphApiPageFields {
  canvasLayout?: CanvasLayout
  value?: GraphApiPageItem[]
  error?: {
    message: string
  }
}

export interface GraphApiPageFields {
  id?: string
  name?: string
  title?: string
  description?: string | null
  webUrl?: string
  pageLayout?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
  publishingState?: SharepointPublishingState
  createdBy?: SharepointIdentitySet
  lastModifiedBy?: SharepointIdentitySet
}

interface GraphApiPageItem extends GraphApiPageFields {
  id: string
  name: string
}

export interface CanvasLayout {
  horizontalSections?: Array<{
    layout?: string
    id?: string
    emphasis?: string
    columns?: Array<{
      id?: string
      width?: number
      webparts?: Array<{
        id?: string
        innerHtml?: string
      }>
    }>
    webparts?: Array<{
      id?: string
      innerHtml?: string
    }>
  }>
}

export interface SharepointGetListResponse extends ToolResponse {
  output: {
    list?: SharepointList
    lists?: SharepointList[]
    items?: SharepointListItem[]
    nextPageUrl?: string
  }
}

export interface SharepointCreateListResponse extends ToolResponse {
  output: {
    list: SharepointList
  }
}

export interface SharepointUpdateListItemResponse extends ToolResponse {
  output: {
    item: {
      id: string
      fields?: Record<string, unknown>
    }
  }
}

export interface SharepointAddListItemResponse extends ToolResponse {
  output: {
    item: {
      id: string
      fields?: Record<string, unknown>
    }
  }
}

interface SharepointUploadedFile {
  id: string
  name: string
  webUrl: string
  size: number
  createdDateTime?: string
  lastModifiedDateTime?: string
}

export interface SharepointSkippedFile {
  name: string
  size: number
  limit: number
  reason: string
}

export interface SharepointUploadError {
  name: string
  error: string
  status?: number
}

export interface SharepointUploadFileResponse extends ToolResponse {
  output: {
    uploadedFiles: SharepointUploadedFile[]
    fileCount: number
    skippedFiles?: SharepointSkippedFile[]
    skippedCount?: number
    errors?: SharepointUploadError[]
  }
}

export interface SharepointDeleteListItemResponse extends ToolResponse {
  output: {
    deleted: boolean
    itemId: string
  }
}

export interface SharepointGetListItemResponse extends ToolResponse {
  output: {
    item: SharepointListItem
  }
}

export interface SharepointDeletePageResponse extends ToolResponse {
  output: {
    deleted: boolean
    pageId: string
  }
}

export interface SharepointUpdatePageResponse extends ToolResponse {
  output: {
    page: SharepointPage
  }
}

export interface SharepointPublishPageResponse extends ToolResponse {
  output: {
    published: boolean
    pageId: string
  }
}

export interface SharepointDriveItem {
  id: string
  name: string
  webUrl?: string
  size?: number
  createdDateTime?: string
  lastModifiedDateTime?: string
  file?: {
    mimeType?: string
  } | null
  folder?: {
    childCount?: number
  } | null
  parentReference?: {
    id?: string
    driveId?: string
    path?: string
  } | null
  createdBy?: SharepointIdentitySet | null
  lastModifiedBy?: SharepointIdentitySet | null
}

export interface SharepointDownloadFileResponse extends ToolResponse {
  output: {
    file: {
      name: string
      mimeType: string
      data: Buffer | string
      size: number
    }
  }
}

export interface SharepointDeleteFileResponse extends ToolResponse {
  output: {
    deleted: boolean
    itemId: string
  }
}

export interface SharepointGetDriveItemResponse extends ToolResponse {
  output: {
    driveItem: SharepointDriveItem
  }
}

export interface SharepointDrive {
  id: string
  name: string
  description?: string | null
  driveType?: string
  webUrl?: string
  createdDateTime?: string
  lastModifiedDateTime?: string
}

export interface SharepointListDrivesResponse extends ToolResponse {
  output: {
    drives: SharepointDrive[]
    nextPageUrl?: string
  }
}

export interface SharepointDriveItemsResponse extends ToolResponse {
  output: {
    items: SharepointDriveItem[]
    nextPageUrl?: string
  }
}

export interface SharepointSearchHit {
  hitId?: string
  rank?: number
  summary?: string
  resource: Record<string, unknown>
}

export interface SharepointSearchResponse extends ToolResponse {
  output: {
    hits: SharepointSearchHit[]
    total: number
    moreResultsAvailable: boolean
  }
}

export interface SharepointChangesResponse extends ToolResponse {
  output: {
    items: Record<string, unknown>[]
    nextPageUrl?: string
    deltaLink?: string
  }
}

export interface SharepointPermission {
  id: string
  roles: string[]
  link: { type?: string; scope?: string; webUrl?: string } | null
  grantedToV2: Record<string, unknown> | null
  grantedToIdentitiesV2: Record<string, unknown>[]
  inheritedFrom: Record<string, unknown> | null
  invitation: Record<string, unknown> | null
  expirationDateTime: string | null
  hasPassword: boolean | null
}

export interface SharepointPermissionResponse extends ToolResponse {
  output: {
    permission: SharepointPermission
  }
}

export interface SharepointPermissionsResponse extends ToolResponse {
  output: {
    permissions: SharepointPermission[]
    errors?: Record<string, unknown>[]
    nextPageUrl?: string
  }
}

export interface SharepointDeletePermissionResponse extends ToolResponse {
  output: {
    deleted: boolean
    permissionId: string
  }
}

export interface SharepointCheckResponse extends ToolResponse {
  output: {
    itemId: string
    checkedOut: boolean
  }
}

export interface SharepointVersion {
  id: string
  lastModifiedDateTime?: string
  size?: number
  lastModifiedBy?: SharepointIdentitySet | null
}

export interface SharepointListVersionsResponse extends ToolResponse {
  output: {
    versions: SharepointVersion[]
    nextPageUrl?: string
  }
}

export interface SharepointRestoreVersionResponse extends ToolResponse {
  output: {
    restored: boolean
    itemId: string
    versionId: string
  }
}

export interface SharepointCopyItemResponse extends ToolResponse {
  output: {
    sourceItemId: string
    monitorUrl: string
  }
}

export interface SharepointMoveItemResponse extends ToolResponse {
  output: {
    driveItem: SharepointDriveItem
  }
}

export interface SharepointCreateColumnResponse extends ToolResponse {
  output: {
    column: Record<string, unknown>
  }
}
