import type {
  mapKlaviyoBulkJob,
  mapKlaviyoCampaign,
  mapKlaviyoCatalogItem,
  mapKlaviyoEvent,
  mapKlaviyoFlow,
  mapKlaviyoList,
  mapKlaviyoMemberProfile,
  mapKlaviyoMetric,
  mapKlaviyoProfile,
  mapKlaviyoSegment,
  mapKlaviyoTemplate,
} from '@/tools/klaviyo/utils'
import type { ToolResponse } from '@/tools/types'

/** The hidden private API key every Klaviyo tool receives from the saved credential. */
interface KlaviyoAuthParams {
  accessToken: string
}

/** Cursor pagination shared by Klaviyo list endpoints. */
interface KlaviyoPageParams {
  pageSize?: number
  pageCursor?: string
}

/** `filter` and `sort` query parameters, in Klaviyo's JSON:API filter syntax. */
interface KlaviyoQueryParams extends KlaviyoPageParams {
  filter?: string
  sort?: string
}

type KlaviyoProfile = ReturnType<typeof mapKlaviyoProfile>
type KlaviyoMemberProfile = ReturnType<typeof mapKlaviyoMemberProfile>
type KlaviyoList = ReturnType<typeof mapKlaviyoList>
type KlaviyoSegment = ReturnType<typeof mapKlaviyoSegment>
type KlaviyoEvent = ReturnType<typeof mapKlaviyoEvent>
type KlaviyoMetric = ReturnType<typeof mapKlaviyoMetric>
type KlaviyoCampaign = ReturnType<typeof mapKlaviyoCampaign>
type KlaviyoFlow = ReturnType<typeof mapKlaviyoFlow>
type KlaviyoTemplate = ReturnType<typeof mapKlaviyoTemplate>
type KlaviyoCatalogItem = ReturnType<typeof mapKlaviyoCatalogItem>
type KlaviyoBulkJob = ReturnType<typeof mapKlaviyoBulkJob>

interface KlaviyoAccount {
  id: string | null
  testAccount: boolean | null
  contactInformation: Record<string, unknown> | null
  industry: string | null
  timezone: string | null
  preferredCurrency: string | null
  publicApiKey: string | null
  locale: string | null
}

export type KlaviyoGetAccountParams = KlaviyoAuthParams

export interface KlaviyoGetAccountResponse extends ToolResponse {
  output: { account: KlaviyoAccount | null }
}

/** Writable profile attributes shared by the create and update tools. */
export interface KlaviyoProfileWriteParams {
  email?: string
  phoneNumber?: string
  externalId?: string
  firstName?: string
  lastName?: string
  organization?: string
  locale?: string
  title?: string
  image?: string
  location?: Record<string, unknown> | string
  properties?: Record<string, unknown> | string
}

export interface KlaviyoListProfilesParams extends KlaviyoAuthParams, KlaviyoQueryParams {
  additionalFields?: string[] | string
}

export interface KlaviyoListProfilesResponse extends ToolResponse {
  output: { profiles: KlaviyoProfile[]; nextCursor: string | null }
}

export interface KlaviyoGetProfileParams extends KlaviyoAuthParams {
  profileId: string
  additionalFields?: string[] | string
}

export interface KlaviyoProfileResponse extends ToolResponse {
  output: { profile: KlaviyoProfile }
}

export interface KlaviyoCreateProfileParams extends KlaviyoAuthParams, KlaviyoProfileWriteParams {}

export interface KlaviyoUpdateProfileParams extends KlaviyoAuthParams, KlaviyoProfileWriteParams {
  profileId: string
}

export interface KlaviyoCreateOrUpdateProfileParams
  extends KlaviyoAuthParams, KlaviyoProfileWriteParams {
  profileId?: string
}

export interface KlaviyoCreateOrUpdateProfileResponse extends ToolResponse {
  output: { profile: KlaviyoProfile; created: boolean }
}

/** One profile in a subscribe or unsubscribe request. */
export interface KlaviyoConsentProfile {
  email?: string
  phoneNumber?: string
  id?: string
}

interface KlaviyoConsentParams extends KlaviyoAuthParams {
  email?: string
  phoneNumber?: string
  profileId?: string
  profiles?: KlaviyoConsentProfile[] | string
  channels?: string[] | string
  listId?: string
}

export interface KlaviyoSubscribeProfilesParams extends KlaviyoConsentParams {
  customSource?: string
  historicalImport?: boolean
  consentedAt?: string
}

export type KlaviyoUnsubscribeProfilesParams = KlaviyoConsentParams

export interface KlaviyoAcceptedResponse extends ToolResponse {
  output: { accepted: boolean }
}

export interface KlaviyoSuppressionParams extends KlaviyoAuthParams {
  emails?: string[] | string
  listId?: string
  segmentId?: string
}

export interface KlaviyoBulkJobResponse extends ToolResponse {
  output: { job: KlaviyoBulkJob }
}

export interface KlaviyoProfileIdParams extends KlaviyoAuthParams {
  profileId: string
}

export interface KlaviyoProfileListsResponse extends ToolResponse {
  output: { lists: KlaviyoList[] }
}

export interface KlaviyoProfileSegmentsResponse extends ToolResponse {
  output: { segments: KlaviyoSegment[] }
}

export interface KlaviyoListsResponse extends ToolResponse {
  output: { lists: KlaviyoList[]; nextCursor: string | null }
}

export interface KlaviyoSegmentsResponse extends ToolResponse {
  output: { segments: KlaviyoSegment[]; nextCursor: string | null }
}

export type KlaviyoListListsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoGetListParams extends KlaviyoAuthParams {
  listId: string
  includeProfileCount?: boolean
}

export interface KlaviyoListResponse extends ToolResponse {
  output: { list: KlaviyoList }
}

export interface KlaviyoCreateListParams extends KlaviyoAuthParams {
  name: string
  optInProcess?: string
}

export interface KlaviyoUpdateListParams extends KlaviyoAuthParams {
  listId: string
  name?: string
  optInProcess?: string
}

export interface KlaviyoListIdParams extends KlaviyoAuthParams {
  listId: string
}

export interface KlaviyoDeletedResponse extends ToolResponse {
  output: { deleted: boolean }
}

interface KlaviyoGroupProfilesParams extends KlaviyoAuthParams, KlaviyoQueryParams {
  additionalFields?: string[] | string
}

export interface KlaviyoListProfilesForListParams extends KlaviyoGroupProfilesParams {
  listId: string
}

export interface KlaviyoMemberProfilesResponse extends ToolResponse {
  output: { profiles: KlaviyoMemberProfile[]; nextCursor: string | null }
}

export interface KlaviyoListMembershipParams extends KlaviyoAuthParams {
  listId: string
  profileIds: string[] | string
}

export interface KlaviyoListMembershipResponse extends ToolResponse {
  output: { listId: string; profileIds: string[] }
}

export type KlaviyoListSegmentsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoGetSegmentParams extends KlaviyoAuthParams {
  segmentId: string
  includeProfileCount?: boolean
}

export interface KlaviyoSegmentResponse extends ToolResponse {
  output: { segment: KlaviyoSegment }
}

export interface KlaviyoListProfilesForSegmentParams extends KlaviyoGroupProfilesParams {
  segmentId: string
}

export interface KlaviyoCreateEventParams extends KlaviyoAuthParams {
  metricName: string
  properties: Record<string, unknown> | string
  profileId?: string
  email?: string
  phoneNumber?: string
  externalId?: string
  profileProperties?: Record<string, unknown> | string
  time?: string
  value?: number
  valueCurrency?: string
  uniqueId?: string
  backfill?: boolean
}

export type KlaviyoListEventsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoEventsResponse extends ToolResponse {
  output: { events: KlaviyoEvent[]; nextCursor: string | null }
}

export interface KlaviyoGetEventParams extends KlaviyoAuthParams {
  eventId: string
}

export interface KlaviyoEventResponse extends ToolResponse {
  output: { event: KlaviyoEvent }
}

export interface KlaviyoListMetricsParams extends KlaviyoAuthParams {
  filter?: string
  pageCursor?: string
}

export interface KlaviyoMetricsResponse extends ToolResponse {
  output: { metrics: KlaviyoMetric[]; nextCursor: string | null }
}

export interface KlaviyoGetMetricParams extends KlaviyoAuthParams {
  metricId: string
}

export interface KlaviyoMetricResponse extends ToolResponse {
  output: { metric: KlaviyoMetric }
}

export interface KlaviyoQueryMetricAggregatesParams extends KlaviyoAuthParams {
  metricId: string
  measurements: string[] | string
  startDate: string
  endDate: string
  interval?: string
  by?: string[] | string
  additionalFilters?: string[] | string
  timezone?: string
  pageSize?: number
  sort?: string
}

interface KlaviyoMetricAggregateRow {
  dimensions: string[]
  measurements: Record<string, unknown>
}

export interface KlaviyoQueryMetricAggregatesResponse extends ToolResponse {
  output: { dates: string[]; data: KlaviyoMetricAggregateRow[] }
}

export type KlaviyoListCampaignsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoCampaignsResponse extends ToolResponse {
  output: { campaigns: KlaviyoCampaign[]; nextCursor: string | null }
}

export interface KlaviyoCampaignIdParams extends KlaviyoAuthParams {
  campaignId: string
}

export interface KlaviyoCampaignResponse extends ToolResponse {
  output: { campaign: KlaviyoCampaign }
}

export interface KlaviyoCampaignSendJobResponse extends ToolResponse {
  output: { campaignId: string | null; status: string | null }
}

export interface KlaviyoCancelCampaignSendParams extends KlaviyoCampaignIdParams {
  action: string
}

export interface KlaviyoCancelCampaignSendResponse extends ToolResponse {
  output: { campaignId: string; action: string }
}

export type KlaviyoListFlowsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoFlowsResponse extends ToolResponse {
  output: { flows: KlaviyoFlow[]; nextCursor: string | null }
}

export interface KlaviyoGetFlowParams extends KlaviyoAuthParams {
  flowId: string
  includeDefinition?: boolean
}

export interface KlaviyoFlowResponse extends ToolResponse {
  output: { flow: KlaviyoFlow }
}

export interface KlaviyoUpdateFlowStatusParams extends KlaviyoAuthParams {
  flowId: string
  status: string
}

export type KlaviyoListTemplatesParams = KlaviyoAuthParams &
  KlaviyoQueryParams & { includeDefinition?: boolean }

export interface KlaviyoTemplatesResponse extends ToolResponse {
  output: { templates: KlaviyoTemplate[]; nextCursor: string | null }
}

export interface KlaviyoGetTemplateParams extends KlaviyoAuthParams {
  templateId: string
  includeDefinition?: boolean
}

export interface KlaviyoTemplateResponse extends ToolResponse {
  output: { template: KlaviyoTemplate }
}

export interface KlaviyoCreateTemplateParams extends KlaviyoAuthParams {
  name: string
  editorType: string
  html?: string
  text?: string
  amp?: string
  definition?: Record<string, unknown> | string
}

export interface KlaviyoUpdateTemplateParams extends KlaviyoAuthParams {
  templateId: string
  name?: string
  html?: string
  text?: string
  amp?: string
  definition?: Record<string, unknown> | string
}

export interface KlaviyoTemplateIdParams extends KlaviyoAuthParams {
  templateId: string
}

export interface KlaviyoRenderTemplateParams extends KlaviyoTemplateIdParams {
  context?: Record<string, unknown> | string
}

export interface KlaviyoCloneTemplateParams extends KlaviyoTemplateIdParams {
  name?: string
}

export type KlaviyoListCatalogItemsParams = KlaviyoAuthParams & KlaviyoQueryParams

export interface KlaviyoCatalogItemsResponse extends ToolResponse {
  output: { items: KlaviyoCatalogItem[]; nextCursor: string | null }
}

export interface KlaviyoCatalogItemIdParams extends KlaviyoAuthParams {
  catalogItemId: string
}

export interface KlaviyoCatalogItemResponse extends ToolResponse {
  output: { item: KlaviyoCatalogItem }
}

/** Writable catalog item attributes shared by create and update. */
interface KlaviyoCatalogItemWriteParams {
  title?: string
  description?: string
  url?: string
  price?: number
  imageFullUrl?: string
  imageThumbnailUrl?: string
  images?: string[] | string
  customMetadata?: Record<string, unknown> | string
  published?: boolean
  categoryIds?: string[] | string
}

export interface KlaviyoCreateCatalogItemParams
  extends KlaviyoAuthParams, KlaviyoCatalogItemWriteParams {
  externalId: string
  title: string
  description: string
  url: string
}

export interface KlaviyoUpdateCatalogItemParams
  extends KlaviyoAuthParams, KlaviyoCatalogItemWriteParams {
  catalogItemId: string
}
