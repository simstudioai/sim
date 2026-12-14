import { githubRepoPath } from '@/tools/github/request-path'
import {
  githubApiKeyParam,
  githubRepositoryParams,
  githubRestHeaders,
  githubRestUrl,
} from '@/tools/github/rest'
import type { GenerateReleaseNotesParams, GenerateReleaseNotesResponse } from '@/tools/github/types'
import { GITHUB_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const generateReleaseNotesTool: ToolConfig<
  GenerateReleaseNotesParams,
  GenerateReleaseNotesResponse
> = {
  id: 'github_generate_release_notes',
  name: 'GitHub Generate Release Notes',
  description:
    'Generate a name and Markdown body for a release from the changes since the previous one. Nothing is saved or published. Needs write access to repository contents.',
  version: '1.0.0',
  effect: 'read',
  oauth: GITHUB_CREDENTIAL_OAUTH,

  params: {
    ...githubRepositoryParams,
    tag_name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Tag for the release; an existing tag or a new one',
    },
    target_commitish: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Branch or commit the tag will point to; required when the tag does not exist yet',
    },
    previous_tag_name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tag to start the notes from',
    },
    configuration_file_path: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Path to a release notes configuration file in the repository',
    },
    apiKey: githubApiKeyParam,
  },

  request: {
    url: (params) =>
      githubRestUrl(`/repos/${githubRepoPath(params.owner, params.repo)}/releases/generate-notes`),
    method: 'POST',
    headers: githubRestHeaders,
    body: (params) => ({
      tag_name: params.tag_name,
      ...(params.target_commitish ? { target_commitish: params.target_commitish } : {}),
      ...(params.previous_tag_name ? { previous_tag_name: params.previous_tag_name } : {}),
      ...(params.configuration_file_path
        ? { configuration_file_path: params.configuration_file_path }
        : {}),
    }),
  },

  transformResponse: async (response) => {
    const notes = (await response.json()) as GenerateReleaseNotesResponse['output']
    return { success: true, output: { name: notes.name, body: notes.body } }
  },

  outputs: {
    name: { type: 'string', description: 'Generated release name' },
    body: { type: 'string', description: 'Generated release notes (Markdown)' },
  },
}
