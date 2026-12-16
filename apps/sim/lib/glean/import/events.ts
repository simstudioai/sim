import { z } from 'zod'

/** An email the import owes one person: a reminder from an admin, or an admin's own to act on. */
export const GLEAN_IMPORT_NOTICE_EVENT = 'glean-import.notice'

export const gleanImportNoticeSchema = z.object({
  kind: z.enum(['reminder', 'registration_rejected']),
  organizationId: z.string().min(1),
  userId: z.string().min(1),
})
export type GleanImportNotice = z.output<typeof gleanImportNoticeSchema>

/** Recorded before a file's bytes are stored, and due once they should long have had a file. */
export const GLEAN_IMPORT_STAGED_FILE_EVENT = 'glean-import.staged-file'

export const gleanImportStagedFileSchema = z.object({ key: z.string().min(1) })
export type GleanImportStagedFile = z.output<typeof gleanImportStagedFileSchema>

export const GLEAN_IMPORT_TASK_ID = 'glean-import-run'
