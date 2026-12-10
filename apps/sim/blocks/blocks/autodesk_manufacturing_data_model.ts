import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { MFG_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk_manufacturing_data_model/utils'

const PAGED_OPERATIONS = [
  'list_hubs',
  'list_projects',
  'list_folders',
  'list_items',
  'get_bom',
  'get_assembly',
]
const HUB_OPERATIONS = ['list_projects', 'list_items', 'get_design']
const MODEL_OPERATIONS = ['get_assembly', 'get_physical_properties']

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

export const AutodeskManufacturingDataModelBlock: BlockConfig = {
  type: 'autodesk_manufacturing_data_model',
  name: 'Autodesk Manufacturing Data Model',
  description: 'Read Fusion designs, BOMs, assemblies, and physical properties with GraphQL',
  longDescription:
    "Read Autodesk Fusion design data through the Manufacturing Data Model v3 GraphQL API: list hubs, projects, folders, and items, get a design's root model and component, read its bill of materials level by level, walk the assembly hierarchy, get mass, volume, area, density, and bounding box (waiting for the on-demand calculation), or run a custom GraphQL query. Needs a user (3-legged) Autodesk connection; app-only credentials are not supported. The API serves the US (default), India, and Germany regions; use List Hubs with All Regions to find a hub's region.",
  docsLink: 'https://docs.sim.ai/integrations/autodesk_manufacturing_data_model',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Manufacturing Data Model',
    sentences: {
      byOperation: {
        list_hubs: ['List hubs'],
        list_projects: [{ text: 'List projects in', field: 'hubId', core: true }],
        list_folders: [
          { text: 'List folders in', field: 'projectId', core: true },
          { text: ', under folder', field: 'folderId' },
        ],
        list_items: [
          'List items',
          { text: 'in folder', field: 'folderId' },
          { text: ', in project', field: 'projectId' },
        ],
        get_design: [{ text: 'Read design', field: 'itemId', core: true }],
        get_bom: [
          'Read the BOM',
          { text: 'of component', field: 'componentId' },
          { text: ', from state', field: 'componentState' },
        ],
        get_assembly: [{ text: 'Read the assembly of', field: 'modelId', core: true }],
        get_physical_properties: [
          { text: 'Get physical properties of', field: 'modelId', core: true },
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
        { label: 'Get Design', id: 'get_design' },
        { label: 'Get BOM', id: 'get_bom' },
        { label: 'Get Assembly', id: 'get_assembly' },
        { label: 'Get Physical Properties', id: 'get_physical_properties' },
        { label: 'List Items', id: 'list_items' },
        { label: 'List Folders', id: 'list_folders' },
        { label: 'List Projects', id: 'list_projects' },
        { label: 'List Hubs', id: 'list_hubs' },
        { label: 'Custom GraphQL Query', id: 'custom_query' },
      ],
      value: () => 'get_design',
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
      id: 'allRegions',
      title: 'All Regions',
      type: 'switch',
      condition: { field: 'operation', value: 'list_hubs' },
    },
    {
      id: 'hubId',
      title: 'Hub ID',
      type: 'short-input',
      placeholder: 'urn:adsk.ace:prod.scope:... (from List Hubs)',
      condition: { field: 'operation', value: HUB_OPERATIONS },
      required: { field: 'operation', value: ['list_projects', 'get_design'] },
    },
    {
      id: 'projectName',
      title: 'Project Name',
      type: 'short-input',
      placeholder: 'Exact project name to find (optional)',
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'projectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'urn:adsk.workspace:prod.project:... (from List Projects)',
      condition: { field: 'operation', value: ['list_folders', 'list_items'] },
      required: { field: 'operation', value: 'list_folders' },
    },
    {
      id: 'folderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder: 'urn:adsk.wipprod:fs.folder:... (empty for the top level)',
      condition: { field: 'operation', value: ['list_folders', 'list_items'] },
    },
    {
      id: 'itemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'urn:adsk.wipprod:dm.lineage:... (from List Items)',
      condition: { field: 'operation', value: 'get_design' },
      required: { field: 'operation', value: 'get_design' },
    },
    {
      id: 'componentId',
      title: 'Component ID',
      type: 'short-input',
      placeholder: 'Root component ID (from Get Design)',
      condition: { field: 'operation', value: 'get_bom' },
    },
    {
      id: 'componentState',
      title: 'Component State',
      type: 'short-input',
      placeholder: "A row's toComponentState, to read that child's BOM",
      condition: { field: 'operation', value: 'get_bom' },
      mode: 'advanced',
    },
    {
      id: 'composition',
      title: 'Composition',
      type: 'dropdown',
      options: [
        { label: 'Working', id: 'WORKING' },
        { label: 'Released (Fusion Manage)', id: 'RELEASED' },
        { label: 'Pending (Fusion Manage)', id: 'PENDING' },
      ],
      value: () => 'WORKING',
      condition: { field: 'operation', value: 'get_bom' },
      mode: 'advanced',
    },
    {
      id: 'depth',
      title: 'Depth',
      type: 'short-input',
      placeholder: 'BOM: 1 (default) for direct children, 0 for the whole tree',
      condition: { field: 'operation', value: ['get_bom', 'get_assembly'] },
      mode: 'advanced',
    },
    {
      id: 'modelId',
      title: 'Model ID',
      type: 'short-input',
      placeholder: 'Root model ID (modelId from Get Design)',
      condition: { field: 'operation', value: MODEL_OPERATIONS },
      required: { field: 'operation', value: MODEL_OPERATIONS },
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for Calculation',
      type: 'switch',
      condition: { field: 'operation', value: 'get_physical_properties' },
      defaultValue: true,
    },
    {
      id: 'maxWaitSeconds',
      title: 'Max Wait (seconds)',
      type: 'short-input',
      placeholder: '0-300, default 60',
      condition: { field: 'operation', value: 'get_physical_properties' },
      mode: 'advanced',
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
          'Write a GraphQL query for the Autodesk Manufacturing Data Model v3 API (POST /mfg/v3/graphql/public). Root queries include hubs, projects(hubId), foldersByProject(projectId), itemsByFolder(hubId, folderId), item(hubId, itemId), model(modelId), component(componentId), and componentFromState(state). v3 has no componentVersion: go item -> ... on DesignItem { tipRootModel { id component { id } } }. Names are Property objects: select name { value }. Lists return { pagination { cursor pageSize } results { ... } }. Return ONLY the GraphQL document.',
        placeholder: 'Describe the data you want...',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'code',
      language: 'json',
      placeholder: '{\n  "modelId": "..."\n}',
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
      options: MFG_REGION_DROPDOWN_OPTIONS,
      value: () => '',
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'autodesk_manufacturing_data_model_list_hubs',
      'autodesk_manufacturing_data_model_list_projects',
      'autodesk_manufacturing_data_model_list_folders',
      'autodesk_manufacturing_data_model_list_items',
      'autodesk_manufacturing_data_model_get_design',
      'autodesk_manufacturing_data_model_get_bom',
      'autodesk_manufacturing_data_model_get_assembly',
      'autodesk_manufacturing_data_model_get_physical_properties',
      'autodesk_manufacturing_data_model_custom_query',
    ],
    config: {
      tool: (params) => `autodesk_manufacturing_data_model_${params.operation}`,
      params: (params) => ({
        limit: optionalNumber(params.limit),
        depth: optionalNumber(params.depth),
        maxWaitSeconds: optionalNumber(params.maxWaitSeconds),
        allRegions: params.allRegions === true || params.allRegions === 'true',
        waitForCompletion:
          params.waitForCompletion !== false && params.waitForCompletion !== 'false',
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk user connection' },
    region: { type: 'string', description: 'Hub region: US (default), IND, or DEU' },
    allRegions: { type: 'boolean', description: 'List hubs in every region' },
    hubId: { type: 'string', description: 'Hub ID' },
    projectName: { type: 'string', description: 'Exact project name filter' },
    projectId: { type: 'string', description: 'Project ID' },
    folderId: { type: 'string', description: 'Folder ID' },
    itemId: { type: 'string', description: 'Item ID' },
    componentId: { type: 'string', description: 'Component ID' },
    componentState: { type: 'string', description: 'Component state from a BOM row' },
    composition: { type: 'string', description: 'BOM composition' },
    depth: { type: 'number', description: 'BOM or assembly depth' },
    modelId: { type: 'string', description: 'Model ID' },
    waitForCompletion: { type: 'boolean', description: 'Wait for physical properties' },
    maxWaitSeconds: { type: 'number', description: 'Longest wait for physical properties' },
    query: { type: 'string', description: 'Custom GraphQL document' },
    variables: { type: 'json', description: 'Custom GraphQL variables' },
    limit: { type: 'number', description: 'Results per page' },
    cursor: { type: 'string', description: 'Pagination cursor' },
  },
  outputs: {
    hubs: {
      type: 'json',
      description: 'Hubs (id, name, region, hubDataVersion, dataManagementHubId)',
    },
    projects: {
      type: 'json',
      description:
        'Projects (id, name, isArchived, projectStatus, fusionWebUrl, dataManagementProjectId)',
    },
    folders: { type: 'json', description: 'Folders (id, name, path, objectCount, lastModifiedOn)' },
    items: {
      type: 'json',
      description:
        'Items (type, id, name, extensionType, mimeType, size, lastModifiedOn, tipRootModelId)',
    },
    type: { type: 'string', description: 'Item kind, e.g. DesignItem' },
    id: { type: 'string', description: 'Item ID' },
    name: { type: 'string', description: 'Item name' },
    extensionType: { type: 'string', description: 'Item extension type' },
    hubId: { type: 'string', description: 'Hub ID of the item' },
    hubName: { type: 'string', description: 'Hub name of the item' },
    projectId: { type: 'string', description: 'Project ID of the item' },
    projectName: { type: 'string', description: 'Project name of the item' },
    modelId: { type: 'string', description: 'Root model ID' },
    modelName: { type: 'string', description: 'Root model name' },
    componentId: { type: 'string', description: 'Root component ID' },
    componentName: { type: 'string', description: 'Root component name' },
    partNumber: { type: 'string', description: 'Root component part number' },
    component: {
      type: 'json',
      description: 'BOM component (id, name, partNumber, hasChildren, componentState)',
    },
    relations: {
      type: 'json',
      description:
        'BOM rows (id, sequenceNumber, quantity, quantityDisplay, toComponentState, toComponent) or assembly relations (id, createdOn, isDistributedDesign, toModelInstanceIndex, fromModelId, fromModelName, toModelId, toModelName)',
    },
    status: { type: 'string', description: 'Physical properties calculation status' },
    mass: { type: 'json', description: 'Mass (value, displayValue, unit)' },
    volume: { type: 'json', description: 'Volume (value, displayValue, unit)' },
    area: { type: 'json', description: 'Surface area (value, displayValue, unit)' },
    density: { type: 'json', description: 'Density (value, displayValue, unit)' },
    boundingBox: {
      type: 'json',
      description: 'Bounding box in cm (length, width, height; each value, displayValue)',
    },
    data: { type: 'json', description: 'Custom query data' },
    pointValue: { type: 'number', description: 'Rate-limit points the custom query cost' },
    nextCursor: { type: 'string', description: 'Cursor for the next page, or null' },
    pageSize: { type: 'number', description: 'Results in this page' },
  },
}
