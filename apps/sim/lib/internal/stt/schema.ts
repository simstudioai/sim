import { z } from 'zod'
import { resolvedSecretTraceProvenanceSchema, userFileSchema } from '@/lib/api/contracts/primitives'
import { RESOLVED_SECRET_PROVENANCE_FIELD } from '@/lib/execution/private-tool-metadata'

export const sttProviders = ['whisper', 'deepgram', 'elevenlabs', 'assemblyai', 'gemini'] as const
const MISSING_STT_FIELDS_ERROR = 'Missing required fields: provider and apiKey'

const sttUserFileSchema = userFileSchema.extend({
  type: z.string().optional().default(''),
})

const sttUserFileInputSchema = z.union([sttUserFileSchema, z.array(sttUserFileSchema)])

/** The model the Gemini transcription path runs when the call names none. */
export const DEFAULT_GEMINI_STT_MODEL = 'gemini-3.5-flash-lite'

export const sttOperationInputSchema = z
  .object({
    provider: z
      .string({ error: MISSING_STT_FIELDS_ERROR })
      .min(1, MISSING_STT_FIELDS_ERROR)
      .refine((provider) => sttProviders.includes(provider as (typeof sttProviders)[number]), {
        message: `Invalid provider. Must be one of: ${sttProviders.join(', ')}`,
      }),
    apiKey: z.string({ error: MISSING_STT_FIELDS_ERROR }).min(1, MISSING_STT_FIELDS_ERROR),
    model: z.string().optional(),
    audioFile: sttUserFileInputSchema.optional(),
    audioFileReference: sttUserFileInputSchema.optional(),
    audioUrl: z.string().optional(),
    language: z.string().optional(),
    timestamps: z.enum(['none', 'sentence', 'word']).optional(),
    diarization: z.boolean().optional(),
    translateToEnglish: z.boolean().optional(),
    prompt: z.string().optional(),
    temperature: z.coerce.number().optional(),
    sentiment: z.boolean().optional(),
    entityDetection: z.boolean().optional(),
    piiRedaction: z.boolean().optional(),
    summarization: z.boolean().optional(),
    [RESOLVED_SECRET_PROVENANCE_FIELD]: resolvedSecretTraceProvenanceSchema.optional(),
  })
  .passthrough()

export type SttOperationInput = z.output<typeof sttOperationInputSchema>
