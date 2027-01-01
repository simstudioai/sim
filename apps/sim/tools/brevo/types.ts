import type { ToolResponse } from '@/tools/types'

export interface BrevoAuthParams {
  accessToken: string
}

export interface BrevoPageParams extends BrevoAuthParams {
  limit?: number
  offset?: number
  sort?: 'asc' | 'desc'
}

type BrevoContactIdentifierType =
  'email_id' | 'phone_id' | 'contact_id' | 'ext_id' | 'whatsapp_id' | 'landline_number_id'

export interface BrevoListContactsParams extends BrevoPageParams {
  modifiedSince?: string
  createdSince?: string
  segmentId?: number
  filter?: string
}

export interface BrevoContactIdentifierParams extends BrevoAuthParams {
  identifier: string
  identifierType?: BrevoContactIdentifierType
}

export interface BrevoGetContactParams extends BrevoContactIdentifierParams {
  startDate?: string
  endDate?: string
}

export interface BrevoContactFieldParams extends BrevoAuthParams {
  attributes?: Record<string, unknown> | string
  extId?: string
  emailBlacklisted?: boolean
  smsBlacklisted?: boolean
  listIds?: string | number[]
  smtpBlacklistSender?: string | string[]
  forceMerge?: boolean
}

export interface BrevoCreateContactParams extends BrevoContactFieldParams {
  email?: string
  updateEnabled?: boolean
}

export interface BrevoUpdateContactParams extends BrevoContactFieldParams {
  identifier: string
  identifierType?: BrevoContactIdentifierType
  unlinkListIds?: string | number[]
}

export interface BrevoImportContactsParams extends BrevoAuthParams {
  jsonBody?: unknown[] | string
  fileBody?: string
  fileUrl?: string
  listIds?: string | number[]
  newListName?: string
  newListFolderId?: number
  consentGroupIds?: string | number[]
  notifyUrl?: string
  updateExistingContacts?: boolean
  emptyContactsAttributes?: boolean
  emailBlacklist?: boolean
  smsBlacklist?: boolean
  disableNotification?: boolean
}

export interface BrevoListIdParams extends BrevoAuthParams {
  listId: string
}

export interface BrevoGetListParams extends BrevoListIdParams {
  startDate?: string
  endDate?: string
}

export interface BrevoCreateListParams extends BrevoAuthParams {
  name: string
  folderId: number
}

export interface BrevoUpdateListParams extends BrevoListIdParams {
  name?: string
  folderId?: number
}

export interface BrevoListListContactsParams extends BrevoPageParams {
  listId: string
  modifiedSince?: string
}

export interface BrevoListMembershipParams extends BrevoListIdParams {
  emails?: string | string[]
  ids?: string | number[]
  extIds?: string | string[]
}

export interface BrevoRemoveFromListParams extends BrevoListMembershipParams {
  all?: boolean
}

export interface BrevoFolderIdParams extends BrevoAuthParams {
  folderId: string
}

export interface BrevoFolderNameParams extends BrevoAuthParams {
  name: string
}

export interface BrevoUpdateFolderParams extends BrevoFolderIdParams {
  name: string
}

export interface BrevoListFolderListsParams extends BrevoPageParams {
  folderId: string
}

type BrevoAttributeCategory = 'normal' | 'transactional' | 'category' | 'calculated' | 'global'

export interface BrevoAttributeIdParams extends BrevoAuthParams {
  attributeCategory: BrevoAttributeCategory
  attributeName: string
}

export interface BrevoAttributeFieldParams extends BrevoAttributeIdParams {
  value?: string
  enumeration?: unknown[] | string
  multiCategoryOptions?: string | string[]
}

export interface BrevoCreateAttributeParams extends BrevoAttributeFieldParams {
  type?: string
  isRecurring?: boolean
}

export interface BrevoListSendersParams extends BrevoAuthParams {
  ip?: string
  domain?: string
}

export interface BrevoSendEmailParams extends BrevoAuthParams {
  to?: unknown[] | string
  senderEmail?: string
  senderName?: string
  senderId?: number
  subject?: string
  htmlContent?: string
  textContent?: string
  templateId?: number
  params?: Record<string, unknown> | string
  cc?: unknown[] | string
  bcc?: unknown[] | string
  replyToEmail?: string
  replyToName?: string
  tags?: string | string[]
  scheduledAt?: string
  batchId?: string
  headers?: Record<string, unknown> | string
  attachment?: unknown[] | string
  files?: unknown[]
  messageVersions?: unknown[] | string
}

export interface BrevoListTransactionalEmailsParams extends BrevoPageParams {
  email?: string
  templateId?: number
  messageId?: string
  startDate?: string
  endDate?: string
}

export interface BrevoGetTransactionalEmailParams extends BrevoAuthParams {
  uuid: string
}

export interface BrevoListEmailEventsParams extends BrevoPageParams {
  startDate?: string
  endDate?: string
  days?: number
  email?: string
  event?: string
  messageId?: string
  templateId?: number
}

export interface BrevoListTemplatesParams extends BrevoPageParams {
  templateStatus?: boolean
}

export interface BrevoTemplateIdParams extends BrevoAuthParams {
  templateId: string
}

export interface BrevoTemplateFieldParams extends BrevoAuthParams {
  templateName?: string
  subject?: string
  senderEmail?: string
  senderName?: string
  senderId?: number
  htmlContent?: string
  htmlUrl?: string
  replyTo?: string
  toField?: string
  tag?: string
  attachmentUrl?: string
  isActive?: boolean
}

export interface BrevoCreateTemplateParams extends BrevoTemplateFieldParams {
  templateName: string
  subject: string
}

export interface BrevoUpdateTemplateParams extends BrevoTemplateFieldParams {
  templateId: string
}

interface BrevoSendTestParams extends BrevoAuthParams {
  emailTo?: string | string[]
}

export interface BrevoSendTestTemplateParams extends BrevoSendTestParams {
  templateId: string
}

export interface BrevoListCampaignsParams extends BrevoPageParams {
  type?: 'classic' | 'trigger'
  status?: string
  statistics?: string
  startDate?: string
  endDate?: string
  excludeHtmlContent?: boolean
}

export interface BrevoCampaignIdParams extends BrevoAuthParams {
  campaignId: string
}

export interface BrevoGetCampaignParams extends BrevoCampaignIdParams {
  statistics?: string
  excludeHtmlContent?: boolean
}

export interface BrevoCampaignFieldParams extends BrevoAuthParams {
  senderEmail?: string
  senderName?: string
  senderId?: number
  subject?: string
  htmlContent?: string
  htmlUrl?: string
  listIds?: string | number[]
  segmentIds?: string | number[]
  exclusionListIds?: string | number[]
  exclusionSegmentIds?: string | number[]
  scheduledAt?: string
  replyTo?: string
  toField?: string
  previewText?: string
  tag?: string
  params?: Record<string, unknown> | string
  attachmentUrl?: string
  header?: string
  footer?: string
  inlineImageActivation?: boolean
  mirrorActive?: boolean
  sendAtBestTime?: boolean
  abTesting?: boolean
  subjectA?: string
  subjectB?: string
  splitRule?: number
  winnerCriteria?: 'open' | 'click'
  winnerDelay?: number
  utmCampaign?: string
  unsubscriptionPageId?: string
  updateFormId?: string
}

export interface BrevoCreateCampaignParams extends BrevoCampaignFieldParams {
  name: string
  templateId?: number
}

export interface BrevoUpdateCampaignParams extends BrevoCampaignFieldParams {
  campaignId: string
  name?: string
  recurring?: boolean
}

export interface BrevoSendTestCampaignParams extends BrevoSendTestParams {
  campaignId: string
}

export interface BrevoUpdateCampaignStatusParams extends BrevoCampaignIdParams {
  status: string
}

export interface BrevoSendSmsParams extends BrevoAuthParams {
  sender: string
  recipient: string
  content?: string
  templateId?: number
  params?: Record<string, unknown> | string
  type?: 'transactional' | 'marketing'
  tag?: string | string[]
  webUrl?: string
  unicodeEnabled?: boolean
  organisationPrefix?: string
}

type BrevoRecord = Record<string, unknown>

export interface BrevoAccountResponse extends ToolResponse {
  output: {
    organizationId: string | null
    userId: number | null
    email: string | null
    firstName: string | null
    lastName: string | null
    companyName: string | null
    enterprise: boolean | null
    address: BrevoRecord | null
    plan: BrevoRecord[]
    planVerticals: BrevoRecord[]
    relay: BrevoRecord | null
    marketingAutomation: BrevoRecord | null
  }
}

export interface BrevoContactsPageResponse extends ToolResponse {
  output: { contacts: BrevoRecord[]; count: number | null }
}

export interface BrevoContactResponse extends ToolResponse {
  output: { contact: BrevoRecord; statistics: BrevoRecord | null }
}

export interface BrevoCreateContactResponse extends ToolResponse {
  output: { id: number | null; updated: boolean | null }
}

export interface BrevoContactIdentifierResponse extends ToolResponse {
  output: { identifier: string }
}

export interface BrevoProcessResponse extends ToolResponse {
  output: { processId: number | null }
}

export interface BrevoListsPageResponse extends ToolResponse {
  output: { lists: BrevoRecord[]; count: number | null }
}

export interface BrevoListResponse extends ToolResponse {
  output: { list: BrevoRecord }
}

export interface BrevoCreatedResponse extends ToolResponse {
  output: { id: number | null }
}

export interface BrevoListIdResponse extends ToolResponse {
  output: { listId: string }
}

export interface BrevoListMembershipResponse extends ToolResponse {
  output: {
    succeeded: Array<string | number>
    failed: Array<string | number>
    total: number | null
    processId: number | null
  }
}

export interface BrevoFoldersPageResponse extends ToolResponse {
  output: { folders: BrevoRecord[]; count: number | null }
}

export interface BrevoFolderIdResponse extends ToolResponse {
  output: { folderId: string }
}

export interface BrevoAttributesResponse extends ToolResponse {
  output: { attributes: BrevoRecord[] }
}

export interface BrevoAttributeResponse extends ToolResponse {
  output: { attributeCategory: string; attributeName: string }
}

export interface BrevoSegmentsPageResponse extends ToolResponse {
  output: { segments: BrevoRecord[]; count: number | null }
}

export interface BrevoSendersResponse extends ToolResponse {
  output: { senders: BrevoRecord[] }
}

export interface BrevoSendEmailResponse extends ToolResponse {
  output: { messageId: string | null; messageIds: string[]; batchId: string | null }
}

export interface BrevoTransactionalEmailsPageResponse extends ToolResponse {
  output: { emails: BrevoRecord[]; count: number | null }
}

export interface BrevoTransactionalEmailResponse extends ToolResponse {
  output: {
    email: string | null
    subject: string | null
    date: string | null
    templateId: number | null
    attachmentCount: number | null
    body: string | null
    events: BrevoRecord[]
  }
}

export interface BrevoEmailEventsResponse extends ToolResponse {
  output: { events: BrevoRecord[] }
}

export interface BrevoTemplatesPageResponse extends ToolResponse {
  output: { templates: BrevoRecord[]; count: number | null }
}

export interface BrevoTemplateResponse extends ToolResponse {
  output: { template: BrevoRecord }
}

export interface BrevoTemplateIdResponse extends ToolResponse {
  output: { templateId: string }
}

export interface BrevoCampaignsPageResponse extends ToolResponse {
  output: { campaigns: BrevoRecord[]; count: number | null }
}

export interface BrevoCampaignResponse extends ToolResponse {
  output: { campaign: BrevoRecord }
}

export interface BrevoCampaignIdResponse extends ToolResponse {
  output: { campaignId: string }
}

export interface BrevoSendSmsResponse extends ToolResponse {
  output: {
    messageId: number | null
    reference: string | null
    smsCount: number | null
    usedCredits: number | null
    remainingCredits: number | null
  }
}
