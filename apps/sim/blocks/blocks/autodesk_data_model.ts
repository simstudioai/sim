import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation } from '@/blocks/utils'
import { AEC_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'

const AEC_TOOL_BY_OPERATION: Record<string, string> = {
  aec_list_hubs: 'autodesk_aec_data_model_list_hubs',
  aec_list_projects: 'autodesk_aec_data_model_list_projects',
  aec_list_element_groups: 'autodesk_aec_data_model_list_element_groups',
  aec_query_elements: 'autodesk_aec_data_model_query_elements',
  aec_query_project_elements: 'autodesk_aec_data_model_query_project_elements',
  aec_get_element: 'autodesk_aec_data_model_get_element',
  aec_list_referencing_elements: 'autodesk_aec_data_model_list_referencing_elements',
  aec_list_property_definitions: 'autodesk_aec_data_model_list_property_definitions',
  aec_get_distinct_property_values: 'autodesk_aec_data_model_get_distinct_property_values',
  aec_get_distinct_property_values_by_id:
    'autodesk_aec_data_model_get_distinct_property_values_by_id',
  aec_custom_query: 'autodesk_aec_data_model_custom_query',
}

const MFG_TOOL_BY_OPERATION: Record<string, string> = {
  mfg_list_hubs: 'autodesk_manufacturing_data_model_list_hubs',
  mfg_list_projects: 'autodesk_manufacturing_data_model_list_projects',
  mfg_list_folders: 'autodesk_manufacturing_data_model_list_folders',
  mfg_list_items: 'autodesk_manufacturing_data_model_list_items',
  mfg_get_design: 'autodesk_manufacturing_data_model_get_design',
  mfg_get_component: 'autodesk_manufacturing_data_model_get_component',
  mfg_get_bom: 'autodesk_manufacturing_data_model_get_bom',
  mfg_get_assembly: 'autodesk_manufacturing_data_model_get_assembly',
  mfg_get_physical_properties: 'autodesk_manufacturing_data_model_get_physical_properties',
  mfg_search: 'autodesk_manufacturing_data_model_search',
  mfg_custom_query: 'autodesk_manufacturing_data_model_custom_query',
}

const TOOL_BY_OPERATION = { ...AEC_TOOL_BY_OPERATION, ...MFG_TOOL_BY_OPERATION }
const AEC_OPERATIONS = Object.keys(AEC_TOOL_BY_OPERATION)
const MFG_OPERATIONS = Object.keys(MFG_TOOL_BY_OPERATION)

const AEC_PAGED_OPERATIONS = [
  'aec_list_hubs',
  'aec_list_projects',
  'aec_list_element_groups',
  'aec_query_elements',
  'aec_query_project_elements',
  'aec_list_referencing_elements',
  'aec_get_element',
  'aec_list_property_definitions',
  'aec_get_distinct_property_values',
]
const AEC_PROJECT_OPERATIONS = ['aec_list_element_groups', 'aec_query_project_elements']
const AEC_ELEMENT_GROUP_OPERATIONS = [
  'aec_query_elements',
  'aec_list_property_definitions',
  'aec_get_distinct_property_values',
  'aec_get_distinct_property_values_by_id',
]
const AEC_ELEMENT_OPERATIONS = ['aec_get_element', 'aec_list_referencing_elements']
const AEC_DISTINCT_VALUE_OPERATIONS = [
  'aec_get_distinct_property_values',
  'aec_get_distinct_property_values_by_id',
]
const AEC_ELEMENT_LIST_OPERATIONS = [
  'aec_query_elements',
  'aec_query_project_elements',
  'aec_list_referencing_elements',
]
const AEC_ELEMENT_FILTER_OPERATIONS = [
  ...AEC_ELEMENT_LIST_OPERATIONS,
  ...AEC_DISTINCT_VALUE_OPERATIONS,
]
const AEC_FILTER_QUERY_OPERATIONS = ['aec_list_element_groups', ...AEC_ELEMENT_FILTER_OPERATIONS]
const AEC_PROPERTY_NAMES_OPERATIONS = [
  ...AEC_ELEMENT_LIST_OPERATIONS,
  'aec_list_property_definitions',
]

const MFG_PAGED_OPERATIONS = [
  'mfg_list_hubs',
  'mfg_list_projects',
  'mfg_list_folders',
  'mfg_list_items',
  'mfg_get_bom',
  'mfg_get_assembly',
  'mfg_search',
]
const MFG_HUB_OPERATIONS = ['mfg_list_projects', 'mfg_list_items', 'mfg_get_design', 'mfg_search']
const MFG_COMPONENT_OPERATIONS = ['mfg_get_bom', 'mfg_get_component']
const MFG_MODEL_OPERATIONS = ['mfg_get_assembly', 'mfg_get_physical_properties']
const MFG_FOLDER_OPERATIONS = ['mfg_list_folders', 'mfg_list_items']

const PAGED_OPERATIONS = [...AEC_PAGED_OPERATIONS, ...MFG_PAGED_OPERATIONS]

function optionalNumber(value: unknown): number | undefined {
  const text = typeof value === 'string' ? value.trim() : value
  if (text === undefined || text === null || text === '') return undefined
  return Number(text)
}

function mapAecParams(params: Record<string, unknown>) {
  return {
    limit: optionalNumber(params.limit),
    valuesLimit: optionalNumber(params.valuesLimit),
    versionNumber: optionalNumber(params.versionNumber),
  }
}

function mapMfgParams(params: Record<string, unknown>) {
  return {
    limit: optionalNumber(params.limit),
    depth: optionalNumber(params.depth),
    maxWaitSeconds: optionalNumber(params.maxWaitSeconds),
    allRegions: params.allRegions === true || params.allRegions === 'true',
    waitForCompletion: params.waitForCompletion !== false && params.waitForCompletion !== 'false',
  }
}

export const AutodeskDataModelBlock: BlockConfig = {
  type: 'autodesk_data_model',
  name: 'Autodesk Data Model',
  description: 'Query Revit and Fusion design data with GraphQL',
  longDescription:
    "Query Revit model data (AEC Data Model) and Autodesk Fusion design data (Manufacturing Data Model v3) through Autodesk's GraphQL APIs. Revit: list hubs, projects, and element groups (one per model), query elements in a model or across a whole project by category or an RSQL property filter, read an element with its properties and references (type, level), list the elements that reference one, list property definitions, count distinct property values by name or definition ID, or run a custom GraphQL query. An ACC account admin must first activate the AEC Data Model for the hub, and only Revit 2024+ models published after activation are available. Fusion: list hubs, projects, folders, and items (by exact name or type), search a hub, get a design's root model and component, read a component's properties, read its bill of materials level by level, walk the assembly hierarchy, get mass, volume, area, density, and bounding box (waiting for the on-demand calculation), or run a custom GraphQL query. Needs a user (3-legged) Autodesk connection; app-only credentials are not supported. Requests go to the US region unless another is chosen under Region. Fusion data is served only in the US, India, and Germany regions; use Fusion: List Hubs with All Regions to find a hub's region.",
  docsLink: 'https://docs.sim.ai/integrations/autodesk_data_model',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Data Model',
    sentences: {
      byOperation: {
        aec_list_hubs: ['List Revit hubs'],
        aec_list_projects: [{ text: 'List Revit projects in', field: 'hubId', core: true }],
        aec_list_element_groups: [
          { text: 'List models in', field: 'projectId', core: true },
          { text: ', in folder', field: 'folderId' },
          { text: ', matching', field: 'filterQuery' },
        ],
        aec_query_elements: [
          { text: 'Query elements in', field: 'elementGroupId', core: true },
          { text: 'at version', field: 'versionNumber' },
          { text: ', in category', field: 'category' },
          { text: ', matching', field: 'filterQuery' },
        ],
        aec_query_project_elements: [
          { text: 'Query elements across project', field: 'projectId', core: true },
          { text: ', in category', field: 'category' },
          { text: ', matching', field: 'filterQuery' },
        ],
        aec_list_referencing_elements: [
          { text: 'List elements referencing', field: 'elementId', core: true },
          { text: 'through', field: 'referenceName', core: true },
          { text: ', in category', field: 'category' },
        ],
        aec_get_element: [{ text: 'Read element', field: 'elementId', core: true }],
        aec_list_property_definitions: [
          { text: 'List property definitions in', field: 'elementGroupId', core: true },
          { text: ', named', field: 'propertyNames' },
        ],
        aec_get_distinct_property_values: [
          { text: 'Count values of', field: 'propertyName', core: true },
          { text: 'in', field: 'elementGroupId', core: true },
          { text: ', in category', field: 'category' },
        ],
        aec_get_distinct_property_values_by_id: [
          { text: 'Count values of definition', field: 'propertyDefinitionId', core: true },
          { text: 'in', field: 'elementGroupId', core: true },
          { text: ', in category', field: 'category' },
        ],
        aec_custom_query: [{ text: 'Run Revit query', field: 'query', core: true }],
        mfg_list_hubs: ['List Fusion hubs'],
        mfg_list_projects: [{ text: 'List Fusion projects in', field: 'hubId', core: true }],
        mfg_list_folders: [
          { text: 'List folders in', field: 'projectId', core: true },
          { text: ', under folder', field: 'folderId' },
        ],
        mfg_list_items: [
          'List items',
          { text: 'in folder', field: 'folderId' },
          { text: ', in project', field: 'projectId' },
        ],
        mfg_get_design: [{ text: 'Read design', field: 'itemId', core: true }],
        mfg_get_component: [
          { text: 'Read component', field: 'componentId', core: true },
          { text: ', properties', field: 'propertyScope' },
        ],
        mfg_search: [
          { text: 'Search for', field: 'searchQuery', core: true },
          { text: 'in hub', field: 'hubId', core: true },
        ],
        mfg_get_bom: [
          'Read the BOM',
          { text: 'of component', field: 'componentId' },
          { text: ', from state', field: 'componentState' },
        ],
        mfg_get_assembly: [{ text: 'Read the assembly of', field: 'modelId', core: true }],
        mfg_get_physical_properties: [
          { text: 'Get physical properties of', field: 'modelId', core: true },
        ],
        mfg_custom_query: [{ text: 'Run Fusion query', field: 'query', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Revit: Query Elements', id: 'aec_query_elements' },
        { label: 'Revit: Query Project Elements', id: 'aec_query_project_elements' },
        { label: 'Revit: Get Element', id: 'aec_get_element' },
        { label: 'Revit: List Referencing Elements', id: 'aec_list_referencing_elements' },
        { label: 'Revit: Get Distinct Property Values', id: 'aec_get_distinct_property_values' },
        {
          label: 'Revit: Get Distinct Property Values by ID',
          id: 'aec_get_distinct_property_values_by_id',
        },
        { label: 'Revit: List Property Definitions', id: 'aec_list_property_definitions' },
        { label: 'Revit: List Element Groups', id: 'aec_list_element_groups' },
        { label: 'Revit: List Projects', id: 'aec_list_projects' },
        { label: 'Revit: List Hubs', id: 'aec_list_hubs' },
        { label: 'Revit: Custom GraphQL Query', id: 'aec_custom_query' },
        { label: 'Fusion: Get Design', id: 'mfg_get_design' },
        { label: 'Fusion: Get Component', id: 'mfg_get_component' },
        { label: 'Fusion: Get BOM', id: 'mfg_get_bom' },
        { label: 'Fusion: Get Assembly', id: 'mfg_get_assembly' },
        { label: 'Fusion: Get Physical Properties', id: 'mfg_get_physical_properties' },
        { label: 'Fusion: List Items', id: 'mfg_list_items' },
        { label: 'Fusion: List Folders', id: 'mfg_list_folders' },
        { label: 'Fusion: List Projects', id: 'mfg_list_projects' },
        { label: 'Fusion: List Hubs', id: 'mfg_list_hubs' },
        { label: 'Fusion: Search', id: 'mfg_search' },
        { label: 'Fusion: Custom GraphQL Query', id: 'mfg_custom_query' },
      ],
      value: () => 'aec_query_elements',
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
      placeholder:
        'From List Hubs, e.g. b.1a2b3c4d-... (Revit) or urn:adsk.ace:prod.scope:... (Fusion)',
      condition: { field: 'operation', value: ['aec_list_projects', ...MFG_HUB_OPERATIONS] },
      required: {
        field: 'operation',
        value: ['aec_list_projects', 'mfg_list_projects', 'mfg_get_design', 'mfg_search'],
      },
    },
    {
      id: 'projectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'From List Projects (Fusion: urn:adsk.workspace:prod.project:...)',
      condition: {
        field: 'operation',
        value: [...AEC_PROJECT_OPERATIONS, ...MFG_FOLDER_OPERATIONS],
      },
      required: { field: 'operation', value: [...AEC_PROJECT_OPERATIONS, 'mfg_list_folders'] },
    },
    {
      id: 'folderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder:
        "Revit: an element group's parentFolderId (empty for the whole project). Fusion: urn:adsk.wipprod:fs.folder:... (empty for the top level)",
      condition: {
        field: 'operation',
        value: ['aec_list_element_groups', ...MFG_FOLDER_OPERATIONS],
      },
    },
    {
      id: 'elementGroupId',
      title: 'Element Group ID',
      type: 'short-input',
      placeholder: 'Model ID (from List Element Groups)',
      condition: { field: 'operation', value: AEC_ELEMENT_GROUP_OPERATIONS },
      required: { field: 'operation', value: AEC_ELEMENT_GROUP_OPERATIONS },
    },
    {
      id: 'elementId',
      title: 'Element ID',
      type: 'short-input',
      placeholder: 'Element ID (from Query Elements)',
      condition: { field: 'operation', value: AEC_ELEMENT_OPERATIONS },
      required: { field: 'operation', value: AEC_ELEMENT_OPERATIONS },
    },
    {
      id: 'referenceName',
      title: 'Reference Name',
      type: 'short-input',
      placeholder: 'Relationship, e.g. Type, Level, or Reference Level',
      condition: { field: 'operation', value: 'aec_list_referencing_elements' },
      required: { field: 'operation', value: 'aec_list_referencing_elements' },
    },
    {
      id: 'propertyName',
      title: 'Property Name',
      type: 'short-input',
      placeholder: 'e.g. Structural Material',
      condition: { field: 'operation', value: 'aec_get_distinct_property_values' },
      required: { field: 'operation', value: 'aec_get_distinct_property_values' },
    },
    {
      id: 'propertyDefinitionId',
      title: 'Property Definition ID',
      type: 'short-input',
      placeholder: 'e.g. autodesk.revit.parameter:parameter.elemFamilyName-2.0.0',
      condition: { field: 'operation', value: 'aec_get_distinct_property_values_by_id' },
      required: { field: 'operation', value: 'aec_get_distinct_property_values_by_id' },
    },
    {
      id: 'category',
      title: 'Category',
      type: 'short-input',
      placeholder: 'Revit category, e.g. Walls, Doors, Windows',
      condition: { field: 'operation', value: AEC_ELEMENT_FILTER_OPERATIONS },
    },
    {
      id: 'filterQuery',
      title: 'Filter',
      type: 'long-input',
      placeholder: "RSQL, e.g. property.name.Length>5.0 or metadata.name=='Tower.rvt'",
      condition: { field: 'operation', value: AEC_FILTER_QUERY_OPERATIONS },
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
      condition: { field: 'operation', value: 'aec_query_elements' },
      mode: 'advanced',
    },
    {
      id: 'propertyNames',
      title: 'Property Names',
      type: 'short-input',
      placeholder:
        'Comma-separated, e.g. Length, Width (default: all; Fusion: Custom or Base only)',
      condition: {
        field: 'operation',
        value: [...AEC_PROPERTY_NAMES_OPERATIONS, 'mfg_get_component'],
      },
    },
    {
      id: 'query',
      title: 'GraphQL Query',
      type: 'code',
      placeholder: 'query { hubs { results { id name } } }',
      condition: { field: 'operation', value: ['aec_custom_query', 'mfg_custom_query'] },
      required: { field: 'operation', value: ['aec_custom_query', 'mfg_custom_query'] },
      wandConfig: {
        enabled: true,
        prompt:
          'Write a GraphQL query for whichever Autodesk API the request is about. Revit model data uses the Autodesk AEC Data Model API (POST /aec/graphql). Root queries include hubs, projects(hubId), elementGroupsByProject(projectId, filter, pagination), elementGroupsByFolder(projectId, folderId), elementsByElementGroup(elementGroupId, filter: {query}, pagination), elementsByProject(projectId, filter, pagination), elementAtTip(elementId), propertyDefinitionsByElementGroup(elementGroupId), distinctPropertyValuesInElementGroupByName(elementGroupId, name), and distinctPropertyValuesInElementGroupById(elementGroupId, propertyDefinitionId). Element fields include properties(filter: {names}), references { results { name value { id name } } }, and referencedBy(name: "Type"). A query may cost at most 1000 points, so keep page sizes and nested lists small. Lists return { pagination { cursor pageSize } results { ... } }. Fusion design data uses the Autodesk Manufacturing Data Model v3 API (POST /mfg/v3/graphql/public). Root queries include hubs, projects(hubId), foldersByProject(projectId), itemsByFolder(hubId, folderId), item(hubId, itemId), model(modelId), component(componentId), componentFromState(state), and searchByHub(hubId, searchCriteria: {query}). Component fields include allProperties, customProperties(filter: {names}), and baseProperties. v3 has no componentVersion: go item -> ... on DesignItem { tipRootModel { id component { id } } }. Names are Property objects: select name { value }. Lists return { pagination { cursor pageSize } results { ... } }. Return ONLY the GraphQL document.',
        placeholder: 'Describe the data you want...',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'code',
      language: 'json',
      placeholder: '{\n  "id": "..."\n}',
      condition: { field: 'operation', value: ['aec_custom_query', 'mfg_custom_query'] },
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
      condition: { field: 'operation', value: AEC_DISTINCT_VALUE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'allRegions',
      title: 'All Regions',
      type: 'switch',
      condition: { field: 'operation', value: 'mfg_list_hubs' },
    },
    {
      id: 'searchQuery',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Free text, e.g. a part name or number',
      condition: { field: 'operation', value: 'mfg_search' },
      required: { field: 'operation', value: 'mfg_search' },
    },
    {
      id: 'resultTypes',
      title: 'Result Types',
      type: 'short-input',
      placeholder: 'COMPONENT, FILE, FOLDER, MODEL, PROJECT (default: all)',
      condition: { field: 'operation', value: 'mfg_search' },
      mode: 'advanced',
    },
    {
      id: 'projectName',
      title: 'Project Name',
      type: 'short-input',
      placeholder: 'Exact project name to find (optional)',
      condition: { field: 'operation', value: 'mfg_list_projects' },
      mode: 'advanced',
    },
    {
      id: 'archived',
      title: 'Archived',
      type: 'dropdown',
      options: [
        { label: 'Any (API default)', id: '' },
        { label: 'Active only', id: 'false' },
        { label: 'Archived only', id: 'true' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'mfg_list_projects' },
      mode: 'advanced',
    },
    {
      id: 'itemName',
      title: 'Item Name',
      type: 'short-input',
      placeholder: 'Exact item name to find (optional)',
      condition: { field: 'operation', value: 'mfg_list_items' },
      mode: 'advanced',
    },
    {
      id: 'itemType',
      title: 'Item Type',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Designs', id: 'MFG_DESIGN_ITEM' },
        { label: 'Drawings', id: 'MFG_DRAWING_ITEM' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'mfg_list_items' },
      mode: 'advanced',
    },
    {
      id: 'itemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'urn:adsk.wipprod:dm.lineage:... (from List Items)',
      condition: { field: 'operation', value: 'mfg_get_design' },
      required: { field: 'operation', value: 'mfg_get_design' },
    },
    {
      id: 'componentId',
      title: 'Component ID',
      type: 'short-input',
      placeholder: 'Root component ID (from Get Design)',
      condition: { field: 'operation', value: MFG_COMPONENT_OPERATIONS },
      required: { field: 'operation', value: 'mfg_get_component' },
    },
    {
      id: 'propertyScope',
      title: 'Properties',
      type: 'dropdown',
      options: [
        { label: 'All (default)', id: '' },
        { label: 'Custom', id: 'custom' },
        { label: 'Base', id: 'base' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'mfg_get_component' },
    },
    {
      id: 'componentState',
      title: 'Component State',
      type: 'short-input',
      placeholder: "A row's toComponentState, to read that child's BOM",
      condition: { field: 'operation', value: 'mfg_get_bom' },
      mode: 'advanced',
    },
    {
      id: 'composition',
      title: 'Composition',
      type: 'dropdown',
      options: [
        { label: 'Working (default)', id: '' },
        { label: 'Released (Fusion Manage)', id: 'RELEASED' },
        { label: 'Pending (Fusion Manage)', id: 'PENDING' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'mfg_get_bom' },
      mode: 'advanced',
    },
    {
      id: 'depth',
      title: 'Depth',
      type: 'short-input',
      placeholder: 'BOM: 1 (default) for direct children, 0 for the whole tree',
      condition: { field: 'operation', value: ['mfg_get_bom', 'mfg_get_assembly'] },
      mode: 'advanced',
    },
    {
      id: 'modelId',
      title: 'Model ID',
      type: 'short-input',
      placeholder: 'Root model ID (modelId from Get Design)',
      condition: { field: 'operation', value: MFG_MODEL_OPERATIONS },
      required: { field: 'operation', value: MFG_MODEL_OPERATIONS },
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for Calculation',
      type: 'dropdown',
      options: [
        { label: 'Default (wait)', id: '' },
        { label: 'Wait for the calculation', id: 'true' },
        { label: 'Return the current status', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    {
      id: 'maxWaitSeconds',
      title: 'Max Wait (seconds)',
      type: 'short-input',
      placeholder: '0-300, default 60',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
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
      description: 'Fusion data is served only in US, IND, and DEU.',
      condition: { field: 'operation', value: [...AEC_OPERATIONS, ...MFG_OPERATIONS] },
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
      'autodesk_manufacturing_data_model_list_hubs',
      'autodesk_manufacturing_data_model_list_projects',
      'autodesk_manufacturing_data_model_list_folders',
      'autodesk_manufacturing_data_model_list_items',
      'autodesk_manufacturing_data_model_get_design',
      'autodesk_manufacturing_data_model_get_component',
      'autodesk_manufacturing_data_model_get_bom',
      'autodesk_manufacturing_data_model_get_assembly',
      'autodesk_manufacturing_data_model_get_physical_properties',
      'autodesk_manufacturing_data_model_search',
      'autodesk_manufacturing_data_model_custom_query',
    ],
    config: {
      tool: (params) => {
        const operation = String(params.operation)
        if (!Object.hasOwn(TOOL_BY_OPERATION, operation)) {
          throw new Error(`Unknown Autodesk Data Model operation: ${operation}`)
        }
        return TOOL_BY_OPERATION[operation]
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        if (AEC_OPERATIONS.includes(operation)) return mapAecParams(params)
        if (MFG_OPERATIONS.includes(operation)) return mapMfgParams(params)
        return {}
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk user connection' },
    region: {
      type: 'string',
      description: 'Hub data center region (blank = US); Fusion supports US, IND, and DEU',
    },
    allRegions: { type: 'boolean', description: 'List Fusion hubs in every region' },
    hubId: { type: 'string', description: 'Hub ID' },
    projectId: { type: 'string', description: 'Revit (AEC Data Model) or Fusion project ID' },
    folderId: { type: 'string', description: 'Folder ID' },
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
      description: 'Comma-separated Revit property names or Fusion component property names',
    },
    projectName: { type: 'string', description: 'Exact project name filter' },
    archived: {
      type: 'string',
      description: 'Archived filter: true, false, or empty for the API default',
    },
    searchQuery: { type: 'string', description: 'Free-text search' },
    resultTypes: { type: 'string', description: 'Comma-separated search result types' },
    itemName: { type: 'string', description: 'Exact item name filter' },
    itemType: { type: 'string', description: 'Item type filter' },
    itemId: { type: 'string', description: 'Item ID' },
    componentId: { type: 'string', description: 'Component ID' },
    propertyScope: { type: 'string', description: 'Component properties: all, custom, or base' },
    componentState: { type: 'string', description: 'Component state from a BOM row' },
    composition: { type: 'string', description: 'BOM composition' },
    depth: { type: 'number', description: 'BOM or assembly depth' },
    modelId: { type: 'string', description: 'Model ID' },
    waitForCompletion: {
      type: 'string',
      description: 'Wait for physical properties: true or false',
    },
    maxWaitSeconds: { type: 'number', description: 'Longest wait for physical properties' },
    query: { type: 'string', description: 'Custom GraphQL document' },
    variables: { type: 'json', description: 'Custom GraphQL variables' },
    valuesLimit: { type: 'number', description: 'Distinct values to return per property' },
    limit: { type: 'number', description: 'Results per page' },
    cursor: { type: 'string', description: 'Pagination cursor' },
  },
  outputs: {
    hubs: {
      type: 'json',
      description: 'Hubs (id, name; Fusion also region, hubDataVersion, dataManagementHubId)',
      condition: { field: 'operation', value: ['aec_list_hubs', 'mfg_list_hubs'] },
    },
    projects: {
      type: 'json',
      description:
        'Projects (id, name, dataManagementProjectId; Fusion also isArchived, projectStatus, fusionWebUrl)',
      condition: { field: 'operation', value: ['aec_list_projects', 'mfg_list_projects'] },
    },
    elementGroups: {
      type: 'json',
      description:
        'Element groups (id, name, fileUrn, fileVersionUrn, versionNumber, versionCreatedOn, lastModifiedOn, parentFolderId, parentFolderName)',
      condition: { field: 'operation', value: 'aec_list_element_groups' },
    },
    elements: {
      type: 'json',
      description:
        'Elements (id, name, externalElementId, revitElementId, properties[name, value, displayValue, definitionId, units]; plus elementGroupId, elementGroupName for Query Project Elements)',
      condition: {
        field: 'operation',
        value: [
          'aec_query_elements',
          'aec_query_project_elements',
          'aec_list_referencing_elements',
        ],
      },
    },
    totalCount: {
      type: 'number',
      description: 'Total elements matching the filter',
      condition: {
        field: 'operation',
        value: ['aec_query_elements', 'aec_list_referencing_elements'],
      },
    },
    id: {
      type: 'string',
      description: 'Element ID (Revit) or item ID (Fusion)',
      condition: {
        field: 'operation',
        value: ['aec_get_element', 'mfg_get_design', 'mfg_get_component'],
      },
    },
    name: {
      type: 'string',
      description: 'Element name (Revit) or item name (Fusion)',
      condition: {
        field: 'operation',
        value: ['aec_get_element', 'mfg_get_design', 'mfg_get_component'],
      },
    },
    elementGroupId: {
      type: 'string',
      description: 'Element group ID of the element',
      condition: { field: 'operation', value: 'aec_get_element' },
    },
    elementGroupName: {
      type: 'string',
      description: 'Element group name of the element',
      condition: { field: 'operation', value: 'aec_get_element' },
    },
    properties: {
      type: 'json',
      description:
        'Element or component properties (name, value, displayValue, definitionId, specification, units; Revit also definitionName)',
      condition: { field: 'operation', value: ['aec_get_element', 'mfg_get_component'] },
    },
    references: {
      type: 'json',
      description: 'Elements the element references (name, displayValue, elementId, elementName)',
      condition: { field: 'operation', value: 'aec_get_element' },
    },
    propertyDefinitions: {
      type: 'json',
      description:
        'Property definitions (id, name, specification, description, isHidden, isReadOnly, units)',
      condition: { field: 'operation', value: 'aec_list_property_definitions' },
    },
    results: {
      type: 'json',
      description:
        'Revit: distinct property values per definition (definitionId, values[value, count]). Fusion: search results (name, score, type, id, matches[propertyId, text])',
      condition: { field: 'operation', value: ['aec_get_distinct_property_values', 'mfg_search'] },
    },
    definitionId: {
      type: 'string',
      description: 'Property definition ID counted',
      condition: { field: 'operation', value: 'aec_get_distinct_property_values_by_id' },
    },
    values: {
      type: 'json',
      description: 'Distinct values (value, count)',
      condition: { field: 'operation', value: 'aec_get_distinct_property_values_by_id' },
    },
    folders: {
      type: 'json',
      description: 'Folders (id, name, path, objectCount, lastModifiedOn)',
      condition: { field: 'operation', value: 'mfg_list_folders' },
    },
    items: {
      type: 'json',
      description:
        'Items (type, id, name, extensionType, mimeType, size, lastModifiedOn, tipRootModelId)',
      condition: { field: 'operation', value: 'mfg_list_items' },
    },
    type: {
      type: 'string',
      description: 'Item kind, e.g. DesignItem',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    extensionType: {
      type: 'string',
      description: 'Item extension type',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    hubId: {
      type: 'string',
      description: 'Hub ID of the item',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    hubName: {
      type: 'string',
      description: 'Hub name of the item',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    projectId: {
      type: 'string',
      description: 'Project ID of the item',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    projectName: {
      type: 'string',
      description: 'Project name of the item',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    modelId: {
      type: 'string',
      description: 'Root model ID',
      condition: {
        field: 'operation',
        value: ['mfg_get_design', 'mfg_get_assembly', 'mfg_get_physical_properties'],
      },
    },
    modelName: {
      type: 'string',
      description: 'Root model name',
      condition: {
        field: 'operation',
        value: ['mfg_get_design', 'mfg_get_assembly', 'mfg_get_physical_properties'],
      },
    },
    componentId: {
      type: 'string',
      description: 'Root component ID',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    componentName: {
      type: 'string',
      description: 'Root component name',
      condition: { field: 'operation', value: 'mfg_get_design' },
    },
    partNumber: {
      type: 'string',
      description: 'Root component part number',
      condition: { field: 'operation', value: ['mfg_get_design', 'mfg_get_component'] },
    },
    description: {
      type: 'string',
      description: 'Component description',
      condition: { field: 'operation', value: 'mfg_get_component' },
    },
    materialName: {
      type: 'string',
      description: 'Component material name',
      condition: { field: 'operation', value: 'mfg_get_component' },
    },
    component: {
      type: 'json',
      description: 'BOM component (id, name, partNumber, hasChildren, componentState)',
      condition: { field: 'operation', value: 'mfg_get_bom' },
    },
    relations: {
      type: 'json',
      description:
        'BOM rows (id, sequenceNumber, quantity, quantityDisplay, toComponentState, toComponent with its modelId) or assembly relations (id, createdOn, isDistributedDesign, toModelInstanceIndex, fromModelId, fromModelName, toModelId, toModelName)',
      condition: { field: 'operation', value: ['mfg_get_bom', 'mfg_get_assembly'] },
    },
    status: {
      type: 'string',
      description: 'Physical properties calculation status',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    mass: {
      type: 'json',
      description: 'Mass (value, displayValue, unit)',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    volume: {
      type: 'json',
      description: 'Volume (value, displayValue, unit)',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    area: {
      type: 'json',
      description: 'Surface area (value, displayValue, unit)',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    density: {
      type: 'json',
      description: 'Density (value, displayValue, unit)',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    boundingBox: {
      type: 'json',
      description: 'Bounding box in cm (length, width, height; each value, displayValue)',
      condition: { field: 'operation', value: 'mfg_get_physical_properties' },
    },
    data: {
      type: 'json',
      description: 'Custom query data',
      condition: { field: 'operation', value: ['aec_custom_query', 'mfg_custom_query'] },
    },
    pointValue: {
      type: 'number',
      description: 'Rate-limit points the custom query cost (null until Autodesk returns it)',
      condition: { field: 'operation', value: ['aec_custom_query', 'mfg_custom_query'] },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page, or null',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    pageSize: {
      type: 'number',
      description: 'Results in this page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
  },
}
