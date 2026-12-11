import { LLM_KEY_POOLS } from '@sim/deployment-config/env-capabilities'
import { z } from 'zod'
import { getRotatingApiKey } from '@/lib/core/config/api-keys'
import { SummaryError } from '@/lib/meetings/summary/errors'
import {
  COMBINE_SYSTEM_PROMPT,
  combinePrompt,
  DRAFT_SYSTEM_PROMPT,
  draftPrompt,
  formatLine,
  type SummaryInput,
} from '@/lib/meetings/summary/prompt'
import { renderSummary } from '@/lib/meetings/summary/render'
import { type SummaryAnswer, summarySchema } from '@/lib/meetings/summary/schema'
import { executeProviderRequest } from '@/providers'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import type { ProviderResponse } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'

/** Includes thinking. A three-hour meeting's notes take a fifth of it. */
const MAX_OUTPUT_TOKENS = 20_000
const CHARS_PER_TOKEN = 4
const CHUNK_MAX_CHARS = 60_000 * CHARS_PER_TOKEN

export interface WrittenSummary {
  gist: string
  body: string
  model: string
}

interface SummaryServices {
  signal: AbortSignal
  /**
   * Called after every model call that answered, whether or not the answer was any use, with what
   * the call was for.
   */
  onUsage: (call: string, response: ProviderResponse) => Promise<void>
}

/**
 * The platform key for a provider with a key pool (Google's pool is `gemini`). A provider
 * without one, such as Bedrock on the AWS credential chain, signs requests on its own.
 */
function platformKeyFor(provider: string): string | undefined {
  const pool = provider === 'google' ? 'gemini' : provider
  return pool in LLM_KEY_POOLS ? getRotatingApiKey(pool) : undefined
}

/** One answer from the model. It is given no tools, so nothing said in a meeting can make it act. */
async function ask<T>(
  call: string,
  schema: z.ZodType<T>,
  systemPrompt: string,
  prompt: string,
  { signal, onUsage }: SummaryServices
): Promise<T> {
  const model = resolveDeploymentDefaultModel()
  const provider = getProviderFromModel(model)
  const { $schema: _draft, ...jsonSchema } = z.toJSONSchema(schema)
  const response = await executeProviderRequest(provider, {
    model,
    apiKey: platformKeyFor(provider),
    systemPrompt,
    messages: [{ role: 'user', content: prompt }],
    responseFormat: { name: 'meeting_summary', schema: jsonSchema, strict: true },
    thinkingLevel: 'low',
    maxTokens: MAX_OUTPUT_TOKENS,
    abortSignal: signal,
  })
  if (response instanceof ReadableStream || 'stream' in response)
    throw new Error('Expected a complete answer, not a stream')
  await onUsage(call, response)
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

async function answer(input: SummaryInput, services: SummaryServices): Promise<SummaryAnswer> {
  const chunks = chunkTranscript(input)
  if (chunks.length === 1)
    return ask('draft', summarySchema, DRAFT_SYSTEM_PROMPT, draftPrompt(input, chunks[0]), services)
  const parts = await Promise.all(
    chunks.map((chunk, index) =>
      ask(
        `part-${index + 1}`,
        summarySchema,
        DRAFT_SYSTEM_PROMPT,
        draftPrompt(input, chunk, { number: index + 1, of: chunks.length }),
        services
      )
    )
  )
  return ask('combine', summarySchema, COMBINE_SYSTEM_PROMPT, combinePrompt(input, parts), services)
}

/** Writes a meeting's summary. */
export async function writeSummary(
  input: SummaryInput,
  services: SummaryServices
): Promise<WrittenSummary> {
  const model = resolveDeploymentDefaultModel()
  return { ...renderSummary(await answer(input, services), input), model }
}
