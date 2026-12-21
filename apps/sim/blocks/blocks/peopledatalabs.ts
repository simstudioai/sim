import { PeopleDataLabsIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, toolCallArg } from '@/blocks/utils'

/** Mutually exclusive person identifiers — first one supplied is the match key. */
const PERSON_MATCH_FIELD = ['email', 'profile', 'phone', 'first_name'] as const
/** Mutually exclusive company identifiers accepted by Company Enrich. */
const COMPANY_MATCH_FIELD = ['company_name', 'website', 'company_profile', 'ticker'] as const
/** The narrower identifier set Company Cleaner accepts. */
const COMPANY_CLEAN_FIELD = ['company_name', 'website', 'company_profile'] as const
/** SQL and Elasticsearch DSL are alternate ways to express one search. */
const SEARCH_QUERY_FIELD = ['sql', 'query'] as const

export const PeopleDataLabsBlock: BlockConfig = {
  type: 'peopledatalabs',
  name: 'People Data Labs',
  description: 'Enrich and search people and companies',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Enrich a single person or company with People Data Labs, or search the global person and company datasets with SQL or Elasticsearch DSL. Useful for sales enrichment, contact lookup, and CRM hygiene.',
  docsLink: 'https://docs.sim.ai/integrations/peopledatalabs',
  category: 'tools',
  integrationType: IntegrationType.Sales,
  bgColor: '#4831C3',
  iconColor: '#4831C3',
  icon: PeopleDataLabsIcon,
  canvasPresentation: {
    defaultTitle: 'People Data Labs',
    sentences: {
      byOperation: {
        pdl_person_enrich: [
          { text: 'Enrich person', field: PERSON_MATCH_FIELD, core: true },
          { text: 'at', field: 'company' },
        ],
        pdl_person_identify: [
          { text: 'Find candidate matches for', field: PERSON_MATCH_FIELD, core: true },
          { text: 'at', field: 'company' },
        ],
        pdl_person_search: [
          { text: 'Search people with query', field: SEARCH_QUERY_FIELD, core: true },
          { text: ', up to', field: 'size', after: 'results' },
        ],
        pdl_bulk_person_enrich: [
          'Enrich people in bulk',
          { text: ', requiring', field: 'bulk_person_required' },
        ],
        pdl_company_enrich: [
          { text: 'Enrich company', field: COMPANY_MATCH_FIELD, core: true },
          { text: 'in', field: 'company_location' },
        ],
        pdl_company_search: [
          { text: 'Search companies with query', field: SEARCH_QUERY_FIELD, core: true },
          { text: ', up to', field: 'size', after: 'results' },
        ],
        pdl_bulk_company_enrich: [
          'Enrich companies in bulk',
          { text: ', requiring', field: 'bulk_company_required' },
        ],
        pdl_clean_company: [{ text: 'Normalize company', field: COMPANY_CLEAN_FIELD, core: true }],
        pdl_clean_location: [
          { text: 'Normalize location', field: 'clean_location_input', core: true },
        ],
        pdl_clean_school: [
          {
            text: 'Normalize school',
            field: ['school_name', 'school_website', 'school_profile'],
            core: true,
          },
        ],
        pdl_autocomplete: [
          { text: 'Suggest', field: 'field', after: 'values', core: true },
          { text: 'matching', field: 'text', core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Person Enrich', id: 'pdl_person_enrich' },
        { label: 'Person Identify', id: 'pdl_person_identify' },
        { label: 'Person Search', id: 'pdl_person_search' },
        { label: 'Bulk Person Enrich', id: 'pdl_bulk_person_enrich' },
        { label: 'Company Enrich', id: 'pdl_company_enrich' },
        { label: 'Company Search', id: 'pdl_company_search' },
        { label: 'Bulk Company Enrich', id: 'pdl_bulk_company_enrich' },
        { label: 'Company Cleaner', id: 'pdl_clean_company' },
        { label: 'Location Cleaner', id: 'pdl_clean_location' },
        { label: 'School Cleaner', id: 'pdl_clean_school' },
        { label: 'Autocomplete', id: 'pdl_autocomplete' },
      ],
      value: () => 'pdl_person_enrich',
    },

    // Person Enrich fields
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'jane@example.com',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
    },
    {
      id: 'profile',
      title: 'LinkedIn URL',
      type: 'short-input',
      placeholder: 'https://linkedin.com/in/janedoe',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
    },
    {
      id: 'phone',
      title: 'Phone',
      type: 'short-input',
      placeholder: '+15551234567',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
      mode: 'advanced',
    },
    {
      id: 'first_name',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'Jane',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
      mode: 'advanced',
    },
    {
      id: 'last_name',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Doe',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
      mode: 'advanced',
    },
    {
      id: 'company',
      title: 'Company',
      type: 'short-input',
      placeholder: 'Acme Inc or acme.com',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
      mode: 'advanced',
    },
    {
      id: 'location',
      title: 'Location',
      type: 'short-input',
      placeholder: 'San Francisco, CA',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_person_identify'] },
      mode: 'advanced',
    },
    {
      id: 'min_likelihood',
      title: 'Min Likelihood',
      type: 'short-input',
      placeholder: '6',
      condition: { field: 'operation', value: ['pdl_person_enrich', 'pdl_company_enrich'] },
      mode: 'advanced',
    },

    // Person Search fields
    {
      id: 'sql',
      title: 'SQL Query',
      type: 'long-input',
      placeholder:
        "SELECT * FROM person WHERE job_title='engineer' AND location_country='united states'",
      condition: { field: 'operation', value: ['pdl_person_search', 'pdl_company_search'] },
    },
    {
      id: 'query',
      title: 'Elasticsearch Query (JSON)',
      type: 'long-input',
      placeholder: '{"bool": {"must": [{"term": {"job_title": "engineer"}}]}}',
      condition: { field: 'operation', value: ['pdl_person_search', 'pdl_company_search'] },
      mode: 'advanced',
    },
    {
      id: 'size',
      title: 'Result Size',
      type: 'short-input',
      placeholder: '10',
      condition: { field: 'operation', value: ['pdl_person_search', 'pdl_company_search'] },
      mode: 'advanced',
    },
    {
      id: 'scroll_token',
      title: 'Scroll Token',
      type: 'short-input',
      placeholder: 'Token from a prior response',
      condition: { field: 'operation', value: ['pdl_person_search', 'pdl_company_search'] },
      mode: 'advanced',
    },
    {
      id: 'dataset',
      title: 'Dataset',
      type: 'dropdown',
      options: [
        { label: 'all', id: 'all' },
        { label: 'resume', id: 'resume' },
        { label: 'email', id: 'email' },
        { label: 'phone', id: 'phone' },
        { label: 'mobile_phone', id: 'mobile_phone' },
        { label: 'street_address', id: 'street_address' },
        { label: 'consumer_social', id: 'consumer_social' },
        { label: 'developer', id: 'developer' },
      ],
      fillWhenShown: 'all',
      condition: { field: 'operation', value: 'pdl_person_search' },
      mode: 'advanced',
    },

    // Company Enrich fields
    {
      id: 'company_name',
      title: 'Company Name',
      type: 'short-input',
      placeholder: 'Acme Inc',
      condition: { field: 'operation', value: ['pdl_company_enrich', 'pdl_clean_company'] },
    },
    {
      id: 'website',
      title: 'Website',
      type: 'short-input',
      placeholder: 'acme.com',
      condition: { field: 'operation', value: ['pdl_company_enrich', 'pdl_clean_company'] },
    },
    {
      id: 'company_profile',
      title: 'LinkedIn URL',
      type: 'short-input',
      placeholder: 'https://linkedin.com/company/acme',
      condition: { field: 'operation', value: ['pdl_company_enrich', 'pdl_clean_company'] },
      mode: 'advanced',
    },
    {
      id: 'ticker',
      title: 'Ticker',
      type: 'short-input',
      placeholder: 'AAPL',
      condition: { field: 'operation', value: 'pdl_company_enrich' },
      mode: 'advanced',
    },
    {
      id: 'pdl_id',
      title: 'PDL Company ID',
      type: 'short-input',
      placeholder: 'people-data-labs',
      condition: { field: 'operation', value: 'pdl_company_enrich' },
      mode: 'advanced',
    },
    {
      id: 'company_location',
      title: 'Location',
      type: 'short-input',
      placeholder: 'San Francisco, CA',
      condition: { field: 'operation', value: 'pdl_company_enrich' },
      mode: 'advanced',
    },

    // Autocomplete fields
    {
      id: 'field',
      title: 'Field',
      type: 'dropdown',
      options: [
        { label: 'title', id: 'title' },
        { label: 'skill', id: 'skill' },
        { label: 'company', id: 'company' },
        { label: 'industry', id: 'industry' },
        { label: 'location_name', id: 'location_name' },
        { label: 'all_location', id: 'all_location' },
        { label: 'country', id: 'country' },
        { label: 'region', id: 'region' },
        { label: 'school', id: 'school' },
        { label: 'major', id: 'major' },
        { label: 'class', id: 'class' },
        { label: 'role', id: 'role' },
        { label: 'sub_role', id: 'sub_role' },
        { label: 'website', id: 'website' },
      ],
      value: () => 'title',
      condition: { field: 'operation', value: 'pdl_autocomplete' },
      required: { field: 'operation', value: 'pdl_autocomplete' },
    },
    {
      id: 'text',
      title: 'Search Text',
      type: 'short-input',
      placeholder: 'engin',
      condition: { field: 'operation', value: 'pdl_autocomplete' },
      required: { field: 'operation', value: 'pdl_autocomplete' },
    },
    {
      id: 'autocomplete_size',
      title: 'Number of Suggestions',
      type: 'short-input',
      placeholder: '10',
      condition: { field: 'operation', value: 'pdl_autocomplete' },
      mode: 'advanced',
    },

    // Person Identify-only fields
    {
      id: 'identify_locality',
      title: 'Locality (City)',
      type: 'short-input',
      placeholder: 'San Francisco',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'identify_region',
      title: 'Region (State)',
      type: 'short-input',
      placeholder: 'CA',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'identify_country',
      title: 'Country',
      type: 'short-input',
      placeholder: 'United States',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'identify_postal_code',
      title: 'Postal Code',
      type: 'short-input',
      placeholder: '94103',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'identify_birth_date',
      title: 'Birth Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'data_include',
      title: 'Data Include',
      type: 'short-input',
      placeholder: 'work_email,personal_emails,phone_numbers',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },
    {
      id: 'include_if_matched',
      title: 'Include `matched_on`',
      type: 'switch',
      condition: { field: 'operation', value: 'pdl_person_identify' },
      mode: 'advanced',
    },

    // Bulk Person Enrich
    {
      id: 'bulk_person_requests',
      title: 'Requests (JSON Array)',
      type: 'long-input',
      placeholder:
        '[{ "params": { "profile": "https://linkedin.com/in/janedoe" } }, { "params": { "email": "john@example.com" } }]',
      condition: { field: 'operation', value: 'pdl_bulk_person_enrich' },
      required: { field: 'operation', value: 'pdl_bulk_person_enrich' },
    },
    {
      id: 'bulk_person_required',
      title: 'Required Fields',
      type: 'short-input',
      placeholder: 'emails AND job_title',
      condition: { field: 'operation', value: 'pdl_bulk_person_enrich' },
      mode: 'advanced',
    },

    // Bulk Company Enrich
    {
      id: 'bulk_company_requests',
      title: 'Requests (JSON Array)',
      type: 'long-input',
      placeholder: '[{ "params": { "website": "acme.com" } }, { "params": { "name": "Globex" } }]',
      condition: { field: 'operation', value: 'pdl_bulk_company_enrich' },
      required: { field: 'operation', value: 'pdl_bulk_company_enrich' },
    },
    {
      id: 'bulk_company_required',
      title: 'Required Fields',
      type: 'short-input',
      placeholder: 'name AND website',
      condition: { field: 'operation', value: 'pdl_bulk_company_enrich' },
      mode: 'advanced',
    },

    // Location Cleaner
    {
      id: 'clean_location_input',
      title: 'Location',
      type: 'short-input',
      placeholder: 'SF, CA',
      condition: { field: 'operation', value: 'pdl_clean_location' },
      required: { field: 'operation', value: 'pdl_clean_location' },
    },

    // School Cleaner
    {
      id: 'school_name',
      title: 'School Name',
      type: 'short-input',
      placeholder: 'Stanford University',
      condition: { field: 'operation', value: 'pdl_clean_school' },
    },
    {
      id: 'school_website',
      title: 'School Website',
      type: 'short-input',
      placeholder: 'stanford.edu',
      condition: { field: 'operation', value: 'pdl_clean_school' },
    },
    {
      id: 'school_profile',
      title: 'School LinkedIn URL',
      type: 'short-input',
      placeholder: 'https://linkedin.com/school/stanford-university',
      condition: { field: 'operation', value: 'pdl_clean_school' },
      mode: 'advanced',
    },

    // Title case (shared by Person Enrich/Identify/Search, Company Enrich, Autocomplete)
    {
      id: 'titlecase',
      title: 'Title Case Names',
      type: 'switch',
      condition: {
        field: 'operation',
        value: [
          'pdl_person_enrich',
          'pdl_person_identify',
          'pdl_person_search',
          'pdl_company_enrich',
          'pdl_company_search',
          'pdl_autocomplete',
        ],
      },
      mode: 'advanced',
    },

    // API Key
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your People Data Labs API key',
      password: true,
      required: true,
      hideWhenHosted: true,
    },
  ],

  tools: {
    access: [
      'pdl_person_enrich',
      'pdl_person_identify',
      'pdl_person_search',
      'pdl_bulk_person_enrich',
      'pdl_company_enrich',
      'pdl_company_search',
      'pdl_bulk_company_enrich',
      'pdl_clean_company',
      'pdl_clean_location',
      'pdl_clean_school',
      'pdl_autocomplete',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'pdl_person_enrich':
          case 'pdl_person_identify':
          case 'pdl_person_search':
          case 'pdl_bulk_person_enrich':
          case 'pdl_company_enrich':
          case 'pdl_company_search':
          case 'pdl_bulk_company_enrich':
          case 'pdl_clean_company':
          case 'pdl_clean_location':
          case 'pdl_clean_school':
          case 'pdl_autocomplete':
            return params.operation
          default:
            return 'pdl_person_enrich'
        }
      },
      params: (params, context) => {
        const result: Record<string, unknown> = { ...params }
        const op = mapperOperation(params, context)

        // Strip alternate-operation aliases so stale values from prior operations
        // can't leak into the current request.
        result.company_profile = undefined
        result.company_location = undefined
        result.autocomplete_size = undefined
        result.identify_locality = undefined
        result.identify_region = undefined
        result.identify_country = undefined
        result.identify_postal_code = undefined
        result.identify_birth_date = undefined
        result.bulk_person_requests = undefined
        result.bulk_person_required = undefined
        result.bulk_company_requests = undefined
        result.bulk_company_required = undefined
        result.clean_location_input = undefined
        result.school_name = undefined
        result.school_website = undefined
        result.school_profile = undefined

        // Clear shared target fields and repopulate them per-operation. The raw
        // `profile`/`location`/`website` subBlocks are scoped to specific
        // operations in the UI, but their values persist when the user switches
        // operations — without this reset, e.g. a person LinkedIn URL would
        // leak into a Company Enrich request as the company profile.
        result.profile = undefined
        result.location = undefined
        result.name = undefined
        result.website = undefined
        result.company_name = undefined

        if (op === 'pdl_person_enrich' || op === 'pdl_person_identify') {
          if (params.profile !== undefined) result.profile = params.profile
          if (params.location !== undefined) result.location = params.location
          if (params.name !== undefined) result.name = params.name
        }
        if (op === 'pdl_company_enrich') {
          if (params.company_name !== undefined) result.name = params.company_name
          else if (params.name !== undefined) result.name = params.name
          if (params.website !== undefined) result.website = params.website
          if (params.company_profile !== undefined) result.profile = params.company_profile
          else if (params.profile !== undefined) result.profile = params.profile
          if (params.company_location !== undefined) result.location = params.company_location
          else if (params.location !== undefined) result.location = params.location
        }
        if (op === 'pdl_clean_company') {
          if (params.company_name !== undefined) result.name = params.company_name
          else if (params.name !== undefined) result.name = params.name
          if (params.website !== undefined) result.website = params.website
          if (params.company_profile !== undefined) result.profile = params.company_profile
          else if (params.profile !== undefined) result.profile = params.profile
        }

        // `size` is shared by search and autocomplete subBlocks; reset and
        // repopulate per-operation so a stale search size can't bleed into an
        // autocomplete request (or vice versa) or into operations that don't
        // accept `size` at all.
        result.size = undefined
        if (op === 'pdl_autocomplete') {
          const size = params.autocomplete_size ?? toolCallArg(context, params.size)
          if (size !== undefined) result.size = Number(size)
        } else if (op === 'pdl_person_search' || op === 'pdl_company_search') {
          if (params.size !== undefined) result.size = Number(params.size)
        }

        // min_likelihood is only honored by enrich endpoints
        if (op === 'pdl_person_enrich' || op === 'pdl_company_enrich') {
          if (params.min_likelihood !== undefined) {
            result.min_likelihood = Number(params.min_likelihood)
          }
        } else {
          result.min_likelihood = undefined
        }

        // titlecase is honored by enrich/identify/search/autocomplete; clear it for others
        if (
          op !== 'pdl_person_enrich' &&
          op !== 'pdl_person_identify' &&
          op !== 'pdl_person_search' &&
          op !== 'pdl_company_enrich' &&
          op !== 'pdl_company_search' &&
          op !== 'pdl_autocomplete'
        ) {
          result.titlecase = undefined
        }

        if (op === 'pdl_person_identify') {
          if (params.identify_locality !== undefined) result.locality = params.identify_locality
          if (params.identify_region !== undefined) result.region = params.identify_region
          if (params.identify_country !== undefined) result.country = params.identify_country
          if (params.identify_postal_code !== undefined) {
            result.postal_code = params.identify_postal_code
          }
          if (params.identify_birth_date !== undefined) {
            result.birth_date = params.identify_birth_date
          }
        }

        if (op === 'pdl_bulk_person_enrich') {
          if (params.bulk_person_requests !== undefined) {
            result.requests = params.bulk_person_requests
          }
          if (params.bulk_person_required !== undefined) {
            result.required = params.bulk_person_required
          }
        } else if (op === 'pdl_bulk_company_enrich') {
          if (params.bulk_company_requests !== undefined) {
            result.requests = params.bulk_company_requests
          }
          if (params.bulk_company_required !== undefined) {
            result.required = params.bulk_company_required
          }
        }

        if (op === 'pdl_clean_location') {
          if (params.clean_location_input !== undefined) {
            result.location = params.clean_location_input
          } else if (params.location !== undefined) {
            result.location = params.location
          }
        }

        if (op === 'pdl_clean_school') {
          if (params.school_name !== undefined) result.name = params.school_name
          else if (params.name !== undefined) result.name = params.name
          if (params.school_website !== undefined) result.website = params.school_website
          else if (params.website !== undefined) result.website = params.website
          if (params.school_profile !== undefined) result.profile = params.school_profile
          else if (params.profile !== undefined) result.profile = params.profile
        }

        return result
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    apiKey: { type: 'string', description: 'People Data Labs API key' },
    // Person enrich
    email: { type: 'string', description: 'Email address' },
    profile: { type: 'string', description: 'LinkedIn URL' },
    phone: { type: 'string', description: 'Phone number' },
    first_name: { type: 'string', description: 'First name' },
    last_name: { type: 'string', description: 'Last name' },
    company: { type: 'string', description: 'Company name or domain' },
    location: { type: 'string', description: 'Location' },
    min_likelihood: { type: 'number', description: 'Minimum match likelihood (1-10)' },
    // Search
    sql: { type: 'string', description: 'PDL SQL query' },
    query: { type: 'string', description: 'Elasticsearch DSL query as JSON string' },
    size: { type: 'number', description: 'Result size' },
    scroll_token: { type: 'string', description: 'Pagination token from a prior response' },
    dataset: { type: 'string', description: 'Person dataset filter' },
    // Company enrich
    name: { type: 'string', description: 'Company name' },
    website: { type: 'string', description: 'Company website' },
    ticker: { type: 'string', description: 'Stock ticker' },
    pdl_id: { type: 'string', description: 'PDL company ID' },
    // Autocomplete
    field: { type: 'string', description: 'Autocomplete field' },
    text: { type: 'string', description: 'Search text' },
    // Identify
    locality: { type: 'string', description: 'City (identify)' },
    region: { type: 'string', description: 'State/region (identify)' },
    country: { type: 'string', description: 'Country (identify)' },
    postal_code: { type: 'string', description: 'Postal code (identify)' },
    birth_date: { type: 'string', description: 'Birth date YYYY-MM-DD (identify)' },
    data_include: { type: 'string', description: 'Fields to include in identify match' },
    include_if_matched: { type: 'boolean', description: 'Include `matched_on` array per match' },
    // Bulk
    requests: { type: 'string', description: 'JSON array of bulk request objects' },
    required: { type: 'string', description: 'Required-fields expression for bulk' },
    // Shared
    titlecase: { type: 'boolean', description: 'Return name fields in title case' },
  },

  outputs: {
    matched: { type: 'boolean', description: 'Whether a record was matched (enrich/clean)' },
    likelihood: { type: 'number', description: 'Match likelihood (person enrich)' },
    person: { type: 'json', description: 'Matched person record' },
    company: { type: 'json', description: 'Matched company record' },
    location: { type: 'json', description: 'Cleaned location record' },
    school: { type: 'json', description: 'Cleaned school record' },
    matches: { type: 'json', description: 'Identify match candidates with scores' },
    total: { type: 'number', description: 'Total matches in dataset (search)' },
    scroll_token: { type: 'string', description: 'Pagination token to fetch the next page' },
    results: { type: 'json', description: 'Search or bulk result records' },
    suggestions: { type: 'json', description: 'Autocomplete suggestions' },
  },
}

export const PeopleDataLabsBlockMeta = {
  tags: ['enrichment'],
  url: 'https://www.peopledatalabs.com',
  templates: [
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL person enricher',
      prompt:
        'Build a workflow that watches CRM contacts, enriches each via People Data Labs with role, seniority, and company signals, and writes the enriched data back.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'crm', 'research'],
      alsoIntegrations: ['hubspot'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL company enricher',
      prompt:
        'Create a workflow that takes a list of company domains, runs People Data Labs company-search, and writes firmographics, employee count, and tech stack into a tables-based research base.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'research'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL ICP scorer',
      prompt:
        'Build a workflow that scores inbound leads against the ICP using People Data Labs enrichment fields, routes high-fit leads to sales, and writes the score back to the CRM.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'crm'],
      alsoIntegrations: ['salesforce'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL CRM gap-filler',
      prompt:
        'Create a scheduled workflow that finds CRM contacts missing key fields, runs People Data Labs to fill gaps, and writes coverage metrics to a hygiene table.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'crm'],
      alsoIntegrations: ['hubspot'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL lookalike expander',
      prompt:
        'Build a workflow that derives firmographic attributes from a seed account list and uses People Data Labs company-search to find similar companies, expanding the TAM and writing the new prospects into Salesforce.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'research'],
      alsoIntegrations: ['salesforce'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL hiring-signal alerter',
      prompt:
        'Create a scheduled workflow that runs People Data Labs person-search for new hires in relevant roles at tracked accounts and posts a Slack alert when a match appears.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PeopleDataLabsIcon,
      title: 'PDL + Email Bison outbound',
      prompt:
        'Build a workflow that runs People Data Labs on prospects, drafts a personalized first-touch email based on enrichment fields, and sends via Email Bison.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'communication'],
      alsoIntegrations: ['emailbison'],
    },
  ],
  skills: [
    {
      name: 'enrich-person',
      description:
        'Enrich a single person from an email, LinkedIn URL, or name plus company using People Data Labs.',
      content:
        '# Enrich Person\n\nFill in a full profile for one contact.\n\n## Steps\n1. Use the Person Enrich operation and provide the strongest identifier available: Email or LinkedIn URL first, otherwise First and Last Name plus Company.\n2. Set a Min Likelihood (for example 6) to avoid weak matches.\n3. Read the matched person record for job title, seniority, company, location, and contact fields, and check the likelihood score.\n\n## Output\nThe enriched profile (title, seniority, company, location, emails) plus the match likelihood; if not matched, say so and list which identifiers were tried.',
    },
    {
      name: 'search-people-by-criteria',
      description:
        'Search the People Data Labs person dataset by role, location, or company using SQL or Elasticsearch DSL.',
      content:
        '# Search People By Criteria\n\nFind people matching a target profile.\n\n## Steps\n1. Use the Person Search operation and write a SQL query (for example filter on job_title and location_country) or an Elasticsearch DSL query for finer control.\n2. Set Result Size for the page, and optionally a Dataset filter (such as email or mobile_phone) to require certain coverage.\n3. To page through more results, pass the returned scroll token on the next call.\n\n## Output\nThe list of matched people with key fields, the total dataset match count, and the scroll token to fetch the next page.',
    },
    {
      name: 'enrich-company',
      description:
        'Enrich a company from a name, website, or LinkedIn URL to get firmographics with People Data Labs.',
      content:
        '# Enrich Company\n\nBuild a firmographic profile for one company.\n\n## Steps\n1. Use the Company Enrich operation and provide a Website (most reliable), Company Name, ticker, or LinkedIn URL.\n2. Optionally add a Location or PDL Company ID to disambiguate common names, and set Min Likelihood.\n3. Read the matched company record for industry, employee count, headquarters, and tech-related signals.\n\n## Output\nThe company firmographics (industry, size, location, founded, website) with the match confidence noted.',
    },
    {
      name: 'bulk-enrich-contacts',
      description:
        'Enrich many people or companies in one call with People Data Labs bulk enrichment.',
      content:
        '# Bulk Enrich Contacts\n\nEnrich a batch of records efficiently.\n\n## Steps\n1. Use Bulk Person Enrich (or Bulk Company Enrich) and pass a JSON array of request objects, each with its own params such as a LinkedIn URL, email, or website.\n2. Optionally set a Required Fields expression (for example emails AND job_title) so only records with that coverage are returned.\n3. Iterate the results array in order, matching each result back to its input record.\n\n## Output\nA per-record summary listing which inputs matched, the enriched fields returned, and which inputs had no match for follow-up.',
    },
  ],
} as const satisfies BlockMeta
