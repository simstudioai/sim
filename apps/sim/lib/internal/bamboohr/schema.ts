import { z } from 'zod'
import { FileInputSchema } from '@/lib/uploads/utils/file-schemas'

export const bambooHRUploadEmployeeFileInputSchema = z.object({
  accessToken: z.string().min(1, 'Access token is required'),
  domain: z.string().min(1, 'Company domain is required'),
  credentialType: z.string().optional(),
  employeeId: z.union([z.string(), z.number()]),
  fileCategoryId: z.union([z.string(), z.number()]),
  file: FileInputSchema,
  fileName: z.string().optional().nullable(),
  share: z.boolean().optional().nullable(),
})

export type BambooHRUploadEmployeeFileInput = z.output<typeof bambooHRUploadEmployeeFileInputSchema>
