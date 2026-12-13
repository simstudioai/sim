import { validateDatabaseIdentifier } from '@/lib/core/security/input-validation'
import { SUPABASE_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { SupabaseRpcParams, SupabaseRpcResponse } from '@/tools/supabase/types'
import { supabaseAuthHeaders, supabaseBaseUrl } from '@/tools/supabase/utils'
import type { ToolConfig } from '@/tools/types'

export const rpcTool: ToolConfig<SupabaseRpcParams, SupabaseRpcResponse> = {
  id: 'supabase_rpc',
  name: 'Supabase RPC',
  description: 'Call a PostgreSQL function in Supabase',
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
    functionName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the PostgreSQL function to call',
    },
    params: {
      type: 'object',
      required: false,
      visibility: 'user-or-llm',
      description: 'Parameters to pass to the function as a JSON object',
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
      const fnValidation = validateDatabaseIdentifier(params.functionName, 'functionName')
      if (!fnValidation.isValid) throw new Error(fnValidation.error)
      return `${supabaseBaseUrl(params.projectId)}/rest/v1/rpc/${encodeURIComponent(params.functionName)}`
    },
    method: 'POST',
    headers: (params) => ({
      ...supabaseAuthHeaders(params.apiKey),
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      return params.params || {}
    },
  },

  transformResponse: async (response: Response) => {
    let data
    try {
      data = await response.json()
    } catch (parseError) {
      throw new Error(`Failed to parse Supabase RPC response: ${parseError}`)
    }

    return {
      success: true,
      output: {
        message: 'Successfully executed PostgreSQL function',
        results: data,
      },
      error: undefined,
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    results: { type: 'json', description: 'Result returned from the function' },
  },
}
