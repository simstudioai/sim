import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { AUTODESK_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'

const PAGED_OPERATIONS = [
  'list_hubs',
  'list_projects',
  'list_element_groups',
  'query_elements',
  'get_element',
  'list_property_definitions',
  'get_distinct_property_values',
]
const ELEMENT_GROUP_OPERATIONS = [
  'query_elements',
  'list_property_definitions',
  'get_distinct_property_values',
]
const ELEMENT_FILTER_OPERATIONS = ['query_elements', 'get_distinct_property_values']
const FILTER_QUERY_OPERATIONS = ['list_element_groups', ...ELEMENT_FILTER_OPERATIONS]

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

export const AutodeskAecDataModelBlock: BlockConfig = {
  type: 'autodesk_aec_data_model',
  name: 'Autodesk AEC Data Model',
  description: 'Query Revit model elements and properties in ACC with GraphQL',
  longDescription:
    'Query building data extracted from Revit models in Autodesk Construction Cloud through the AEC Data Model GraphQL API: list hubs, projects, and element groups (one per model), query elements by category or an RSQL property filter, read an element with all its properties, list property definitions, count distinct property values, or run a custom GraphQL query. Needs a user (3-legged) Autodesk connection; app-only credentials are not supported. An ACC account admin must first activate the AEC Data Model for the hub, and only Revit 2024+ models published after activation are available.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_aec_data_model',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk AEC Data Model',
    sentences: {
      byOperation: {
        list_hubs: ['List hubs'],
        list_projects: [{ text: 'List projects in', field: 'hubId', core: true }],
        list_element_groups: [
          { text: 'List models in', field: 'projectId', core: true },
          { text: ', matching', field: 'filterQuery' },
        ],
        query_elements: [
          { text: 'Query elements in', field: 'elementGroupId', core: true },
          { text: ', in category', field: 'category' },
          { text: ', matching', field: 'filterQuery' },
        ],
        get_element: [{ text: 'Read element', field: 'elementId', core: true }],
        list_property_definitions: [
          { text: 'List property definitions in', field: 'elementGroupId', core: true },
          { text: ', named', field: 'propertyNames' },
        ],
        get_distinct_property_values: [
          { text: 'Count values of', field: 'propertyName', core: true },
          { text: 'in', field: 'elementGroupId', core: true },
          { text: ', in category', field: 'category' },
        ],
        custom_query: [{ text: 'Run', field: 'query', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Query Elements', id: 'query_elements' },
        { label: 'Get Element', id: 'get_element' },
        { label: 'Get Distinct Property Values', id: 'get_distinct_property_values' },
        { label: 'List Property Definitions', id: 'list_property_definitions' },
        { label: 'List Element Groups', id: 'list_element_groups' },
        { label: 'List Projects', id: 'list_projects' },
        { label: 'List Hubs', id: 'list_hubs' },
        { label: 'Custom GraphQL Query', id: 'custom_query' },
      ],
      value: () => 'query_elements',
    },
    {
      id: 'credential',
      title: 'Autodesk Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'autodesk',
      requiredScopes: getDefaultToolScopesForProvider('autodesk'),
      placeholder: 'Select Autodesk account',
      required: true,
    },
    {
      id: 'hubId',
      title: 'Hub ID',
      type: 'short-input',
      placeholder: 'e.g. b.1a2b3c4d-... (from List Hubs)',
      condition: { field: 'operation', value: 'list_projects' },
      required: { field: 'operation', value: 'list_projects' },
    },
    {
      id: 'projectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'AEC Data Model project ID (from List Projects)',
      condition: { field: 'operation', value: 'list_element_groups' },
      required: { field: 'operation', value: 'list_element_groups' },
    },
    {
      id: 'elementGroupId',
      title: 'Element Group ID',
      type: 'short-input',
      placeholder: 'Model ID (from List Element Groups)',
      condition: { field: 'operation', value: ELEMENT_GROUP_OPERATIONS },
      required: { field: 'operation', value: ELEMENT_GROUP_OPERATIONS },
    },
    {
      id: 'elementId',
      title: 'Element ID',
      type: 'short-input',
      placeholder: 'Element ID (from Query Elements)',
      condition: { field: 'operation', value: 'get_element' },
      required: { field: 'operation', value: 'get_element' },
    },
    {
      id: 'propertyName',
      title: 'Property Name',
      type: 'short-input',
      placeholder: 'e.g. Structural Material',
      condition: { field: 'operation', value: 'get_distinct_property_values' },
      required: { field: 'operation', value: 'get_distinct_property_values' },
    },
    {
      id: 'category',
      title: 'Category',
      type: 'short-input',
      placeholder: 'Revit category, e.g. Walls, Doors, Windows',
      condition: { field: 'operation', value: ELEMENT_FILTER_OPERATIONS },
    },
    {
      id: 'filterQuery',
      title: 'Filter',
      type: 'long-input',
      placeholder: "RSQL, e.g. property.name.Length>5.0 or metadata.name=='Tower.rvt'",
      condition: { field: 'operation', value: FILTER_QUERY_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          "Write an Autodesk AEC Data Model RSQL filter query. Properties by name: property.name.<Name><op><value>, quoting a name with spaces as 'property.name.Element Name'. Category: property.name.category==Walls. Operators: == (case-insensitive), !=, =contains=, =startsWith=, =endsWith=, =caseSensitive= for strings; == != < > <= >= for numbers and dates (floats need a decimal, e.g. 2.0). Combine with and / or and parentheses. Metadata: metadata.createdOn>=2026-01-01T00:00:00Z, metadata.name=='X.rvt' (element groups). Return ONLY the filter string.",
        placeholder: 'Describe which elements or models to keep...',
      },
    },
    {
      id: 'propertyNames',
      title: 'Property Names',
      type: 'short-input',
      placeholder: 'Comma-separated, e.g. Length, Width (default: all)',
      condition: { field: 'operation', value: 'list_property_definitions' },
    },
    {
      id: 'query',
      title: 'GraphQL Query',
      type: 'code',
      placeholder: 'query { hubs { results { id name } } }',
      condition: { field: 'operation', value: 'custom_query' },
      required: { field: 'operation', value: 'custom_query' },
      wandConfig: {
        enabled: true,
        prompt:
          'Write a GraphQL query for the Autodesk AEC Data Model API (POST /aec/graphql). Root queries include hubs, projects(hubId), elementGroupsByProject(projectId, filter, pagination), elementsByElementGroup(elementGroupId, filter: {query}, pagination), elementAtTip(elementId), propertyDefinitionsByElementGroup(elementGroupId), and distinctPropertyValuesInElementGroupByName(elementGroupId, name). Lists return { pagination { cursor pageSize } results { ... } }. Return ONLY the GraphQL document.',
        placeholder: 'Describe the data you want...',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'code',
      language: 'json',
      placeholder: '{\n  "elementGroupId": "..."\n}',
      condition: { field: 'operation', value: 'custom_query' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate the GraphQL variables JSON object for the query. Return ONLY the JSON object.',
        placeholder: 'Describe the variable values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'valuesLimit',
      title: 'Values Limit',
      type: 'short-input',
      placeholder: 'Distinct values per property (1-2000, default 200)',
      condition: { field: 'operation', value: 'get_distinct_property_values' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Results per page (e.g. 50)',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from a previous page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: AUTODESK_REGION_DROPDOWN_OPTIONS,
      value: () => '',
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'autodesk_aec_data_model_list_hubs',
      'autodesk_aec_data_model_list_projects',
      'autodesk_aec_data_model_list_element_groups',
      'autodesk_aec_data_model_query_elements',
      'autodesk_aec_data_model_get_element',
      'autodesk_aec_data_model_list_property_definitions',
      'autodesk_aec_data_model_get_distinct_property_values',
      'autodesk_aec_data_model_custom_query',
    ],
    config: {
      tool: (params) => `autodesk_aec_data_model_${params.operation}`,
      params: (params) => ({
        limit: optionalNumber(params.limit),
        valuesLimit: optionalNumber(params.valuesLimit),
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk user connection' },
    region: { type: 'string', description: 'Data center region (blank = US)' },
    hubId: { type: 'string', description: 'Hub ID' },
    projectId: { type: 'string', description: 'AEC Data Model project ID' },
    elementGroupId: { type: 'string', description: 'Element group (model) ID' },
    elementId: { type: 'string', description: 'Element ID' },
    propertyName: { type: 'string', description: 'Property name to count values of' },
    category: { type: 'string', description: 'Revit category filter' },
    filterQuery: { type: 'string', description: 'RSQL filter query' },
    propertyNames: { type: 'string', description: 'Comma-separated property names' },
    query: { type: 'string', description: 'Custom GraphQL document' },
    variables: { type: 'json', description: 'Custom GraphQL variables' },
    valuesLimit: { type: 'number', description: 'Distinct values to return per property' },
    limit: { type: 'number', description: 'Results per page' },
    cursor: { type: 'string', description: 'Pagination cursor' },
  },
  outputs: {
    hubs: { type: 'json', description: 'Hubs (id, name)' },
    projects: { type: 'json', description: 'Projects (id, name, dataManagementProjectId)' },
    elementGroups: {
      type: 'json',
      description:
        'Element groups (id, name, fileUrn, fileVersionUrn, versionNumber, versionCreatedOn, lastModifiedOn, parentFolderId, parentFolderName)',
    },
    elements: {
      type: 'json',
      description:
        'Elements (id, name, externalElementId, revitElementId, properties[name, value, displayValue, definitionId, units])',
    },
    totalCount: { type: 'number', description: 'Total elements matching the filter' },
    id: { type: 'string', description: 'Element ID' },
    name: { type: 'string', description: 'Element name' },
    elementGroupId: { type: 'string', description: 'Element group ID of the element' },
    elementGroupName: { type: 'string', description: 'Element group name of the element' },
    properties: {
      type: 'json',
      description:
        'Element properties (name, value, displayValue, definitionId, definitionName, specification, units)',
    },
    propertyDefinitions: {
      type: 'json',
      description:
        'Property definitions (id, name, specification, description, isHidden, isReadOnly, units)',
    },
    results: {
      type: 'json',
      description: 'Distinct property values per definition (definitionId, values[value, count])',
    },
    data: { type: 'json', description: 'Custom query data' },
    pointValue: { type: 'number', description: 'Rate-limit points the custom query cost' },
    nextCursor: { type: 'string', description: 'Cursor for the next page, or null' },
    pageSize: { type: 'number', description: 'Results in this page' },
  },
}
