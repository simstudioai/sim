import { validateDatabaseIdentifier } from '@/lib/core/security/input-validation'
import { SUPABASE_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { SupabaseUpsertParams, SupabaseUpsertResponse } from '@/tools/supabase/types'
import {
  supabaseAuthHeaders,
  supabaseBaseUrl,
  supabaseWriteMessage,
  supabaseWritePlaceholder,
  supabaseWriteRows,
} from '@/tools/supabase/utils'
import type { ToolConfig } from '@/tools/types'

export const upsertTool: ToolConfig<SupabaseUpsertParams, SupabaseUpsertResponse> = {
  id: 'supabase_upsert',
  name: 'Supabase Upsert',
  description: 'Insert or update data in a Supabase table (upsert operation)',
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
    table: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the Supabase table to upsert data into',
    },
    schema: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Database schema to upsert into (default: public). Use this to access tables in other schemas.',
    },
    data: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: 'The data to upsert (insert or update) - array of objects or a single object',
    },
    onConflict: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated column(s) with a unique or primary key constraint to resolve conflicts on (e.g., "email"). Defaults to the primary key.',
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
      if (params.onConflict?.trim()) {
        url += `&on_conflict=${encodeURIComponent(params.onConflict.trim())}`
      }
      return url
    },
    method: 'POST',
    headers: (params) => {
      const headers: Record<string, string> = {
        ...supabaseAuthHeaders(params.apiKey),
        'Content-Type': 'application/json',
        Prefer: 'return=representation,resolution=merge-duplicates',
      }
      if (params.schema) {
        headers['Content-Profile'] = params.schema
      }
      return headers
    },
    body: (params) => supabaseWriteRows(params.data),
  },

  dryRunOutput: (params) => supabaseWritePlaceholder(params.data, 'upserted'),

  transformResponse: async (response: Response) => {
    const text = await response.text()

    if (!text || text.trim() === '') {
      return {
        success: true,
        output: {
          message: 'Successfully upserted data into Supabase (no data returned)',
          results: [],
        },
        error: undefined,
      }
    }

    let data
    try {
      data = JSON.parse(text)
    } catch (parseError) {
      throw new Error(`Failed to parse Supabase response: ${parseError}`)
    }

    // Check if results array is empty and provide better feedback
    const resultsArray = Array.isArray(data) ? data : [data]
    const isEmpty = resultsArray.length === 0 || (resultsArray.length === 1 && !resultsArray[0])

    if (isEmpty) {
      return {
        success: false,
        output: {
          message: 'No data was upserted into Supabase',
          results: data,
        },
        error:
          'No data was upserted into Supabase. This usually indicates invalid data format or schema mismatch. Please check that your JSON is valid and matches your table schema.',
      }
    }

    const upsertedCount = resultsArray.length
    return {
      success: true,
      output: {
        message: supabaseWriteMessage('upserted', upsertedCount),
        results: data,
      },
      error: undefined,
    }
  },

  outputs: {
    message: { type: 'string', description: 'Operation status message' },
    results: { type: 'array', description: 'Array of upserted records' },
  },
}
