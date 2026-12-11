import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { AEC_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'

const PAGED_OPERATIONS = [
  'list_hubs',
  'list_projects',
  'list_element_groups',
  'query_elements',
  'query_project_elements',
  'list_referencing_elements',
  'get_element',
  'list_property_definitions',
  'get_distinct_property_values',
]
const PROJECT_OPERATIONS = ['list_element_groups', 'query_project_elements']
const ELEMENT_GROUP_OPERATIONS = [
  'query_elements',
  'list_property_definitions',
  'get_distinct_property_values',
  'get_distinct_property_values_by_id',
]
const ELEMENT_OPERATIONS = ['get_element', 'list_referencing_elements']
const DISTINCT_VALUE_OPERATIONS = [
  'get_distinct_property_values',
  'get_distinct_property_values_by_id',
]
const ELEMENT_LIST_OPERATIONS = [
  'query_elements',
  'query_project_elements',
  'list_referencing_elements',
]
const ELEMENT_FILTER_OPERATIONS = [...ELEMENT_LIST_OPERATIONS, ...DISTINCT_VALUE_OPERATIONS]
const FILTER_QUERY_OPERATIONS = ['list_element_groups', ...ELEMENT_FILTER_OPERATIONS]
const PROPERTY_NAMES_OPERATIONS = [...ELEMENT_LIST_OPERATIONS, 'list_property_definitions']

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

export const AutodeskAecDataModelBlock: BlockConfig = {
  type: 'autodesk_aec_data_model',
  name: 'Autodesk AEC Data Model',
  description: 'Query Revit model elements and properties in ACC with GraphQL',
  longDescription:
    'Query building data extracted from Revit models in Autodesk Construction Cloud through the AEC Data Model GraphQL API: list hubs, projects, and element groups (one per model), query elements in a model or across a whole project by category or an RSQL property filter, read an element with its properties and references (type, level), list the elements that reference one, list property definitions, count distinct property values by name or definition ID, or run a custom GraphQL query. Needs a user (3-legged) Autodesk connection; app-only credentials are not supported. Requests go to the US region unless another is chosen under Region. An ACC account admin must first activate the AEC Data Model for the hub, and only Revit 2024+ models published after activation are available.',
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
          { text: ', in folder', field: 'folderId' },
          { text: ', matching', field: 'filterQuery' },
        ],
        query_elements: [
          { text: 'Query elements in', field: 'elementGroupId', core: true },
          { text: 'at version', field: 'versionNumber' },
          { text: ', in category', field: 'category' },
          { text: ', matching', field: 'filterQuery' },
        ],
        query_project_elements: [
          { text: 'Query elements across project', field: 'projectId', core: true },
          { text: ', in category', field: 'category' },
          { text: ', matching', field: 'filterQuery' },
        ],
        list_referencing_elements: [
          { text: 'List elements referencing', field: 'elementId', core: true },
          { text: 'through', field: 'referenceName', core: true },
          { text: ', in category', field: 'category' },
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
        get_distinct_property_values_by_id: [
          { text: 'Count values of definition', field: 'propertyDefinitionId', core: true },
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
        { label: 'Query Project Elements', id: 'query_project_elements' },
        { label: 'Get Element', id: 'get_element' },
        { label: 'List Referencing Elements', id: 'list_referencing_elements' },
        { label: 'Get Distinct Property Values', id: 'get_distinct_property_values' },
        {
          label: 'Get Distinct Property Values by ID',
          id: 'get_distinct_property_values_by_id',
        },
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
      condition: { field: 'operation', value: PROJECT_OPERATIONS },
      required: { field: 'operation', value: PROJECT_OPERATIONS },
    },
    {
      id: 'folderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder: "An element group's parentFolderId (empty for the whole project)",
      condition: { field: 'operation', value: 'list_element_groups' },
      mode: 'advanced',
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
      condition: { field: 'operation', value: ELEMENT_OPERATIONS },
      required: { field: 'operation', value: ELEMENT_OPERATIONS },
    },
    {
      id: 'referenceName',
      title: 'Reference Name',
      type: 'short-input',
      placeholder: 'Relationship, e.g. Type, Level, or Reference Level',
      condition: { field: 'operation', value: 'list_referencing_elements' },
      required: { field: 'operation', value: 'list_referencing_elements' },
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
      id: 'propertyDefinitionId',
      title: 'Property Definition ID',
      type: 'short-input',
      placeholder: 'e.g. autodesk.revit.parameter:parameter.elemFamilyName-2.0.0',
      condition: { field: 'operation', value: 'get_distinct_property_values_by_id' },
      required: { field: 'operation', value: 'get_distinct_property_values_by_id' },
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
      id: 'versionNumber',
      title: 'Version Number',
      type: 'short-input',
      placeholder: 'Published model version (empty for the latest)',
      condition: { field: 'operation', value: 'query_elements' },
      mode: 'advanced',
    },
    {
      id: 'propertyNames',
      title: 'Property Names',
      type: 'short-input',
      placeholder: 'Comma-separated, e.g. Length, Width (default: all)',
      condition: { field: 'operation', value: PROPERTY_NAMES_OPERATIONS },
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
          'Write a GraphQL query for the Autodesk AEC Data Model API (POST /aec/graphql). Root queries include hubs, projects(hubId), elementGroupsByProject(projectId, filter, pagination), elementGroupsByFolder(projectId, folderId), elementsByElementGroup(elementGroupId, filter: {query}, pagination), elementsByProject(projectId, filter, pagination), elementAtTip(elementId), propertyDefinitionsByElementGroup(elementGroupId), distinctPropertyValuesInElementGroupByName(elementGroupId, name), and distinctPropertyValuesInElementGroupById(elementGroupId, propertyDefinitionId). Element fields include properties(filter: {names}), references { results { name value { id name } } }, and referencedBy(name: "Type"). A query may cost at most 1000 points, so keep page sizes and nested lists small. Lists return { pagination { cursor pageSize } results { ... } }. Return ONLY the GraphQL document.',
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
      condition: { field: 'operation', value: DISTINCT_VALUE_OPERATIONS },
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
      options: AEC_REGION_DROPDOWN_OPTIONS,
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
      'autodesk_aec_data_model_query_project_elements',
      'autodesk_aec_data_model_get_element',
      'autodesk_aec_data_model_list_referencing_elements',
      'autodesk_aec_data_model_list_property_definitions',
      'autodesk_aec_data_model_get_distinct_property_values',
      'autodesk_aec_data_model_get_distinct_property_values_by_id',
      'autodesk_aec_data_model_custom_query',
    ],
    config: {
      tool: (params) => `autodesk_aec_data_model_${params.operation}`,
      params: (params) => ({
        limit: optionalNumber(params.limit),
        valuesLimit: optionalNumber(params.valuesLimit),
        versionNumber: optionalNumber(params.versionNumber),
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk user connection' },
    region: { type: 'string', description: 'Hub data center region (blank = US)' },
    hubId: { type: 'string', description: 'Hub ID' },
    projectId: { type: 'string', description: 'AEC Data Model project ID' },
    folderId: { type: 'string', description: 'Folder ID to list element groups in' },
    elementGroupId: { type: 'string', description: 'Element group (model) ID' },
    versionNumber: { type: 'number', description: 'Element group version for Query Elements' },
    elementId: { type: 'string', description: 'Element ID' },
    referenceName: { type: 'string', description: 'Relationship name, e.g. Type or Level' },
    propertyName: { type: 'string', description: 'Property name to count values of' },
    propertyDefinitionId: {
      type: 'string',
      description: 'Property definition ID to count values of',
    },
    category: { type: 'string', description: 'Revit category filter' },
    filterQuery: { type: 'string', description: 'RSQL filter query' },
    propertyNames: {
      type: 'string',
      description: 'Comma-separated property names to return',
    },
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
        'Elements (id, name, externalElementId, revitElementId, properties[name, value, displayValue, definitionId, units]; plus elementGroupId, elementGroupName for Query Project Elements)',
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
    references: {
      type: 'json',
      description: 'Elements the element references (name, displayValue, elementId, elementName)',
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
    definitionId: { type: 'string', description: 'Property definition ID counted' },
    values: { type: 'json', description: 'Distinct values (value, count)' },
    data: { type: 'json', description: 'Custom query data' },
    pointValue: { type: 'number', description: 'Rate-limit points the custom query cost' },
    nextCursor: { type: 'string', description: 'Cursor for the next page, or null' },
    pageSize: { type: 'number', description: 'Results in this page' },
  },
}
