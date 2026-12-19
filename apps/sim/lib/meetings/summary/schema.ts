import { z } from 'zod'

/** What the model answers with. Sim writes the Markdown, so none of it is trusted as Markdown. */
export const summarySchema = z.object({
  title: z.string(),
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
  nextStepsHeading: z
    .string()
    .default('Next steps')
    .describe('"Next steps", in the language of the summary.'),
  fromNotesLabel: z
    .string()
    .default('from notes')
    .describe('"from notes", in the language of the summary.'),
})

export type SummaryAnswer = z.output<typeof summarySchema>
