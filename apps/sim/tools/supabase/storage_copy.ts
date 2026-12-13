import { SUPABASE_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import {
  STORAGE_COPY_OUTPUT_PROPERTIES,
  type SupabaseStorageCopyParams,
  type SupabaseStorageCopyResponse,
} from '@/tools/supabase/types'
import { supabaseAuthHeaders, supabaseBaseUrl } from '@/tools/supabase/utils'
import type { ToolConfig } from '@/tools/types'

export const storageCopyTool: ToolConfig<SupabaseStorageCopyParams, SupabaseStorageCopyResponse> = {
  id: 'supabase_storage_copy',
  name: 'Supabase Storage Copy',
  description: 'Copy a file within a Supabase storage bucket',
  version: '1.0.0',
  effect: 'write',
  oauth: SUPABASE_CREDENTIAL_OAUTH,

  params: {
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Supabase project ID (e.g., jdrkgepadsdopsntdlom)',
    },
    bucket: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the storage bucket',
    },
    fromPath: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The path of the source file (e.g., "folder/source.jpg")',
    },
    toPath: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The path for the copied file (e.g., "folder/copy.jpg")',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Supabase secret key (sb_secret_...) or legacy service_role key',
    },
  },

  request: {
    url: (params) => {
      return `${supabaseBaseUrl(params.projectId)}/storage/v1/object/copy`
    },
    method: 'POST',
    headers: (params) => ({
      ...supabaseAuthHeaders(params.apiKey),
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      return {
        bucketId: params.bucket,
        sourceKey: params.fromPath,
        destinationKey: params.toPath,
      }
    },
  },

  transformResponse: async (response: Response) => {
    let data
    try {
      data = await response.json()
    } catch (parseError) {
      throw new Error(`Failed to parse Supabase storage copy response: ${parseError}`)
    }

    return {
      success: true,
      output: {
        message: 'Successfully copied file in storage',
        results: data,
      },
      error: undefined,
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    results: {
      type: 'object',
      description: 'Copy operation result with the destination object key',
      properties: STORAGE_COPY_OUTPUT_PROPERTIES,
    },
  },
}
