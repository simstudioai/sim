import type { AirtableFieldResponse, AirtableUpdateFieldParams } from '@/tools/airtable/types'
import {
  AIRTABLE_FIELD_PROPERTIES,
  airtableSchemaTableUrl,
  mapAirtableField,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Renames a field, changes its description, or (for a formula field) its formula. A field's type
 * cannot be changed through the API.
 *
 * @see https://airtable.com/developers/web/api/update-field
 */
export const airtableUpdateFieldTool: ToolConfig<AirtableUpdateFieldParams, AirtableFieldResponse> =
  {
    id: 'airtable_update_field',
    name: 'Airtable Update Field',
    description: "Rename an Airtable field, or change its description or a formula field's formula",
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.AIRTABLE_ERRORS,

    oauth: {
      required: true,
      provider: 'airtable',
      requiredScopes: ['schema.bases:write'],
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'OAuth access token',
      },
      baseId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Airtable base ID (starts with "app", e.g., "appXXXXXXXXXXXXXX")',
      },
      tableId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Table ID (starts with "tbl")',
      },
      fieldId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the field to update (starts with "fld")',
      },
      name: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New field name',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New field description (up to 20,000 characters); an empty string clears it',
      },
      options: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Options to update. Only a formula field\'s formula is documented: { "formula": "{Price} * 2" }',
      },
    },

    request: {
      url: (params) =>
        `${airtableSchemaTableUrl(params)}/fields/${safeUrlPathSegment(params.fieldId, 'fieldId')}`,
      method: 'PATCH',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
      body: (params) => {
        const body: Record<string, unknown> = {}
        if (params.name) body.name = params.name
        if (typeof params.description === 'string') body.description = params.description
        const options = readJsonObject(
          params.options,
          'Airtable field options must be a JSON object'
        )
        if (options) body.options = options
        if (Object.keys(body).length === 0) {
          throw new Error(
            'Provide a new name, description, or options to update the Airtable field'
          )
        }
        return body
      },
    },

    transformResponse: async (response) => {
      const data = await response.json()
      return {
        success: true,
        output: { field: mapAirtableField(data) },
      }
    },

    outputs: {
      field: {
        type: 'object',
        description: 'The updated field',
        properties: AIRTABLE_FIELD_PROPERTIES,
      },
    },
  }
