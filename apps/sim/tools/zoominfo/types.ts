import type { ToolResponse } from '@/tools/types'

/**
 * Inline client credentials, or the token a saved ZoomInfo credential minted
 * in their place.
 */
export interface ZoomInfoBaseParams {
  clientId?: string
  clientSecret?: string
  accessToken?: string
}

interface ZoomInfoFirmographicFilters {
  companyType?: string
  industryCodes?: string
  industryKeywords?: string
  techAttributeTagList?: string
  country?: string
  state?: string
  metroRegion?: string
  zipCode?: string
  zipCodeRadiusMiles?: number
  revenueMin?: number
  revenueMax?: number
  employeeRangeMin?: number
  employeeRangeMax?: number
}

interface ZoomInfoSignalFilters {
  signalStartDate?: string
  signalEndDate?: string
  signalScoreMin?: number
  signalScoreMax?: number
  audienceStrengthMin?: string
  audienceStrengthMax?: string
  findRecommendedContacts?: boolean
}

interface ZoomInfoNewsFilters {
  categories?: string
  url?: string
  pageDateMin?: string
  pageDateMax?: string
}

interface ZoomInfoScoopFilters {
  scoopType?: string
  scoopTopic?: string
  scoopDescription?: string
  department?: string
  publishedStartDate?: string
  publishedEndDate?: string
}

interface ZoomInfoAdditionalFilters {
  additionalFilters?: Record<string, unknown> | string
}

interface ZoomInfoPage {
  page?: number
  rpp?: number
}

interface ZoomInfoPagination {
  totalResults: number | null
  currentPage: number | null
  totalPages: number | null
}

export interface ZoomInfoSearchCompaniesParams
  extends ZoomInfoBaseParams, ZoomInfoFirmographicFilters, ZoomInfoAdditionalFilters, ZoomInfoPage {
  companyName?: string
  companyId?: string
  companyWebsite?: string
  companyTicker?: string
  excludeDefunctCompanies?: boolean
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoSearchCompaniesResponse extends ToolResponse {
  output: { companies: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoSearchContactsParams
  extends ZoomInfoBaseParams, ZoomInfoFirmographicFilters, ZoomInfoAdditionalFilters, ZoomInfoPage {
  firstName?: string
  lastName?: string
  fullName?: string
  personId?: string
  emailAddress?: string
  jobTitle?: string
  managementLevel?: string
  department?: string
  jobFunction?: string
  companyId?: string
  companyName?: string
  companyWebsite?: string
  contactAccuracyScoreMin?: number
  contactAccuracyScoreMax?: number
  lastUpdatedDateAfter?: string
  requiredFields?: string
  excludePartialProfiles?: boolean
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoSearchContactsResponse extends ToolResponse {
  output: { contacts: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoSearchIntentParams
  extends
    ZoomInfoBaseParams,
    ZoomInfoSignalFilters,
    ZoomInfoFirmographicFilters,
    ZoomInfoAdditionalFilters,
    ZoomInfoPage {
  topics: string
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoSearchIntentResponse extends ToolResponse {
  output: { signals: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export type ZoomInfoSearchNewsParams = ZoomInfoBaseParams & ZoomInfoNewsFilters & ZoomInfoPage

export interface ZoomInfoSearchNewsResponse extends ToolResponse {
  output: { articles: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoSearchScoopsParams
  extends
    ZoomInfoBaseParams,
    ZoomInfoScoopFilters,
    ZoomInfoFirmographicFilters,
    ZoomInfoAdditionalFilters,
    ZoomInfoPage {
  companyId?: string
  companyName?: string
  companyWebsite?: string
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoSearchScoopsResponse extends ToolResponse {
  output: { scoops: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoEnrichCompaniesParams extends ZoomInfoBaseParams {
  matchCompanyInput: string
  outputFields?: string
}

export interface ZoomInfoEnrichCompaniesResponse extends ToolResponse {
  output: { results: Array<Record<string, unknown>> }
}

export interface ZoomInfoEnrichContactsParams extends ZoomInfoBaseParams {
  matchPersonInput: string
  outputFields?: string
  requiredFields?: string
}

export interface ZoomInfoEnrichContactsResponse extends ToolResponse {
  output: { results: Array<Record<string, unknown>> }
}

export interface ZoomInfoEnrichCorporateHierarchyParams extends ZoomInfoBaseParams {
  matchCompanyInput: string
  outputFields?: string
}

export interface ZoomInfoEnrichCorporateHierarchyResponse extends ToolResponse {
  output: { results: Array<Record<string, unknown>> }
}

export interface ZoomInfoEnrichIntentParams
  extends ZoomInfoBaseParams, ZoomInfoSignalFilters, ZoomInfoPage {
  companyId?: string
  companyName?: string
  companyWebsite?: string
  topics: string
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoEnrichIntentResponse extends ToolResponse {
  output: { signals: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoEnrichNewsParams
  extends ZoomInfoBaseParams, ZoomInfoNewsFilters, ZoomInfoPage {
  companyId: string
}

export interface ZoomInfoEnrichNewsResponse extends ToolResponse {
  output: { articles: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoEnrichOrgChartParams extends ZoomInfoBaseParams, ZoomInfoPage {
  companyId: string
  department: string
  contactAccuracyScoreMin?: number
  contactAccuracyScoreMax?: number
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoEnrichOrgChartResponse extends ToolResponse {
  output: { contacts: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoEnrichScoopsParams
  extends ZoomInfoBaseParams, ZoomInfoScoopFilters, ZoomInfoPage {
  companyId?: string
  companyName?: string
  companyWebsite?: string
  sortBy?: string
  sortOrder?: string
}

export interface ZoomInfoEnrichScoopsResponse extends ToolResponse {
  output: { scoops: Array<Record<string, unknown>> } & ZoomInfoPagination
}

export interface ZoomInfoEnrichTechnologiesParams extends ZoomInfoBaseParams {
  companyId: string
}

export interface ZoomInfoEnrichTechnologiesResponse extends ToolResponse {
  output: { technologies: Array<Record<string, unknown>>; totalResults: number | null }
}

export interface ZoomInfoEnrichHashtagsParams extends ZoomInfoBaseParams {
  companyId: string
}

export interface ZoomInfoEnrichHashtagsResponse extends ToolResponse {
  output: { hashtags: Array<Record<string, unknown>>; totalResults: number | null }
}

export interface ZoomInfoLookupDataParams extends ZoomInfoBaseParams {
  lookupField: string
  lookupCategory?: string
  lookupParentCategory?: string
  lookupSubCategory?: string
  lookupVendor?: string
}

export interface ZoomInfoLookupDataResponse extends ToolResponse {
  output: { values: Array<Record<string, unknown>> }
}

export interface ZoomInfoLookupSearchFieldsParams extends ZoomInfoBaseParams {
  searchEntity: string
  fieldType: string
}

export interface ZoomInfoLookupSearchFieldsResponse extends ToolResponse {
  output: { fields: Array<Record<string, unknown>> }
}

export interface ZoomInfoLookupEnrichFieldsParams extends ZoomInfoBaseParams {
  enrichEntity: string
  fieldType: string
}

export interface ZoomInfoLookupEnrichFieldsResponse extends ToolResponse {
  output: { fields: Array<Record<string, unknown>> }
}

export interface ZoomInfoGetCompanyInsightsParams extends ZoomInfoBaseParams {
  companyIds: string
  signalTypes?: string
}

export interface ZoomInfoGetCompanyInsightsResponse extends ToolResponse {
  output: { insights: Array<Record<string, unknown>> }
}

export interface ZoomInfoFindSimilarCompaniesParams extends ZoomInfoBaseParams {
  companyId?: string
  companyName?: string
  sameIndustry?: boolean
  sameCountry?: boolean
  sameRevenueRange?: boolean
  sameEmployeeRange?: boolean
  rpp?: number
}

export interface ZoomInfoFindSimilarCompaniesResponse extends ToolResponse {
  output: { companies: Array<Record<string, unknown>> }
}

export interface ZoomInfoFindSimilarContactsParams extends ZoomInfoBaseParams {
  referencePersonId: string
  targetCompanyId?: string
  rpp?: number
}

export interface ZoomInfoFindSimilarContactsResponse extends ToolResponse {
  output: { contacts: Array<Record<string, unknown>> }
}

export interface ZoomInfoRecommendContactsParams extends ZoomInfoBaseParams {
  companyId: string
  useCaseType: string
  rpp?: number
}

export interface ZoomInfoRecommendContactsResponse extends ToolResponse {
  output: { contacts: Array<Record<string, unknown>> }
}

export interface ZoomInfoGetUsageResponse extends ToolResponse {
  output: { usage: Array<Record<string, unknown>> }
}

export interface ZoomInfoGetAccountSummaryParams extends ZoomInfoBaseParams {
  companyId: string
}

export interface ZoomInfoGetAccountSummaryResponse extends ToolResponse {
  output: { summary: string }
}

export interface ZoomInfoAskAccountQuestionParams extends ZoomInfoBaseParams {
  companyId: string
  question: string
}

export interface ZoomInfoAskAccountQuestionResponse extends ToolResponse {
  output: { answer: string }
}
