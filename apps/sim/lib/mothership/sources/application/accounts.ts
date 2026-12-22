import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { assistantSourceAccount } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  bindAccount,
  clearObservations,
  mayBindPersonalAccounts,
  optInAccount,
  optOutAccount,
  ownSourceAccounts,
  reachesAccount,
} from '@/lib/mothership/sources/accounts'
import { isSourcesEnabled } from '@/lib/mothership/sources/availability'
import { isForgetPending } from '@/lib/mothership/sources/delivery'
import { dispatchAccessSync } from '@/lib/mothership/sources/dispatch'

/** How long someone turning crawling back on waits for what it found before to be cleared. */
const CLEARING_WAIT_MS = 5_000

interface AccountsInput {
  organizationId: string
}

/**
 * The crawler uses only someone's own connected accounts, and permission groups that keep someone
 * from personal connections keep it from theirs too.
 */
const sourceAccountOperations = {
  list: defineOrganizationOperation({
    id: 'organization.assistant_sources.accounts.list',
    minimumRole: 'member',
    capability: 'credentials.personal',
    principalKinds: ['session'],
  }),
  set: defineOrganizationOperation({
    id: 'organization.assistant_sources.accounts.set',
    minimumRole: 'member',
    capability: 'credentials.personal',
    principalKinds: ['session'],
  }),
}

type OwnAccount = Awaited<ReturnType<typeof ownSourceAccounts>>[number]

/**
 * `isCrawled` is true unless the account was opted out, whether or not the crawler is bound to it
 * yet. Whether the crawler can use it now is `needsReconnect`.
 */
const present = ({ credentialId, displayName, provider, needsReconnect, account }: OwnAccount) => ({
  credentialId,
  displayName,
  provider: provider.key,
  providerName: provider.name,
  needsReconnect,
  isCrawled: account?.status !== 'opted_out',
})

/** The person's connected accounts the crawler could use, and which ones they opted out. */
export const listSourceAccounts = defineAuthorizedOrganizationUseCase({
  operation: sourceAccountOperations.list,
  async execute({ context }: OrganizationUseCaseContext<AccountsInput>) {
    const { organizationId, userId } = context
    if (!(await isSourcesEnabled(organizationId))) return { enabled: false, accounts: [] }
    /** Connections that come only from a grant are never crawled, so none is listed as if it were. */
    if (!(await mayBindPersonalAccounts(userId, organizationId)))
      return { enabled: true, accounts: [] }
    return {
      enabled: true,
      accounts: (await ownSourceAccounts(userId, organizationId)).map(present),
    }
  },
})

interface SetInput extends AccountsInput {
  credentialId: string
  isCrawled: boolean
}

/**
 * Opts one connected account out of crawling, or back in. Opting out takes back all the crawler
 * found with it, and works even where the feature has since been turned off.
 */
export const setSourceAccount = defineAuthorizedOrganizationUseCase({
  operation: sourceAccountOperations.set,
  async execute({ input, context }: OrganizationUseCaseContext<SetInput>) {
    const { organizationId, userId } = context
    const { credentialId, isCrawled } = input
    const own = (await ownSourceAccounts(userId, organizationId)).find(
      (candidate) => candidate.credentialId === credentialId
    )
    if (!own?.accountToken) throw new OrchestrationError('not_found', 'Connected account not found')
    const { account, provider, accountToken } = own
    const values = { organizationId, userId, credentialId, provider: provider.key, accountToken }
    if (isCrawled === present(own).isCrawled && (!isCrawled || account))
      return { account: present(own), changed: null }

    if (!isCrawled) {
      const changed = await optOutAccount(values)
      return { account: { ...present(own), isCrawled: false }, changed }
    }
    if (!(await isSourcesEnabled(organizationId)))
      throw new OrchestrationError('not_found', 'Connected account not found')
    /**
     * One account, one owner: another member who reaches it cannot undo the owner's opt-out, unless
     * the owner no longer reaches it, which would leave it off for good.
     */
    const owner = account ? account.userId : userId
    if (
      owner !== null &&
      owner !== userId &&
      (await reachesAccount(owner, organizationId, accountToken))
    )
      throw new OrchestrationError(
        'forbidden',
        `Only the member whose connection the crawler uses for this ${provider.name} account can turn its crawling back on`
      )
    if (own.needsReconnect)
      throw new OrchestrationError('conflict', `Reconnect your ${provider.name} account first`)
    if (!(await mayBindPersonalAccounts(userId, organizationId)))
      throw new OrchestrationError(
        'forbidden',
        "Your access to personal connections comes from a grant, which doesn't let the assistant's crawler use them. Ask an organization admin."
      )
    /** An account the crawler stopped using, opted out or withdrawn, is cleared first. */
    const [before] = account
      ? [account]
      : await db
          .select({ id: assistantSourceAccount.id })
          .from(assistantSourceAccount)
          .where(
            and(
              eq(assistantSourceAccount.organizationId, organizationId),
              eq(assistantSourceAccount.accountToken, accountToken)
            )
          )
    const isCleared = !before || (await clearObservations(before.id, Date.now() + CLEARING_WAIT_MS))
    if (!isCleared || (await isForgetPending(organizationId, accountToken)))
      throw new OrchestrationError(
        'conflict',
        `What the crawler found with your ${provider.name} account before is still being removed. Try again in a few minutes.`
      )
    const bound =
      (account
        ? await optInAccount(account.id, owner, { userId, credentialId })
        : await bindAccount(values)) ??
      /** The sweep may have bound it through this same connection a moment ago. */
      (await ownSourceAccounts(userId, organizationId)).find(
        (candidate) =>
          candidate.credentialId === credentialId &&
          candidate.account?.credentialId === credentialId &&
          candidate.account.status === 'active'
      )?.account
    if (!bound)
      throw new OrchestrationError(
        'conflict',
        `The crawler already uses this ${provider.name} account through another connection`
      )
    return { account: present({ ...own, account: bound }), changed: bound.id }
  },
  projectAudit: ({ input, result }) =>
    result.changed
      ? {
          action: AuditAction.CREDENTIAL_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: input.credentialId,
          description: input.isCrawled
            ? "Turned the assistant's crawling back on for a connected account"
            : "Opted a connected account out of the assistant's crawling",
          metadata: { provider: result.account.provider, isCrawled: input.isCrawled },
        }
      : [],
  afterSuccess: ({ input, result }) =>
    input.isCrawled && result.changed ? dispatchAccessSync(result.changed) : undefined,
})
