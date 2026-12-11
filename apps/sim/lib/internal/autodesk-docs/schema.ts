import { z } from 'zod'
import { FileInputSchema } from '@/lib/uploads/utils/file-schemas'

const baseInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  userId: z.string().max(255).optional().nullable(),
  projectId: z.string().min(1, 'Project ID is required').max(255),
})

export const autodeskDocsUploadFileInputSchema = baseInputSchema.extend({
  folderId: z.string().max(2048).optional().nullable(),
  itemId: z.string().max(2048).optional().nullable(),
  file: FileInputSchema.optional().nullable(),
  fileName: z.string().max(255).optional().nullable(),
  folderKind: z.enum(['auto', 'bim360', 'core']).optional().nullable(),
})

export type AutodeskDocsUploadFileInput = z.output<typeof autodeskDocsUploadFileInputSchema>

export const autodeskDocsDownloadFileInputSchema = baseInputSchema.extend({
  versionId: z.string().max(2048).optional().nullable(),
  itemId: z.string().max(2048).optional().nullable(),
  fileName: z.string().max(255).optional().nullable(),
})

export type AutodeskDocsDownloadFileInput = z.output<typeof autodeskDocsDownloadFileInputSchema>
