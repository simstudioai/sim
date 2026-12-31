import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskModelDerivativeSpecifyReferencesParams,
  AutodeskModelDerivativeSpecifyReferencesResponse,
} from '@/tools/autodesk_model_derivative/types'
import { toRawApsUrn } from '@/tools/autodesk_model_derivative/urn'
import {
  AUTODESK_MD_AUTH_PARAMS,
  AUTODESK_MD_URN_PARAM,
  designPath,
  modelDerivativeHeaders,
  readOptionalJson,
} from '@/tools/autodesk_model_derivative/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

function requiredText(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error(`${label} is required`)
  return text
}

/** The `references` array of a `SpecifyReferencesPayload`, from JSON or an array. */
function referencesOf(value: unknown) {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('References must be valid JSON')
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(
      'References must be a non-empty array of {"urn", "relativePath", "filename"} objects'
    )
  }
  return parsed.map((entry, index) => {
    if (!isRecordLike(entry)) throw new Error(`Reference ${index + 1} must be an object`)
    const filename = requiredText(entry.filename, `Reference ${index + 1} filename`)
    const relativePath = typeof entry.relativePath === 'string' ? entry.relativePath.trim() : ''
    if (entry.metadata !== undefined && !isRecordLike(entry.metadata)) {
      throw new Error(`Reference ${index + 1} metadata must be a JSON object`)
    }
    return {
      urn: toRawApsUrn(requiredText(entry.urn, `Reference ${index + 1} urn`)),
      relativePath: relativePath || filename,
      filename,
      ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
    }
  })
}

export const autodeskModelDerivativeSpecifyReferencesTool: ToolConfig<
  AutodeskModelDerivativeSpecifyReferencesParams,
  AutodeskModelDerivativeSpecifyReferencesResponse
> = {
  id: 'autodesk_model_derivative_specify_references',
  name: 'Autodesk Model Derivative Specify References',
  description:
    'Register the files a multi-file design references (e.g., the parts of an Inventor assembly uploaded to OSS one by one), so a translation run with Resolve Registered References can find them. The design and its references must be in the same region.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_OAUTH,

  params: {
    ...AUTODESK_MD_AUTH_PARAMS,
    urn: {
      ...AUTODESK_MD_URN_PARAM,
      description:
        'The top-level design: its OSS object ID (urn:adsk.objects:os.object:<bucketKey>/<objectKey>) or the base64 encoding of it',
    },
    filename: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'File name of the top-level design (e.g., "scissors.iam")',
    },
    references: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Referenced files: [{"urn": "urn:adsk.objects:os.object:<bucketKey>/<objectKey>", "relativePath": "Components/blade.ipt", "filename": "blade.ipt", "metadata": {}}]. relativePath is relative to the top-level design and defaults to the file name (same folder); metadata is optional',
    },
  },

  request: {
    url: (params) => designPath(params.urn, '/references'),
    method: 'POST',
    headers: (params) => modelDerivativeHeaders(params, { 'Content-Type': 'application/json' }),
    body: (params) => ({
      urn: toRawApsUrn(params.urn),
      filename: requiredText(params.filename, 'File name'),
      references: referencesOf(params.references),
    }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await readOptionalJson(response)
    return {
      success: true,
      output: { result: toStringOrNull(data.result), urn: toStringOrNull(data.urn) },
    }
  },

  outputs: {
    result: {
      type: 'string',
      description: 'Result reported by Autodesk ("success")',
      nullable: true,
    },
    urn: {
      type: 'string',
      description: 'URN of the top-level design, when Autodesk returns it',
      nullable: true,
    },
  },
}
