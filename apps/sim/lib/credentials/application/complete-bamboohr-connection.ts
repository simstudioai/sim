import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { account } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { launchScopedCredentialConnection } from '@/lib/credentials/application/launch-scoped-credential-connection'
import { deleteOrphanedOAuthAccount } from '@/lib/credentials/deletion'
import { processCredentialDraft } from '@/lib/credentials/draft-processor'
import { createBambooHRAccountId } from '@/lib/oauth/bamboohr'
import { exchangeBambooHRAuthorizationCode } from '@/lib/oauth/bamboohr-token.server'
import { resolveConnectDraftOutboundScope } from '@/lib/oauth/connect-scope.server'

const PROVIDER_ID = 'bamboohr'

/**
 * Finishes a BambooHR connection. The draft's owner policy is checked again before the code is
 * spent, since access can change while the user is at BambooHR. Each connection gets its own
 * account row; a reconnect moves the credential onto the new row and the old one is deleted.
 */
export async function completeBambooHRConnection(params: {
  principal: SessionPrincipal
  draftId: string
  code: string
  companyDomain: string
  signal?: AbortSignal
}): Promise<void> {
  const { principal, companyDomain } = params
  const { userId } = principal
  const { draft } = await launchScopedCredentialConnection({
    principal,
    input: { draftId: params.draftId },
  })
  if (draft.providerId !== PROVIDER_ID) {
    throw new OrchestrationError('validation', 'Credential draft is not for BambooHR')
  }

  const inDraftScope = await resolveConnectDraftOutboundScope({
    draftId: draft.id,
    userId,
    providerId: PROVIDER_ID,
  })
  const tokens = await inDraftScope(() =>
    exchangeBambooHRAuthorizationCode({
      code: params.code,
      companyDomain,
      signal: params.signal,
    })
  )

  const accountId = generateId()
  const now = new Date()
  await db.insert(account).values({
    id: accountId,
    accountId: createBambooHRAccountId(companyDomain, generateId()),
    providerId: PROVIDER_ID,
    userId,
    ...tokens,
    createdAt: now,
    updatedAt: now,
  })
  try {
    await processCredentialDraft({ draftId: draft.id, userId, providerId: PROVIDER_ID, accountId })
  } catch (error) {
    await deleteOrphanedOAuthAccount(accountId)
    throw error
  }
}
