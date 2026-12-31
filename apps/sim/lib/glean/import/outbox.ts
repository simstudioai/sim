import type { OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { GLEAN_IMPORT_NOTICE_EVENT, gleanImportNoticeSchema } from '@/lib/glean/import/events'
import { sendNotice } from '@/lib/glean/import/notices'

export const gleanImportOutboxHandlers = {
  [GLEAN_IMPORT_NOTICE_EVENT]: (payload) => sendNotice(gleanImportNoticeSchema.parse(payload)),
} satisfies OutboxHandlerRegistry
