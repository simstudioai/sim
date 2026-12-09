import { z } from 'zod'
import { RawFileInputSchema } from '@/lib/uploads/utils/file-schemas'

const optionalText = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || undefined)

const uploadInputSchema = z.object({
  accessToken: z.string().min(1),
  instanceUrl: z.string().min(1),
  file: RawFileInputSchema,
})

export const uploadAttachmentInputSchema = uploadInputSchema.extend({ fileName: optionalText })

export const uploadDatasetFileInputSchema = uploadInputSchema
  .extend({
    datasetRid: z.string().trim().min(1, 'Dataset RID is required'),
    filePath: z.string().trim().min(1, 'File path is required'),
    branchName: optionalText,
    transactionType: optionalText.pipe(z.enum(['UPDATE', 'APPEND', 'SNAPSHOT']).optional()),
  })
  // Foundry reads the transaction type only alongside a branch, so without one an APPEND would
  // silently run as an UPDATE.
  .refine(
    (input) =>
      !input.transactionType || input.transactionType === 'UPDATE' || Boolean(input.branchName),
    'Set a branch to use an APPEND or SNAPSHOT transaction'
  )

export type FoundryUploadInput = z.output<typeof uploadInputSchema>
