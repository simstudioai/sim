import type { OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import {
  GLEAN_IMPORT_NOTICE_EVENT,
  GLEAN_IMPORT_SHUTOFF_EVENT,
  GLEAN_IMPORT_STAGED_FILE_EVENT,
  gleanImportNoticeSchema,
  gleanImportShutoffSchema,
  gleanImportStagedFileSchema,
} from '@/lib/glean/import/events'
import { deleteUnusedBytes } from '@/lib/glean/import/files/staging'
import { sendNotice } from '@/lib/glean/import/notices'
import { readSettings } from '@/lib/glean/import/settings'
import { gleanImportWiring } from '@/lib/glean/import/wiring'

/** Ends an organization's Glean sign-ins, unless its shutoff date was moved out meanwhile. */
async function endSignIns(organizationId: string): Promise<void> {
  const settings = await readSettings(organizationId)
  if (!settings || settings.shutoffAt > new Date()) return
  await gleanImportWiring.source.signOutEveryone(organizationId)
}

export const gleanImportOutboxHandlers = {
  [GLEAN_IMPORT_NOTICE_EVENT]: (payload) => sendNotice(gleanImportNoticeSchema.parse(payload)),
  [GLEAN_IMPORT_SHUTOFF_EVENT]: (payload) =>
    endSignIns(gleanImportShutoffSchema.parse(payload).organizationId),
  [GLEAN_IMPORT_STAGED_FILE_EVENT]: (payload) =>
    deleteUnusedBytes(gleanImportStagedFileSchema.parse(payload).key),
} satisfies OutboxHandlerRegistry
