import { toBooleanFromInput } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { isPlainRecord } from '@sim/utils/object'
import { requestZoomInfo, ZoomInfoOperationError } from '@/lib/internal/zoominfo/client'
import type {
  ZoomInfoAuth,
  ZoomInfoProviderRequest,
  ZoomInfoToolInput,
} from '@/lib/internal/zoominfo/schema'

type ZoomInfoCall = Omit<ZoomInfoProviderRequest, keyof ZoomInfoAuth>
type Query = NonNullable<ZoomInfoProviderRequest['query']>

/** How a tool param is written into the request, following the type ZoomInfo documents for it. */
type FieldKind = 'text' | 'csv' | 'list' | 'number' | 'numericText' | 'boolean' | 'id'
type FieldKinds = Readonly<Record<string, FieldKind>>

/** Refuses input the user has to correct, before any call to ZoomInfo. */
class ZoomInfoInputError extends ZoomInfoOperationError {
  constructor(message: string) {
    super(message, 400)
    this.name = 'ZoomInfoInputError'
  }
}

const DEFAULT_CONTACT_OUTPUT_FIELDS = [
  'id',
  'firstName',
  'lastName',
  'email',
  'phone',
  'mobilePhone',
  'jobTitle',
  'jobFunction',
  'managementLevel',
  'city',
  'state',
  'country',
  'contactAccuracyScore',
  'validDate',
  'lastUpdatedDate',
  'companyId',
  'companyName',
  'companyWebsite',
  'companyPhone',
]

const DEFAULT_COMPANY_OUTPUT_FIELDS = [
  'id',
  'name',
  'website',
  'domainList',
  'ticker',
  'revenue',
  'revenueRange',
  'employeeCount',
  'employeeRange',
  'primaryIndustry',
  'industries',
  'street',
  'city',
  'state',
  'zipCode',
  'country',
  'phone',
  'foundedYear',
  'companyStatus',
  'socialMediaUrls',
  'logo',
  'description',
]

const DEFAULT_HIERARCHY_OUTPUT_FIELDS = ['companyId', 'familyTree', 'parentage']

const COMPANY_MATCH = { companyId: 'id', companyName: 'text', companyWebsite: 'text' } as const

const FIRMOGRAPHICS = {
  companyType: 'csv',
  industryCodes: 'csv',
  industryKeywords: 'text',
  techAttributeTagList: 'csv',
  country: 'text',
  state: 'text',
  metroRegion: 'text',
  zipCode: 'text',
  zipCodeRadiusMiles: 'number',
  revenueMin: 'number',
  revenueMax: 'number',
  employeeRangeMin: 'numericText',
  employeeRangeMax: 'numericText',
} as const

const COMPANY_SEARCH = {
  ...FIRMOGRAPHICS,
  companyName: 'text',
  companyId: 'text',
  companyWebsite: 'text',
  companyTicker: 'list',
  excludeDefunctCompanies: 'boolean',
} as const

const CONTACT_SEARCH = {
  ...FIRMOGRAPHICS,
  firstName: 'text',
  lastName: 'text',
  fullName: 'text',
  personId: 'text',
  emailAddress: 'text',
  jobTitle: 'text',
  managementLevel: 'csv',
  department: 'csv',
  jobFunction: 'text',
  companyId: 'text',
  companyName: 'text',
  companyWebsite: 'text',
  contactAccuracyScoreMin: 'numericText',
  contactAccuracyScoreMax: 'numericText',
  lastUpdatedDateAfter: 'text',
  requiredFields: 'csv',
  excludePartialProfiles: 'boolean',
} as const

const INTENT_SIGNALS = {
  signalStartDate: 'text',
  signalEndDate: 'text',
  signalScoreMin: 'number',
  signalScoreMax: 'number',
  audienceStrengthMin: 'text',
  audienceStrengthMax: 'text',
  findRecommendedContacts: 'boolean',
} as const

const NEWS = { categories: 'list', url: 'list', pageDateMin: 'text', pageDateMax: 'text' } as const

const SCOOPS = {
  scoopType: 'csv',
  scoopTopic: 'csv',
  department: 'csv',
  publishedStartDate: 'text',
  publishedEndDate: 'text',
} as const

const ORG_CHART = {
  companyId: 'text',
  department: 'csv',
  contactAccuracyScoreMin: 'numericText',
  contactAccuracyScoreMax: 'numericText',
} as const

const LOOKUP_FIELDS = [
  'board-members',
  'buying-groups',
  'company-rankings',
  'company-types',
  'continents',
  'countries',
  'departments',
  'employee-count',
  'funding-round-types',
  'hashtags',
  'industries',
  'intent-topics',
  'job-functions',
  'job-titles',
  'management-levels',
  'metro-regions',
  'naics-codes',
  'news-categories',
  'revenue-ranges',
  'scoop-departments',
  'scoop-topics',
  'scoop-types',
  'sic-codes',
  'states',
  'sub-unit-types',
  'tech-categories',
  'tech-products',
  'tech-skills',
  'tech-vendors',
  'years-of-experience',
]

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

function parseJsonField(value: unknown, fieldName: string): unknown {
  if (typeof value !== 'string') return value
  if (!value.trim()) throw new ZoomInfoInputError(`${fieldName} is required`)
  try {
    return JSON.parse(value)
  } catch (error) {
    throw new ZoomInfoInputError(`${fieldName} must be valid JSON: ${getErrorMessage(error)}`)
  }
}

function parseCsvOrJson(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (Array.isArray(value)) return value.map(String)
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed))
        throw new ZoomInfoInputError(`${fieldName} JSON must be an array of strings`)
      return parsed.map(String)
    } catch (error) {
      throw new ZoomInfoInputError(`${fieldName} must be valid JSON: ${getErrorMessage(error)}`)
    }
  }
  return trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function toNumber(value: unknown, fieldName: string): number {
  const number = typeof value === 'boolean' ? Number.NaN : Number(value)
  if (!Number.isFinite(number)) throw new ZoomInfoInputError(`${fieldName} must be a number`)
  return number
}

/** Reads a ZoomInfo record ID, which is a positive integer and is safe to place in a path. */
function toRecordId(value: unknown, fieldName: string): number {
  const id = /^\d+$/.test(String(value ?? '').trim()) ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ZoomInfoInputError(`${fieldName} must be a numeric ZoomInfo ID`)
  }
  return id
}

function toText(value: unknown, fieldName: string): string {
  if (isPlainRecord(value)) throw new ZoomInfoInputError(`${fieldName} must be text`)
  return String(value).trim()
}

function toBoolean(value: unknown, fieldName: string): boolean {
  const parsed = toBooleanFromInput(value)
  if (parsed === undefined) throw new ZoomInfoInputError(`${fieldName} must be true or false`)
  return parsed
}

function toList(value: unknown, fieldName: string): string[] | undefined {
  const values = parseCsvOrJson(value, fieldName)
  return values && values.length > 0 ? values : undefined
}

function toFieldValue(value: unknown, kind: FieldKind, fieldName: string): unknown {
  switch (kind) {
    case 'text':
      return toText(value, fieldName)
    case 'csv':
      return toList(value, fieldName)?.join(',')
    case 'list':
      return toList(value, fieldName)
    case 'number':
      return toNumber(value, fieldName)
    case 'numericText':
      return String(toNumber(value, fieldName))
    case 'boolean':
      return toBoolean(value, fieldName)
    case 'id':
      return toRecordId(value, fieldName)
  }
}

/** Copies the params the user set, each in the form ZoomInfo documents. */
function readFields(input: ZoomInfoToolInput, kinds: FieldKinds): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const [name, kind] of Object.entries(kinds)) {
    if (isBlank(input[name])) continue
    const value = toFieldValue(input[name], kind, name)
    if (value !== undefined) fields[name] = value
  }
  return fields
}

function readAdditionalFilters(input: ZoomInfoToolInput): Record<string, unknown> {
  if (isBlank(input.additionalFilters)) return {}
  const filters = parseJsonField(input.additionalFilters, 'additionalFilters')
  if (!isPlainRecord(filters))
    throw new ZoomInfoInputError('additionalFilters must be a JSON object')
  return filters
}

function readScoopFilters(input: ZoomInfoToolInput): Record<string, unknown> {
  const filters = readFields(input, SCOOPS)
  if (!isBlank(input.scoopDescription))
    filters.description = toText(input.scoopDescription, 'scoopDescription')
  return filters
}

function readCompanyMatch(input: ZoomInfoToolInput): Record<string, unknown> {
  const match = readFields(input, COMPANY_MATCH)
  if (Object.keys(match).length === 0) {
    throw new ZoomInfoInputError('Provide companyId, companyName, or companyWebsite')
  }
  return match
}

function readTopics(input: ZoomInfoToolInput): string[] {
  const topics = toList(input.topics, 'topics')
  if (!topics) throw new ZoomInfoInputError('topics is required')
  if (topics.length > 50)
    throw new ZoomInfoInputError('topics supports a maximum of 50 entries per request')
  return topics
}

function readChoice(input: ZoomInfoToolInput, name: string, choices: readonly string[]): string {
  const value = String(input[name] ?? '').trim()
  if (!choices.includes(value))
    throw new ZoomInfoInputError(`${name} must be one of: ${choices.join(', ')}`)
  return value
}

function readMatchInput(input: ZoomInfoToolInput, name: string): unknown[] {
  const entries = parseJsonField(input[name], name)
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ZoomInfoInputError(`${name} must be a non-empty JSON array`)
  }
  if (entries.length > 25) {
    throw new ZoomInfoInputError(`${name} supports a maximum of 25 entries per request`)
  }
  return entries
}

function pageSizeQuery(input: ZoomInfoToolInput): Query {
  if (isBlank(input.rpp)) return {}
  const pageSize = toNumber(input.rpp, 'rpp')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new ZoomInfoInputError('rpp must be an integer between 1 and 100')
  }
  return { 'page[size]': pageSize }
}

function pageQuery(input: ZoomInfoToolInput): Query {
  const query = pageSizeQuery(input)
  if (!isBlank(input.page)) query['page[number]'] = toNumber(input.page, 'page')
  return query
}

function sortedPageQuery(input: ZoomInfoToolInput): Query {
  const query = pageQuery(input)
  if (!isBlank(input.sortBy)) {
    const descending =
      String(input.sortOrder ?? '')
        .trim()
        .toLowerCase() === 'desc'
    query.sort = `${descending ? '-' : ''}${toText(input.sortBy, 'sortBy')}`
  }
  return query
}

function filterQuery(
  input: ZoomInfoToolInput,
  filters: Readonly<Record<string, { filter: string; kind: 'text' | 'boolean' | 'id' }>>
): Query {
  const query: Query = {}
  for (const [name, { filter, kind }] of Object.entries(filters)) {
    if (isBlank(input[name])) continue
    query[`filter[${filter}]`] =
      kind === 'id'
        ? toRecordId(input[name], name)
        : kind === 'boolean'
          ? toBoolean(input[name], name)
          : toText(input[name], name)
  }
  return query
}

function post(
  path: string,
  type: string,
  attributes: Record<string, unknown>,
  query?: Query
): ZoomInfoCall {
  return { path, method: 'POST', query, body: { data: { type, attributes } } }
}

function get(path: string, query?: Query): ZoomInfoCall {
  return { path, method: 'GET', query }
}

const REQUEST_BUILDERS: Readonly<Record<string, (input: ZoomInfoToolInput) => ZoomInfoCall>> = {
  zoominfo_search_companies: (input) =>
    post(
      '/data/v1/companies/search',
      'CompanySearch',
      { ...readAdditionalFilters(input), ...readFields(input, COMPANY_SEARCH) },
      sortedPageQuery(input)
    ),
  zoominfo_search_contacts: (input) =>
    post(
      '/data/v1/contacts/search',
      'ContactSearch',
      { ...readAdditionalFilters(input), ...readFields(input, CONTACT_SEARCH) },
      sortedPageQuery(input)
    ),
  zoominfo_search_intent: (input) =>
    post(
      '/data/v1/intent/search',
      'IntentSearch',
      {
        ...readAdditionalFilters(input),
        ...readFields(input, { ...FIRMOGRAPHICS, ...INTENT_SIGNALS }),
        topics: readTopics(input),
      },
      sortedPageQuery(input)
    ),
  zoominfo_search_news: (input) => {
    const attributes = readFields(input, NEWS)
    if (Object.keys(attributes).length === 0) {
      throw new ZoomInfoInputError(
        'Provide at least one of: categories, url, pageDateMin, pageDateMax'
      )
    }
    return post('/data/v1/news/search', 'NewsSearch', attributes, pageQuery(input))
  },
  zoominfo_search_scoops: (input) =>
    post(
      '/data/v1/scoops/search',
      'ScoopSearch',
      {
        ...readAdditionalFilters(input),
        ...readFields(input, {
          ...FIRMOGRAPHICS,
          companyId: 'text',
          companyName: 'text',
          companyWebsite: 'text',
        }),
        ...readScoopFilters(input),
      },
      sortedPageQuery(input)
    ),
  zoominfo_enrich_companies: (input) =>
    post('/data/v1/companies/enrich', 'CompanyEnrich', {
      matchCompanyInput: readMatchInput(input, 'matchCompanyInput'),
      outputFields: toList(input.outputFields, 'outputFields') ?? DEFAULT_COMPANY_OUTPUT_FIELDS,
    }),
  zoominfo_enrich_contacts: (input) =>
    post('/data/v1/contacts/enrich', 'ContactEnrich', {
      ...readFields(input, { requiredFields: 'list' }),
      matchPersonInput: readMatchInput(input, 'matchPersonInput'),
      outputFields: toList(input.outputFields, 'outputFields') ?? DEFAULT_CONTACT_OUTPUT_FIELDS,
    }),
  zoominfo_enrich_corporate_hierarchy: (input) =>
    post('/data/v1/companies/corporate-hierarchy/enrich', 'CorporateHierarchyEnrich', {
      matchCompanyInput: readMatchInput(input, 'matchCompanyInput'),
      outputFields: toList(input.outputFields, 'outputFields') ?? DEFAULT_HIERARCHY_OUTPUT_FIELDS,
    }),
  zoominfo_enrich_intent: (input) =>
    post(
      '/data/v1/intent/enrich',
      'IntentEnrich',
      {
        ...readCompanyMatch(input),
        ...readFields(input, INTENT_SIGNALS),
        topics: readTopics(input),
      },
      sortedPageQuery(input)
    ),
  zoominfo_enrich_news: (input) =>
    post(
      '/data/v1/news/enrich',
      'NewsEnrich',
      { companyId: toRecordId(input.companyId, 'companyId'), ...readFields(input, NEWS) },
      pageQuery(input)
    ),
  zoominfo_enrich_org_chart: (input) => {
    const attributes = readFields(input, ORG_CHART)
    if (!attributes.companyId) throw new ZoomInfoInputError('companyId is required')
    if (!attributes.department) throw new ZoomInfoInputError('department is required')
    return post(
      '/data/v1/companies/org-chart/enrich',
      'OrgChartEnrich',
      attributes,
      sortedPageQuery(input)
    )
  },
  zoominfo_enrich_scoops: (input) => {
    const match = readCompanyMatch(input)
    if (match.companyId !== undefined) match.companyId = String(match.companyId)
    return post(
      '/data/v1/scoops/enrich',
      'ScoopEnrich',
      { ...match, ...readScoopFilters(input) },
      sortedPageQuery(input)
    )
  },
  zoominfo_enrich_technologies: (input) =>
    post('/data/v1/companies/technologies/enrich', 'TechnologyEnrich', {
      companyId: toRecordId(input.companyId, 'companyId'),
    }),
  zoominfo_enrich_hashtags: (input) =>
    post('/data/v1/companies/hashtags/enrich', 'HashtagEnrich', {
      companyId: toRecordId(input.companyId, 'companyId'),
    }),
  zoominfo_lookup_data: (input) =>
    get(
      `/data/v1/lookup/${readChoice(input, 'lookupField', LOOKUP_FIELDS)}`,
      filterQuery(input, {
        lookupCategory: { filter: 'category', kind: 'text' },
        lookupParentCategory: { filter: 'parentCategory', kind: 'text' },
        lookupSubCategory: { filter: 'subCategory', kind: 'text' },
        lookupVendor: { filter: 'vendor', kind: 'text' },
      })
    ),
  zoominfo_lookup_search_fields: (input) =>
    get('/data/v1/lookup/search', {
      'filter[entity]': readChoice(input, 'searchEntity', [
        'company',
        'contact',
        'scoop',
        'news',
        'intent',
      ]),
      'filter[fieldType]': readChoice(input, 'fieldType', ['input', 'output']),
    }),
  zoominfo_lookup_enrich_fields: (input) =>
    get('/data/v1/lookup/enrich', {
      'filter[entity]': readChoice(input, 'enrichEntity', [
        'company',
        'contact',
        'scoop',
        'news',
        'intent',
        'technology',
        'hashtag',
        'orgChart',
        'corporate-hierarchy',
      ]),
      'filter[fieldType]': readChoice(input, 'fieldType', ['input', 'output']),
    }),
  zoominfo_get_usage: () => get('/data/v1/users/usage'),
  zoominfo_get_account_summary: (input) =>
    get(`/copilot/v1/companies/${toRecordId(input.companyId, 'companyId')}/account-summary`),
  zoominfo_ask_account_question: (input) => {
    if (isBlank(input.question)) throw new ZoomInfoInputError('question is required')
    return post(
      `/copilot/v1/companies/${toRecordId(input.companyId, 'companyId')}/account-summary/actions/ask`,
      'AccountSummaryQuestionRequest',
      { question: input.question }
    )
  },
  zoominfo_get_company_insights: (input) => {
    const companyIds = toList(input.companyIds, 'companyIds')
    if (!companyIds) throw new ZoomInfoInputError('companyIds is required')
    if (companyIds.length > 50) {
      throw new ZoomInfoInputError('companyIds supports a maximum of 50 entries per request')
    }
    return post('/copilot/v1/companies/insights', 'CompanyInsightsSearch', {
      ...readFields(input, { signalTypes: 'list' }),
      ziCompanyIds: companyIds.map((id) => toRecordId(id, 'companyIds')),
    })
  },
  zoominfo_find_similar_companies: (input) => {
    if (isBlank(input.companyId) && isBlank(input.companyName)) {
      throw new ZoomInfoInputError('Provide companyId or companyName')
    }
    return get('/copilot/v1/companies/lookalikes', {
      ...filterQuery(input, {
        companyId: { filter: 'companyId', kind: 'id' },
        companyName: { filter: 'companyName', kind: 'text' },
        sameIndustry: { filter: 'sameIndustry', kind: 'boolean' },
        sameCountry: { filter: 'sameCountry', kind: 'boolean' },
        sameRevenueRange: { filter: 'sameRevenueRange', kind: 'boolean' },
        sameEmployeeRange: { filter: 'sameEmployeeRange', kind: 'boolean' },
      }),
      ...pageSizeQuery(input),
    })
  },
  zoominfo_find_similar_contacts: (input) =>
    get('/copilot/v1/contacts/lookalikes', {
      'filter[referencePersonId]': toRecordId(input.referencePersonId, 'referencePersonId'),
      ...filterQuery(input, { targetCompanyId: { filter: 'targetCompanyId', kind: 'id' } }),
      ...pageSizeQuery(input),
    }),
  zoominfo_recommend_contacts: (input) =>
    get('/copilot/v1/contacts/recommendations', {
      'filter[ziCompanyId]': toRecordId(input.companyId, 'companyId'),
      'filter[useCaseType]': readChoice(input, 'useCaseType', [
        'PROSPECTING',
        'DEAL_ACCELERATION',
        'RENEWAL_AND_GROWTH',
      ]),
      ...pageSizeQuery(input),
    }),
}

export function isZoomInfoToolId(toolId: string): boolean {
  return Object.hasOwn(REQUEST_BUILDERS, toolId)
}

export async function executeZoomInfoOperation(
  toolId: string,
  input: ZoomInfoToolInput,
  requestId: string,
  signal?: AbortSignal
) {
  if (!isZoomInfoToolId(toolId)) throw new Error(`Unsupported ZoomInfo tool: ${toolId}`)
  return requestZoomInfo(
    {
      ...REQUEST_BUILDERS[toolId](input),
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      accessToken: input.accessToken,
    },
    requestId,
    signal
  )
}
