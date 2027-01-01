import type {
  mapMiroBoard,
  mapMiroBoardMember,
  mapMiroConnector,
  mapMiroCursorPage,
  mapMiroItem,
  mapMiroOffsetPage,
  mapMiroTag,
  mapUserRef,
} from '@/tools/miro/utils'
import type { ToolResponse } from '@/tools/types'

type MiroUserRef = ReturnType<typeof mapUserRef>
type MiroBoard = ReturnType<typeof mapMiroBoard>
type MiroBoardMember = ReturnType<typeof mapMiroBoardMember>
type MiroItem = ReturnType<typeof mapMiroItem>
type MiroConnector = ReturnType<typeof mapMiroConnector>
type MiroTag = ReturnType<typeof mapMiroTag>
type MiroOffsetPage = ReturnType<typeof mapMiroOffsetPage>
type MiroCursorPage = ReturnType<typeof mapMiroCursorPage>

export interface MiroAuthParams {
  accessToken: string
}

export interface MiroBoardParams extends MiroAuthParams {
  boardId: string
}

export interface MiroItemParams extends MiroBoardParams {
  itemId: string
}

/** Position, parent frame, and size fields shared by the item create and update tools. */
export interface MiroItemPlacementParams {
  x?: number
  y?: number
  width?: number
  height?: number
  rotation?: number
  parentId?: string
}

export interface MiroBoardPolicyParams {
  access?: string
  teamAccess?: string
  organizationAccess?: string
  copyAccess?: string
}

export interface MiroGetTokenInfoResponse extends ToolResponse {
  output: {
    type: string
    scopes: string[]
    team: MiroUserRef
    organization: MiroUserRef
    user: MiroUserRef
    createdBy: MiroUserRef
  }
}

export interface MiroListBoardsParams extends MiroAuthParams {
  teamId?: string
  projectId?: string
  query?: string
  owner?: string
  sort?: string
  limit?: number
  offset?: number
}

export interface MiroListBoardsResponse extends ToolResponse {
  output: MiroOffsetPage & { boards: MiroBoard[] }
}

export interface MiroBoardResponse extends ToolResponse {
  output: { board: MiroBoard }
}

export interface MiroCreateBoardParams extends MiroAuthParams, MiroBoardPolicyParams {
  name?: string
  description?: string
  teamId?: string
  projectId?: string
}

export interface MiroUpdateBoardParams extends MiroBoardParams, MiroBoardPolicyParams {
  name?: string
  description?: string
  teamId?: string
  projectId?: string
}

export interface MiroUpdateBoardResponse extends ToolResponse {
  output: { board: MiroBoard | null; queued: boolean }
}

export interface MiroCopyBoardParams extends MiroAuthParams, MiroBoardPolicyParams {
  copyFrom: string
  name?: string
  description?: string
  teamId?: string
}

export interface MiroDeleteResponse extends ToolResponse {
  output: { deleted: boolean }
}

export interface MiroListBoardMembersParams extends MiroBoardParams {
  limit?: number
  offset?: number
}

export interface MiroListBoardMembersResponse extends ToolResponse {
  output: MiroOffsetPage & { members: MiroBoardMember[] }
}

export interface MiroBoardMemberParams extends MiroBoardParams {
  memberId: string
}

export interface MiroUpdateBoardMemberParams extends MiroBoardMemberParams {
  role: string
}

export interface MiroBoardMemberResponse extends ToolResponse {
  output: { member: MiroBoardMember }
}

export interface MiroShareBoardParams extends MiroBoardParams {
  emails: string | string[]
  role?: string
  message?: string
}

export interface MiroShareBoardResponse extends ToolResponse {
  output: {
    successful: string[]
    failed: Array<{ email: string | null; reason: string | null }>
  }
}

export interface MiroListItemsParams extends MiroBoardParams {
  type?: string
  parentItemId?: string
  limit?: number
  cursor?: string
}

export interface MiroListItemsResponse extends ToolResponse {
  output: MiroCursorPage & { items: MiroItem[] }
}

export interface MiroItemResponse extends ToolResponse {
  output: { item: MiroItem }
}

export type MiroUpdateItemPositionParams = MiroItemParams &
  Pick<MiroItemPlacementParams, 'x' | 'y' | 'parentId'>

export interface MiroStickyNoteParams extends MiroBoardParams, MiroItemPlacementParams {
  content?: string
  shape?: string
  fillColor?: string
  textAlign?: string
  textAlignVertical?: string
}

export interface MiroUpdateStickyNoteParams extends MiroStickyNoteParams {
  itemId: string
}

export interface MiroCardParams extends MiroBoardParams, MiroItemPlacementParams {
  title?: string
  description?: string
  dueDate?: string
  assigneeId?: string
  cardTheme?: string
}

export interface MiroUpdateCardParams extends MiroCardParams {
  itemId: string
}

export interface MiroShapeParams extends MiroBoardParams, MiroItemPlacementParams {
  shape?: string
  content?: string
  fillColor?: string
  fillOpacity?: string
  borderColor?: string
  borderOpacity?: string
  borderWidth?: string
  borderStyle?: string
  textColor?: string
  fontSize?: string
  fontFamily?: string
  textAlign?: string
  textAlignVertical?: string
}

export interface MiroUpdateShapeParams extends MiroShapeParams {
  itemId: string
}

export interface MiroTextParams extends MiroBoardParams, MiroItemPlacementParams {
  content?: string
  textColor?: string
  fillColor?: string
  fillOpacity?: string
  fontSize?: string
  fontFamily?: string
  textAlign?: string
}

export interface MiroUpdateTextParams extends MiroTextParams {
  itemId: string
}

export interface MiroFrameParams extends MiroBoardParams, MiroItemPlacementParams {
  title?: string
  fillColor?: string
}

export interface MiroUpdateFrameParams extends MiroFrameParams {
  itemId: string
}

/** An image or document created from a public URL. */
export interface MiroCreateUrlItemParams extends MiroBoardParams, MiroItemPlacementParams {
  url: string
  title?: string
}

export interface MiroCreateEmbedParams extends MiroBoardParams, MiroItemPlacementParams {
  url: string
  mode?: string
  previewUrl?: string
}

export interface MiroListConnectorsParams extends MiroBoardParams {
  limit?: number
  cursor?: string
}

export interface MiroListConnectorsResponse extends ToolResponse {
  output: MiroCursorPage & { connectors: MiroConnector[] }
}

export interface MiroConnectorParams extends MiroBoardParams {
  connectorId: string
}

export interface MiroConnectorFieldsParams {
  startItemId?: string
  endItemId?: string
  startSnapTo?: string
  endSnapTo?: string
  shape?: string
  captions?: unknown
  strokeColor?: string
  strokeWidth?: string
  strokeStyle?: string
  startStrokeCap?: string
  endStrokeCap?: string
  textColor?: string
  fontSize?: string
  textOrientation?: string
}

export interface MiroCreateConnectorParams extends MiroBoardParams, MiroConnectorFieldsParams {
  startItemId: string
  endItemId: string
}

export interface MiroUpdateConnectorParams extends MiroConnectorParams, MiroConnectorFieldsParams {}

export interface MiroConnectorResponse extends ToolResponse {
  output: { connector: MiroConnector }
}

export interface MiroListTagsParams extends MiroBoardParams {
  limit?: number
  offset?: number
}

export interface MiroListTagsResponse extends ToolResponse {
  output: MiroOffsetPage & { tags: MiroTag[] }
}

export interface MiroTagParams extends MiroBoardParams {
  tagId: string
}

export interface MiroCreateTagParams extends MiroBoardParams {
  title: string
  fillColor?: string
}

export interface MiroUpdateTagParams extends MiroTagParams {
  title?: string
  fillColor?: string
}

export interface MiroTagResponse extends ToolResponse {
  output: { tag: MiroTag }
}

export interface MiroListItemTagsResponse extends ToolResponse {
  output: { tags: MiroTag[] }
}

export interface MiroItemTagParams extends MiroItemParams {
  tagId: string
}

export interface MiroItemTagResponse extends ToolResponse {
  output: { itemId: string; tagId: string }
}

export interface MiroListItemsByTagParams extends MiroTagParams {
  limit?: number
  offset?: number
}

export interface MiroListItemsByTagResponse extends ToolResponse {
  output: MiroOffsetPage & { items: MiroItem[] }
}
