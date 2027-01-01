import { toBooleanFromInput } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import type { NetlifyDeploysResponse, NetlifyListDeploysParams } from '@/tools/netlify/types'
import {
  DEPLOY_PROPERTIES,
  mapDeploy,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_PAGE_PARAMS,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyNextPage,
  netlifyPageQuery,
  netlifyUrl,
  NEXT_PAGE_OUTPUT,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListDeploysTool: ToolConfig<NetlifyListDeploysParams, NetlifyDeploysResponse> =
  {
    id: 'netlify_list_deploys',
    name: 'Netlify List Deploys',
    description:
      'List a Netlify site’s deploys, newest first, one page at a time, optionally filtered by state, branch, or production.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: {
      ...NETLIFY_AUTH_PARAMS,
      ...NETLIFY_SITE_ID_PARAM,
      state: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only return deploys in this state: new, pending_review, accepted, rejected, enqueued, building, uploading, uploaded, preparing, prepared, processing, processed, ready, error or retrying',
      },
      branch: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only return deploys of this Git branch',
      },
      production: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only return production deploys',
      },
      deployPreviews: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only return deploy previews',
      },
      latestPublished: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only return the latest published deploy',
      },
      ...NETLIFY_PAGE_PARAMS,
    },
    request: {
      url: (params) =>
        netlifyUrl(`/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/deploys`, {
          state: params.state?.trim(),
          branch: params.branch?.trim(),
          // Off means no filter, never the opposite filter
          production: toBooleanFromInput(params.production) === true ? true : undefined,
          'deploy-previews': toBooleanFromInput(params.deployPreviews) === true ? true : undefined,
          'latest-published':
            toBooleanFromInput(params.latestPublished) === true ? true : undefined,
          ...netlifyPageQuery(params),
        }),
      method: 'GET',
      headers: (params) => netlifyHeaders(params.accessToken),
    },
    transformResponse: async (response) => {
      const data = toArray(await response.json())
      return {
        success: true,
        output: { deploys: data.map(mapDeploy), nextPage: netlifyNextPage(response) },
      }
    },
    outputs: {
      deploys: {
        type: 'array',
        description: 'Deploys',
        items: { type: 'object', properties: DEPLOY_PROPERTIES },
      },
      nextPage: NEXT_PAGE_OUTPUT,
    },
  }
