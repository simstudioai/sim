import type {
  FoundryDownloadAttachmentParams,
  FoundryDownloadAttachmentResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryDownload,
  foundryOAuth,
  foundryUrl,
  objectPath,
  objectTypeParam,
  ontologyParam,
  primaryKeyParam,
  readFile,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig, ToolFileData } from '@/tools/types'

export const palantirFoundryDownloadAttachmentTool: ToolConfig<
  FoundryDownloadAttachmentParams,
  FoundryDownloadAttachmentResponse<ToolFileData>
> = {
  id: 'palantir_foundry_download_attachment',
  name: 'Palantir Foundry Download Attachment',
  description: 'Download a file from an attachment property of a Foundry object.',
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
    attachmentRid: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Attachment RID, from List Attachments; required when the property holds several files',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the downloaded file, e.g. photo.jpg',
    },
  },
  request: {
    ...foundryDownload,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `${objectPath(params)}/attachments/${segment(params.attachmentProperty, 'attachmentProperty')}${params.attachmentRid?.trim() ? `/${segment(params.attachmentRid, 'attachmentRid')}` : ''}/content`
      ),

    responseType: 'binary',
  },
  transformResponse: async (response, params) => {
    return {
      success: true,
      output: {
        file: await readFile(
          response,
          params?.fileName?.trim() || params?.attachmentProperty || 'attachment'
        ),
      },
    }
  },
  outputs: {
    file: { type: 'file', description: 'Downloaded attachment' },
  },
}
