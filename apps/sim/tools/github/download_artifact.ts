import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { DownloadArtifactParams, DownloadArtifactResponse } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const downloadArtifactTool: ToolConfig<DownloadArtifactParams, DownloadArtifactResponse> = {
  id: 'github_download_artifact',
  name: 'GitHub Download Artifact',
  description: 'Download a GitHub Actions artifact as a zip file, up to 100 MB.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    artifact_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Artifact ID, from List workflow artifacts',
    },
    file_name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the downloaded file (default: artifact-ID.zip)',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/actions/artifacts/${githubPathSegment(params.artifact_id, 'artifact_id')}/zip`
      ),
    method: 'GET',
    headers: githubRestHeaders,
    responseType: 'binary',
    // GitHub redirects to a signed URL on third-party storage, which must not receive the token.
    redirectPolicy: () => ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }),
  },

  transformResponse: async (response, params) => {
    const name = String(params?.file_name ?? '').trim() || `artifact-${params?.artifact_id}.zip`
    const data = Buffer.from(await response.arrayBuffer())
    return {
      success: true,
      output: {
        file: {
          name,
          mimeType: 'application/zip',
          data,
          size: data.length,
        },
      },
    }
  },

  outputs: { file: { type: 'file', description: 'Artifact zip file' } },
}
