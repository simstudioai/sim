import { z } from 'zod'

interface V2RequestContextDescriptions {
  /** What `externalRef` means for this request, including any uniqueness it carries. */
  externalRef: string
  /** What `reason` explains. */
  reason: string
  /** The whole object's description. */
  context: string
}

/**
 * The caller's account of why an organization-level change was made: its own
 * reference, a reason, an approver, and supporting evidence, stored with the
 * audit record. Every field is optional; each endpoint says what its
 * `externalRef` does, since only some use it to make a call safe to repeat.
 */
export function v2RequestContextSchema(descriptions: V2RequestContextDescriptions) {
  return z
    .object({
      externalRef: z
        .string()
        .trim()
        .min(1, 'context.externalRef cannot be empty')
        .max(200, 'context.externalRef cannot exceed 200 characters')
        .optional()
        .describe(descriptions.externalRef),
      reason: z
        .string()
        .trim()
        .max(2000, 'context.reason cannot exceed 2000 characters')
        .optional()
        .describe(descriptions.reason),
      approvedBy: z
        .string()
        .trim()
        .max(320, 'context.approvedBy cannot exceed 320 characters')
        .optional()
        .describe(
          'Who approved the request, as your system names them. Stored with the audit record.'
        ),
      evidence: z
        .array(
          z.string().trim().min(1).max(2048, 'Each evidence entry cannot exceed 2048 characters')
        )
        .max(20, 'context.evidence cannot have more than 20 entries')
        .optional()
        .describe('Links or notes supporting the request. Stored with the audit record.'),
    })
    .strict()
    .describe(descriptions.context)
}

export type V2RequestContext = z.output<ReturnType<typeof v2RequestContextSchema>>
