import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowGetAttachmentParams,
  ServiceNowGetAttachmentResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Attachment metadata fields the Attachment API documents, each a string. */
const ATTACHMENT_FIELDS = {
  sys_id: 'sys_id of the attachment',
  file_name: 'File name',
  content_type: 'MIME type of the file',
  size_bytes: 'Size in bytes',
  size_compressed: 'Compressed size in bytes; empty when the file is not compressed',
  compressed: '"true" when the stored file is compressed',
  download_link: 'Download URL of the file on the instance',
  table_name: 'Table of the record the attachment belongs to',
  table_sys_id: 'sys_id of the record the attachment belongs to',
  image_height: 'Image height in pixels, for images',
  image_width: 'Image width in pixels, for images',
  average_image_color: 'Average image color, for images',
  sys_created_by: 'User who created the attachment',
  sys_created_on: 'When the attachment was created',
  created_by_name: 'Full name of the user who created the attachment',
  sys_updated_by: 'User who last updated the attachment',
  sys_updated_on: 'When the attachment was last updated',
  updated_by_name: 'Full name of the user who last updated the attachment',
  sys_mod_count: 'Number of times the attachment was modified',
  sys_tags: 'System tags on the attachment',
} as const

type AttachmentField = keyof typeof ATTACHMENT_FIELDS

export const getAttachmentTool: ToolConfig<
  ServiceNowGetAttachmentParams,
  ServiceNowGetAttachmentResponse
> = {
  id: 'servicenow_get_attachment',
  name: 'Get ServiceNow Attachment',
  description:
    'Read the metadata of one attachment (file name, MIME type, size, owning record, and download link) through the Attachment API. Does not download the file.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    attachmentSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the attachment. Use List ServiceNow Attachments to find it.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const sysId = params.attachmentSysId?.trim()
      if (!sysId) throw new Error('An attachment sys_id is required')
      return `${baseUrl}/api/now/attachment/${safeUrlPathSegment(sysId, 'attachmentSysId')}`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = data.result
    if (!isRecord(result)) {
      return { success: true, output: { attachment: null } }
    }
    const attachment = Object.fromEntries(
      Object.keys(ATTACHMENT_FIELDS).map((field) => [field, readString(result, field)])
    ) as Record<AttachmentField, string | null>
    return { success: true, output: { attachment } }
  },

  outputs: {
    attachment: {
      type: 'json',
      description: 'Attachment metadata; absent fields are null',
      nullable: true,
      properties: Object.fromEntries(
        Object.entries(ATTACHMENT_FIELDS).map(([field, description]) => [
          field,
          { type: 'string' as const, description, nullable: true },
        ])
      ),
    },
  },
}
