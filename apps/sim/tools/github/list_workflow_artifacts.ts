import { githubPathSegment, githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubPagingParams,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type {
  GitHubArtifact,
  GitHubCountedListResponse,
  ListWorkflowArtifactsParams,
} from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const listWorkflowArtifactsTool: ToolConfig<
  ListWorkflowArtifactsParams,
  GitHubCountedListResponse<GitHubArtifact>
> = {
  id: 'github_list_workflow_artifacts',
  name: 'GitHub List Workflow Artifacts',
  description: 'List the artifacts of a GitHub Actions workflow run.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    run_id: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Workflow run ID',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return artifacts with this name',
    },
    ...githubPagingParams,
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(
        `/repos/${githubRepoPath(params.owner, params.repo)}/actions/runs/${githubPathSegment(params.run_id, 'run_id')}/artifacts`,
        { name: params.name, per_page: params.per_page, page: params.page }
      ),
    method: 'GET',
    headers: githubRestHeaders,
  },

  transformResponse: async (response) => {
    const data = (await response.json()) as { total_count: number; artifacts: GitHubArtifact[] }
    return {
      success: true,
      output: {
        total_count: data.total_count,
        items: data.artifacts.map((artifact) => ({
          id: artifact.id,
          name: artifact.name,
          size_in_bytes: artifact.size_in_bytes,
          expired: artifact.expired,
          digest: artifact.digest ?? null,
          created_at: artifact.created_at ?? null,
          expires_at: artifact.expires_at ?? null,
          updated_at: artifact.updated_at ?? null,
        })),
      },
    }
  },

  outputs: {
    total_count: { type: 'number', description: 'Total number of artifacts' },
    items: {
      type: 'array',
      description: 'Workflow artifacts',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Artifact ID' },
          name: { type: 'string', description: 'Artifact name' },
          size_in_bytes: { type: 'number', description: 'Size in bytes' },
          expired: { type: 'boolean', description: 'Whether the artifact has expired' },
          digest: { type: 'string', description: 'SHA256 digest of the artifact', nullable: true },
          created_at: { type: 'string', description: 'Creation timestamp', nullable: true },
          expires_at: { type: 'string', description: 'Expiry timestamp', nullable: true },
          updated_at: { type: 'string', description: 'Last update timestamp', nullable: true },
        },
      },
    },
  },
}
