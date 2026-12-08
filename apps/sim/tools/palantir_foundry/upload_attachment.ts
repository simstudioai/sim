import { createInternalToolOperationInput } from '@/tools/operation-input'
import { ATTACHMENT_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryUploadAttachmentParams,
  FoundryUploadAttachmentResponse,
} from '@/tools/palantir_foundry/types'
import { foundryAuthParams, foundryOAuth } from '@/tools/palantir_foundry/utils'
import type { InternalToolConfig } from '@/tools/types'

export const palantirFoundryUploadAttachmentTool: InternalToolConfig<
  FoundryUploadAttachmentParams,
  FoundryUploadAttachmentResponse
> = {
  id: 'palantir_foundry_upload_attachment',
  name: 'Palantir Foundry Upload Attachment',
  description:
    'Upload a file to Foundry and get an attachment RID to pass to an action within one hour.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  params: {
    ...foundryAuthParams,
    file: {
      type: 'file',
      required: true,
      visibility: 'user-or-llm',
      description: 'File to upload',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'File name in Foundry; defaults to the name of the file',
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    attachment: {
      type: 'object',
      description: 'Uploaded attachment; pass its rid as an action parameter',
      properties: ATTACHMENT_PROPERTIES,
    },
  },
}
