/** What a search for one term found in the owner's sources. Nothing here may reach the summary. */
export interface TermEvidence {
  term: string
  results: { title: string; snippet: string }[]
}
