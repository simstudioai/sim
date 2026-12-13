import { validateDatabaseIdentifier } from '@/lib/core/security/input-validation'
import { SUPABASE_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { SupabaseCountParams, SupabaseCountResponse } from '@/tools/supabase/types'
import { supabaseAuthHeaders, supabaseBaseUrl } from '@/tools/supabase/utils'
import type { ToolConfig } from '@/tools/types'

export const countTool: ToolConfig<SupabaseCountParams, SupabaseCountResponse> = {
  id: 'supabase_count',
  name: 'Supabase Count',
  description: 'Count rows in a Supabase table',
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
    table: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the Supabase table to count rows from',
    },
    schema: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Database schema to count from (default: public). Use this to access tables in other schemas.',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'PostgREST filter (e.g., "status=eq.active")',
    },
    countType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Count type: exact, planned, or estimated (default: exact)',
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
      const tableValidation = validateDatabaseIdentifier(params.table, 'table')
      if (!tableValidation.isValid) throw new Error(tableValidation.error)
      let url = `${supabaseBaseUrl(params.projectId)}/rest/v1/${encodeURIComponent(params.table)}?select=*`

      if (params.filter?.trim()) {
        url += `&${params.filter.trim()}`
      }

      return url
    },
    method: 'HEAD',
    headers: (params) => {
      const countType = params.countType || 'exact'
      const headers: Record<string, string> = {
        ...supabaseAuthHeaders(params.apiKey),
        Prefer: `count=${countType}`,
      }
      if (params.schema) {
        headers['Accept-Profile'] = params.schema
      }
      return headers
    },
  },

  transformResponse: async (response: Response) => {
    // Extract count from Content-Range header
    const contentRange = response.headers.get('content-range')

    if (!contentRange) {
      throw new Error('No content-range header found in response')
    }

    // Parse the content-range header (format: "0-9/100" or "*/100")
    const countMatch = contentRange.match(/\/(\d+)$/)

    if (!countMatch) {
      throw new Error(`Invalid content-range header format: ${contentRange}`)
    }

    const count = Number.parseInt(countMatch[1], 10)

    return {
      success: true,
      output: {
        message: `Successfully counted ${count} row${count === 1 ? '' : 's'}`,
        count: count,
      },
      error: undefined,
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    count: { type: 'number', description: 'Number of rows matching the filter' },
  },
}
