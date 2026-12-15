import type { UserFile } from '@/executor/types'
import type { ToolResponse } from '@/tools/types'

/**
 * A ServiceNow record as returned by the Table API. With
 * `sysparm_display_value=all` every field is `{ value, display_value }`; with
 * `false` (ServiceNow's default) reference fields are `{ value, link }` and
 * everything else is a raw string.
 */
export interface ServiceNowRecord {
  sys_id?: unknown
  number?: unknown
  [key: string]: unknown
}

/**
 * The envelope every ServiceNow REST endpoint replies with. Success bodies
 * carry `result` — an object for single-record endpoints, an array for
 * collections; failures carry `error`. `result` stays `unknown` so each tool
 * narrows it deliberately rather than inheriting an unchecked shape.
 */
export interface ServiceNowEnvelope {
  result?: unknown
  error?: { message?: string; detail?: string } | string
}

/** Credentials shared by every ServiceNow tool. */
export interface ServiceNowAuthParams {
  instanceUrl: string
  username: string
  password: string
  /** Set by the executor from a saved ServiceNow credential, never by the caller. */
  accessToken?: string
  /** `bearer` when the saved credential is an OAuth client; absent means a Basic login. */
  authStyle?: string
}

interface ServiceNowBaseParams extends ServiceNowAuthParams {
  tableName: string
}

/** Table API read parameters shared by every semantic list/get tool. */
export interface ServiceNowReadOptions {
  query?: string
  limit?: number
  offset?: number
  fields?: string
  displayValue?: string
}

/** Table API write parameters shared by every semantic create/update tool. */
export interface ServiceNowWriteOptions {
  fields?: string
  displayValue?: string
  inputDisplayValue?: boolean | string
}

/** Paging facts a Table API list response carries in its headers. */
export interface ServiceNowListPaging {
  totalCount: number | null
  nextOffset: number | null
}

/** Standard list-shaped output for the semantic tools. */
export interface ServiceNowRecordListResponse extends ToolResponse {
  output: {
    records: ServiceNowRecord[]
    metadata: {
      recordCount: number
    } & ServiceNowListPaging
  }
}

/** Standard single-record output for the semantic tools. */
export interface ServiceNowSingleRecordResponse extends ToolResponse {
  output: {
    record: ServiceNowRecord | null
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowCreateIncidentParams
  extends ServiceNowAuthParams,
    ServiceNowWriteOptions {
  shortDescription: string
  description?: string
  callerId?: string
  category?: string
  subcategory?: string
  impact?: string
  urgency?: string
  priority?: string
  state?: string
  assignmentGroup?: string
  assignedTo?: string
  cmdbCi?: string
  businessService?: string
  contactType?: string
  workNotes?: string
  comments?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowGetIncidentParams extends ServiceNowAuthParams {
  sysId?: string
  number?: string
  fields?: string
  displayValue?: string
}

export interface ServiceNowListIncidentsParams extends ServiceNowAuthParams, ServiceNowReadOptions {
  state?: string
  priority?: string
  assignmentGroup?: string
  assignedTo?: string
  callerId?: string
  active?: string
  searchText?: string
}

export interface ServiceNowUpdateIncidentParams
  extends ServiceNowAuthParams,
    ServiceNowWriteOptions {
  sysId?: string
  shortDescription?: string
  description?: string
  state?: string
  impact?: string
  urgency?: string
  priority?: string
  category?: string
  subcategory?: string
  assignmentGroup?: string
  assignedTo?: string
  cmdbCi?: string
  workNotes?: string
  comments?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowResolveIncidentParams
  extends ServiceNowAuthParams,
    ServiceNowWriteOptions {
  sysId?: string
  closeCode: string
  closeNotes: string
  workNotes?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowAddCommentParams extends ServiceNowAuthParams, ServiceNowWriteOptions {
  sysId?: string
  commentField?: string
  comment: string
}

export interface ServiceNowCreateChangeParams extends ServiceNowAuthParams, ServiceNowWriteOptions {
  shortDescription: string
  description?: string
  type?: string
  category?: string
  risk?: string
  impact?: string
  priority?: string
  assignmentGroup?: string
  assignedTo?: string
  requestedBy?: string
  cmdbCi?: string
  startDate?: string
  endDate?: string
  justification?: string
  implementationPlan?: string
  backoutPlan?: string
  testPlan?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowGetChangeParams extends ServiceNowAuthParams {
  sysId?: string
  number?: string
  fields?: string
  displayValue?: string
}

export interface ServiceNowListChangesParams extends ServiceNowAuthParams, ServiceNowReadOptions {
  state?: string
  type?: string
  risk?: string
  assignmentGroup?: string
  assignedTo?: string
  active?: string
  searchText?: string
}

export interface ServiceNowUpdateChangeParams extends ServiceNowAuthParams, ServiceNowWriteOptions {
  sysId?: string
  shortDescription?: string
  description?: string
  state?: string
  risk?: string
  impact?: string
  priority?: string
  assignmentGroup?: string
  assignedTo?: string
  startDate?: string
  endDate?: string
  closeCode?: string
  closeNotes?: string
  workNotes?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowChangeStateParams extends ServiceNowAuthParams, ServiceNowWriteOptions {
  sysId?: string
  state: string
  closeCode?: string
  closeNotes?: string
  workNotes?: string
  additionalFields?: Record<string, unknown> | string
}

export interface ServiceNowListChangeTasksParams extends ServiceNowAuthParams {
  changeSysId: string
  query?: string
  limit?: number
  offset?: number
  order?: string
}

export interface ServiceNowChangeTaskListResponse extends ToolResponse {
  output: {
    tasks: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowGetChangeNextStatesParams extends ServiceNowAuthParams {
  changeSysId: string
}

export interface ServiceNowGetChangeNextStatesResponse extends ToolResponse {
  output: {
    availableStates: string[]
    allowedStates: string[]
    stateLabels: Record<string, string>
    /**
     * Transitions are passed through verbatim once flattened. The Change
     * Management API documents each as `{ sys_id, display_value, from_state,
     * to_state, transition_available, automatic_transition, conditions[] }`, but
     * only the outer object shape is verified at runtime, so the type stays as
     * the raw record it actually is.
     */
    stateTransitions: ServiceNowRecord[]
    metadata: {
      transitionCount: number
    }
  }
}

export interface ServiceNowListCatalogItemsParams extends ServiceNowAuthParams {
  searchText?: string
  catalogSysId?: string
  categorySysId?: string
  limit?: number
  offset?: number
}

export interface ServiceNowCatalogItem {
  sys_id?: string
  name?: string
  short_description?: string | null
  description?: string
  type?: string
  sys_class_name?: string
  category?: { sys_id?: string; title?: string } | null
  catalogs?: Array<{ sys_id?: string; title?: string }>
  price?: string
  show_price?: boolean
  picture?: string
  icon?: string
  order?: number
  [key: string]: unknown
}

export interface ServiceNowListCatalogItemsResponse extends ToolResponse {
  output: {
    items: ServiceNowCatalogItem[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowOrderCatalogItemParams extends ServiceNowAuthParams {
  catalogItemSysId: string
  quantity?: number
  requestedFor?: string
  variables?: Record<string, unknown> | string
}

export interface ServiceNowOrderCatalogItemResponse extends ToolResponse {
  output: {
    sysId: string | null
    number: string | null
    requestNumber: string | null
    requestId: string | null
    table: string | null
    ordered: boolean
  }
}

export interface ServiceNowListRequestedItemsParams
  extends ServiceNowAuthParams,
    ServiceNowReadOptions {
  requestSysId?: string
  catalogItemSysId?: string
  active?: string
}

export interface ServiceNowGetRequestedItemParams extends ServiceNowAuthParams {
  sysId?: string
  number?: string
  fields?: string
  displayValue?: string
}

export interface ServiceNowListApprovalsParams extends ServiceNowAuthParams, ServiceNowReadOptions {
  approverSysId?: string
  state?: string
  approvalFor?: string
}

export interface ServiceNowUpdateApprovalParams
  extends ServiceNowAuthParams,
    ServiceNowWriteOptions {
  approvalSysId: string
  decision: string
  comments?: string
}

export interface ServiceNowSearchCisParams extends ServiceNowAuthParams, ServiceNowReadOptions {
  ciClass?: string
  name?: string
  operationalStatus?: string
}

export interface ServiceNowGetCiParams extends ServiceNowAuthParams {
  ciClass: string
  sysId: string
}

export interface ServiceNowGetCiResponse extends ToolResponse {
  output: {
    attributes: Record<string, unknown> | null
    /**
     * Relation entries are passed through verbatim. The CMDB Instance API
     * documents each as `{ sys_id, type: { value, display_value, link },
     * target: { value, display_value, link } }`, but the shape is not verified
     * at runtime, so the type stays as the raw record it actually is.
     */
    inboundRelations: ServiceNowRecord[]
    outboundRelations: ServiceNowRecord[]
    metadata: {
      inboundCount: number
      outboundCount: number
    }
  }
}

export interface ServiceNowListCiRelationshipsParams
  extends ServiceNowAuthParams,
    ServiceNowReadOptions {
  ciSysId: string
  direction?: string
}

export interface ServiceNowSearchKnowledgeParams extends ServiceNowAuthParams {
  query?: string
  filter?: string
  knowledgeBaseSysIds?: string
  language?: string
  fields?: string
  limit?: number
  offset?: number
}

export interface ServiceNowSearchKnowledgeResponse extends ToolResponse {
  output: {
    /**
     * Articles are passed through verbatim. The Knowledge Management API
     * documents each as `{ id, number, title, snippet, link, score, rank,
     * fields }`, but only the outer object shape is verified at runtime, so the
     * type stays as the raw record it actually is.
     */
    articles: ServiceNowRecord[]
    metadata: {
      recordCount: number
      totalCount: number | null
    }
  }
}

export interface ServiceNowGetKnowledgeArticleParams extends ServiceNowAuthParams {
  articleId: string
  fields?: string
  language?: string
  updateView?: boolean | string
}

export interface ServiceNowGetKnowledgeArticleResponse extends ToolResponse {
  output: {
    sysId: string | null
    number: string | null
    title: string | null
    content: string | null
    fields: Record<string, unknown> | null
    attachments: Array<Record<string, unknown>>
  }
}

export interface ServiceNowFindUserParams extends ServiceNowAuthParams, ServiceNowReadOptions {
  email?: string
  userName?: string
  name?: string
  active?: string
}

export interface ServiceNowListGroupMembersParams
  extends ServiceNowAuthParams,
    ServiceNowReadOptions {
  groupSysId?: string
  groupName?: string
}

export interface ServiceNowCreateParams extends ServiceNowBaseParams {
  fields: Record<string, unknown>
}

export interface ServiceNowCreateResponse extends ToolResponse {
  output: {
    record: ServiceNowRecord
    metadata: {
      recordCount: 1
    }
  }
}

export interface ServiceNowReadParams extends ServiceNowBaseParams {
  sysId?: string
  number?: string
  query?: string
  limit?: number
  offset?: number
  fields?: string
  displayValue?: string
}

export interface ServiceNowReadResponse extends ToolResponse {
  output: {
    records: ServiceNowRecord[]
    metadata: {
      recordCount: number
    } & ServiceNowListPaging
  }
}

export interface ServiceNowUpdateParams extends ServiceNowBaseParams {
  sysId: string
  fields: Record<string, unknown>
}

export interface ServiceNowUpdateResponse extends ToolResponse {
  output: {
    record: ServiceNowRecord
    metadata: {
      recordCount: 1
      updatedFields: string[]
    }
  }
}

export interface ServiceNowDeleteParams extends ServiceNowBaseParams {
  sysId: string
}

export interface ServiceNowDeleteResponse extends ToolResponse {
  output: {
    success: boolean
    metadata: {
      deletedSysId: string
    }
  }
}

export interface ServiceNowAggregateParams extends ServiceNowBaseParams {
  query?: string
  count?: boolean
  groupBy?: string
  avgFields?: string
  sumFields?: string
  minFields?: string
  maxFields?: string
  having?: string
  displayValue?: string
}

export interface ServiceNowAggregateResponse extends ToolResponse {
  output: {
    result: Record<string, unknown> | Record<string, unknown>[] | null
    count: number | null
    metadata: {
      grouped: boolean
      groupCount: number | null
    }
  }
}

export interface ServiceNowAttachment {
  sys_id: string
  file_name: string
  content_type: string
  size_bytes?: string
  table_name?: string
  table_sys_id?: string
  download_link?: string
  [key: string]: unknown
}

export interface ServiceNowListAttachmentsParams extends ServiceNowAuthParams {
  tableName: string
  recordSysId: string
  limit?: number
}

export interface ServiceNowListAttachmentsResponse extends ToolResponse {
  output: {
    attachments: ServiceNowAttachment[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowDownloadAttachmentParams extends ServiceNowAuthParams {
  attachmentSysId: string
}

export interface ServiceNowDownloadAttachmentResponse extends ToolResponse {
  output: {
    file: {
      name: string
      mimeType: string
      data: string
      size: number
    }
    content: string
  }
}

export interface ServiceNowDownloadAttachmentV2Response<File = UserFile> extends ToolResponse {
  output: Omit<ServiceNowDownloadAttachmentResponse['output'], 'file' | 'content'> & {
    file: File
  }
}

export interface ServiceNowUploadAttachmentParams extends ServiceNowAuthParams {
  tableName: string
  recordSysId: string
  fileName: string
  file?: unknown
}

export interface ServiceNowUploadAttachmentResponse extends ToolResponse {
  output: {
    attachment: ServiceNowAttachment
    metadata: {
      recordCount: 1
    }
  }
}

export interface ServiceNowRestRequestParams extends ServiceNowAuthParams {
  method?: string
  path: string
  query?: Record<string, unknown> | string
  body?: unknown
  headers?: Record<string, unknown> | string
}

export interface ServiceNowRestRequestResponse extends ToolResponse {
  output: {
    status: number
    data: unknown
  } & ServiceNowListPaging
}

export interface ServiceNowBatchParams extends ServiceNowAuthParams {
  requests: unknown
}

export interface ServiceNowBatchResponse extends ToolResponse {
  output: {
    responses: Array<{
      id: string | null
      statusCode: number | null
      statusText: string | null
      body: unknown
      errorMessage: string | null
      executionTime: number | null
    }>
    unserviced: string[]
  }
}

export interface ServiceNowImportSetInsertParams extends ServiceNowAuthParams {
  stagingTableName: string
  row: Record<string, unknown> | string
}

export interface ServiceNowGetImportSetRowParams extends ServiceNowAuthParams {
  stagingTableName: string
  sysId: string
}

export interface ServiceNowImportSetResponse extends ToolResponse {
  output: {
    importSet: string | null
    stagingTable: string | null
    results: Array<{
      transformMap: string | null
      table: string | null
      displayName: string | null
      displayValue: string | null
      recordLink: string | null
      status: string | null
      sysId: string | null
      statusMessage: string | null
      errorMessage: string | null
    }>
  }
}

export interface ServiceNowImportSetInsertMultipleParams extends ServiceNowAuthParams {
  stagingTableName: string
  rows: unknown
  multiImportSetId?: string
  runAfter?: string
}

export interface ServiceNowImportSetInsertMultipleResponse extends ToolResponse {
  output: {
    importSetId: string | null
    multiImportSetId: string | null
  }
}

export interface ServiceNowGetCatalogItemParams extends ServiceNowAuthParams {
  catalogItemSysId: string
}

export interface ServiceNowGetCatalogItemResponse extends ToolResponse {
  output: {
    item: ServiceNowRecord | null
    sysId: string | null
    name: string | null
    shortDescription: string | null
    variables: ServiceNowRecord[]
  }
}

export interface ServiceNowSubmitRecordProducerParams extends ServiceNowAuthParams {
  recordProducerSysId: string
  variables?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowSubmitRecordProducerResponse extends ToolResponse {
  output: {
    sysId: string | null
    number: string | null
    table: string | null
    record: string | null
    redirectUrl: string | null
    redirectPortalUrl: string | null
    redirectTo: string | null
    parentId: string | null
    parentTable: string | null
  }
}

export interface ServiceNowAddToCartParams extends ServiceNowAuthParams {
  catalogItemSysId: string
  quantity?: number
  requestedFor?: string
  variables?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowAddToCartResponse extends ToolResponse {
  output: {
    cartId: string | null
    subtotal: string | null
    items: ServiceNowRecord[]
  }
}

/** A Service Catalog cart, with its items flattened out of the per-recurring-frequency groups. */
export interface ServiceNowCartSummary {
  cartId: string | null
  subtotalPrice: string | null
  subtotalRecurringPrice: string | null
  items: ServiceNowRecord[]
  cart: ServiceNowRecord | null
}

export type ServiceNowGetCartParams = ServiceNowAuthParams

export interface ServiceNowGetCartResponse extends ToolResponse {
  output: ServiceNowCartSummary & {
    metadata: {
      itemCount: number
    }
  }
}

export interface ServiceNowUpdateCartItemParams extends ServiceNowAuthParams {
  cartItemSysId: string
  quantity: number
  variables?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowUpdateCartItemResponse extends ToolResponse {
  output: ServiceNowCartSummary
}

export interface ServiceNowRemoveCartItemParams extends ServiceNowAuthParams {
  cartItemSysId: string
}

export interface ServiceNowRemoveCartItemResponse extends ToolResponse {
  output: {
    removed: boolean
    cartItemSysId: string
  }
}

export type ServiceNowCheckoutCartParams = ServiceNowAuthParams

export interface ServiceNowCheckoutCartResponse extends ToolResponse {
  output: ServiceNowCartSummary & {
    requestId: string | null
    requestNumber: string | null
    ordered: boolean
    deliveryAddress: string | null
    specialInstructions: string | null
    requestedFor: string | null
  }
}

export type ServiceNowSubmitCartParams = ServiceNowAuthParams

export interface ServiceNowSubmitCartResponse extends ToolResponse {
  output: {
    requestId: string | null
    requestNumber: string | null
    ordered: boolean
    parentId: string | null
    parentTable: string | null
  }
}

export interface ServiceNowEmptyCartParams extends ServiceNowAuthParams {
  cartId: string
}

export interface ServiceNowEmptyCartResponse extends ToolResponse {
  output: {
    emptied: boolean
    cartId: string
  }
}

export interface ServiceNowListCatalogsParams extends ServiceNowAuthParams {
  searchText?: string
  limit?: number
}

export interface ServiceNowListCatalogsResponse extends ToolResponse {
  output: {
    catalogs: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowListCatalogCategoriesParams extends ServiceNowAuthParams {
  catalogSysId: string
  topLevelOnly?: boolean
  limit?: number
  offset?: number
}

export interface ServiceNowListCatalogCategoriesResponse extends ToolResponse {
  output: {
    categories: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowCreateStandardChangeParams extends ServiceNowAuthParams {
  templateSysId: string
  values?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowCreateChangeParams extends ServiceNowAuthParams {
  values?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowApproveChangeParams extends ServiceNowAuthParams {
  changeSysId: string
  decision: string
  comments?: string
}

export interface ServiceNowApproveChangeResponse extends ToolResponse {
  output: {
    sysId: string | null
    record: ServiceNowRecord | null
  }
}

/** A Change Management API record write: the record plus the fields it ignored. */
export interface ServiceNowChangeRecordWriteResponse extends ToolResponse {
  output: {
    sysId: string | null
    record: ServiceNowRecord | null
    ignoredFields: string[]
  }
}

interface ServiceNowChangeListParams extends ServiceNowAuthParams {
  query?: string
  textSearch?: string
  order?: string
  offset?: number
}

export interface ServiceNowListStandardChangeTemplatesParams extends ServiceNowChangeListParams {
  limit?: number
}

export interface ServiceNowListStandardChangeTemplatesResponse extends ToolResponse {
  output: {
    templates: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export type ServiceNowListChangeModelsParams = ServiceNowChangeListParams

export interface ServiceNowListChangeModelsResponse extends ToolResponse {
  output: {
    models: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowChangeSysIdParams extends ServiceNowAuthParams {
  changeSysId: string
}

export interface ServiceNowCheckChangeConflictsResponse extends ToolResponse {
  output: {
    conflictCheckSysId: string | null
  }
}

export interface ServiceNowGetChangeConflictsResponse extends ToolResponse {
  output: {
    checkStatus: string | null
    jobStatus: string | null
    lastRun: string | null
    recordCount: number | null
    conflicts: ServiceNowRecord[]
  }
}

export interface ServiceNowAddChangeCisParams extends ServiceNowAuthParams {
  changeSysId: string
  associationType: string
  cmdbCiSysIds: string | string[]
  refreshImpactedServices?: boolean
}

/** The asynchronous worker record the Change Management API answers with. */
interface ServiceNowChangeWorkerOutput {
  workerSysId: string | null
  workerLink: string | null
  stateValue: number | null
  stateLabel: string | null
  type: string | null
  request: string | null
  messages: ServiceNowRecord | null
}

export interface ServiceNowChangeWorkerResponse extends ToolResponse {
  output: ServiceNowChangeWorkerOutput
}

export interface ServiceNowListChangeCisParams extends ServiceNowAuthParams {
  changeSysId: string
  associationType: string
  query?: string
  limit?: number
  offset?: number
}

export interface ServiceNowListChangeCisResponse extends ToolResponse {
  output: {
    cis: ServiceNowRecord[]
    metadata: {
      recordCount: number
    }
  }
}

export interface ServiceNowGetChangeWorkerParams extends ServiceNowAuthParams {
  workerSysId: string
}

export interface ServiceNowGetChangeWorkerResponse extends ToolResponse {
  output: ServiceNowChangeWorkerOutput & {
    payload: ServiceNowRecord | null
  }
}

export interface ServiceNowCreateChangeTaskParams extends ServiceNowAuthParams {
  changeSysId: string
  values?: JsonInput<Record<string, unknown>>
}

export interface ServiceNowUpdateChangeTaskParams extends ServiceNowAuthParams {
  changeSysId: string
  taskSysId: string
  values: JsonInput<Record<string, unknown>>
}

/** A JSON tool input: the parsed value, or the JSON text a block field holds. */
type JsonInput<T> = T | string

/**
 * The Identification and Reconciliation result. Each entry is passed through as the record the
 * instance returned; the documented keys are listed on the tool's outputs.
 */
interface ServiceNowIdentifyReconcileOutput {
  items: ServiceNowRecord[]
  relations: ServiceNowRecord[]
  additionalCommittedItems: ServiceNowRecord[]
  additionalCommittedRelations: ServiceNowRecord[]
  errorCount: number
  logContextId: string | null
}

export interface ServiceNowIdentifyReconcileParams extends ServiceNowAuthParams {
  payload: JsonInput<Record<string, unknown>>
  dataSource?: string
}

export interface ServiceNowIdentifyReconcileResponse extends ToolResponse {
  output: ServiceNowIdentifyReconcileOutput
}

/** A relation to write through the CMDB Instance API: both values are sys_ids. */
export interface ServiceNowCiRelationInput {
  target: string
  type: string
}

/**
 * A CI as the CMDB Instance API returns it. Relation entries are passed through as the records
 * the instance returned, documented as `{ sys_id, target, type }`.
 */
interface ServiceNowCiOutput {
  attributes: Record<string, unknown> | null
  inboundRelations: ServiceNowRecord[]
  outboundRelations: ServiceNowRecord[]
}

export interface ServiceNowCreateCiParams extends ServiceNowAuthParams {
  ciClass: string
  source: string
  attributes?: JsonInput<Record<string, unknown>>
  inboundRelations?: JsonInput<ServiceNowCiRelationInput[]>
  outboundRelations?: JsonInput<ServiceNowCiRelationInput[]>
}

export interface ServiceNowCiResponse extends ToolResponse {
  output: ServiceNowCiOutput
}

export interface ServiceNowUpdateCiParams extends ServiceNowAuthParams {
  ciClass: string
  sysId: string
  source: string
  attributes: JsonInput<Record<string, unknown>>
}

export interface ServiceNowAddCiRelationParams extends ServiceNowAuthParams {
  ciClass: string
  sysId: string
  source: string
  inboundRelations?: JsonInput<ServiceNowCiRelationInput[]>
  outboundRelations?: JsonInput<ServiceNowCiRelationInput[]>
}

export interface ServiceNowDeleteCiRelationParams extends ServiceNowAuthParams {
  ciClass: string
  sysId: string
  relationSysId: string
}

export interface ServiceNowDeleteCiRelationResponse extends ToolResponse {
  output: {
    success: boolean
  }
}

export interface ServiceNowGetCmdbClassParams extends ServiceNowAuthParams {
  ciClass: string
}

export interface ServiceNowGetCmdbClassResponse extends ToolResponse {
  output: {
    name: string | null
    label: string | null
    parent: string | null
    children: string[]
    isExtendable: boolean | null
    icon: string | null
    iconUrl: string | null
    attributes: ServiceNowRecord[]
    relationshipRules: ServiceNowRecord[]
    identificationRules: Record<string, unknown> | null
  }
}

export interface ServiceNowSendEventsParams extends ServiceNowAuthParams {
  records: JsonInput<Record<string, unknown>[]>
}

export interface ServiceNowSendEventsResponse extends ToolResponse {
  output: {
    success: boolean
    status: number
  }
}

/** A recipient list: an array of addresses, its JSON text, or comma-separated addresses. */
type ServiceNowEmailRecipients = string[] | string

export interface ServiceNowSendEmailParams extends ServiceNowAuthParams {
  to: ServiceNowEmailRecipients
  cc?: ServiceNowEmailRecipients
  bcc?: ServiceNowEmailRecipients
  subject?: string
  text?: string
  html?: string
  importance?: string
  headers?: JsonInput<Record<string, unknown>>
  tableName?: string
  tableRecordId?: string
}

export interface ServiceNowSendEmailResponse extends ToolResponse {
  output: {
    id: string | null
    links: Array<{ rel: string | null; href: string | null }>
  }
}

export interface ServiceNowGetEmailParams extends ServiceNowAuthParams {
  emailSysId: string
  fields?: string
}

export interface ServiceNowGetEmailResponse extends ToolResponse {
  output: {
    id: string | null
    subject: string | null
    to: string[]
    cc: string[]
    bcc: string[]
    html: string | null
    text: string | null
    importance: string | null
    headers: ServiceNowRecord | null
    type: string | null
    state: string | null
    errorMessage: string | null
  }
}

export interface ServiceNowGetAttachmentParams extends ServiceNowAuthParams {
  attachmentSysId: string
}

export interface ServiceNowGetAttachmentResponse extends ToolResponse {
  output: {
    attachment: Record<string, string | null> | null
  }
}

export interface ServiceNowDeleteAttachmentParams extends ServiceNowAuthParams {
  attachmentSysId: string
}

export interface ServiceNowDeleteAttachmentResponse extends ToolResponse {
  output: {
    success: boolean
  }
}
