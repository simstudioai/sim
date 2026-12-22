import { z } from 'zod'

/** An email the import owes one person: a reminder from an admin, or an admin's own to act on. */
export const GLEAN_IMPORT_NOTICE_EVENT = 'glean-import.notice'

export const gleanImportNoticeSchema = z.object({
  kind: z.enum(['reminder', 'registration_rejected']),
  organizationId: z.string().min(1),
  userId: z.string().min(1),
})
export type GleanImportNotice = z.output<typeof gleanImportNoticeSchema>

export const GLEAN_IMPORT_TASK_ID = 'glean-import-run'
