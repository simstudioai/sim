import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeObjectTreeParams,
  AutodeskModelDerivativePropertiesResponse,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  AUTODESK_MD_MODEL_GUID_PARAM,
  AUTODESK_MD_URN_PARAM,
  METADATA_READ_PARAMS,
  metadataReadInput,
  OBJECT_PROPERTIES_ITEM,
} from '@/tools/autodesk_model_derivative/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskModelDerivativeGetPropertiesTool: InternalToolConfig<
  AutodeskModelDerivativeObjectTreeParams,
  AutodeskModelDerivativePropertiesResponse
> = {
  id: 'autodesk_model_derivative_get_properties',
  name: 'Autodesk Model Derivative Get Properties',
  description:
    'Get the properties of every object in a model view, or of one object. Results over 10 MB fail: for large models use Query Properties, which pages through the objects.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    modelGuid: AUTODESK_MD_MODEL_GUID_PARAM,
    ...METADATA_READ_PARAMS,
    objectId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Return only this object’s properties',
    },
    derivativeFormat: AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  },

  operation: {
    input: (params) => metadataReadInput(params),
  },

  outputs: {
    collection: {
      type: 'array',
      description: 'Objects and their properties, ordered by object ID',
      items: OBJECT_PROPERTIES_ITEM,
    },
  },
}
