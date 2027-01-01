import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BrevoListMembershipParams, BrevoListMembershipResponse } from '@/tools/brevo/types'
import { brevoIdList, brevoList } from '@/tools/brevo/utils'
import type { ToolConfig } from '@/tools/types'

/** Brevo takes at most 150 contacts per add or remove call. */
const MAX_CONTACTS = 150

export const LIST_MEMBERSHIP_PARAMS = {
  listId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'List ID' },
  emails: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email addresses of the contacts, comma-separated (up to 150)',
  },
  ids: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Contact IDs, comma-separated (up to 150)',
  },
  extIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'ext_id values of the contacts, comma-separated (up to 150)',
  },
} as const satisfies ToolConfig['params']

/** The kinds of contact identifier given, each with its values. */
export function givenContacts(params: BrevoListMembershipParams): [string, unknown[]][] {
  const kinds: [string, unknown[] | undefined][] = [
    ['emails', brevoList(params.emails, 'emails')],
    ['ids', brevoIdList(params.ids, 'ids')],
    ['extIds', brevoList(params.extIds, 'extIds')],
  ]
  return kinds.filter((entry): entry is [string, unknown[]] => entry[1] !== undefined)
}

/**
 * The one kind of contact identifier Brevo takes per call: emails, ids or extIds.
 * @throws when none or more than one kind is given, or more than 150 contacts
 */
export function membershipBody(params: BrevoListMembershipParams): Record<string, unknown> {
  const given = givenContacts(params)
  if (given.length !== 1) throw new Error('Give exactly one of emails, ids or extIds')
  const [name, values] = given[0]
  if (values.length > MAX_CONTACTS) {
    throw new Error(`Brevo takes at most ${MAX_CONTACTS} contacts per call; use Import Contacts`)
  }
  return { [name]: values }
}

const isEmailOrId = (value: unknown): value is string | number =>
  typeof value === 'string' || typeof value === 'number'

/**
 * Brevo's schema nests the result under `contacts`, while its examples show it at the top
 * level, so both are read. https://developers.brevo.com/reference/add-contact-to-list
 */
export async function membershipResult(
  response: Response
): Promise<BrevoListMembershipResponse['output']> {
  const data = toRecord(await response.json())
  const contacts = toRecord(data.contacts)
  return {
    succeeded: toArray(contacts.success ?? data.success).filter(isEmailOrId),
    failed: toArray(contacts.failure ?? data.failure).filter(isEmailOrId),
    total: toNumberOrNull(contacts.total ?? data.total),
    processId: toNumberOrNull(contacts.processId ?? data.processId),
  }
}

export const LIST_MEMBERSHIP_OUTPUTS = {
  succeeded: {
    type: 'array',
    description: 'Emails, contact IDs or ext_ids that were changed',
  },
  failed: {
    type: 'array',
    description:
      'Emails, contact IDs or ext_ids that were not changed: not found, or already in the list (add) or not in it (remove)',
  },
  total: {
    type: 'number',
    description: 'Number of contacts handled by a background process, when Brevo starts one',
    nullable: true,
  },
  processId: {
    type: 'number',
    description: 'ID of the background process, when Brevo starts one (removing all contacts)',
    nullable: true,
  },
} as const satisfies ToolConfig['outputs']
