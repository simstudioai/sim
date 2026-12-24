import { readerAccountTokens } from '@/lib/mothership/sources/accounts'
import { isSourcesEnabled } from '@/lib/mothership/sources/availability'

/** The most the assistant's memory takes for one reader, and the longest token it takes. */
const MAX_READER_TOKENS = 2000
const MAX_TOKEN_LENGTH = 500

/**
 * What opens a document for a reader: their own connected accounts, which are all a document names.
 * Undefined, which turns documents off for the turn, when the organization has them off, when the
 * crawler is bound to none of the person's accounts, and when there are too many to check, since
 * leaving some out would hide documents without saying so.
 */
export async function resolveReaderTokens(
  userId: string,
  organizationId: string | null
): Promise<string[] | undefined> {
  if (!organizationId || !(await isSourcesEnabled(organizationId))) return undefined
  const accounts = await readerAccountTokens(userId, organizationId)
  /** One too long to be taken opens nothing anyway, and would fail all the others. */
  const tokens = accounts.filter((token) => token.length <= MAX_TOKEN_LENGTH)
  return tokens.length && tokens.length <= MAX_READER_TOKENS ? tokens : undefined
}
