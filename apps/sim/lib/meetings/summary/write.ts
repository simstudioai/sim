import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { z } from 'zod'
import { getRotatingApiKey } from '@/lib/core/config/api-keys'
import {
  acceptsCorrection,
  applyCorrections,
  type Correction,
} from '@/lib/meetings/summary/corrections'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { TermEvidence } from '@/lib/meetings/summary/evidence'
import {
  COMBINE_SYSTEM_PROMPT,
  CORRECT_SYSTEM_PROMPT,
  combinePrompt,
  correctPrompt,
  DRAFT_SYSTEM_PROMPT,
  draftPrompt,
  formatLine,
  type SummaryInput,
} from '@/lib/meetings/summary/prompt'
import { renderSummary } from '@/lib/meetings/summary/render'
import { correctionsSchema, draftSchema, type SummaryDraft } from '@/lib/meetings/summary/schema'
import { executeProviderRequest } from '@/providers'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

const logger = createLogger('MeetingSummary')

const MODEL = DEFAULT_BLOCK_MODEL
/** Includes thinking. A three-hour meeting's notes take a fifth of it. */
const MAX_OUTPUT_TOKENS = 20_000
const CHARS_PER_TOKEN = 4
const CHUNK_MAX_CHARS = 60_000 * CHARS_PER_TOKEN
const MAX_TERMS = 10
const TERM_MAX_CHARS = 100
/** What correcting misheard terms may add to the wait for a summary. */
const CORRECT_TIMEOUT_MS = 60_000

export interface WrittenSummary {
  gist: string
  body: string
  model: string
}

interface SummaryServices {
  signal: AbortSignal
  /** Called after every model call that answered, whether or not the answer was any use. */
  onUsage: (response: ProviderResponse) => Promise<void>
  lookUp: (terms: string[], signal: AbortSignal) => Promise<TermEvidence[]>
}

/** One answer from the model. It is given no tools, so nothing said in a meeting can make it act. */
async function ask<T>(
  schema: z.ZodType<T>,
  systemPrompt: string,
  prompt: string,
  { signal, onUsage }: Pick<SummaryServices, 'signal' | 'onUsage'>
): Promise<T> {
  const provider = getProviderFromModel(MODEL)
  const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(schema)
  const response = await executeProviderRequest(provider, {
    model: MODEL,
    apiKey: getRotatingApiKey(provider),
    systemPrompt,
    messages: [{ role: 'user', content: prompt }],
    responseFormat: { name: 'meeting_summary', schema: jsonSchema, strict: true },
    thinkingLevel: 'low',
    maxTokens: MAX_OUTPUT_TOKENS,
    abortSignal: signal,
  })
  if (response instanceof ReadableStream || 'stream' in response)
    throw new Error('Expected a complete answer, not a stream')
  await onUsage(response)
  const answer = schema.safeParse(parseJson(response.content))
  if (!answer.success) {
    throw new SummaryError('invalid_output', 'The model did not answer in the summary format')
  }
  return answer.data
}

/** Undefined for text that is not JSON; the parser's own error would quote the meeting. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The transcript as text, in as few pieces as fit the limit. */
function chunkTranscript({ lines, ownerName }: SummaryInput): string[] {
  const chunks: string[] = []
  let chunk = ''
  for (const line of lines) {
    const text = formatLine(line, ownerName)
    if (chunk && chunk.length + text.length >= CHUNK_MAX_CHARS) {
      chunks.push(chunk)
      chunk = ''
    }
    chunk = chunk ? `${chunk}\n${text}` : text
  }
  return chunk ? [...chunks, chunk] : chunks
}

async function writeDraft(input: SummaryInput, services: SummaryServices): Promise<SummaryDraft> {
  const chunks = chunkTranscript(input)
  if (chunks.length === 1)
    return ask(draftSchema, DRAFT_SYSTEM_PROMPT, draftPrompt(input, chunks[0]), services)
  const parts = await Promise.all(
    chunks.map((chunk, index) =>
      ask(
        draftSchema,
        DRAFT_SYSTEM_PROMPT,
        draftPrompt(input, chunk, { number: index + 1, of: chunks.length }),
        services
      )
    )
  )
  return ask(draftSchema, COMBINE_SYSTEM_PROMPT, combinePrompt(input, parts), services)
}

/** Better spellings of the draft's misheard terms. The model proposes them; Sim decides. */
async function findCorrections(
  { misheardTerms }: SummaryDraft,
  services: SummaryServices
): Promise<Correction[]> {
  const terms = [...new Set(misheardTerms.map((term) => term.trim()))]
    .filter((term) => term.length > 0 && term.length <= TERM_MAX_CHARS)
    .slice(0, MAX_TERMS)
  if (terms.length === 0) return []
  const signal = AbortSignal.any([services.signal, AbortSignal.timeout(CORRECT_TIMEOUT_MS)])
  const evidence = (await services.lookUp(terms, signal)).filter(
    ({ results }) => results.length > 0
  )
  if (evidence.length === 0) return []
  const { corrections } = await ask(
    correctionsSchema,
    CORRECT_SYSTEM_PROMPT,
    correctPrompt(evidence),
    { ...services, signal }
  )
  return corrections.filter((proposed) =>
    evidence.some(
      ({ term, results }) => term === proposed.term && acceptsCorrection(proposed, results)
    )
  )
}

/**
 * Writes a meeting's summary, then puts right the terms in it that were misheard. A summary may be
 * shared with people who cannot read the owner's documents, so all a search can change is how a
 * term is spelled.
 */
export async function writeSummary(
  input: SummaryInput,
  services: SummaryServices
): Promise<WrittenSummary> {
  const draft = await writeDraft(input, services)
  const corrections = await findCorrections(draft, services).catch((error: unknown) => {
    logger.warn('Leaving misheard terms in a meeting summary', { error: getErrorMessage(error) })
    return []
  })
  return { ...renderSummary(applyCorrections(draft, corrections), input), model: MODEL }
}
