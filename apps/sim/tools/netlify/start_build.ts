import { toBooleanFromInput } from '@sim/utils/coerce'
import type { NetlifyBuildResponse, NetlifyStartBuildParams } from '@/tools/netlify/types'
import {
  BUILD_PROPERTIES,
  mapBuild,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
  optionalInteger,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyStartBuildTool: ToolConfig<NetlifyStartBuildParams, NetlifyBuildResponse> = {
  id: 'netlify_start_build',
  name: 'Netlify Start Build',
  description:
    'Start a build of a site from its linked Git repository. With no branch it is a production deploy; another branch makes a branch deploy, and a pull request number makes a deploy preview. The build may wait for free build capacity.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_SITE_ID_PARAM,
    branch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Branch to build; omit for a production deploy',
    },
    commitSha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Commit SHA to build; defaults to the head of the branch or pull request',
    },
    reviewId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pull or merge request number to build as a deploy preview',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title of the build',
    },
    clearCache: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Clear the build cache before building',
    },
    draft: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Create a draft deploy that is never published',
    },
    image: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Build image tag to use',
    },
    templateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Build template to use',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/builds`, {
        branch: params.branch?.trim(),
        commit_sha: params.commitSha?.trim(),
        review_id: optionalInteger(params.reviewId, 'reviewId', 1),
        title: params.title?.trim(),
        clear_cache: toBooleanFromInput(params.clearCache),
        draft: toBooleanFromInput(params.draft),
        image: params.image?.trim(),
        template_id: params.templateId?.trim(),
      }),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { build: mapBuild(data) } }
  },
  outputs: {
    build: { type: 'json', description: 'Started build', properties: BUILD_PROPERTIES },
  },
}
