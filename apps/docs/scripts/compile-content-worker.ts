/**
 * A worker thread of `compile-content.ts`: compiles one authored page per message. Parsing MDX is
 * CPU-bound, so a full rebuild of every page spreads across the machine's cores.
 */
import { parentPort } from 'node:worker_threads'
import { getErrorMessage } from '@sim/utils/errors'
import { compileDocument } from '@/lib/content/compile'
import type { IntegrationFaq } from '@/lib/integrations/seo'

export interface PageCompileRequest {
  source: string
  body: string
  description: string
  faqs: readonly IntegrationFaq[]
}

export type PageCompileResponse =
  { result: Awaited<ReturnType<typeof compileDocument>> } | { error: string }

if (!parentPort) throw new Error('compile-content-worker.ts runs only as a worker thread')
const port = parentPort
port.on('message', async (request: PageCompileRequest) => {
  try {
    const result = await compileDocument(
      request.source,
      request.body,
      request.description,
      request.faqs
    )
    port.postMessage({ result } satisfies PageCompileResponse)
  } catch (error) {
    // Only the message crosses the thread, so it names the page, and an MDX syntax error (a
    // VFileMessage) its position, which that error keeps in `name`.
    const reason = getErrorMessage(error)
    const where =
      error instanceof Error && 'place' in error
        ? `${request.source}:${error.name}`
        : request.source
    const message = reason.startsWith(`${request.source}:`) ? reason : `${where}: ${reason}`
    port.postMessage({ error: message } satisfies PageCompileResponse)
  }
})
