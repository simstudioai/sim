import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeObjectTreeParams,
  AutodeskModelDerivativeObjectTreeResponse,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  AUTODESK_MD_MODEL_GUID_PARAM,
  AUTODESK_MD_URN_PARAM,
  METADATA_READ_PARAMS,
  metadataReadInput,
} from '@/tools/autodesk_model_derivative/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskModelDerivativeGetObjectTreeTool: InternalToolConfig<
  AutodeskModelDerivativeObjectTreeParams,
  AutodeskModelDerivativeObjectTreeResponse
> = {
  id: 'autodesk_model_derivative_get_object_tree',
  name: 'Autodesk Model Derivative Get Object Tree',
  description:
    'Get the object hierarchy (object IDs and names) of a model view, or the direct children of one object. Waits while Autodesk is still extracting the data. Results over 10 MB fail: for a large model, read one object’s children at a time.',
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
      description: 'Return only the direct children of this object ID (one level)',
    },
    derivativeFormat: AUTODESK_MD_DERIVATIVE_FORMAT_PARAM,
  },

  operation: {
    input: (params) => metadataReadInput(params),
  },

  outputs: {
    objects: {
      type: 'json',
      description:
        'Object tree: an array of { objectid, name, objects? } nodes, where objects holds the children',
    },
  },
}
