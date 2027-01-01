import { toBooleanFromInput, toNumberOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type { BrevoImportContactsParams, BrevoProcessResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoArray,
  brevoBody,
  brevoIdList,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

function newList(params: BrevoImportContactsParams) {
  const listName = params.newListName?.trim()
  if (!listName) return undefined
  return brevoBody({
    listName,
    folderId: parseIntegerParam(params.newListFolderId, 'newListFolderId', { min: 1 }),
  })
}

/** https://developers.brevo.com/reference/import-contacts */
export const brevoImportContactsTool: ToolConfig<BrevoImportContactsParams, BrevoProcessResponse> =
  {
    id: 'brevo_import_contacts',
    name: 'Brevo Import Contacts',
    description:
      'Import contacts in bulk into lists from a JSON array, CSV text or a file URL. Brevo runs the import in the background and returns its process ID.',
    version: '1.0.0',
    effect: 'write',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: {
      ...BREVO_AUTH_PARAMS,
      jsonBody: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Contacts as a JSON array, such as [{"email": "ada@example.com", "attributes": {"FIRSTNAME": "Ada"}}]. Up to 10 MB. Give one of jsonBody, fileBody or fileUrl',
      },
      fileBody: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'CSV text with a header row of attribute names, such as EMAIL;FIRSTNAME, separated by semicolons. Up to 10 MB',
      },
      fileUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Public URL of a .txt, .csv or .json file to import',
      },
      listIds: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'IDs of the lists to import into, comma-separated. Required unless newListName is given',
      },
      newListName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Name of a new list to create and import into',
      },
      newListFolderId: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Folder for the new list (optional)',
      },
      consentGroupIds: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'IDs of consent groups to add every imported contact to, comma-separated',
      },
      notifyUrl: {
        type: 'string',
        required: false,
        visibility: 'user-only',
        description: 'URL Brevo calls when the import finishes',
      },
      updateExistingContacts: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Update contacts that already exist (default true)',
      },
      emptyContactsAttributes: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Let empty values in the import erase existing attribute values (default false); needs updateExistingContacts on',
      },
      emailBlacklist: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Block email campaigns to every imported contact (default false)',
      },
      smsBlacklist: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Block SMS campaigns to every imported contact (default false)',
      },
      disableNotification: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description: 'Skip the email Brevo sends when the import finishes (default false)',
      },
    },
    request: {
      url: () => brevoUrl('/contacts/import'),
      method: 'POST',
      headers: brevoJsonHeaders,
      body: (params) => {
        const jsonBody = brevoArray(params.jsonBody, 'jsonBody')
        const fileBody = params.fileBody?.trim() ? params.fileBody : undefined
        const fileUrl = params.fileUrl?.trim()
        if ([jsonBody, fileBody, fileUrl].filter(Boolean).length !== 1) {
          throw new Error('Give the contacts as exactly one of jsonBody, fileBody or fileUrl')
        }
        const listIds = brevoIdList(params.listIds, 'listIds')
        const list = newList(params)
        if (!listIds && !list) throw new Error('Give listIds or a newListName to import into')
        const updateExistingContacts = toBooleanFromInput(params.updateExistingContacts)
        const emptyContactsAttributes = toBooleanFromInput(params.emptyContactsAttributes)
        if (emptyContactsAttributes && updateExistingContacts === false) {
          throw new Error('emptyContactsAttributes needs updateExistingContacts on')
        }
        return brevoBody({
          jsonBody,
          fileBody,
          fileUrl,
          listIds,
          newList: list,
          consentGroupIds: brevoIdList(params.consentGroupIds, 'consentGroupIds'),
          notifyUrl: params.notifyUrl?.trim(),
          updateExistingContacts,
          emptyContactsAttributes,
          emailBlacklist: toBooleanFromInput(params.emailBlacklist),
          smsBlacklist: toBooleanFromInput(params.smsBlacklist),
          disableNotification: toBooleanFromInput(params.disableNotification),
        })
      },
    },
    transformResponse: async (response) => {
      const processId = toRecord(await response.json()).processId
      return {
        success: true,
        output: { processId: toNumberOrNull(processId) },
      }
    },
    outputs: {
      processId: { type: 'number', description: 'ID of the import process', nullable: true },
    },
  }
