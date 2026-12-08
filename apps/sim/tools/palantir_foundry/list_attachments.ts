import { toRecord } from '@sim/utils/object'
import { ATTACHMENT_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListAttachmentsParams,
  FoundryListAttachmentsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapAttachment,
  objectPath,
  objectTypeParam,
  ontologyParam,
  primaryKeyParam,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListAttachmentsTool: ToolConfig<
  FoundryListAttachmentsParams,
  FoundryListAttachmentsResponse
> = {
  id: 'palantir_foundry_list_attachments',
  name: 'Palantir Foundry List Attachments',
  description: 'List the files in an attachment property of a Foundry object.',
  version: '1.0.0',
  effect: 'read',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    ontology: ontologyParam,
    objectType: objectTypeParam,
    primaryKey: primaryKeyParam,
    attachmentProperty: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'API name of the attachment property on the object',
    },
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${objectPath(params)}/attachments/${segment(params.attachmentProperty, 'attachmentProperty')}`
      ),
  },
  transformResponse: async (response) => {
    const body = await readRecord(response)
    // A single-file property answers with the attachment itself; a list property wraps them in data.
    const rows =
      body.type === 'multiple' ? (Array.isArray(body.data) ? body.data.map(toRecord) : []) : [body]
    return {
      success: true,
      output: { attachments: rows.map(mapAttachment), hasMore: Boolean(body.nextPageToken) },
    }
  },
  outputs: {
    attachments: {
      type: 'array',
      description: 'Attached files',
      items: { type: 'object', properties: ATTACHMENT_PROPERTIES },
    },
    hasMore: { type: 'boolean', description: 'Whether Foundry left out further attachments' },
  },
}
