import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, parseOptionalBooleanInput, toolCallArg } from '@/blocks/utils'
import { AUTODESK_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'
import { getTrigger } from '@/triggers'

const URN_OPERATIONS = [
  'translate',
  'get_manifest',
  'delete_manifest',
  'list_model_views',
  'get_object_tree',
  'get_properties',
  'query_properties',
  'get_thumbnail',
  'check_derivative',
  'download_derivative',
  'specify_references',
]
const MODEL_VIEW_OPERATIONS = ['get_object_tree', 'get_properties', 'query_properties']
const METADATA_READ_OPERATIONS = ['get_object_tree', 'get_properties']
const DERIVATIVE_FORMAT_OPERATIONS = ['translate', ...MODEL_VIEW_OPERATIONS]
const DERIVATIVE_URN_OPERATIONS = ['check_derivative', 'download_derivative']

/** Shows a translate-only field for the listed output formats. */
function forOutputTypes(types: string[]) {
  return { field: 'operation', value: 'translate', and: { field: 'outputType', value: types } }
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export const AutodeskModelDerivativeBlock: BlockConfig = {
  type: 'autodesk_model_derivative',
  name: 'Autodesk Model Derivative',
  description: 'Translate CAD and BIM designs and read their model data',
  longDescription:
    'Use the Autodesk Platform Services Model Derivative API to translate 2D and 3D designs (Revit, IFC, DWG, Inventor, Navisworks, and 60+ other formats) into viewer-ready SVF2/SVF derivatives or into thumbnail, OBJ, STL, STEP, IGES, IFC, and DWG exports, optionally waiting for the job to finish. Register the referenced files of a multi-file design, check translation status from the manifest, list model views, read the object tree and every object property, query properties by ID, name, or value with pagination, check a derivative’s size, download a thumbnail or any derivative file, and delete derivatives. Translations are rated: beyond the monthly free tier each job consumes Autodesk Flex tokens, and other calls count toward basic interactions. Takes either a Model Derivative URN or a raw OSS object ID, and works with a user connection or an app-only credential.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_model_derivative',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Model Derivative',
    sentences: {
      byOperation: {
        translate: [
          { text: 'Translate', field: 'urn', core: true },
          { text: 'to', field: 'outputType', core: true },
        ],
        get_manifest: [{ text: 'Read translation status of', field: 'urn', core: true }],
        delete_manifest: [{ text: 'Delete all derivatives of', field: 'urn', core: true }],
        list_model_views: [{ text: 'List model views of', field: 'urn', core: true }],
        get_object_tree: [
          { text: 'Read object tree of view', field: 'modelGuid', core: true },
          { text: 'in', field: 'urn' },
        ],
        get_properties: [
          { text: 'Read all properties of view', field: 'modelGuid', core: true },
          { text: 'in', field: 'urn' },
        ],
        query_properties: [
          { text: 'Query properties in view', field: 'modelGuid', core: true },
          { text: 'matching', field: 'query' },
        ],
        get_thumbnail: [
          { text: 'Download thumbnail of', field: 'urn', core: true },
          { text: 'at', field: 'width' },
        ],
        check_derivative: [
          { text: 'Check size of derivative', field: 'derivativeUrn', core: true },
        ],
        download_derivative: [{ text: 'Download derivative', field: 'derivativeUrn', core: true }],
        specify_references: [
          { text: 'Register references of', field: 'urn', core: true },
          { text: 'from', field: 'references' },
        ],
        list_formats: ['List supported translation formats'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Get Manifest', id: 'get_manifest' },
        { label: 'Translate', id: 'translate' },
        { label: 'List Model Views', id: 'list_model_views' },
        { label: 'Get Object Tree', id: 'get_object_tree' },
        { label: 'Get Properties', id: 'get_properties' },
        { label: 'Query Properties', id: 'query_properties' },
        { label: 'Get Thumbnail', id: 'get_thumbnail' },
        { label: 'Check Derivative', id: 'check_derivative' },
        { label: 'Download Derivative', id: 'download_derivative' },
        { label: 'Specify References', id: 'specify_references' },
        { label: 'Delete Manifest', id: 'delete_manifest' },
        { label: 'List Supported Formats', id: 'list_formats' },
      ],
      value: () => 'get_manifest',
    },
    {
      id: 'credential',
      title: 'Autodesk Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'autodesk',
      credentialKind: 'any',
      requiredScopes: getDefaultToolScopesForProvider('autodesk'),
      placeholder: 'Select Autodesk account',
      required: true,
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: AUTODESK_REGION_DROPDOWN_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: URN_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'urn',
      title: 'Design URN',
      type: 'short-input',
      placeholder: 'Base64 URN or urn:adsk.objects:os.object:<bucket>/<object>',
      condition: { field: 'operation', value: URN_OPERATIONS },
      required: { field: 'operation', value: URN_OPERATIONS },
    },
    {
      id: 'topFilename',
      title: 'Top-Level File Name',
      type: 'short-input',
      placeholder: 'e.g., scissors.iam',
      condition: { field: 'operation', value: 'specify_references' },
      required: { field: 'operation', value: 'specify_references' },
    },
    {
      id: 'references',
      title: 'Referenced Files',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"urn": "urn:adsk.objects:os.object:<bucket>/blade.ipt", "relativePath": "Components/blade.ipt", "filename": "blade.ipt"}]',
      condition: { field: 'operation', value: 'specify_references' },
      required: { field: 'operation', value: 'specify_references' },
    },
    {
      id: 'outputType',
      title: 'Output Format',
      type: 'dropdown',
      options: [
        { label: 'SVF2 (default)', id: '' },
        { label: 'SVF2 (viewer)', id: 'svf2' },
        { label: 'SVF (legacy viewer)', id: 'svf' },
        { label: 'Thumbnail', id: 'thumbnail' },
        { label: 'OBJ', id: 'obj' },
        { label: 'STL', id: 'stl' },
        { label: 'STEP', id: 'step' },
        { label: 'IGES', id: 'iges' },
        { label: 'IFC', id: 'ifc' },
        { label: 'DWG', id: 'dwg' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'translate' },
      tooltip:
        'OBJ, STL, STEP, and IGES need a mechanical CAD source (Inventor, Fusion, …), IFC needs Revit, and DWG needs Revit or Fusion; List Supported Formats has the full map. Each translation beyond the monthly free tier consumes Autodesk Flex tokens.',
    },
    {
      id: 'views',
      title: 'Views',
      type: 'dropdown',
      options: [
        { label: 'Default (2D and 3D)', id: '' },
        { label: '2D and 3D', id: '2d,3d' },
        { label: '3D only', id: '3d' },
        { label: '2D only', id: '2d' },
      ],
      value: () => '',
      condition: forOutputTypes(['', 'svf2', 'svf']),
    },
    {
      id: 'thumbnailSize',
      title: 'Thumbnail Size',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: '100 px', id: '100' },
        { label: '200 px', id: '200' },
        { label: '400 px', id: '400' },
      ],
      value: () => '',
      condition: forOutputTypes(['thumbnail']),
    },
    {
      id: 'stlFormat',
      title: 'STL Encoding',
      type: 'dropdown',
      options: [
        { label: 'Default (binary)', id: '' },
        { label: 'Binary', id: 'binary' },
        { label: 'ASCII', id: 'ascii' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl']),
    },
    {
      id: 'exportColor',
      title: 'Export Color',
      type: 'dropdown',
      options: [
        { label: 'Default (include color)', id: '' },
        { label: 'Include color', id: 'true' },
        { label: 'No color', id: 'false' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl']),
      mode: 'advanced',
    },
    {
      id: 'exportFileStructure',
      title: 'File Structure',
      type: 'dropdown',
      options: [
        { label: 'Default (single file)', id: '' },
        { label: 'Single file', id: 'single' },
        { label: 'One file per body', id: 'multiple' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl', 'obj']),
      mode: 'advanced',
    },
    {
      id: 'unit',
      title: 'Unit',
      type: 'dropdown',
      options: [
        { label: 'Source unit', id: '' },
        { label: 'Meter', id: 'meter' },
        { label: 'Decimeter', id: 'decimeter' },
        { label: 'Centimeter', id: 'centimeter' },
        { label: 'Millimeter', id: 'millimeter' },
        { label: 'Micrometer', id: 'micrometer' },
        { label: 'Nanometer', id: 'nanometer' },
        { label: 'Yard', id: 'yard' },
        { label: 'Foot', id: 'foot' },
        { label: 'Inch', id: 'inch' },
        { label: 'Mil', id: 'mil' },
        { label: 'Microinch', id: 'microinch' },
      ],
      value: () => '',
      condition: forOutputTypes(['obj']),
    },
    {
      id: 'objModelGuid',
      title: 'Model View GUID',
      type: 'short-input',
      placeholder: 'Export part of the model: view GUID from List Model Views',
      condition: forOutputTypes(['obj']),
      mode: 'advanced',
    },
    {
      id: 'objectIds',
      title: 'Object IDs',
      type: 'short-input',
      placeholder: 'e.g., [4, 5] ([-1] for the whole model)',
      condition: forOutputTypes(['obj']),
      mode: 'advanced',
    },
    {
      id: 'applicationProtocol',
      title: 'STEP Protocol',
      type: 'dropdown',
      options: [
        { label: 'Default (AP 214)', id: '' },
        { label: 'AP 214', id: '214' },
        { label: 'AP 203', id: '203' },
        { label: 'AP 242', id: '242' },
      ],
      value: () => '',
      condition: forOutputTypes(['step']),
    },
    {
      id: 'tolerance',
      title: 'Tolerance',
      type: 'short-input',
      placeholder: '0-1 (default 0.001)',
      condition: forOutputTypes(['step', 'iges']),
      mode: 'advanced',
    },
    {
      id: 'surfaceType',
      title: 'Surface Type',
      type: 'dropdown',
      options: [
        { label: 'Default (bounded)', id: '' },
        { label: 'Bounded', id: 'bounded' },
        { label: 'Trimmed', id: 'trimmed' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'sheetType',
      title: 'Sheet Type',
      type: 'dropdown',
      options: [
        { label: 'Default (surface)', id: '' },
        { label: 'Surface', id: 'surface' },
        { label: 'Open', id: 'open' },
        { label: 'Shell', id: 'shell' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'solidType',
      title: 'Solid Type',
      type: 'dropdown',
      options: [
        { label: 'Default (solid)', id: '' },
        { label: 'Solid', id: 'solid' },
        { label: 'Surface', id: 'surface' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'exportSettingName',
      title: 'Export Setting',
      type: 'short-input',
      placeholder: 'Name of an export setting saved in the Revit file',
      condition: forOutputTypes(['ifc', 'dwg']),
      mode: 'advanced',
    },
    {
      id: 'advancedOptions',
      title: 'Advanced Options',
      type: 'code',
      language: 'json',
      placeholder: '{"generateMasterViews": true}',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'rootFilename',
      title: 'Root File in Zip',
      type: 'short-input',
      placeholder: 'For a zip source, e.g., Assemblies/Main.iam',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'checkReferences',
      title: 'Resolve Registered References',
      type: 'switch',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'force',
      title: 'Replace Existing Derivatives',
      type: 'switch',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'webhookWorkflow',
      title: 'Webhook Workflow ID',
      type: 'short-input',
      placeholder: 'Workflow ID of an APS webhook to notify',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'webhookWorkflowAttribute',
      title: 'Webhook Attributes',
      type: 'code',
      language: 'json',
      placeholder: '{"projectId": "1234"}',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for Completion',
      type: 'switch',
      defaultValue: false,
      condition: { field: 'operation', value: 'translate' },
    },
    {
      id: 'modelGuid',
      title: 'Model View GUID',
      type: 'short-input',
      placeholder: 'View GUID from List Model Views',
      condition: { field: 'operation', value: MODEL_VIEW_OPERATIONS },
      required: { field: 'operation', value: MODEL_VIEW_OPERATIONS },
    },
    {
      id: 'query',
      title: 'Query',
      type: 'code',
      language: 'json',
      placeholder: '{"$prefix": ["name", "Wall"]}',
      condition: { field: 'operation', value: 'query_properties' },
      required: { field: 'operation', value: 'query_properties' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an Autodesk Model Derivative properties query as a JSON object with exactly one operator, based on the user's description.
Operators (the first array element is the attribute or property path):
- {"$in": ["objectid", 1, 2]} or {"$in": ["externalId", "id1", "id2"]}: match ids
- {"$eq": ["name", "Basic Wall"]} or {"$eq": ["properties.Dimensions.Width", 0.6]}: exact match
- {"$prefix": ["name", "Floor"]}: name starts with
- {"$contains": ["properties.Materials and Finishes.Structural Material", "Concrete"]}: contains words
- {"$between": ["properties.Dimensions.Area", 1, 10]}, {"$le": [...]}, {"$ge": [...]}: numeric ranges in metric base units (meters)

Return ONLY the JSON object - no explanations or markdown formatting.`,
      },
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'objectid, name, externalId, properties.Dimensions.*',
      condition: { field: 'operation', value: 'query_properties' },
    },
    {
      id: 'payload',
      title: 'Values',
      type: 'dropdown',
      options: [
        { label: 'Default (display text)', id: '' },
        { label: 'Display text', id: 'text' },
        { label: 'Numbers with units', id: 'unit' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'query_properties' },
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'nextOffset from the previous page (default 0)',
      condition: { field: 'operation', value: 'query_properties' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Page Size',
      type: 'short-input',
      placeholder: '1-1000 (default 20)',
      condition: { field: 'operation', value: 'query_properties' },
      mode: 'advanced',
    },
    {
      id: 'objectId',
      title: 'Object ID',
      type: 'short-input',
      placeholder: 'Limit to one object, e.g., 42',
      condition: { field: 'operation', value: METADATA_READ_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'forceReparse',
      title: 'Reparse Property Data',
      type: 'switch',
      condition: { field: 'operation', value: METADATA_READ_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'derivativeFormat',
      title: 'Derivative Format',
      type: 'dropdown',
      options: [
        { label: 'Latest', id: 'latest' },
        { label: 'Fallback (legacy BIM 360 SVF)', id: 'fallback' },
      ],
      value: () => 'latest',
      condition: { field: 'operation', value: DERIVATIVE_FORMAT_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'width',
      title: 'Size',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: '100 px', id: '100' },
        { label: '200 px', id: '200' },
        { label: '400 px', id: '400' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_thumbnail' },
    },
    {
      id: 'derivativeUrn',
      title: 'Derivative URN',
      type: 'short-input',
      placeholder: 'urn:adsk.viewing:fs.file:... from the manifest resources',
      condition: { field: 'operation', value: DERIVATIVE_URN_OPERATIONS },
      required: { field: 'operation', value: DERIVATIVE_URN_OPERATIONS },
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Defaults to the derivative name',
      condition: { field: 'operation', value: 'download_derivative' },
      mode: 'advanced',
    },
    ...getTrigger('autodesk_model_derivative_translation_finished').subBlocks,
    ...getTrigger('autodesk_model_derivative_translation_updated').subBlocks,
  ],
  tools: {
    access: [
      'autodesk_model_derivative_translate',
      'autodesk_model_derivative_get_manifest',
      'autodesk_model_derivative_list_model_views',
      'autodesk_model_derivative_get_object_tree',
      'autodesk_model_derivative_get_properties',
      'autodesk_model_derivative_query_properties',
      'autodesk_model_derivative_get_thumbnail',
      'autodesk_model_derivative_check_derivative',
      'autodesk_model_derivative_download_derivative',
      'autodesk_model_derivative_specify_references',
      'autodesk_model_derivative_delete_manifest',
      'autodesk_model_derivative_list_formats',
    ],
    config: {
      tool: (params) => `autodesk_model_derivative_${params.operation}`,
      params: (params, context?: BlockToolParamsContext) => {
        const operation = mapperOperation(params, context)
        const isTranslate = operation === 'translate'
        return {
          region: optionalString(params.region),
          modelGuid: isTranslate
            ? (optionalString(params.objModelGuid) ??
              toolCallArg(context, optionalString(params.modelGuid)))
            : optionalString(params.modelGuid),
          objectIds: params.objectIds === '' ? undefined : params.objectIds,
          thumbnailSize: optionalNumber(params.thumbnailSize),
          exportColor: parseOptionalBooleanInput(params.exportColor),
          tolerance: optionalNumber(params.tolerance),
          unit: optionalString(params.unit),
          exportSettingName: optionalString(params.exportSettingName),
          rootFilename: optionalString(params.rootFilename),
          webhookWorkflow: optionalString(params.webhookWorkflow),
          objectId: optionalNumber(params.objectId),
          offset: optionalNumber(params.offset),
          limit: optionalNumber(params.limit),
          width: optionalNumber(params.width),
          fileName: optionalString(params.fileName),
          filename:
            operation === 'specify_references'
              ? (optionalString(params.topFilename) ??
                toolCallArg(context, optionalString(params.filename)))
              : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk credential' },
    region: { type: 'string', description: 'Data center region (blank: connection default)' },
    urn: { type: 'string', description: 'Design URN or raw OSS object ID' },
    outputType: { type: 'string', description: 'Translation output format' },
    views: { type: 'string', description: 'SVF/SVF2 views: 2d,3d, 3d, or 2d' },
    thumbnailSize: { type: 'number', description: 'Thumbnail size for a thumbnail translation' },
    stlFormat: { type: 'string', description: 'STL encoding' },
    exportColor: { type: 'string', description: 'Include color in STL: true or false' },
    exportFileStructure: { type: 'string', description: 'STL/OBJ single or multiple files' },
    unit: { type: 'string', description: 'OBJ unit' },
    objModelGuid: { type: 'string', description: 'OBJ partial export: model view GUID' },
    objectIds: { type: 'json', description: 'OBJ partial export: object IDs' },
    applicationProtocol: { type: 'string', description: 'STEP application protocol' },
    tolerance: { type: 'number', description: 'STEP/IGES tolerance' },
    surfaceType: { type: 'string', description: 'IGES surface type' },
    sheetType: { type: 'string', description: 'IGES sheet type' },
    solidType: { type: 'string', description: 'IGES solid type' },
    exportSettingName: { type: 'string', description: 'IFC/DWG export setting name' },
    advancedOptions: { type: 'json', description: 'Extra advanced format options' },
    rootFilename: { type: 'string', description: 'Top-level model inside a zip source' },
    checkReferences: { type: 'boolean', description: 'Resolve registered references' },
    force: { type: 'boolean', description: 'Replace existing derivatives' },
    webhookWorkflow: { type: 'string', description: 'Webhook workflow ID' },
    webhookWorkflowAttribute: { type: 'json', description: 'Webhook workflow attributes' },
    waitForCompletion: { type: 'boolean', description: 'Wait for the translation to finish' },
    modelGuid: { type: 'string', description: 'Model view GUID' },
    query: { type: 'json', description: 'Property query with one operator' },
    fields: { type: 'string', description: 'Fields to return from a property query' },
    payload: { type: 'string', description: 'Property value format: text or unit' },
    offset: { type: 'number', description: 'Query results to skip' },
    limit: { type: 'number', description: 'Query page size' },
    objectId: { type: 'number', description: 'Object ID to limit a read to' },
    forceReparse: { type: 'boolean', description: 'Reparse property data' },
    derivativeFormat: { type: 'string', description: 'latest or fallback derivatives' },
    width: { type: 'number', description: 'Thumbnail size' },
    derivativeUrn: { type: 'string', description: 'Derivative URN to check or download' },
    topFilename: { type: 'string', description: 'File name of the top-level design' },
    references: { type: 'json', description: 'Referenced files of a multi-file design' },
    fileName: { type: 'string', description: 'File name for a download' },
  },
  outputs: {
    urn: {
      type: 'string',
      description: 'URN of the source design',
      condition: {
        field: 'operation',
        value: ['translate', 'get_manifest', 'delete_manifest', 'specify_references'],
      },
    },
    result: {
      type: 'string',
      description: 'Result reported by Autodesk',
      condition: {
        field: 'operation',
        value: ['translate', 'delete_manifest', 'specify_references'],
      },
    },
    acceptedJobs: {
      type: 'json',
      description: 'Output section Autodesk accepted for the job',
      condition: { field: 'operation', value: 'translate' },
    },
    registerKeys: {
      type: 'array',
      description: 'Registration keys returned for the job',
      condition: { field: 'operation', value: 'translate' },
    },
    alreadyTranslated: {
      type: 'boolean',
      description: 'True when the derivatives already existed',
      condition: { field: 'operation', value: 'translate' },
    },
    manifest: {
      type: 'json',
      description: 'Final manifest when Wait for Completion is on (status, progress, derivatives)',
      condition: { field: 'operation', value: 'translate' },
    },
    status: {
      type: 'string',
      description: 'Translation status: pending, inprogress, success, failed, or timeout',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    progress: {
      type: 'string',
      description: 'Translation progress (e.g., "50% complete" or "complete")',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    hasThumbnail: {
      type: 'boolean',
      description: 'Whether a thumbnail is available',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    region: {
      type: 'string',
      description: 'Data center the derivatives are stored in',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    version: {
      type: 'string',
      description: 'Manifest version',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    derivatives: {
      type: 'array',
      description: 'One entry per output format (outputType, status, progress, messages)',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    resources: {
      type: 'array',
      description:
        'Every derivative resource with a URN (guid, type, role, mime, name, urn, status, outputType, resolution, viewableID)',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    views: {
      type: 'array',
      description: 'Model views (name, guid, role, isMasterView)',
      condition: { field: 'operation', value: 'list_model_views' },
    },
    objects: {
      type: 'json',
      description: 'Object tree of { objectid, name, objects? } nodes',
      condition: { field: 'operation', value: 'get_object_tree' },
    },
    collection: {
      type: 'array',
      description: 'Objects with their properties (objectid, name, externalId, properties)',
      condition: { field: 'operation', value: ['get_properties', 'query_properties'] },
    },
    pagination: {
      type: 'json',
      description: 'Query page position (limit, offset, totalResults)',
      condition: { field: 'operation', value: 'query_properties' },
    },
    nextOffset: {
      type: 'number',
      description: 'Offset of the next query page, or null on the last page',
      condition: { field: 'operation', value: 'query_properties' },
    },
    ready: {
      type: 'boolean',
      description: 'False while Autodesk is still processing the derivative',
      condition: { field: 'operation', value: 'check_derivative' },
    },
    size: {
      type: 'number',
      description: 'Size of the derivative in bytes, when ready',
      condition: { field: 'operation', value: 'check_derivative' },
    },
    file: {
      type: 'file',
      description: 'Downloaded thumbnail or derivative file',
      condition: { field: 'operation', value: ['get_thumbnail', 'download_derivative'] },
    },
    formats: {
      type: 'json',
      description: 'Map of output format to accepted source extensions',
      condition: { field: 'operation', value: 'list_formats' },
    },
  },
  triggers: {
    enabled: true,
    available: [
      'autodesk_model_derivative_translation_finished',
      'autodesk_model_derivative_translation_updated',
    ],
  },
}
