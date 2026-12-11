import { z } from 'zod'

/** What the model answers with. Sim writes the Markdown, so none of it is trusted as Markdown. */
export const summarySchema = z.object({
  gist: z.string(),
  topics: z.array(
    z.object({
      heading: z.string(),
      points: z.array(z.object({ text: z.string(), details: z.array(z.string()) })),
    })
  ),
  nextSteps: z.array(
    z.object({
      owner: z.string().describe('The person as named in the meeting, or empty.'),
      task: z.string(),
      line: z
        .number()
        .nullable()
        .describe("The transcript line's number, or null for an item only in the owner's notes."),
    })
  ),
})

/** The answer, with the terms in it worth looking up. */
export const draftSchema = summarySchema.extend({ misheardTerms: z.array(z.string()) })

export const correctionsSchema = z.object({
  corrections: z.array(z.object({ term: z.string(), correction: z.string() })),
})

export type SummaryAnswer = z.output<typeof summarySchema>
export type SummaryDraft = z.output<typeof draftSchema>
