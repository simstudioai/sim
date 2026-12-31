import { SUPABASE_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type {
  SupabaseStorageCreateSignedUrlParams,
  SupabaseStorageCreateSignedUrlResponse,
} from '@/tools/supabase/types'
import {
  encodeStoragePath,
  encodeStorageSegment,
  supabaseAuthHeaders,
  supabaseBaseUrl,
} from '@/tools/supabase/utils'
import type { ToolConfig } from '@/tools/types'

export const storageCreateSignedUrlTool: ToolConfig<
  SupabaseStorageCreateSignedUrlParams,
  SupabaseStorageCreateSignedUrlResponse
> = {
  id: 'supabase_storage_create_signed_url',
  name: 'Supabase Storage Create Signed URL',
  description: 'Create a temporary signed URL for a file in a Supabase storage bucket',
  version: '1.0.0',
  effect: 'read',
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
    path: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The path to the file (e.g., "folder/file.jpg")',
    },
    expiresIn: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Number of seconds until the URL expires (e.g., 3600 for 1 hour)',
    },
    download: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'If true, forces download instead of inline display (default: false)',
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
      const bucket = encodeStorageSegment(params.bucket)
      const path = encodeStoragePath(params.path)
      return `${supabaseBaseUrl(params.projectId)}/storage/v1/object/sign/${bucket}/${path}`
    },
    method: 'POST',
    headers: (params) => ({
      ...supabaseAuthHeaders(params.apiKey),
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      expiresIn: Number(params.expiresIn),
    }),
  },

  transformResponse: async (response: Response, params?: SupabaseStorageCreateSignedUrlParams) => {
    let data
    try {
      data = await response.json()
    } catch (parseError) {
      throw new Error(`Failed to parse Supabase storage create signed URL response: ${parseError}`)
    }

    if (!response.ok) {
      throw new Error(
        `Failed to create signed URL: ${data.message || data.error || response.statusText}`
      )
    }

    const relativePath = data.signedURL || data.signedUrl
    if (!relativePath) {
      throw new Error('Supabase did not return a signed URL path in its response')
    }
    if (!params?.projectId) {
      throw new Error('projectId is required to construct the signed URL')
    }
    let fullUrl = `${supabaseBaseUrl(params.projectId)}/storage/v1${relativePath}`

    // The Storage API ignores a `download` field in the sign request body —
    // forcing download is a client-side query param on the resulting URL.
    // An empty value preserves the original filename; a non-empty value
    // would override it, so a boolean "true" must never be sent literally.
    if (params.download) {
      fullUrl += fullUrl.includes('?') ? '&download=' : '?download='
    }

    return {
      success: true,
      output: {
        message: 'Successfully created signed URL',
        signedUrl: fullUrl,
      },
      error: undefined,
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    signedUrl: {
      type: 'string',
      description: 'The temporary signed URL to access the file',
    },
  },
}
