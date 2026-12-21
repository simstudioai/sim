import { resolveReaderIdentityTokens } from '@/lib/knowledge/access/scope'
import { readerAccountTokens } from '@/lib/mothership/sources/accounts'
import { isSourcesEnabled } from '@/lib/mothership/sources/availability'

/** The most the assistant's memory takes for one reader, and the longest token it takes. */
const MAX_READER_TOKENS = 2000
const MAX_TOKEN_LENGTH = 500

/**
 * Everything that opens a document for a reader: their connected accounts, their verified address
 * and its groups, and where they are reading from. Undefined, which turns documents off for the
 * turn, when the organization has them off, when the crawler is bound to none of the person's
 * accounts, since every document is opened by one, and when there are too many to check, since
 * leaving some out would hide documents without saying so.
 */
export async function resolveReaderTokens(
  userId: string,
  owner: { organizationId: string | null; workspaceId: string | null }
): Promise<string[] | undefined> {
  const { organizationId, workspaceId } = owner
  if (!organizationId || !(await isSourcesEnabled(organizationId))) return undefined
  const accounts = await readerAccountTokens(userId, organizationId)
  if (!accounts.length) return undefined
  const identity = await resolveReaderIdentityTokens(userId, organizationId)
  if (!identity) return undefined
  /** One too long to be taken opens nothing anyway, and would fail all the others. */
  const tokens = [
    ...accounts,
    ...identity,
    ...(workspaceId ? [`w:${workspaceId}`] : []),
    `o:${organizationId}`,
  ].filter((token) => token.length <= MAX_TOKEN_LENGTH)
  return tokens.length > MAX_READER_TOKENS ? undefined : tokens
}
