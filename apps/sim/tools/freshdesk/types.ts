import type { ToolResponse } from '@/tools/types'

export interface FreshdeskAuthParams {
  accessToken: string
  domain: string
}

interface FreshdeskPageParams {
  page?: number
  perPage?: number
}

type FreshdeskRecord = Record<string, unknown>

export interface FreshdeskTicketFields {
  subject?: string
  description?: string
  email?: string
  requesterId?: number
  phone?: string
  twitterId?: string
  facebookId?: string
  uniqueExternalId?: string
  requesterName?: string
  status?: number
  priority?: number
  source?: number
  ticketType?: string
  responderId?: number
  groupId?: number
  companyId?: number
  productId?: number
  emailConfigId?: number
  parentId?: number
  dueBy?: string
  firstResponseDueBy?: string
  ccEmails?: string
  tags?: string
  customFields?: Record<string, unknown> | string
  internalAgentId?: number
  internalGroupId?: number
  lookupParameter?: string
}

export interface FreshdeskContactFields {
  name?: string
  email?: string
  phone?: string
  mobile?: string
  twitterId?: string
  uniqueExternalId?: string
  otherEmails?: string
  companyId?: number
  viewAllTickets?: boolean
  otherCompanies?: unknown
  address?: string
  description?: string
  jobTitle?: string
  language?: string
  timeZone?: string
  tags?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshdeskCompanyFields {
  name?: string
  description?: string
  domains?: string
  note?: string
  healthScore?: string
  accountTier?: string
  renewalDate?: string
  industry?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshdeskTimeEntryFields {
  agentId?: number
  billable?: boolean
  note?: string
  timeSpent?: string
  timerRunning?: boolean
  startTime?: string
  executedAt?: string
}

export interface FreshdeskArticleFields {
  title?: string
  description?: string
  status?: number
  tags?: string
  seoData?: Record<string, unknown> | string
}

export interface FreshdeskTicketIdParams extends FreshdeskAuthParams {
  ticketId: string
}

export interface FreshdeskCreateTicketParams extends FreshdeskAuthParams, FreshdeskTicketFields {
  files?: unknown[]
}

export interface FreshdeskGetTicketParams extends FreshdeskTicketIdParams {
  include?: string
}

export interface FreshdeskListTicketsParams extends FreshdeskAuthParams, FreshdeskPageParams {
  filter?: string
  requesterId?: number
  email?: string
  uniqueExternalId?: string
  companyId?: number
  updatedSince?: string
  orderBy?: string
  orderType?: string
  include?: string
}

export interface FreshdeskSearchParams extends FreshdeskAuthParams {
  query: string
  page?: number
}

export interface FreshdeskUpdateTicketParams
  extends FreshdeskTicketIdParams, FreshdeskTicketFields {}

export interface FreshdeskCreateOutboundEmailParams extends FreshdeskAuthParams {
  email: string
  subject: string
  emailConfigId: number
  description?: string
  requesterName?: string
  status?: number
  priority?: number
  ticketType?: string
  groupId?: number
  dueBy?: string
  firstResponseDueBy?: string
  ccEmails?: string
  tags?: string
  customFields?: Record<string, unknown> | string
}

export interface FreshdeskForwardTicketParams extends FreshdeskTicketIdParams {
  toEmails: string
  body: string
  fromEmail?: string
  ccEmails?: string
  bccEmails?: string
  includeQuotedText?: boolean
  includeOriginalAttachments?: boolean
}

export interface FreshdeskMergeTicketsParams extends FreshdeskAuthParams {
  primaryId: string
  ticketIds: string
  noteInPrimary?: string
  noteInSecondary?: string
  privateNotes?: boolean
  convertRecipientsToCc?: boolean
}

export interface FreshdeskWatcherParams extends FreshdeskTicketIdParams {
  userId: number
}

export interface FreshdeskListTicketFieldsParams extends FreshdeskAuthParams {
  fieldType?: string
}

export interface FreshdeskListConversationsParams
  extends FreshdeskTicketIdParams, FreshdeskPageParams {}

export interface FreshdeskReplyToTicketParams extends FreshdeskTicketIdParams {
  body: string
  fromEmail?: string
  userId?: number
  ccEmails?: string
  bccEmails?: string
  files?: unknown[]
}

export interface FreshdeskAddNoteParams extends FreshdeskTicketIdParams {
  body: string
  private?: boolean
  incoming?: boolean
  notifyEmails?: string
  userId?: number
  files?: unknown[]
}

export interface FreshdeskConversationIdParams extends FreshdeskAuthParams {
  conversationId: string
}

export interface FreshdeskUpdateConversationParams extends FreshdeskConversationIdParams {
  body: string
}

export interface FreshdeskContactIdParams extends FreshdeskAuthParams {
  contactId: string
}

export interface FreshdeskCreateContactParams extends FreshdeskAuthParams, FreshdeskContactFields {
  name: string
}

export interface FreshdeskUpdateContactParams
  extends FreshdeskContactIdParams, FreshdeskContactFields {}

export interface FreshdeskListContactsParams extends FreshdeskAuthParams, FreshdeskPageParams {
  email?: string
  mobile?: string
  phone?: string
  companyId?: number
  state?: string
  contactType?: string
  updatedSince?: string
}

export interface FreshdeskAutocompleteParams extends FreshdeskAuthParams {
  term: string
}

export interface FreshdeskPermanentlyDeleteContactParams extends FreshdeskContactIdParams {
  force?: boolean
}

export interface FreshdeskMergeContactsParams extends FreshdeskAuthParams {
  primaryContactId: string
  secondaryContactIds: string
  email?: string
  phone?: string
  mobile?: string
  twitterId?: string
  uniqueExternalId?: string
  otherEmails?: string
  companyIds?: string
}

export interface FreshdeskCompanyIdParams extends FreshdeskAuthParams {
  companyId: string
}

export interface FreshdeskCreateCompanyParams extends FreshdeskAuthParams, FreshdeskCompanyFields {
  name: string
}

export interface FreshdeskUpdateCompanyParams
  extends FreshdeskCompanyIdParams, FreshdeskCompanyFields {}

export interface FreshdeskListCompaniesParams extends FreshdeskAuthParams, FreshdeskPageParams {
  updatedSince?: string
}

export interface FreshdeskListAgentsParams extends FreshdeskAuthParams, FreshdeskPageParams {
  email?: string
  mobile?: string
  phone?: string
  state?: string
}

export interface FreshdeskAgentIdParams extends FreshdeskAuthParams {
  agentId: string
}

export interface FreshdeskListGroupsParams extends FreshdeskAuthParams, FreshdeskPageParams {}

export interface FreshdeskGroupIdParams extends FreshdeskAuthParams {
  groupId: string
}

export interface FreshdeskListTimeEntriesParams extends FreshdeskAuthParams, FreshdeskPageParams {
  ticketId?: string
  companyId?: number
  agentId?: number
  executedAfter?: string
  executedBefore?: string
  billable?: boolean
}

export interface FreshdeskCreateTimeEntryParams
  extends FreshdeskTicketIdParams, FreshdeskTimeEntryFields {}

export interface FreshdeskTimeEntryIdParams extends FreshdeskAuthParams {
  timeEntryId: string
}

export interface FreshdeskUpdateTimeEntryParams
  extends FreshdeskTimeEntryIdParams, FreshdeskTimeEntryFields {}

export interface FreshdeskFolderIdParams extends FreshdeskAuthParams {
  folderId: string
}

export interface FreshdeskCannedResponseIdParams extends FreshdeskAuthParams {
  cannedResponseId: string
}

export interface FreshdeskCreateCannedResponseParams extends FreshdeskAuthParams {
  title: string
  contentHtml: string
  folderId: string
  visibleTo: number
  groupIds?: string
}

export interface FreshdeskListSolutionCategoriesParams
  extends FreshdeskAuthParams, FreshdeskPageParams {}

export interface FreshdeskListSolutionFoldersParams
  extends FreshdeskAuthParams, FreshdeskPageParams {
  categoryId: string
}

export interface FreshdeskListArticlesParams extends FreshdeskFolderIdParams, FreshdeskPageParams {}

export interface FreshdeskArticleIdParams extends FreshdeskAuthParams {
  articleId: string
}

export interface FreshdeskCreateArticleParams
  extends FreshdeskFolderIdParams, FreshdeskArticleFields {
  title: string
  description: string
  status: number
}

export interface FreshdeskUpdateArticleParams
  extends FreshdeskArticleIdParams, FreshdeskArticleFields {
  agentId?: number
}

export interface FreshdeskSearchArticlesParams extends FreshdeskAuthParams {
  term: string
}

export interface FreshdeskTicketResponse extends ToolResponse {
  output: { ticket: FreshdeskRecord }
}

export interface FreshdeskTicketsResponse extends ToolResponse {
  output: { tickets: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskSearchTicketsResponse extends ToolResponse {
  output: { tickets: FreshdeskRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshdeskTicketIdResponse extends ToolResponse {
  output: { ticketId: string }
}

export interface FreshdeskMergeTicketsResponse extends ToolResponse {
  output: { primaryId: string; ticketIds: number[] }
}

export interface FreshdeskWatchersResponse extends ToolResponse {
  output: { watcherIds: number[] }
}

export interface FreshdeskFieldsResponse extends ToolResponse {
  output: { fields: FreshdeskRecord[] }
}

export interface FreshdeskConversationResponse extends ToolResponse {
  output: { conversation: FreshdeskRecord }
}

export interface FreshdeskConversationsResponse extends ToolResponse {
  output: { conversations: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskConversationIdResponse extends ToolResponse {
  output: { conversationId: string }
}

export interface FreshdeskContactResponse extends ToolResponse {
  output: { contact: FreshdeskRecord }
}

export interface FreshdeskContactsResponse extends ToolResponse {
  output: { contacts: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskFilterContactsResponse extends ToolResponse {
  output: { contacts: FreshdeskRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshdeskMatchesResponse extends ToolResponse {
  output: { matches: FreshdeskRecord[] }
}

export interface FreshdeskContactIdResponse extends ToolResponse {
  output: { contactId: string }
}

export interface FreshdeskMergeContactsResponse extends ToolResponse {
  output: { primaryContactId: string; secondaryContactIds: number[] }
}

export interface FreshdeskCompanyResponse extends ToolResponse {
  output: { company: FreshdeskRecord }
}

export interface FreshdeskCompaniesResponse extends ToolResponse {
  output: { companies: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskFilterCompaniesResponse extends ToolResponse {
  output: { companies: FreshdeskRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshdeskCompanyIdResponse extends ToolResponse {
  output: { companyId: string }
}

export interface FreshdeskAgentResponse extends ToolResponse {
  output: { agent: FreshdeskRecord }
}

export interface FreshdeskAgentsResponse extends ToolResponse {
  output: { agents: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskGroupResponse extends ToolResponse {
  output: { group: FreshdeskRecord }
}

export interface FreshdeskGroupsResponse extends ToolResponse {
  output: { groups: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskTimeEntryResponse extends ToolResponse {
  output: { timeEntry: FreshdeskRecord }
}

export interface FreshdeskTimeEntriesResponse extends ToolResponse {
  output: { timeEntries: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskTimeEntryIdResponse extends ToolResponse {
  output: { timeEntryId: string }
}

export interface FreshdeskCannedFoldersResponse extends ToolResponse {
  output: { folders: FreshdeskRecord[] }
}

export interface FreshdeskCannedResponsesResponse extends ToolResponse {
  output: { cannedResponses: FreshdeskRecord[] }
}

export interface FreshdeskCannedResponseResponse extends ToolResponse {
  output: { cannedResponse: FreshdeskRecord }
}

export interface FreshdeskSolutionCategoriesResponse extends ToolResponse {
  output: { categories: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskSolutionFoldersResponse extends ToolResponse {
  output: { folders: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskArticlesResponse extends ToolResponse {
  output: { articles: FreshdeskRecord[]; nextPage: number | null }
}

export interface FreshdeskSearchArticlesResponse extends ToolResponse {
  output: { articles: FreshdeskRecord[] }
}

export interface FreshdeskArticleResponse extends ToolResponse {
  output: { article: FreshdeskRecord }
}

export interface FreshdeskArticleIdResponse extends ToolResponse {
  output: { articleId: string }
}

export interface FreshdeskProductsResponse extends ToolResponse {
  output: { products: FreshdeskRecord[] }
}
