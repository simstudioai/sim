import type { OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import {
  GLEAN_IMPORT_NOTICE_EVENT,
  GLEAN_IMPORT_STAGED_FILE_EVENT,
  gleanImportNoticeSchema,
  gleanImportStagedFileSchema,
} from '@/lib/glean/import/events'
import { deleteUnusedBytes } from '@/lib/glean/import/files/staging'
import { sendNotice } from '@/lib/glean/import/notices'

export const gleanImportOutboxHandlers = {
  [GLEAN_IMPORT_NOTICE_EVENT]: (payload) => sendNotice(gleanImportNoticeSchema.parse(payload)),
  [GLEAN_IMPORT_STAGED_FILE_EVENT]: (payload) =>
    deleteUnusedBytes(gleanImportStagedFileSchema.parse(payload).key),
} satisfies OutboxHandlerRegistry
