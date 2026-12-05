import { isPlainRecord } from '@sim/utils/object'
import { dryRunId } from '@/tools/dry-run'
import type {
  HubSpotUpsertContactsParams,
  HubSpotUpsertContactsResponse,
} from '@/tools/hubspot/types'
import { UPSERTED_CONTACTS_ARRAY_OUTPUT } from '@/tools/hubspot/types'
import { parseHubSpotProperties, placeholderCrmRecord } from '@/tools/hubspot/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_BATCH_SIZE = 100

/**
 * The batch upsert `inputs`, each contact matched on `idProperty`. Everything HubSpot would refuse
 * for the whole batch is caught here with the contact's position, before any request is sent.
 */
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
    const got = Array.isArray(list) ? ` (got ${list.length})` : ''
    throw new Error(`contacts must be an array of between 1 and ${MAX_BATCH_SIZE} contacts${got}`)
  }

  const matchProperty = (typeof idProperty === 'string' && idProperty.trim()) || 'email'
  const firstIndexOfId = new Map<string, number>()
  const traceIds = new Set<string>()

  const inputs = list.map((contact, index) => {
    if (!isPlainRecord(contact)) {
      throw new Error(`contacts[${index}] must be an object with "id" and "properties"`)
    }
    const rawId = typeof contact.id === 'number' ? String(contact.id) : contact.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) {
      throw new Error(`contacts[${index}] is missing "id", the value of its unique property`)
    }
    // Observed on a test account: a batch naming one email twice, in any case, is refused with 400.
    const idKey = matchProperty.toLowerCase() === 'email' ? id.toLowerCase() : id
    const firstIndex = firstIndexOfId.get(idKey)
    if (firstIndex !== undefined) {
      throw new Error(
        `contacts[${index}] has the same ${matchProperty} as contacts[${firstIndex}]; list each contact once per batch`
      )
    }
    firstIndexOfId.set(idKey, index)

    const properties = parseHubSpotProperties(contact.properties)
    if (!isPlainRecord(properties)) {
      throw new Error(`contacts[${index}] needs a "properties" object`)
    }
    const echoed = properties[matchProperty]
    const sameId = (value: string) =>
      matchProperty.toLowerCase() === 'email'
        ? value.toLowerCase() === id.toLowerCase()
        : value === id
    if (echoed !== undefined && !sameId(String(echoed).trim())) {
      throw new Error(
        `contacts[${index}] sets properties.${matchProperty} to a value other than its "id"; omit it or make them match`
      )
    }
    const rawTrace = contact.objectWriteTraceId
    if (rawTrace != null && typeof rawTrace !== 'string' && typeof rawTrace !== 'number') {
      throw new Error(`contacts[${index}] objectWriteTraceId must be text or a number`)
    }
    const traceId = String(rawTrace ?? '').trim()
    if (traceId) traceIds.add(traceId)
    return { idProperty: matchProperty, id, properties, traceId }
  })

  // HubSpot's contacts guide ("Upsert contacts"): partial upserts are not supported with `email` as
  // `idProperty`; use a custom unique property. Observed on a developer test account, not in the
  // reference: a batch where only some contacts carry a trace ID, or two share one, gets HTTP 400.
  if (traceIds.size > 0 && traceIds.size !== inputs.length) {
    throw new Error(
      'objectWriteTraceId must be set, and distinct, on every contact in the batch, or on none'
    )
  }

  return inputs.map(({ traceId, ...input }) =>
    traceId ? { ...input, objectWriteTraceId: traceId } : input
  )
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
        'JSON array of 1 to 100 contacts, each with "id" (the value of the unique property, unique within the batch) and "properties" (e.g., [{"id": "jane@example.com", "properties": {"firstname": "Jane"}}]). Optionally give every contact a distinct "objectWriteTraceId" so HubSpot saves the valid contacts and reports the rest in errors. This needs a custom unique identifier as idProperty: with email (the default), HubSpot does not support partial upserts, and one invalid contact rejects the whole batch',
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
    success: true,
    numErrors: 0,
    errors: [],
    contacts: upsertContactInputs(params).map(
      ({ idProperty, id, properties }, index) =>
        placeholderCrmRecord(
          'contact',
          { ...properties, [idProperty]: id },
          dryRunId('contact', index + 1)
        ).contact
    ),
  }),

  transformResponse: async (response: Response) => {
    const data = await response.json().catch(() => null)
    if (!isPlainRecord(data)) {
      throw new Error('HubSpot returned an unreadable response to the upsert')
    }

    const errors = Array.isArray(data.errors) ? data.errors : []
    const numErrors = typeof data.numErrors === 'number' ? data.numErrors : errors.length

    return {
      success: true,
      output: {
        contacts: Array.isArray(data.results) ? data.results : [],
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
            description:
              'Additional error context; with trace IDs, the objectWriteTraceId of the rejected contact',
            optional: true,
          },
        },
      },
    },
    numErrors: { type: 'number', description: 'Number of errors' },
    success: { type: 'boolean', description: 'Whether every contact was created or updated' },
  },
}
