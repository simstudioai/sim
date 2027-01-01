import type {
  mapFigmaBranch,
  mapFigmaComment,
  mapFigmaCursor,
  mapFigmaDevResource,
  mapFigmaFolder,
  mapFigmaFolderFile,
  mapFigmaPagination,
  mapFigmaPublishedComponent,
  mapFigmaPublishedStyle,
  mapFigmaReaction,
  mapFigmaUser,
  mapFigmaVersion,
  mapFigmaWebhook,
} from '@/tools/figma/outputs'
import type { ToolResponse } from '@/tools/types'

type FigmaUser = ReturnType<typeof mapFigmaUser>
type FigmaComment = ReturnType<typeof mapFigmaComment>
type FigmaReaction = ReturnType<typeof mapFigmaReaction>
type FigmaVersion = ReturnType<typeof mapFigmaVersion>
type FigmaPublishedComponent = ReturnType<typeof mapFigmaPublishedComponent>
type FigmaPublishedStyle = ReturnType<typeof mapFigmaPublishedStyle>
type FigmaCursor = ReturnType<typeof mapFigmaCursor>
type FigmaFolder = ReturnType<typeof mapFigmaFolder>
type FigmaFolderFile = ReturnType<typeof mapFigmaFolderFile>
type FigmaBranch = ReturnType<typeof mapFigmaBranch>
type FigmaDevResource = ReturnType<typeof mapFigmaDevResource>
type FigmaWebhook = ReturnType<typeof mapFigmaWebhook>
type FigmaPagination = ReturnType<typeof mapFigmaPagination>

export interface FigmaAuthParams {
  accessToken: string
}

export interface FigmaFileKeyParams extends FigmaAuthParams {
  fileKey: string
}

export interface FigmaGetFileParams extends FigmaFileKeyParams {
  version?: string
  ids?: string
  depth?: number
  geometry?: string
  pluginData?: string
  branchData?: boolean
}

export interface FigmaGetFileResponse extends ToolResponse {
  output: {
    name: string | null
    role: string | null
    lastModified: string | null
    editorType: string | null
    thumbnailUrl: string | null
    version: string | null
    linkAccess: string | null
    schemaVersion: number | null
    mainFileKey: string | null
    document: Record<string, unknown> | null
    components: Record<string, unknown>
    componentSets: Record<string, unknown>
    styles: Record<string, unknown>
    branches: FigmaBranch[]
  }
}

export interface FigmaGetFileNodesParams extends FigmaFileKeyParams {
  ids: string
  version?: string
  depth?: number
  geometry?: string
  pluginData?: string
}

export interface FigmaGetFileNodesResponse extends ToolResponse {
  output: {
    name: string | null
    role: string | null
    lastModified: string | null
    editorType: string | null
    thumbnailUrl: string | null
    version: string | null
    nodes: Record<string, unknown>
  }
}

export interface FigmaGetFileMetadataResponse extends ToolResponse {
  output: {
    name: string | null
    folderName: string | null
    lastTouchedAt: string | null
    creator: FigmaUser
    lastTouchedBy: FigmaUser
    thumbnailUrl: string | null
    editorType: string | null
    role: string | null
    linkAccess: string | null
    url: string | null
    version: string | null
  }
}

export interface FigmaGetFileVersionsParams extends FigmaFileKeyParams {
  pageSize?: number
  before?: number
  after?: number
}

export interface FigmaGetFileVersionsResponse extends ToolResponse {
  output: { versions: FigmaVersion[] } & FigmaPagination
}

export interface FigmaRenderImagesParams extends FigmaFileKeyParams {
  ids: string
  version?: string
  scale?: number
  format?: string
  svgOutlineText?: boolean
  svgIncludeId?: boolean
  svgIncludeNodeId?: boolean
  svgSimplifyStroke?: boolean
  contentsOnly?: boolean
  useAbsoluteBounds?: boolean
}

export interface FigmaRenderImagesResponse extends ToolResponse {
  output: {
    images: Array<{ nodeId: string; url: string | null }>
  }
}

export interface FigmaGetImageFillsResponse extends ToolResponse {
  output: {
    images: Array<{ imageRef: string; url: string | null }>
  }
}

export interface FigmaListCommentsParams extends FigmaFileKeyParams {
  asMarkdown?: boolean
}

export interface FigmaListCommentsResponse extends ToolResponse {
  output: { comments: FigmaComment[] }
}

export interface FigmaAddCommentParams extends FigmaFileKeyParams {
  message: string
  commentId?: string
  clientMeta?: unknown
}

export interface FigmaCommentResponse extends ToolResponse {
  output: { comment: FigmaComment }
}

export interface FigmaCommentIdParams extends FigmaFileKeyParams {
  commentId: string
}

export interface FigmaDeleteCommentResponse extends ToolResponse {
  output: { commentId: string; deleted: boolean }
}

export interface FigmaListCommentReactionsParams extends FigmaCommentIdParams {
  cursor?: string
}

export interface FigmaListCommentReactionsResponse extends ToolResponse {
  output: { reactions: FigmaReaction[] } & FigmaPagination
}

export interface FigmaCommentReactionParams extends FigmaCommentIdParams {
  emoji: string
}

export interface FigmaCommentReactionResponse extends ToolResponse {
  output: { commentId: string; emoji: string }
}

export interface FigmaGetCurrentUserResponse extends ToolResponse {
  output: {
    id: string | null
    handle: string | null
    imgUrl: string | null
    email: string | null
  }
}

export interface FigmaTeamParams extends FigmaAuthParams {
  teamId: string
}

export interface FigmaFolderParams extends FigmaAuthParams {
  folderId: string
}

export interface FigmaListFoldersResponse extends ToolResponse {
  output: { name: string | null; folders: FigmaFolder[] }
}

export interface FigmaListFolderFilesParams extends FigmaFolderParams {
  branchData?: boolean
}

export interface FigmaListFolderFilesResponse extends ToolResponse {
  output: { name: string | null; files: FigmaFolderFile[] }
}

export interface FigmaTeamLibraryParams extends FigmaTeamParams {
  pageSize?: number
  after?: number
  before?: number
}

export interface FigmaKeyParams extends FigmaAuthParams {
  key: string
}

export interface FigmaListComponentsResponse extends ToolResponse {
  output: { components: FigmaPublishedComponent[]; cursor: FigmaCursor }
}

export interface FigmaListFileComponentsResponse extends ToolResponse {
  output: { components: FigmaPublishedComponent[] }
}

export interface FigmaComponentResponse extends ToolResponse {
  output: { component: FigmaPublishedComponent }
}

export interface FigmaListComponentSetsResponse extends ToolResponse {
  output: { componentSets: FigmaPublishedComponent[]; cursor: FigmaCursor }
}

export interface FigmaListFileComponentSetsResponse extends ToolResponse {
  output: { componentSets: FigmaPublishedComponent[] }
}

export interface FigmaComponentSetResponse extends ToolResponse {
  output: { componentSet: FigmaPublishedComponent }
}

export interface FigmaListStylesResponse extends ToolResponse {
  output: { styles: FigmaPublishedStyle[]; cursor: FigmaCursor }
}

export interface FigmaListFileStylesResponse extends ToolResponse {
  output: { styles: FigmaPublishedStyle[] }
}

export interface FigmaStyleResponse extends ToolResponse {
  output: { style: FigmaPublishedStyle }
}

export interface FigmaListDevResourcesParams extends FigmaFileKeyParams {
  nodeIds?: string
}

export interface FigmaListDevResourcesResponse extends ToolResponse {
  output: { devResources: FigmaDevResource[] }
}

export interface FigmaDevResourcesParams extends FigmaAuthParams {
  devResources: unknown
}

export interface FigmaCreateDevResourcesResponse extends ToolResponse {
  output: {
    devResources: FigmaDevResource[]
    errors: Array<{ fileKey: string | null; nodeId: string | null; error: string | null }>
  }
}

export interface FigmaUpdateDevResourcesResponse extends ToolResponse {
  output: {
    updatedIds: string[]
    errors: Array<{ id: string | null; error: string | null }>
  }
}

export interface FigmaDeleteDevResourceParams extends FigmaFileKeyParams {
  devResourceId: string
}

export interface FigmaDeleteDevResourceResponse extends ToolResponse {
  output: { devResourceId: string; deleted: boolean }
}

export interface FigmaVariablesResponse extends ToolResponse {
  output: {
    variables: Record<string, unknown>[]
    variableCollections: Record<string, unknown>[]
  }
}

export interface FigmaUpdateVariablesParams extends FigmaFileKeyParams {
  variableCollections?: unknown
  variableModes?: unknown
  variables?: unknown
  variableModeValues?: unknown
}

export interface FigmaUpdateVariablesResponse extends ToolResponse {
  output: { tempIdToRealId: Record<string, unknown> }
}

export interface FigmaListWebhooksParams extends FigmaAuthParams {
  context?: string
  contextId?: string
  planApiId?: string
  cursor?: string
}

export interface FigmaListWebhooksResponse extends ToolResponse {
  output: { webhooks: FigmaWebhook[] } & FigmaPagination
}

export interface FigmaWebhookIdParams extends FigmaAuthParams {
  webhookId: string
}

export interface FigmaWebhookResponse extends ToolResponse {
  output: { webhook: FigmaWebhook }
}

export interface FigmaCreateWebhookParams extends FigmaAuthParams {
  eventType: string
  context: string
  contextId: string
  endpoint: string
  passcode: string
  status?: string
  description?: string
}

export interface FigmaUpdateWebhookParams extends FigmaWebhookIdParams {
  eventType?: string
  endpoint?: string
  passcode?: string
  status?: string
  description?: string
}

export interface FigmaListWebhookRequestsResponse extends ToolResponse {
  output: {
    requests: Array<{
      webhookId: string | null
      requestInfo: {
        id: string | null
        endpoint: string | null
        payload: Record<string, unknown> | null
        sentAt: string | null
      } | null
      responseInfo: { status: string | null; receivedAt: string | null } | null
      errorMsg: string | null
    }>
  }
}

export interface FigmaLibraryUsagesParams extends FigmaFileKeyParams {
  assetType: string
  groupBy: string
  cursor?: string
}

export interface FigmaLibraryActionsParams extends FigmaLibraryUsagesParams {
  startDate?: string
  endDate?: string
}

export interface FigmaLibraryAnalyticsResponse extends ToolResponse {
  output: {
    rows: Record<string, unknown>[]
    hasNextPage: boolean
    nextCursor: string | null
  }
}
