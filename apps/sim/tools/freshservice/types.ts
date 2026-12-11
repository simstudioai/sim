import type { ToolFileData, ToolResponse } from '@/tools/types'

export interface FreshserviceAuthParams {
  accessToken: string
  domain: string
}

interface FreshservicePageParams {
  page?: number
  perPage?: number
}

export interface FreshserviceTicketFields {
  subject?: string
  description?: string
  email?: string
  requesterId?: number
  phone?: string
  requesterName?: string
  status?: number
  priority?: number
  urgency?: number
  impact?: number
  source?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  groupId?: number
  responderId?: number
  departmentId?: number
  dueBy?: string
  firstResponseDueBy?: string
  ccEmails?: string
  tags?: string
  customFields?: Record<string, unknown> | string
}

type FreshserviceRecord = Record<string, unknown>

export interface FreshserviceCreateTicketParams
  extends FreshserviceAuthParams,
    FreshserviceTicketFields {
  subject: string
  description: string
  workspaceId?: number
  assetIds?: string
  files?: unknown[]
}

export interface FreshserviceGetTicketParams extends FreshserviceAuthParams {
  ticketId: string
  include?: string
}

export interface FreshserviceListTicketsParams
  extends FreshserviceAuthParams,
    FreshservicePageParams {
  filter?: string
  email?: string
  requesterId?: number
  updatedSince?: string
  ticketType?: string
  orderType?: string
  include?: string
  workspaceId?: number
}

export interface FreshserviceSearchTicketsParams extends FreshserviceAuthParams {
  query: string
  page?: number
  workspaceId?: number
}

export interface FreshserviceUpdateTicketParams
  extends FreshserviceAuthParams,
    FreshserviceTicketFields {
  ticketId: string
  bypassMandatory?: boolean
}

export interface FreshserviceMoveTicketParams extends FreshserviceAuthParams {
  ticketId: string
  workspaceId: number
  groupId?: number
  responderId?: number
}

export interface FreshserviceDeleteTicketParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceRestoreTicketParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceCreateChildTicketParams
  extends FreshserviceAuthParams,
    FreshserviceTicketFields {
  ticketId: string
  subject: string
  description: string
  workspaceId?: number
}

export interface FreshserviceListTicketFieldsParams extends FreshserviceAuthParams {
  workspaceId?: number
}

export interface FreshserviceListTicketActivitiesParams extends FreshserviceAuthParams {
  ticketId: string
  startToken?: string
}

export interface FreshserviceListConversationsParams
  extends FreshserviceAuthParams,
    FreshservicePageParams {
  ticketId: string
}

export interface FreshserviceReplyToTicketParams extends FreshserviceAuthParams {
  ticketId: string
  body: string
  fromEmail?: string
  userId?: number
  ccEmails?: string
  bccEmails?: string
  files?: unknown[]
}

export interface FreshserviceAddTicketNoteParams extends FreshserviceAuthParams {
  ticketId: string
  body: string
  private?: boolean
  notifyEmails?: string
  userId?: number
  files?: unknown[]
}

export interface FreshserviceUpdateConversationParams extends FreshserviceAuthParams {
  conversationId: string
  body: string
}

export interface FreshserviceCreateTaskParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  title: string
  description?: string
  status?: number
  dueDate?: string
  notifyBefore?: number
  agentId?: number
  groupId?: number
  workspaceId?: number
}

export interface FreshserviceListTasksParams
  extends FreshserviceAuthParams,
    FreshservicePageParams {
  recordType?: string
  recordId: string
}

export interface FreshserviceUpdateTaskParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  taskId: string
  title?: string
  description?: string
  status?: number
  dueDate?: string
  notifyBefore?: number
  agentId?: number
  groupId?: number
  workspaceId?: number
}

export interface FreshserviceDownloadAttachmentParams extends FreshserviceAuthParams {
  attachmentId: string
  fileName?: string
}

export interface FreshserviceListServiceItemsParams
  extends FreshserviceAuthParams,
    FreshservicePageParams {
  categoryId?: number
  workspaceId?: number
}

export interface FreshserviceGetServiceItemParams extends FreshserviceAuthParams {
  serviceItemId: string
}

export interface FreshserviceListServiceCategoriesParams extends FreshserviceAuthParams {
  workspaceId?: number
}

export interface FreshserviceCreateServiceRequestParams extends FreshserviceAuthParams {
  serviceItemId: string
  email?: string
  requestedFor?: string
  quantity?: number
  customFields?: Record<string, unknown> | string
  childItems?: unknown[] | string
  parentTicketId?: string
  workspaceId?: number
}

export interface FreshserviceListRequestedItemsParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceAddRequestedItemParams extends FreshserviceAuthParams {
  ticketId: string
  serviceItemId: string
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceUpdateRequestedItemParams extends FreshserviceAuthParams {
  ticketId: string
  requestedItemId: string
  quantity?: number
  stage?: number
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceListApprovalsParams extends FreshserviceAuthParams {
  parent: string
  status?: string
  approverId?: number
  parentId?: string
  delegateeId?: number
  level?: number
  page?: number
}

export interface FreshserviceListRecordApprovalsParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
}

export interface FreshserviceListApprovalGroupsParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
}

export interface FreshserviceRequestApprovalParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  groupName: string
  approverIds: string
  approvalType?: number
  emailContent?: string
}

export interface FreshserviceSendApprovalReminderParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  approvalId: string
}

export interface FreshserviceCancelApprovalParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  approvalId: string
}

export interface FreshserviceTicketResponse extends ToolResponse {
  output: {
    ticket: FreshserviceRecord
  }
}

export interface FreshserviceTicketsResponse extends ToolResponse {
  output: {
    tickets: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceTicketsSearchResponse extends ToolResponse {
  output: {
    tickets: FreshserviceRecord[]
    total: number | null
    nextPage: number | null
  }
}

export interface FreshserviceTicketIdResponse extends ToolResponse {
  output: {
    ticketId: string
  }
}

export interface FreshserviceFieldsResponse extends ToolResponse {
  output: {
    fields: FreshserviceRecord[]
  }
}

export interface FreshserviceActivitiesResponse extends ToolResponse {
  output: {
    activities: FreshserviceRecord[]
    nextToken: string | null
  }
}

export interface FreshserviceConversationsResponse extends ToolResponse {
  output: {
    conversations: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceConversationResponse extends ToolResponse {
  output: {
    conversation: FreshserviceRecord
  }
}

export interface FreshserviceTaskResponse extends ToolResponse {
  output: {
    task: FreshserviceRecord
  }
}

export interface FreshserviceTasksResponse extends ToolResponse {
  output: {
    tasks: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceFileResponse extends ToolResponse {
  output: {
    file: ToolFileData
  }
}

export interface FreshserviceServiceItemsResponse extends ToolResponse {
  output: {
    serviceItems: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceServiceItemResponse extends ToolResponse {
  output: {
    serviceItem: FreshserviceRecord
  }
}

export interface FreshserviceServiceCategoriesResponse extends ToolResponse {
  output: {
    serviceCategories: FreshserviceRecord[]
  }
}

export interface FreshserviceServiceRequestResponse extends ToolResponse {
  output: {
    serviceRequest: FreshserviceRecord
  }
}

export interface FreshserviceRequestedItemsResponse extends ToolResponse {
  output: {
    requestedItems: FreshserviceRecord[]
  }
}

export interface FreshserviceRequestedItemResponse extends ToolResponse {
  output: {
    requestedItem: FreshserviceRecord
  }
}

export interface FreshserviceApprovalsSearchResponse extends ToolResponse {
  output: {
    approvals: FreshserviceRecord[]
    total: number | null
    nextPage: number | null
  }
}

export interface FreshserviceApprovalsResponse extends ToolResponse {
  output: {
    approvals: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceApprovalGroupsResponse extends ToolResponse {
  output: {
    approvalGroups: FreshserviceRecord[]
  }
}

export interface FreshserviceApprovalGroupResponse extends ToolResponse {
  output: {
    approvalGroup: FreshserviceRecord
  }
}

export interface FreshserviceApprovalIdResponse extends ToolResponse {
  output: {
    approvalId: string
  }
}

export interface FreshserviceApprovalResponse extends ToolResponse {
  output: {
    approval: FreshserviceRecord
  }
}
