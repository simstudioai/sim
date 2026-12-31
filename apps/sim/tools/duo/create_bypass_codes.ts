import { toBooleanFromInput } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoCreateBypassCodesParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoInteger, readDuoResponse } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoCreateBypassCodesTool: ToolConfig<DuoCreateBypassCodesParams, ToolResponse> = {
  id: 'duo_create_bypass_codes',
  name: 'Duo Create Bypass Codes',
  description:
    'Create codes that let a user sign in without their phone. Each code is as good as their MFA, so send it straight to the person. By default makes one code that works once within an hour and keeps existing codes.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo user ID, starting with DU',
    },
    count: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many codes, 1 to 10 (default: 1)',
    },
    validSecs: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Seconds the codes work (default: 3600)',
    },
    reuseCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many times each code works (default: 1)',
    },
    replaceExisting: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Delete the user's existing codes first (default: false)",
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/bypass_codes`,
    body: {
      count: String(duoInteger(params.count, 'Count', { min: 1, max: 10 }) ?? 1),
      valid_secs: String(duoInteger(params.validSecs, 'Valid seconds', { min: 1 }) ?? 3600),
      reuse_count: String(duoInteger(params.reuseCount, 'Uses per code', { min: 1 }) ?? 1),
      preserve_existing: toBooleanFromInput(params.replaceExisting) !== true,
    },
  })),
  transformResponse: async (response) => {
    const answer = await readDuoResponse(response)
    if (!Array.isArray(answer) || !answer.every((code) => typeof code === 'string')) {
      throw new Error('Duo returned an unexpected response')
    }
    return { success: true, output: { codes: answer.map((secret: string) => ({ secret })) } }
  },
  outputs: {
    codes: {
      type: 'array',
      description:
        'The new codes. Hidden in run logs, but readable by later blocks and by an agent',
      items: {
        type: 'object',
        properties: { secret: { type: 'string', description: 'A bypass code' } },
      },
    },
  },
}
