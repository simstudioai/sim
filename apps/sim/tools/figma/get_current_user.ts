import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaAuthParams, FigmaGetCurrentUserResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'

export const figmaGetCurrentUserTool: ToolConfig<FigmaAuthParams, FigmaGetCurrentUserResponse> = {
  id: 'figma_get_current_user',
  name: 'Figma Get Current User',
  description:
    'Read the Figma user the connected personal access token belongs to. Plan access tokens cannot use this.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: { ...FIGMA_AUTH_PARAMS },
  request: {
    ...FIGMA_READ,
    url: () => figmaUrl('/v1/me'),
  },
  transformResponse: async (response) => {
    const user = toRecord(await response.json())
    return {
      success: true,
      output: {
        id: toStringOrNull(user.id),
        handle: toStringOrNull(user.handle),
        imgUrl: toStringOrNull(user.img_url),
        email: toStringOrNull(user.email),
      },
    }
  },
  outputs: {
    id: { type: 'string', description: 'User ID' },
    handle: { type: 'string', description: 'Name of the user' },
    imgUrl: { type: 'string', description: "URL of the user's profile image" },
    email: { type: 'string', description: "The user's email address" },
  },
}
