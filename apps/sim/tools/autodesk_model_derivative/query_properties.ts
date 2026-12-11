import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeQueryPropertiesParams,
  AutodeskModelDerivativeQueryPropertiesResponse,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  AUTODESK_MD_MODEL_GUID_PARAM,
  AUTODESK_MD_URN_PARAM,
  OBJECT_PROPERTIES_ITEM,
} from '@/tools/autodesk_model_derivative/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskModelDerivativeQueryPropertiesTool: InternalToolConfig<
  AutodeskModelDerivativeQueryPropertiesParams,
  AutodeskModelDerivativeQueryPropertiesResponse
> = {
  id: 'autodesk_model_derivative_query_properties',
  name: 'Autodesk Model Derivative Query Properties',
  description:
    'Find objects in a model view by ID, name, or property value and return chosen properties, one page at a time. Suited to large models.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    modelGuid: AUTODESK_MD_MODEL_GUID_PARAM,
    query: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'One operator with [path, value...]: {"$in": ["objectid", 1, 2]}, {"$in": ["externalId", "id1"]}, {"$eq": ["name", "Wall"]}, {"$prefix": ["name", "Floor"]}, {"$contains": ["properties.Materials and Finishes.Structural Material", "Concrete"]}, {"$between": ["properties.Dimensions.Width", 0.5, 1]}, {"$le": [...]}, {"$ge": [...]}. Numeric comparisons use metric base units (meters)',
    },
    fields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Fields to return, e.g. ["objectid", "name", "externalId", "properties.Dimensions.*", "properties.*.Area"]. Defaults to every field',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results to skip: the nextOffset of the previous page (default 0)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, 1-1000 (default 20)',
    },
    payload: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        '"text" (default) for display values, or "unit" for numeric properties only, formatted as ##value{unit}[precision]{systemUnit}',
    },
    derivativeFormat: AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      region: params.region,
      credentialRegion: params.credentialRegion,
      urn: params.urn,
      modelGuid: params.modelGuid,
      query: params.query,
      fields: params.fields,
      offset: params.offset,
      limit: params.limit,
      payload: params.payload,
      derivativeFormat: params.derivativeFormat,
    }),
  },

  outputs: {
    collection: {
      type: 'array',
      description: 'Matching objects with the requested properties',
      items: OBJECT_PROPERTIES_ITEM,
    },
    pagination: {
      type: 'object',
      description: 'Page position reported by Autodesk',
      properties: {
        limit: { type: 'number', description: 'Page size', nullable: true },
        offset: { type: 'number', description: 'Results skipped', nullable: true },
        totalResults: { type: 'number', description: 'Total matching objects', nullable: true },
      },
    },
    nextOffset: {
      type: 'number',
      description: 'Offset of the next page, or null on the last page',
      nullable: true,
    },
  },
}
