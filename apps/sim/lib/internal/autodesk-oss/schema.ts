import { z } from 'zod'
import { FileInputSchema } from '@/lib/uploads/utils/file-schemas'

const authFields = {
  accessToken: z.string().min(1, 'Access token is required'),
  bucketKey: z.string().min(1, 'Bucket key is required'),
}

export const autodeskOssUploadInputSchema = z.object({
  ...authFields,
  objectKey: z.string().optional().nullable(),
  file: FileInputSchema.optional().nullable(),
})

export const autodeskOssDownloadInputSchema = z.object({
  ...authFields,
  objectKey: z.string().min(1, 'Object key is required'),
  fileName: z.string().optional().nullable(),
})

export type AutodeskOssUploadInput = z.output<typeof autodeskOssUploadInputSchema>
export type AutodeskOssDownloadInput = z.output<typeof autodeskOssDownloadInputSchema>
