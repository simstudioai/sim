import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowDeleteAttachmentParams,
  ServiceNowDeleteAttachmentResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteAttachmentTool: ToolConfig<
  ServiceNowDeleteAttachmentParams,
  ServiceNowDeleteAttachmentResponse
> = {
  id: 'servicenow_delete_attachment',
  name: 'Delete ServiceNow Attachment',
  description: 'Permanently delete an attachment through the Attachment API.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    attachmentSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the attachment to delete. Use List ServiceNow Attachments to find it.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/now/attachment/${safeUrlPathSegment(params.attachmentSysId, 'attachmentSysId')}`
    },
    method: 'DELETE',
    headers: (params) => buildServiceNowHeaders(params),
  },

  /** A successful delete is `204 No Content`. */
  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Whether the attachment was deleted' },
  },
}
