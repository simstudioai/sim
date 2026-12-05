import { createLogger } from '@sim/logger'
import { isPlainRecord } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import type {
  HubSpotUpsertContactsParams,
  HubSpotUpsertContactsResponse,
} from '@/tools/hubspot/types'
import { UPSERTED_CONTACTS_ARRAY_OUTPUT } from '@/tools/hubspot/types'
import { parseHubSpotProperties, placeholderCrmRecord } from '@/tools/hubspot/utils'
import type { ToolConfig } from '@/tools/types'

const logger = createLogger('HubSpotUpsertContacts')

const MAX_BATCH_SIZE = 100

/** The batch upsert `inputs`, each contact matched on `idProperty`. */
function upsertContactInputs({ contacts, idProperty }: HubSpotUpsertContactsParams) {
  let list = contacts
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list)
    } catch {
      throw new Error('Invalid JSON for contacts. Please provide a valid JSON array.')
    }
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH_SIZE) {
    throw new Error(`contacts must be an array of between 1 and ${MAX_BATCH_SIZE} contacts`)
  }

  return list.map((contact, index) => {
    const id = String(contact?.id ?? '').trim()
    if (!id) {
      throw new Error(`contacts[${index}] is missing "id", the value of its unique property`)
    }
    const properties = parseHubSpotProperties(contact.properties)
    if (!isPlainRecord(properties)) {
      throw new Error(`contacts[${index}] needs a "properties" object`)
    }
    return {
      idProperty: idProperty?.trim() || 'email',
      id,
      properties,
      ...(contact.objectWriteTraceId
        ? { objectWriteTraceId: String(contact.objectWriteTraceId) }
        : {}),
    }
  })
}

export const hubspotUpsertContactsTool: ToolConfig<
  HubSpotUpsertContactsParams,
  HubSpotUpsertContactsResponse
> = {
  id: 'hubspot_upsert_contacts',
  name: 'Upsert Contacts in HubSpot',
  description:
    'Create or update up to 100 contacts in HubSpot in one request, matched by email or a custom unique property',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'hubspot',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the HubSpot API',
    },
    contacts: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of 1 to 100 contacts, each with "id" (the value of the unique property, unique within the batch) and "properties" (e.g., [{"id": "jane@example.com", "properties": {"firstname": "Jane"}}]). Optionally give every contact a distinct "objectWriteTraceId" so HubSpot saves the valid contacts and reports the rest in errors; without it, one invalid contact rejects the whole batch',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Value of the unique property, such as the email' },
          properties: { type: 'object', description: 'Contact properties to set' },
          objectWriteTraceId: {
            type: 'string',
            description: 'Identifier echoed back to match results and errors to this contact',
          },
        },
      },
    },
    idProperty: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Unique property that identifies each contact: "email" (default) or a custom unique identifier property',
    },
  },

  request: {
    url: () => 'https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert',
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }

      return {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }
    },
    body: (params) => ({
      inputs: upsertContactInputs(params),
    }),
  },

  dryRunOutput: (params) => ({
    contacts: upsertContactInputs(params).map(
      ({ idProperty, id, properties }, index) =>
        placeholderCrmRecord(
          'contact',
          { [idProperty]: id, ...properties },
          dryRunId('contact', index + 1)
        ).contact
    ),
  }),

  transformResponse: async (response: Response) => {
    const data = await response.json()

    if (!response.ok) {
      logger.error('HubSpot API request failed', { data, status: response.status })
      throw new Error(data.message || 'Failed to upsert contacts in HubSpot')
    }

    const errors = data.errors ?? []
    const numErrors = data.numErrors ?? errors.length

    return {
      success: true,
      output: {
        contacts: data.results ?? [],
        errors,
        numErrors,
        success: numErrors === 0,
      },
    }
  },

  outputs: {
    contacts: UPSERTED_CONTACTS_ARRAY_OUTPUT,
    errors: {
      type: 'array',
      description: 'Contacts HubSpot rejected in a partial failure',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'Error category', optional: true },
          message: { type: 'string', description: 'Error message', optional: true },
          context: {
            type: 'json',
            description: 'Error details, including the objectWriteTraceId',
            optional: true,
          },
        },
      },
    },
    numErrors: { type: 'number', description: 'Number of errors' },
    success: { type: 'boolean', description: 'Whether every contact was created or updated' },
  },
}
