import { githubRefPath, githubRepoPath } from '@/tools/github/request-path'
import { toUserSummary } from '@/tools/github/resources'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GetReleaseByTagParams,
  GetReleaseByTagResponse,
  GitHubRelease,
} from '@/tools/github/types'
import {
  RELEASE_ASSET_OUTPUT_PROPERTIES,
  RELEASE_OUTPUT_PROPERTIES,
  USER_OUTPUT,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getReleaseByTagTool: ToolConfig<GetReleaseByTagParams, GetReleaseByTagResponse> = {
  id: 'github_get_release_by_tag',
  name: 'GitHub Get Release by Tag',
  description: 'Get a published release by its tag name.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    tag_name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Tag name of the release',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/releases/tags/${githubRefPath(params.tag_name, 'tag_name')}`
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const release = (await response.json()) as GitHubRelease
    return {
      success: true,
      output: {
        id: release.id,
        node_id: release.node_id,
        tag_name: release.tag_name,
        name: release.name ?? null,
        body: release.body ?? null,
        html_url: release.html_url,
        tarball_url: release.tarball_url ?? null,
        zipball_url: release.zipball_url ?? null,
        draft: release.draft,
        prerelease: release.prerelease,
        target_commitish: release.target_commitish,
        created_at: release.created_at,
        published_at: release.published_at ?? null,
        author: toUserSummary(release.author),
        assets: release.assets.map((asset) => ({
          id: asset.id,
          node_id: asset.node_id,
          name: asset.name,
          label: asset.label ?? null,
          state: asset.state,
          content_type: asset.content_type,
          size: asset.size,
          download_count: asset.download_count,
          browser_download_url: asset.browser_download_url,
          created_at: asset.created_at,
          updated_at: asset.updated_at,
        })),
      },
    }
  },

  outputs: {
    ...RELEASE_OUTPUT_PROPERTIES,
    tarball_url: { type: 'string', description: 'Source tarball URL', nullable: true },
    zipball_url: { type: 'string', description: 'Source zipball URL', nullable: true },
    author: USER_OUTPUT,
    assets: {
      type: 'array',
      description: 'Release assets',
      items: { type: 'object', properties: RELEASE_ASSET_OUTPUT_PROPERTIES },
    },
  },
}
