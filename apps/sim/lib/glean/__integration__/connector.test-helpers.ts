/**
 * The Glean connector end to end, shared by its `connector-*.integration.ts` files: the real session,
 * the real MCP client and real Redis, against a local server that answers in Glean's formats.
 */
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach } from 'vitest'
import { FakeGlean, type FakeReply } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanTokens } from '@/lib/glean/token'
import type {
  GleanDiscoverResult,
  GleanItemKind,
  GleanItemRef,
  GleanMeetingRef,
} from '@/lib/glean/types'

/** Started fresh before every test by {@link useFakeGlean}; importers read the live binding. */
export let glean: FakeGlean
/** Sessions the running test opened, closed after it. */
export const openSessions: { close(): Promise<void> }[] = []

/** Starts a fresh fake Glean before every test and closes its sessions and the server after. */
export function useFakeGlean() {
  beforeEach(async () => {
    glean = new FakeGlean()
    await glean.start()
  })
  afterEach(async () => {
    await Promise.all(openSessions.splice(0).map((session) => session.close()))
    await glean.stop()
  })
}

/** Answers one tool call this way, then goes back to normal. */
export const once = (reply: FakeReply) => (label: string) =>
  label === 'POST tools/call' ? reply : undefined

export function tokensFrom(overrides: Partial<GleanTokens> = {}): GleanTokens {
  const token = (accessToken: string) => ({
    accessToken,
    grantedScopes: ['mcp'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  })
  return {
    getToken: async () => token('token-1'),
    refreshToken: async () => token('token-2'),
    ...overrides,
  }
}

export function openSession(tokens = tokensFrom(), userId = generateId()) {
  const session = createGleanSession({
    tokens,
    userId,
    signal: new AbortController().signal,
    scope: 'person',
  })
  openSessions.push(session)
  return session
}

type Session = ReturnType<typeof openSession>

export async function listAll(session: Session, kind: GleanItemKind, since?: Date) {
  const pages: GleanDiscoverResult[] = []
  let cursor: string | undefined
  do {
    const page = await session.discover(kind, { cursor, since })
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

export const id = (digit: string) => digit.repeat(32)
export const SUMMARY = id('a')
export const NOTES = id('b')
const TRANSCRIPT = id('c')
const SPOKEN = 'self:\nThe secret launch word is marmalade.'
export const SUMMARY_TEXT = 'We chose the blue boat.\n\n### Meeting Flow\n\n* Boats were compared.'

export function scribe(
  artifactId: string,
  created: string,
  text: string,
  title = 'Harbour review'
) {
  return {
    id: artifactId,
    title,
    type: 'scribe',
    owner: 'Robin Vale',
    created,
    updated: created,
    text,
  }
}

export const summaryPart = () => scribe(SUMMARY, '2026-03-02T10:30:10Z', SUMMARY_TEXT)
export const notesPart = () => scribe(NOTES, '2026-03-02T10:00:00Z', 'Ask Kim about paint')

export function transcript(attachments: string[]) {
  return {
    id: TRANSCRIPT,
    title: 'Harbour review',
    created: '2026-03-02T10:00:00Z',
    updated: '2026-03-02T10:30:09Z',
    text: SPOKEN,
    attachments: [...attachments.map((part) => `ARTIFACTS_scribe_${part}`), 'ASSISTANT_chat_ff'],
  }
}

export function paper(digit: string, owner = 'Robin Vale', updated = '2026-03-02T10:00:00Z') {
  return {
    id: id(digit),
    title: `Paper ${digit}`,
    type: 'paper',
    owner,
    created: '2026-03-01T09:00:00Z',
    updated,
    text: `# Paper ${digit}`,
  }
}

export const asMeeting = (ref: GleanItemRef | undefined) => ref as GleanMeetingRef

/** What stands in for a summary Glean had nothing to write from, in words of the tests' own. */
export const placeholder = (
  text = 'This one was too short to sum up.\n\n* Talk more\n* Try again'
) => ({
  ...summaryPart(),
  text,
  unlisted: true,
})
