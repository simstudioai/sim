import { z } from 'zod'

const optionalText = z.string().optional().nullable()
const optionalNumberLike = z.union([z.number(), z.string()]).optional().nullable()
const optionalFlag = z.union([z.boolean(), z.string()]).optional().nullable()

const designFields = {
  accessToken: z.string().min(1, 'Access token is required'),
  urn: z.string().min(1, 'URN is required'),
  region: optionalText,
  credentialRegion: optionalText,
}

const metadataFields = {
  ...designFields,
  modelGuid: z.string().min(1, 'Model GUID is required'),
  derivativeFormat: optionalText,
}

export const autodeskObjectTreeInputSchema = z.object({
  ...metadataFields,
  objectId: optionalNumberLike,
  forceGet: optionalFlag,
  forceReparse: optionalFlag,
})

export const autodeskQueryPropertiesInputSchema = z.object({
  ...metadataFields,
  query: z.unknown(),
  fields: z.unknown().optional(),
  offset: optionalNumberLike,
  limit: optionalNumberLike,
  payload: optionalText,
})

export const autodeskDownloadDerivativeInputSchema = z.object({
  ...designFields,
  derivativeUrn: z.string().min(1, 'Derivative URN is required'),
  fileName: optionalText,
})

export type AutodeskObjectTreeInput = z.output<typeof autodeskObjectTreeInputSchema>
export type AutodeskQueryPropertiesInput = z.output<typeof autodeskQueryPropertiesInputSchema>
export type AutodeskDownloadDerivativeInput = z.output<typeof autodeskDownloadDerivativeInputSchema>
