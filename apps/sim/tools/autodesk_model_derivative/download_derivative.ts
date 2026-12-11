import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeDownloadParams,
  AutodeskModelDerivativeFileResponse,
} from '@/tools/autodesk_model_derivative/types'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
} from '@/tools/autodesk_model_derivative/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskModelDerivativeDownloadDerivativeTool: InternalToolConfig<
  AutodeskModelDerivativeDownloadParams,
  AutodeskModelDerivativeFileResponse
> = {
  id: 'autodesk_model_derivative_download_derivative',
  name: 'Autodesk Model Derivative Download Derivative',
  description:
    'Download one derivative file (up to 100 MB), such as an OBJ, STL, STEP, IFC, PDF sheet, or property database, as a file. SVF2 viewable geometry has no derivative URN, so it cannot be downloaded.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: AUTODESK_MD_URN_PARAM,
    derivativeUrn: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Derivative URN: the urn of a manifest resource (e.g., "urn:adsk.viewing:fs.file:<urn>/output/geometry/model.obj"). An OBJ export lists a .obj and a .mtl resource (both outputType obj, role OBJ): pick the one whose name ends in .obj for the mesh',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'File name for the download (defaults to the derivative’s own name)',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      region: params.region,
      credentialRegion: params.credentialRegion,
      urn: params.urn,
      derivativeUrn: params.derivativeUrn,
      fileName: params.fileName,
    }),
  },

  outputs: {
    file: { type: 'file', description: 'Downloaded derivative stored in execution files' },
  },
}
