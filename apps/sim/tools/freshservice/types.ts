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
  extends FreshserviceAuthParams, FreshserviceTicketFields {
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
  extends FreshserviceAuthParams, FreshservicePageParams {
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
  perPage?: number
  workspaceId?: number
}

export interface FreshserviceUpdateTicketParams
  extends FreshserviceAuthParams, FreshserviceTicketFields {
  ticketId: string
  bypassMandatory?: boolean
}

export interface FreshserviceMoveTicketParams extends FreshserviceAuthParams {
  ticketId: string
  workspaceId: number
  groupId?: number
  responderId?: number
  requesterId?: number
}

export interface FreshserviceDeleteTicketParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceRestoreTicketParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceCreateChildTicketParams
  extends FreshserviceAuthParams, FreshserviceTicketFields {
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
  extends FreshserviceAuthParams, FreshservicePageParams {
  ticketId: string
  orderBy?: string
  orderType?: string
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
  extends FreshserviceAuthParams, FreshservicePageParams {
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
  extends FreshserviceAuthParams, FreshservicePageParams {
  categoryId?: number
  workspaceId?: number
}

export interface FreshserviceGetServiceItemParams extends FreshserviceAuthParams {
  serviceItemId: string
}

export interface FreshserviceListServiceCategoriesParams
  extends FreshserviceAuthParams, FreshservicePageParams {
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
  subject?: string
  fromDate?: string
  toDate?: string
}

export interface FreshserviceListRequestedItemsParams
  extends FreshserviceAuthParams, FreshservicePageParams {
  ticketId: string
}

export interface FreshserviceAddRequestedItemParams extends FreshserviceAuthParams {
  ticketId: string
  serviceItemId: string
  customFields?: Record<string, unknown> | string
  quantity?: number
}

export interface FreshserviceUpdateRequestedItemParams extends FreshserviceAuthParams {
  ticketId: string
  requestedItemId: string
  quantity?: number
  stage?: number
  customFields?: Record<string, unknown> | string
  remarks?: string
  fromDate?: string
  toDate?: string
  locationId?: number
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
    nextPage: number | null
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
    nextPage: number | null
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

export interface FreshserviceCreateProblemParams extends FreshserviceAuthParams {
  subject: string
  description: string
  email?: string
  requesterId?: number
  priority: number
  status: number
  impact: number
  dueBy?: string
  knownError?: boolean
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
  analysisFields?: Record<string, unknown> | string
  workspaceId?: number
}

export interface FreshserviceGetProblemParams extends FreshserviceAuthParams {
  problemId: string
}

export interface FreshserviceListProblemsParams extends FreshserviceAuthParams {
  filterName?: string
  requesterId?: number
  email?: string
  updatedSince?: string
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceUpdateProblemParams extends FreshserviceAuthParams {
  problemId: string
  subject?: string
  description?: string
  email?: string
  requesterId?: number
  priority?: number
  status?: number
  impact?: number
  dueBy?: string
  knownError?: boolean
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
  analysisFields?: Record<string, unknown> | string
}

export interface FreshserviceCreateChangeParams extends FreshserviceAuthParams {
  subject?: string
  description?: string
  email?: string
  requesterId?: number
  priority: number
  status?: number
  impact: number
  risk: number
  changeType: number
  plannedStartDate?: string
  plannedEndDate?: string
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
  workspaceId?: number
}

export interface FreshserviceGetChangeParams extends FreshserviceAuthParams {
  changeId: string
}

export interface FreshserviceListChangesParams extends FreshserviceAuthParams {
  query?: string
  view?: string
  filterName?: string
  requesterId?: number
  email?: string
  updatedSince?: string
  orderBy?: string
  orderType?: string
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceUpdateChangeParams extends FreshserviceAuthParams {
  changeId: string
  subject?: string
  description?: string
  email?: string
  requesterId?: number
  priority?: number
  status?: number
  impact?: number
  risk?: number
  changeType?: number
  plannedStartDate?: string
  plannedEndDate?: string
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceCreateReleaseParams extends FreshserviceAuthParams {
  subject: string
  description?: string
  priority?: number
  status?: number
  releaseType?: number
  plannedStartDate?: string
  plannedEndDate?: string
  workStartDate?: string
  workEndDate?: string
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
  workspaceId?: number
}

export interface FreshserviceGetReleaseParams extends FreshserviceAuthParams {
  releaseId: string
}

export interface FreshserviceListReleasesParams extends FreshserviceAuthParams {
  filterName?: string
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceUpdateReleaseParams extends FreshserviceAuthParams {
  releaseId: string
  subject?: string
  description?: string
  priority?: number
  status?: number
  releaseType?: number
  plannedStartDate?: string
  plannedEndDate?: string
  workStartDate?: string
  workEndDate?: string
  agentId?: number
  groupId?: number
  departmentId?: number
  category?: string
  subCategory?: string
  itemCategory?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceListRecordFieldsParams extends FreshserviceAuthParams {
  recordType: string
  workspaceId?: number
}

export interface FreshserviceAddRecordNoteParams extends FreshserviceAuthParams {
  recordType: string
  recordId: string
  body: string
  notifyEmails?: string
  private?: boolean
}

export interface FreshserviceListRecordNotesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
  recordType: string
  recordId: string
}

export interface FreshserviceListAssetsParams extends FreshserviceAuthParams {
  search?: string
  filter?: string
  includeTypeFields?: boolean
  trashed?: boolean
  orderBy?: string
  orderType?: string
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceGetAssetParams extends FreshserviceAuthParams {
  assetId: string
  includeTypeFields?: boolean
}

export interface FreshserviceCreateAssetParams extends FreshserviceAuthParams {
  name: string
  assetTypeId: number
  assetTag?: string
  description?: string
  impact?: string
  usageType?: string
  userId?: number
  agentId?: number
  groupId?: number
  departmentId?: number
  locationId?: number
  assignedOn?: string
  typeFields?: Record<string, unknown> | string
  userEmail?: string
  endOfLife?: string
  workspaceId?: number
}

export interface FreshserviceUpdateAssetParams extends FreshserviceAuthParams {
  assetId: string
  name?: string
  assetTypeId?: number
  assetTag?: string
  description?: string
  impact?: string
  usageType?: string
  userId?: number
  agentId?: number
  groupId?: number
  departmentId?: number
  locationId?: number
  assignedOn?: string
  typeFields?: Record<string, unknown> | string
  userEmail?: string
  endOfLife?: string
}

export interface FreshserviceDeleteAssetParams extends FreshserviceAuthParams {
  assetId: string
}

export interface FreshserviceListAssetTypesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceListAssetTypeFieldsParams extends FreshserviceAuthParams {
  assetTypeId: string
}

export interface FreshserviceListAssetRequestsParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
  assetId: string
}

export interface FreshserviceListAssetRelationshipsParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
  assetId: string
}

export interface FreshserviceListRelationshipTypesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceCreateRelationshipsParams extends FreshserviceAuthParams {
  relationships: unknown[] | string
}

export interface FreshserviceGetJobParams extends FreshserviceAuthParams {
  jobId: string
}

export interface FreshserviceDeleteRelationshipsParams extends FreshserviceAuthParams {
  relationshipIds: string
}

export interface FreshserviceListItamRecordsParams extends FreshserviceAuthParams {
  recordType?: string
  includeCols?: string
  page?: number
  perPage?: number
}

export interface FreshserviceGetItamRecordParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  includeCols?: string
}

export interface FreshserviceListRequestersParams extends FreshserviceAuthParams {
  email?: string
  query?: string
  includeAgents?: boolean
  active?: boolean
  externalId?: string
  orderBy?: string
  orderType?: string
  page?: number
  perPage?: number
}

export interface FreshserviceCreateRequesterParams extends FreshserviceAuthParams {
  firstName: string
  lastName?: string
  jobTitle?: string
  primaryEmail?: string
  secondaryEmails?: string
  workPhone?: string
  mobilePhone?: string
  departmentIds?: string
  reportingManagerId?: number
  locationId?: number
  timeZone?: string
  language?: string
  address?: string
  timeFormat?: string
  backgroundInformation?: string
  vipUser?: boolean
  externalId?: string
  canSeeDepartmentTickets?: boolean
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceUpdateRequesterParams extends FreshserviceAuthParams {
  requesterId: string
  firstName?: string
  lastName?: string
  jobTitle?: string
  primaryEmail?: string
  secondaryEmails?: string
  workPhone?: string
  mobilePhone?: string
  departmentIds?: string
  reportingManagerId?: number
  locationId?: number
  timeZone?: string
  language?: string
  address?: string
  timeFormat?: string
  backgroundInformation?: string
  vipUser?: boolean
  externalId?: string
  canSeeDepartmentTickets?: boolean
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceListAgentsParams extends FreshserviceAuthParams {
  email?: string
  active?: boolean
  state?: string
  externalId?: string
  query?: string
  page?: number
  perPage?: number
}

export interface FreshserviceListAgentGroupsParams extends FreshserviceAuthParams {
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceListRequesterGroupsParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceListRequesterGroupMembersParams extends FreshserviceAuthParams {
  requesterGroupId: string
  page?: number
  perPage?: number
}

export interface FreshserviceAddRequesterToGroupParams extends FreshserviceAuthParams {
  requesterGroupId: string
  requesterId: string
}

export interface FreshserviceRemoveRequesterFromGroupParams extends FreshserviceAuthParams {
  requesterGroupId: string
  requesterId: string
}

export interface FreshserviceRequesterIdParams extends FreshserviceAuthParams {
  requesterId: string
}

export interface FreshserviceAgentIdParams extends FreshserviceAuthParams {
  agentId: string
}

export interface FreshserviceAgentFields {
  firstName?: string
  lastName?: string
  email?: string
  occasional?: boolean
  jobTitle?: string
  workPhone?: string
  mobilePhone?: string
  departmentIds?: string
  canSeeDepartmentTickets?: boolean
  reportingManagerId?: number
  locationId?: number
  timeZone?: string
  timeFormat?: string
  language?: string
  address?: string
  backgroundInformation?: string
  signature?: string
  externalId?: string
  memberOf?: string
  observerOf?: string
  roles?: unknown[] | string
  workspaceIds?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshserviceCreateAgentParams
  extends FreshserviceAuthParams, FreshserviceAgentFields {
  firstName: string
  email: string
}

export interface FreshserviceUpdateAgentParams
  extends FreshserviceAuthParams, FreshserviceAgentFields {
  agentId: string
}

export interface FreshserviceListRolesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceDeleteTaskParams extends FreshserviceAuthParams {
  recordType?: string
  recordId: string
  taskId: string
}

export interface FreshserviceDeleteConversationParams extends FreshserviceAuthParams {
  conversationId: string
}

export interface FreshserviceRecordActionParams extends FreshserviceAuthParams {
  recordType: string
  recordId: string
}

export interface FreshserviceGetCsatResponseParams extends FreshserviceAuthParams {
  ticketId: string
}

export interface FreshserviceListCannedResponseFoldersParams extends FreshserviceAuthParams {
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceListCannedResponsesParams extends FreshserviceAuthParams {
  folderId?: string
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceGetCannedResponseParams extends FreshserviceAuthParams {
  cannedResponseId: string
}

export interface FreshserviceListCustomObjectsParams extends FreshserviceAuthParams {
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceGetCustomObjectParams extends FreshserviceAuthParams {
  customObjectId: string
}

export interface FreshserviceListCustomObjectRecordsParams extends FreshserviceAuthParams {
  customObjectId: string
  query?: string
  pageSize?: number
  nextPageLink?: string
}

export interface FreshserviceCustomObjectRecordParams extends FreshserviceAuthParams {
  customObjectId: string
  recordData: Record<string, unknown> | string
}

export interface FreshserviceUpdateCustomObjectRecordParams extends FreshserviceCustomObjectRecordParams {
  customObjectRecordId: string
}

export interface FreshserviceDeleteCustomObjectRecordParams extends FreshserviceAuthParams {
  customObjectId: string
  customObjectRecordId: string
}

export interface FreshserviceListDepartmentsParams extends FreshserviceAuthParams {
  workspaceId?: number
  page?: number
  perPage?: number
}

export interface FreshserviceListLocationsParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceListWorkspacesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
}

export interface FreshserviceSearchArticlesParams extends FreshserviceAuthParams {
  searchTerm: string
  userEmail?: string
  page?: number
  perPage?: number
}

export interface FreshserviceGetArticleParams extends FreshserviceAuthParams {
  articleId: string
}

export interface FreshserviceListSolutionCategoriesParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
  workspaceId?: number
}

export interface FreshserviceListSolutionFoldersParams extends FreshserviceAuthParams {
  categoryId?: string
  page?: number
  perPage?: number
}

export interface FreshserviceListArticlesParams extends FreshserviceAuthParams {
  folderId: string
  page?: number
  perPage?: number
}

export interface FreshserviceCreateArticleParams extends FreshserviceAuthParams {
  title: string
  description: string
  folderId: string
  status?: number
  articleType?: number
  tags?: string
  keywords?: string
  reviewDate?: string
}

export interface FreshserviceUpdateArticleParams extends FreshserviceAuthParams {
  articleId: string
  title?: string
  description?: string
  folderId?: string
  status?: number
  articleType?: number
  tags?: string
  keywords?: string
  reviewDate?: string
}

export interface FreshserviceGetLifecycleFormParams extends FreshserviceAuthParams {
  requestType?: string
}

export interface FreshserviceCreateLifecycleRequestParams extends FreshserviceAuthParams {
  requestType?: string
  fields: Record<string, unknown> | string
  initiatorId?: number
}

export interface FreshserviceGetLifecycleRequestParams extends FreshserviceAuthParams {
  requestType?: string
  requestId: string
}

export interface FreshserviceListLifecycleRequestsParams extends FreshserviceAuthParams {
  page?: number
  perPage?: number
  requestType?: string
}

export interface FreshserviceListLifecycleTicketsParams extends FreshserviceAuthParams {
  requestType?: string
  requestId: string
}

export interface FreshserviceProblemResponse extends ToolResponse {
  output: {
    problem: FreshserviceRecord
  }
}

export interface FreshserviceProblemsPageResponse extends ToolResponse {
  output: {
    problems: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceChangeResponse extends ToolResponse {
  output: {
    change: FreshserviceRecord
  }
}

export interface FreshserviceChangesPageResponse extends ToolResponse {
  output: {
    changes: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceReleaseResponse extends ToolResponse {
  output: {
    release: FreshserviceRecord
  }
}

export interface FreshserviceReleasesPageResponse extends ToolResponse {
  output: {
    releases: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceFieldsResponse extends ToolResponse {
  output: {
    fields: FreshserviceRecord[]
  }
}

export interface FreshserviceNoteResponse extends ToolResponse {
  output: {
    note: FreshserviceRecord
  }
}

export interface FreshserviceAssetsPageResponse extends ToolResponse {
  output: {
    assets: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceAssetResponse extends ToolResponse {
  output: {
    asset: FreshserviceRecord
  }
}

export interface FreshserviceAssetIdResponse extends ToolResponse {
  output: {
    assetId: string
  }
}

export interface FreshserviceAssetTypesPageResponse extends ToolResponse {
  output: {
    assetTypes: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceSectionsResponse extends ToolResponse {
  output: {
    sections: FreshserviceRecord[]
  }
}

export interface FreshserviceJobIdResponse extends ToolResponse {
  output: {
    jobId: string | null
  }
}

export interface FreshserviceJobResponse extends ToolResponse {
  output: {
    status: string | null
    relationships: FreshserviceRecord[]
  }
}

export interface FreshserviceRelationshipIdsResponse extends ToolResponse {
  output: {
    relationshipIds: string
    failed?: FreshserviceRecord[]
  }
}

export interface FreshserviceItamRecordsResponse extends ToolResponse {
  output: {
    records: FreshserviceRecord[]
    total: number | null
    nextPage: number | null
  }
}

export interface FreshserviceItamRecordResponse extends ToolResponse {
  output: {
    record: FreshserviceRecord
  }
}

export interface FreshserviceRequestersPageResponse extends ToolResponse {
  output: {
    requesters: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRequesterResponse extends ToolResponse {
  output: {
    requester: FreshserviceRecord
  }
}

export interface FreshserviceAgentsPageResponse extends ToolResponse {
  output: {
    agents: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceAgentResponse extends ToolResponse {
  output: {
    agent: FreshserviceRecord
  }
}

export interface FreshserviceGroupsPageResponse extends ToolResponse {
  output: {
    groups: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRequesterGroupsPageResponse extends ToolResponse {
  output: {
    requesterGroups: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceMembersPageResponse extends ToolResponse {
  output: {
    members: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRequesterIdResponse extends ToolResponse {
  output: {
    requesterId: string
  }
}

export interface FreshserviceDepartmentsPageResponse extends ToolResponse {
  output: {
    departments: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceLocationsPageResponse extends ToolResponse {
  output: {
    locations: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceArticlesPageResponse extends ToolResponse {
  output: {
    articles: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceArticleResponse extends ToolResponse {
  output: {
    article: FreshserviceRecord
  }
}

export interface FreshserviceFoldersPageResponse extends ToolResponse {
  output: {
    folders: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceLifecycleRequestResponse extends ToolResponse {
  output: {
    request: FreshserviceRecord
  }
}

export interface FreshserviceLifecycleTicketsResponse extends ToolResponse {
  output: {
    tickets: FreshserviceRecord[]
  }
}

export interface FreshserviceNotesPageResponse extends ToolResponse {
  output: {
    notes: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceWorkspacesPageResponse extends ToolResponse {
  output: {
    workspaces: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRelationshipsPageResponse extends ToolResponse {
  output: {
    relationships: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRequestsPageResponse extends ToolResponse {
  output: {
    requests: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceCategoriesPageResponse extends ToolResponse {
  output: {
    categories: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceRelationshipTypesPageResponse extends ToolResponse {
  output: {
    relationshipTypes: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceListTimeEntriesParams extends FreshserviceAuthParams {
  ticketId: string
  page?: number
  perPage?: number
}

export interface FreshserviceCreateTimeEntryParams extends FreshserviceAuthParams {
  ticketId: string
  agentId: number
  timeSpent?: string
  timerRunning?: boolean
  note?: string
  billable?: boolean
  executedAt?: string
  taskId?: string
}

export interface FreshserviceTimeEntriesResponse extends ToolResponse {
  output: {
    timeEntries: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceTimeEntryResponse extends ToolResponse {
  output: {
    timeEntry: FreshserviceRecord
  }
}

export interface FreshserviceTimeEntryIdParams extends FreshserviceAuthParams {
  ticketId: string
  timeEntryId: string
}

export interface FreshserviceUpdateTimeEntryParams extends FreshserviceTimeEntryIdParams {
  agentId: number
  timeSpent?: string
  timerRunning?: boolean
  note?: string
  billable?: boolean
  executedAt?: string
  taskId?: string
}

export interface FreshserviceTimeEntryIdResponse extends ToolResponse {
  output: {
    timeEntryId: string
  }
}

export interface FreshserviceAgentIdResponse extends ToolResponse {
  output: {
    agentId: string
  }
}

export interface FreshserviceRolesResponse extends ToolResponse {
  output: {
    roles: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceTaskIdResponse extends ToolResponse {
  output: {
    taskId: string
  }
}

export interface FreshserviceConversationIdResponse extends ToolResponse {
  output: {
    conversationId: string
  }
}

export interface FreshserviceRecordIdResponse extends ToolResponse {
  output: {
    recordType: string
    recordId: string
  }
}

export interface FreshserviceCsatResponse extends ToolResponse {
  output: {
    csatResponse: FreshserviceRecord
  }
}

export interface FreshserviceCannedResponseFoldersResponse extends ToolResponse {
  output: {
    cannedResponseFolders: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceCannedResponsesResponse extends ToolResponse {
  output: {
    cannedResponses: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceCannedResponseResponse extends ToolResponse {
  output: {
    cannedResponse: FreshserviceRecord
  }
}

export interface FreshserviceCustomObjectsResponse extends ToolResponse {
  output: {
    customObjects: FreshserviceRecord[]
    nextPage: number | null
  }
}

export interface FreshserviceCustomObjectResponse extends ToolResponse {
  output: {
    customObject: FreshserviceRecord
  }
}

export interface FreshserviceCustomObjectRecordsResponse extends ToolResponse {
  output: {
    records: FreshserviceRecord[]
    totalRecords: number | null
    nextPageLink: string | null
  }
}

export interface FreshserviceCustomObjectRecordResponse extends ToolResponse {
  output: {
    record: FreshserviceRecord
  }
}

export interface FreshserviceCustomObjectRecordIdResponse extends ToolResponse {
  output: {
    customObjectRecordId: string
  }
}
