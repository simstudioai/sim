import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Shared output property definitions for Salesforce API responses.
 * These are reusable across all Salesforce tools to ensure consistency.
 * Based on Salesforce REST API Developer Guide Version 66.0, Spring '26.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/intro_rest.htm
 * @see https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/sforce_api_objects_list.htm
 */

/**
 * Output definition for sObject describe field metadata
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_sobject_describe.htm
 */
const FIELD_DESCRIBE_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'API name of the field' },
  label: { type: 'string', description: 'Display label of the field' },
  type: {
    type: 'string',
    description: 'Field data type (string, boolean, int, double, date, etc.)',
  },
  length: { type: 'number', description: 'Maximum length for text fields', optional: true },
  precision: { type: 'number', description: 'Precision for numeric fields', optional: true },
  scale: { type: 'number', description: 'Scale for numeric fields', optional: true },
  nillable: { type: 'boolean', description: 'Whether the field can be null' },
  unique: { type: 'boolean', description: 'Whether values must be unique', optional: true },
  createable: { type: 'boolean', description: 'Whether field can be set on create' },
  updateable: { type: 'boolean', description: 'Whether field can be updated' },
  defaultedOnCreate: {
    type: 'boolean',
    description: 'Whether field has default value on create',
    optional: true,
  },
  calculated: { type: 'boolean', description: 'Whether field is a formula field', optional: true },
  autoNumber: { type: 'boolean', description: 'Whether field is auto-number', optional: true },
  externalId: { type: 'boolean', description: 'Whether field is an external ID', optional: true },
  idLookup: {
    type: 'boolean',
    description: 'Whether field can be used in ID lookup',
    optional: true,
  },
  inlineHelpText: { type: 'string', description: 'Help text for the field', optional: true },
  picklistValues: {
    type: 'array',
    description: 'Available picklist values for picklist fields',
    optional: true,
  },
  referenceTo: {
    type: 'array',
    description: 'Objects this field can reference (for lookup fields)',
    optional: true,
  },
  relationshipName: {
    type: 'string',
    description: 'Relationship name for lookup fields',
    optional: true,
  },
  custom: { type: 'boolean', description: 'Whether this is a custom field', optional: true },
  filterable: {
    type: 'boolean',
    description: 'Whether field can be used in SOQL filter',
    optional: true,
  },
  groupable: {
    type: 'boolean',
    description: 'Whether field can be used in GROUP BY',
    optional: true,
  },
  sortable: {
    type: 'boolean',
    description: 'Whether field can be used in ORDER BY',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Fields array output definition
 */
const FIELDS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of field metadata objects',
  items: {
    type: 'object',
    properties: FIELD_DESCRIBE_OUTPUT_PROPERTIES,
  },
}

/**
 * Output definition for sObject list item from describeGlobal
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_describeGlobal.htm
 */
const SOBJECT_LIST_ITEM_OUTPUT_PROPERTIES = {
  name: { type: 'string', description: 'API name of the object' },
  label: { type: 'string', description: 'Display label of the object' },
  labelPlural: { type: 'string', description: 'Plural display label', optional: true },
  keyPrefix: { type: 'string', description: 'Three-character ID prefix', optional: true },
  custom: { type: 'boolean', description: 'Whether this is a custom object', optional: true },
  queryable: { type: 'boolean', description: 'Whether object can be queried', optional: true },
  createable: { type: 'boolean', description: 'Whether records can be created', optional: true },
  updateable: { type: 'boolean', description: 'Whether records can be updated', optional: true },
  deletable: { type: 'boolean', description: 'Whether records can be deleted', optional: true },
  searchable: { type: 'boolean', description: 'Whether object is searchable', optional: true },
  triggerable: { type: 'boolean', description: 'Whether triggers are supported', optional: true },
  layoutable: {
    type: 'boolean',
    description: 'Whether page layouts are supported',
    optional: true,
  },
  replicateable: {
    type: 'boolean',
    description: 'Whether object can be replicated',
    optional: true,
  },
  retrieveable: {
    type: 'boolean',
    description: 'Whether records can be retrieved',
    optional: true,
  },
  undeletable: {
    type: 'boolean',
    description: 'Whether records can be undeleted',
    optional: true,
  },
  urls: { type: 'object', description: 'URLs for accessing object resources', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * sObjects array output definition
 */
const SOBJECTS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of sObject metadata',
  items: {
    type: 'object',
    properties: SOBJECT_LIST_ITEM_OUTPUT_PROPERTIES,
  },
}

/**
 * Output definition for sObject create response.
 * Salesforce returns id, success, and errors array on POST to /sobjects/{ObjectName}.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_sobject_create.htm
 */
export const SOBJECT_CREATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'The Salesforce ID of the newly created record' },
  success: { type: 'boolean', description: 'Whether the create operation was successful' },
  created: {
    type: 'boolean',
    description: 'Whether the record was created (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for sObject update response.
 * Salesforce returns HTTP 204 No Content on successful PATCH to /sobjects/{ObjectName}/{Id}.
 * The id and updated fields are derived from the request parameters.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_update_fields.htm
 */
export const SOBJECT_UPDATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'The Salesforce ID of the updated record' },
  updated: {
    type: 'boolean',
    description: 'Whether the record was updated (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for sObject delete response.
 * Salesforce returns HTTP 204 No Content on successful DELETE to /sobjects/{ObjectName}/{Id}.
 * The id and deleted fields are derived from the request parameters.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_delete_record.htm
 */
export const SOBJECT_DELETE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'The Salesforce ID of the deleted record' },
  deleted: {
    type: 'boolean',
    description: 'Whether the record was deleted (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for SOQL query pagination fields.
 * These fields are returned by all SOQL query endpoints.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_query.htm
 */
const QUERY_PAGING_OUTPUT_PROPERTIES = {
  nextRecordsUrl: {
    type: 'string',
    description: 'URL to fetch the next batch of records (present when done is false)',
    optional: true,
  },
  totalSize: {
    type: 'number',
    description: 'Total number of records matching the query (may exceed records returned)',
  },
  done: {
    type: 'boolean',
    description: 'Whether all records have been returned (false if more batches exist)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete paging output definition for list operations
 */
export const QUERY_PAGING_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Pagination information from Salesforce API',
  properties: QUERY_PAGING_OUTPUT_PROPERTIES,
}

/**
 * Output definition for response metadata (computed fields, not from Salesforce API)
 */
const RESPONSE_METADATA_OUTPUT_PROPERTIES = {
  totalReturned: {
    type: 'number',
    description: 'Number of records returned in this response',
  },
  hasMore: {
    type: 'boolean',
    description: 'Whether more records exist (inverse of done)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete metadata output definition
 */
export const RESPONSE_METADATA_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Response metadata',
  properties: RESPONSE_METADATA_OUTPUT_PROPERTIES,
}

/**
 * Output definition for SOQL query response.
 * The query endpoint returns records array along with pagination fields.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_query.htm
 */
export const QUERY_OUTPUT_PROPERTIES = {
  records: {
    type: 'array',
    description: 'Array of sObject records matching the query',
  },
  totalSize: QUERY_PAGING_OUTPUT_PROPERTIES.totalSize,
  done: QUERY_PAGING_OUTPUT_PROPERTIES.done,
  nextRecordsUrl: QUERY_PAGING_OUTPUT_PROPERTIES.nextRecordsUrl,
  query: { type: 'string', description: 'The executed SOQL query' },
  metadata: RESPONSE_METADATA_OUTPUT,
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for SOQL query more response.
 * Similar to QUERY_OUTPUT_PROPERTIES but without the query field.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_query.htm
 */
export const QUERY_MORE_OUTPUT_PROPERTIES = {
  records: {
    type: 'array',
    description: 'Array of sObject records matching the query',
  },
  totalSize: QUERY_PAGING_OUTPUT_PROPERTIES.totalSize,
  done: QUERY_PAGING_OUTPUT_PROPERTIES.done,
  nextRecordsUrl: QUERY_PAGING_OUTPUT_PROPERTIES.nextRecordsUrl,
  metadata: RESPONSE_METADATA_OUTPUT,
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for sObject Describe response fields.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_sobject_describe.htm
 */
export const DESCRIBE_OBJECT_OUTPUT_PROPERTIES = {
  objectName: {
    type: 'string',
    description: 'API name of the object (e.g., Account, Contact)',
  },
  label: { type: 'string', description: 'Human-readable singular label for the object' },
  labelPlural: { type: 'string', description: 'Human-readable plural label for the object' },
  fields: FIELDS_OUTPUT,
  keyPrefix: {
    type: 'string',
    description: 'Three-character prefix used in record IDs (e.g., "001" for Account)',
    optional: true,
  },
  queryable: { type: 'boolean', description: 'Whether the object can be queried via SOQL' },
  createable: { type: 'boolean', description: 'Whether records can be created for this object' },
  updateable: { type: 'boolean', description: 'Whether records can be updated for this object' },
  deletable: { type: 'boolean', description: 'Whether records can be deleted for this object' },
  childRelationships: {
    type: 'array',
    description: 'Array of child relationship metadata for related objects',
  },
  recordTypeInfos: {
    type: 'array',
    description: 'Array of record type information for the object',
  },
  fieldCount: { type: 'number', description: 'Total number of fields on the object' },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for Describe Global (list sObjects) response.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/resources_describeGlobal.htm
 */
export const LIST_OBJECTS_OUTPUT_PROPERTIES = {
  objects: SOBJECTS_OUTPUT,
  encoding: {
    type: 'string',
    description: 'Character encoding for the organization (e.g., UTF-8)',
    optional: true,
  },
  maxBatchSize: {
    type: 'number',
    description:
      'Maximum number of records that can be returned in a single query batch (typically 200)',
    optional: true,
  },
  totalReturned: { type: 'number', description: 'Number of objects returned' },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for list operations returning a simple count
 */
export const LIST_OUTPUT_PROPERTIES = {
  totalReturned: { type: 'number', description: 'Number of items returned' },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for report run results.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_analytics.meta/api_analytics/sforce_analytics_rest_api_get_reportdata.htm
 */
export const RUN_REPORT_OUTPUT_PROPERTIES = {
  reportId: { type: 'string', description: 'Report ID' },
  reportMetadata: {
    type: 'object',
    description: 'Report metadata including name, format, and filter definitions',
    optional: true,
  },
  reportExtendedMetadata: {
    type: 'object',
    description: 'Extended metadata for aggregate columns and groupings',
    optional: true,
  },
  factMap: {
    type: 'object',
    description: 'Report data organized by groupings with aggregates and row data',
    optional: true,
  },
  groupingsDown: {
    type: 'object',
    description: 'Row grouping hierarchy and values',
    optional: true,
  },
  groupingsAcross: {
    type: 'object',
    description: 'Column grouping hierarchy and values',
    optional: true,
  },
  hasDetailRows: {
    type: 'boolean',
    description: 'Whether the report includes detail-level row data',
    optional: true,
  },
  allData: {
    type: 'boolean',
    description: 'Whether all data is returned (false if truncated due to size limits)',
    optional: true,
  },
  reportName: {
    type: 'string',
    description: 'Display name of the report',
    optional: true,
  },
  reportFormat: {
    type: 'string',
    description: 'Report format type (TABULAR, SUMMARY, MATRIX, JOINED)',
    optional: true,
  },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for get report metadata response.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_analytics.meta/api_analytics/sforce_analytics_rest_api_get_reportmetadata.htm
 */
export const GET_REPORT_OUTPUT_PROPERTIES = {
  report: { type: 'object', description: 'Report metadata object' },
  reportId: { type: 'string', description: 'Report ID' },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for dashboard response.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_analytics.meta/api_analytics/sforce_analytics_rest_api_dashboard_results.htm
 */
export const DASHBOARD_OUTPUT_PROPERTIES = {
  dashboard: { type: 'object', description: 'Full dashboard details object' },
  dashboardId: { type: 'string', description: 'Dashboard ID' },
  components: {
    type: 'array',
    description: 'Array of dashboard component data with visualizations and filters',
  },
  dashboardName: {
    type: 'string',
    description: 'Display name of the dashboard',
    optional: true,
  },
  dashboardMetadata: {
    type: 'object',
    description: 'Structured dashboard metadata (attributes, component definitions, layout)',
    optional: true,
  },
  runningUser: {
    type: 'object',
    description: 'User context under which the dashboard data was retrieved',
    optional: true,
  },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for dashboard refresh response.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_analytics.meta/api_analytics/sforce_analytics_rest_api_refresh_dashboard.htm
 */
export const REFRESH_DASHBOARD_OUTPUT_PROPERTIES = {
  dashboard: { type: 'object', description: 'Full dashboard details object' },
  dashboardId: { type: 'string', description: 'Dashboard ID' },
  components: {
    type: 'array',
    description: 'Array of dashboard component data with fresh visualizations',
  },
  status: {
    type: 'object',
    description: 'Dashboard refresh status (dashboardStatus), when returned by the refresh',
    optional: true,
  },
  statusUrl: {
    type: 'string',
    description: 'URL of the status resource to poll for refresh completion',
    optional: true,
  },
  dashboardName: {
    type: 'string',
    description: 'Display name of the dashboard',
    optional: true,
  },
  dashboardMetadata: {
    type: 'object',
    description: 'Structured dashboard metadata (attributes, component definitions, layout)',
    optional: true,
  },
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Tooling API custom field create response.
 * Creating a CustomField via POST to /tooling/sobjects/CustomField returns the
 * standard Tooling sObject create envelope ({ id, success, errors }).
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_tooling.meta/api_tooling/tooling_api_objects_customfield.htm
 */
export const CUSTOM_FIELD_CREATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Tooling API Id of the newly created custom field' },
  fullName: {
    type: 'string',
    description: 'Full API name of the field, including object (e.g., Account.Region__c)',
  },
  success: { type: 'boolean', description: 'Whether the create operation was successful' },
  created: {
    type: 'boolean',
    description: 'Whether the field was created (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Tooling API custom field update response.
 * A successful PATCH to /tooling/sobjects/CustomField/{id} returns HTTP 204.
 */
export const CUSTOM_FIELD_UPDATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Tooling API Id of the updated custom field' },
  updated: {
    type: 'boolean',
    description: 'Whether the field was updated (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Tooling API custom field delete response.
 * A successful DELETE to /tooling/sobjects/CustomField/{id} returns HTTP 204.
 */
export const CUSTOM_FIELD_DELETE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Tooling API Id of the deleted custom field' },
  deleted: {
    type: 'boolean',
    description: 'Whether the field was deleted (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Tooling API custom object create response.
 * Creating a CustomObject via POST to /tooling/sobjects/CustomObject returns the
 * standard Tooling sObject create envelope ({ id, success, errors }).
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_tooling.meta/api_tooling/tooling_api_objects_customobject.htm
 */
export const CUSTOM_OBJECT_CREATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Tooling API Id of the newly created custom object' },
  fullName: { type: 'string', description: 'Full API name of the object (e.g., Project__c)' },
  success: { type: 'boolean', description: 'Whether the create operation was successful' },
  created: {
    type: 'boolean',
    description: 'Whether the object was created (always true on success)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for a Tooling API SOQL query response.
 * The Tooling query endpoint mirrors the data query endpoint shape.
 * @see https://developer.salesforce.com/docs/atlas.en-us.api_tooling.meta/api_tooling/intro_rest_resources.htm
 */
export const TOOLING_QUERY_OUTPUT_PROPERTIES = {
  records: {
    type: 'array',
    description: 'Array of Tooling API records matching the query',
  },
  totalSize: QUERY_PAGING_OUTPUT_PROPERTIES.totalSize,
  done: QUERY_PAGING_OUTPUT_PROPERTIES.done,
  nextRecordsUrl: QUERY_PAGING_OUTPUT_PROPERTIES.nextRecordsUrl,
  query: { type: 'string', description: 'The executed Tooling SOQL query' },
  metadata: RESPONSE_METADATA_OUTPUT,
  success: { type: 'boolean', description: 'Salesforce operation success' },
} as const satisfies Record<string, OutputProperty>

/**
 * Base parameters shared by all Salesforce operations
 */
interface BaseSalesforceParams {
  accessToken: string
  idToken?: string
  instanceUrl?: string
}

/**
 * Common paging structure for list operations
 */
interface SalesforcePaging {
  nextRecordsUrl?: string
  totalSize: number
  done: boolean
}

interface SalesforceAccount {
  Id: string
  Name: string
  Type?: string
  Industry?: string
  BillingStreet?: string
  BillingCity?: string
  BillingState?: string
  BillingPostalCode?: string
  BillingCountry?: string
  Phone?: string
  Website?: string
  AnnualRevenue?: number
  NumberOfEmployees?: number
  Description?: string
  OwnerId?: string
  CreatedDate?: string
  LastModifiedDate?: string
  [key: string]: any
}

export interface SalesforceGetAccountsParams extends BaseSalesforceParams {
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetAccountsResponse extends ToolResponse {
  output: {
    accounts: SalesforceAccount[]
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceCreateAccountParams extends BaseSalesforceParams {
  name: string
  type?: string
  industry?: string
  phone?: string
  website?: string
  billingStreet?: string
  billingCity?: string
  billingState?: string
  billingPostalCode?: string
  billingCountry?: string
  description?: string
  annualRevenue?: string
  numberOfEmployees?: string
}

export interface SalesforceCreateAccountResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateAccountParams extends BaseSalesforceParams {
  accountId: string
  name?: string
  type?: string
  industry?: string
  phone?: string
  website?: string
  billingStreet?: string
  billingCity?: string
  billingState?: string
  billingPostalCode?: string
  billingCountry?: string
  description?: string
  annualRevenue?: string
  numberOfEmployees?: string
}

export interface SalesforceUpdateAccountResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteAccountParams extends BaseSalesforceParams {
  accountId: string
}

export interface SalesforceDeleteAccountResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceGetContactsParams extends BaseSalesforceParams {
  contactId?: string
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetContactsResponse {
  success: boolean
  output: {
    contacts?: any[]
    contact?: any
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    singleContact?: boolean
    success: boolean
  }
}

export interface SalesforceCreateContactParams extends BaseSalesforceParams {
  lastName: string
  firstName?: string
  email?: string
  phone?: string
  accountId?: string
  title?: string
  department?: string
  mailingStreet?: string
  mailingCity?: string
  mailingState?: string
  mailingPostalCode?: string
  mailingCountry?: string
  description?: string
}

export interface SalesforceCreateContactResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateContactParams extends BaseSalesforceParams {
  contactId: string
  lastName?: string
  firstName?: string
  email?: string
  phone?: string
  accountId?: string
  title?: string
  department?: string
  mailingStreet?: string
  mailingCity?: string
  mailingState?: string
  mailingPostalCode?: string
  mailingCountry?: string
  description?: string
}

export interface SalesforceUpdateContactResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteContactParams extends BaseSalesforceParams {
  contactId: string
}

export interface SalesforceDeleteContactResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceGetLeadsParams extends BaseSalesforceParams {
  leadId?: string
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetLeadsResponse {
  success: boolean
  output: {
    lead?: any
    leads?: any[]
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    singleLead?: boolean
    success: boolean
  }
}

export interface SalesforceCreateLeadParams extends BaseSalesforceParams {
  lastName: string
  company: string
  firstName?: string
  email?: string
  phone?: string
  status?: string
  leadSource?: string
  title?: string
  description?: string
}

export interface SalesforceCreateLeadResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateLeadParams extends BaseSalesforceParams {
  leadId: string
  lastName?: string
  company?: string
  firstName?: string
  email?: string
  phone?: string
  status?: string
  leadSource?: string
  title?: string
  description?: string
}

export interface SalesforceUpdateLeadResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteLeadParams extends BaseSalesforceParams {
  leadId: string
}

export interface SalesforceDeleteLeadResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceGetOpportunitiesParams extends BaseSalesforceParams {
  opportunityId?: string
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetOpportunitiesResponse {
  success: boolean
  output: {
    opportunity?: any
    opportunities?: any[]
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceCreateOpportunityParams extends BaseSalesforceParams {
  name: string
  stageName: string
  closeDate: string
  accountId?: string
  amount?: string
  probability?: string
  description?: string
}

export interface SalesforceCreateOpportunityResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateOpportunityParams extends BaseSalesforceParams {
  opportunityId: string
  name?: string
  stageName?: string
  closeDate?: string
  accountId?: string
  amount?: string
  probability?: string
  description?: string
}

export interface SalesforceUpdateOpportunityResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteOpportunityParams extends BaseSalesforceParams {
  opportunityId: string
}

export interface SalesforceDeleteOpportunityResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceGetCasesParams extends BaseSalesforceParams {
  caseId?: string
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetCasesResponse {
  success: boolean
  output: {
    case?: any
    cases?: any[]
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceCreateCaseParams extends BaseSalesforceParams {
  subject: string
  status?: string
  priority?: string
  origin?: string
  contactId?: string
  accountId?: string
  description?: string
}

export interface SalesforceCreateCaseResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateCaseParams extends BaseSalesforceParams {
  caseId: string
  subject?: string
  status?: string
  priority?: string
  origin?: string
  contactId?: string
  accountId?: string
  description?: string
}

export interface SalesforceUpdateCaseResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteCaseParams extends BaseSalesforceParams {
  caseId: string
}

export interface SalesforceDeleteCaseResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceGetTasksParams extends BaseSalesforceParams {
  taskId?: string
  limit?: string
  fields?: string
  orderBy?: string
}

export interface SalesforceGetTasksResponse {
  success: boolean
  output: {
    task?: any
    tasks?: any[]
    paging?: SalesforcePaging
    metadata?: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceCreateTaskParams extends BaseSalesforceParams {
  subject: string
  status?: string
  priority?: string
  activityDate?: string
  whoId?: string
  whatId?: string
  description?: string
}

export interface SalesforceCreateTaskResponse {
  success: boolean
  output: {
    id: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateTaskParams extends BaseSalesforceParams {
  taskId: string
  subject?: string
  status?: string
  priority?: string
  activityDate?: string
  whoId?: string
  whatId?: string
  description?: string
}

export interface SalesforceUpdateTaskResponse {
  success: boolean
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteTaskParams extends BaseSalesforceParams {
  taskId: string
}

export interface SalesforceDeleteTaskResponse {
  success: boolean
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceListReportsParams extends BaseSalesforceParams {
  searchTerm?: string
}

export interface SalesforceListReportsResponse {
  success: boolean
  output: {
    reports: any[]
    totalReturned: number
    success: boolean
  }
}

export interface SalesforceGetReportParams extends BaseSalesforceParams {
  reportId: string
}

export interface SalesforceGetReportResponse {
  success: boolean
  output: {
    report: any
    reportId: string
    success: boolean
  }
}

export interface SalesforceRunReportParams extends BaseSalesforceParams {
  reportId: string
  includeDetails?: string
  filters?: string
}

export interface SalesforceRunReportResponse {
  success: boolean
  output: {
    reportId: string
    reportMetadata?: any
    reportExtendedMetadata?: any
    factMap?: any
    groupingsDown?: any
    groupingsAcross?: any
    hasDetailRows?: boolean
    allData?: boolean
    reportName?: string
    reportFormat?: string
    success: boolean
  }
}

export interface SalesforceListReportTypesParams extends BaseSalesforceParams {}

export interface SalesforceListReportTypesResponse {
  success: boolean
  output: {
    reportTypes: any[]
    totalReturned: number
    success: boolean
  }
}

export type SalesforceListDashboardsParams = BaseSalesforceParams

export interface SalesforceListDashboardsResponse {
  success: boolean
  output: {
    dashboards: any[]
    totalReturned: number
    success: boolean
  }
}

export interface SalesforceGetDashboardParams extends BaseSalesforceParams {
  dashboardId: string
}

export interface SalesforceGetDashboardResponse {
  success: boolean
  output: {
    dashboard: any
    dashboardId: string
    components: any[]
    dashboardName?: string
    dashboardMetadata?: any
    runningUser?: any
    success: boolean
  }
}

export interface SalesforceRefreshDashboardParams extends BaseSalesforceParams {
  dashboardId: string
}

export interface SalesforceRefreshDashboardResponse {
  success: boolean
  output: {
    dashboard: any
    dashboardId: string
    components: any[]
    status?: any
    statusUrl?: string
    dashboardName?: string
    dashboardMetadata?: any
    success: boolean
  }
}

export interface SalesforceQueryParams extends BaseSalesforceParams {
  query: string
}

export interface SalesforceQueryResponse {
  success: boolean
  output: {
    records: any[]
    totalSize: number
    done: boolean
    nextRecordsUrl?: string
    query: string
    metadata: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceQueryMoreParams extends BaseSalesforceParams {
  nextRecordsUrl: string
}

export interface SalesforceQueryMoreResponse {
  success: boolean
  output: {
    records: any[]
    totalSize: number
    done: boolean
    nextRecordsUrl?: string
    metadata: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}

export interface SalesforceDescribeObjectParams extends BaseSalesforceParams {
  objectName: string
}

export interface SalesforceDescribeObjectResponse {
  success: boolean
  output: {
    objectName: string
    label?: string
    labelPlural?: string
    fields?: any[]
    keyPrefix?: string
    queryable?: boolean
    createable?: boolean
    updateable?: boolean
    deletable?: boolean
    childRelationships?: any[]
    recordTypeInfos?: any[]
    fieldCount: number
    success: boolean
  }
}

export interface SalesforceListObjectsParams extends BaseSalesforceParams {}

export interface SalesforceListObjectsResponse {
  success: boolean
  output: {
    objects: any[]
    encoding?: string
    maxBatchSize?: number
    totalReturned: number
    success: boolean
  }
}

/**
 * Shared metadata parameters for creating or updating a custom field via the
 * Tooling API. Which properties apply depends on `fieldType`:
 * - Text / LongTextArea / Html / EncryptedText: `length`
 * - LongTextArea / Html / MultiselectPicklist: `visibleLines`
 * - Number / Currency / Percent: `precision`, `scale`
 * - Checkbox: `defaultValue` (true/false, required by Salesforce)
 * - Picklist / MultiselectPicklist: `picklistValues`
 */
interface SalesforceCustomFieldMetadataParams {
  fieldType?: string
  label?: string
  length?: number | string
  precision?: number | string
  scale?: number | string
  visibleLines?: number | string
  required?: boolean | string
  unique?: boolean | string
  externalId?: boolean | string
  defaultValue?: string
  description?: string
  inlineHelpText?: string
  picklistValues?: string
}

export interface SalesforceCreateCustomFieldParams
  extends BaseSalesforceParams,
    SalesforceCustomFieldMetadataParams {
  objectName: string
  fieldName: string
}

export interface SalesforceCreateCustomFieldResponse extends ToolResponse {
  output: {
    id: string
    fullName: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceUpdateCustomFieldParams
  extends BaseSalesforceParams,
    SalesforceCustomFieldMetadataParams {
  fieldId: string
}

export interface SalesforceUpdateCustomFieldResponse extends ToolResponse {
  output: {
    id: string
    updated: boolean
  }
}

export interface SalesforceDeleteCustomFieldParams extends BaseSalesforceParams {
  fieldId: string
}

export interface SalesforceDeleteCustomFieldResponse extends ToolResponse {
  output: {
    id: string
    deleted: boolean
  }
}

export interface SalesforceCreateCustomObjectParams extends BaseSalesforceParams {
  objectName: string
  label: string
  pluralLabel: string
  nameFieldLabel?: string
  description?: string
  sharingModel?: string
}

export interface SalesforceCreateCustomObjectResponse extends ToolResponse {
  output: {
    id: string
    fullName: string
    success: boolean
    created: boolean
  }
}

export interface SalesforceToolingQueryParams extends BaseSalesforceParams {
  query: string
}

export interface SalesforceToolingQueryResponse extends ToolResponse {
  output: {
    records: any[]
    totalSize: number
    done: boolean
    nextRecordsUrl?: string | null
    query: string
    metadata: {
      totalReturned: number
      hasMore: boolean
    }
    success: boolean
  }
}
