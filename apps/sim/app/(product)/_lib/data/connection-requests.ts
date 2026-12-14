'use client'

import { getErrorMessage } from '@sim/utils/errors'
import { isApiClientError } from '@/lib/api/client/errors'
import type { OrganizationConnectionRequestPolicyState } from '@/lib/api/contracts/organization-accounts'
import {
  CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT,
  CONNECTION_REQUEST_DAILY_LIMIT_MAX,
  connectionRequestPolicySchema,
  FREE_MAIL_DOMAINS,
  normalizeConnectionRequestList,
  storedConnectionRequestPolicySchema,
} from '@/lib/credential-groups/connection-request-policy'
import { toast } from '@/lib/toast/sink'
import { plural } from '@/app/(product)/_lib/shared/plural'
import {
  useOrganizationConnectionRequestPolicy,
  useUpdateOrganizationConnectionRequestPolicy,
} from '@/hooks/queries/organization-accounts'

export type ConnectionRequestState = OrganizationConnectionRequestPolicyState
export type ConnectionRequestPolicy = NonNullable<ConnectionRequestState['policy']>

/** Every workspace the Access tab already allows, as the workspace picker offers it. */
export const ALL_WORKSPACES = 'all'

/** Whether the policy could be turned on as it stands, or still needs the admin to fill it in. */
export function canEnableConnectionRequests(policy: ConnectionRequestPolicy): boolean {
  return connectionRequestPolicySchema.safeParse({ ...policy, enabled: true }).success
}

export function summarizeConnectionRequests(policy: ConnectionRequestPolicy): string {
  return [
    policy.workspaces.mode === 'all'
      ? 'All allowed workspaces'
      : plural(policy.workspaces.workspaceIds.length, 'workspace'),
    policy.emailDomains.join(', '),
    plural(policy.providers.length, 'integration'),
    `${policy.dailyLimit} a day`,
    policy.sendEmail ? 'Email on' : 'Email off',
  ].join(' · ')
}

/** The editor's fields as typed. */
export interface ConnectionRequestDraft {
  workspaces: ConnectionRequestPolicy['workspaces']
  domains: string
  providers: string[]
  dailyLimit: string
  sendEmail: boolean
}

export function connectionRequestDraft(
  policy: ConnectionRequestPolicy | null
): ConnectionRequestDraft {
  return {
    workspaces: policy?.workspaces ?? { mode: 'all' },
    domains: policy?.emailDomains.join(', ') ?? '',
    providers: policy?.providers ?? [],
    dailyLimit: String(policy?.dailyLimit ?? CONNECTION_REQUEST_DAILY_LIMIT_DEFAULT),
    sendEmail: policy?.sendEmail ?? true,
  }
}

/**
 * The policy a draft saves, with what is wrong with each field. The draft is held to the rules of
 * an enabled policy whatever `enabled` is, so a saved draft can be turned on later.
 */
export function readConnectionRequestDraft(draft: ConnectionRequestDraft, enabled: boolean) {
  const enteredDomains = draft.domains.split(',').map((domain) => domain.trim().replace(/^@/, ''))
  const emailDomains = normalizeConnectionRequestList(enteredDomains)
  const limit = Number(draft.dailyLimit)
  const limitValid =
    Number.isInteger(limit) && limit >= 1 && limit <= CONNECTION_REQUEST_DAILY_LIMIT_MAX
  const policy: ConnectionRequestPolicy = {
    enabled,
    workspaces: draft.workspaces,
    emailDomains,
    providers: draft.providers,
    dailyLimit: limit,
    sendEmail: draft.sendEmail,
  }
  return {
    policy,
    domainsError:
      storedConnectionRequestPolicySchema.shape.emailDomains.safeParse(enteredDomains).error
        ?.issues[0]?.message,
    freeMailDomains: emailDomains.filter((domain) => FREE_MAIL_DOMAINS.has(domain)),
    limitError:
      draft.dailyLimit && !limitValid
        ? `Enter a number from 1 to ${CONNECTION_REQUEST_DAILY_LIMIT_MAX}`
        : undefined,
    invalidReason: limitValid
      ? connectionRequestPolicySchema.safeParse({ ...policy, enabled: true }).error?.issues[0]
          ?.message
      : 'Enter a valid daily limit',
  }
}

/** The organization's workflow connection request policy, and saving it against its revision. */
export function useConnectionRequests(organizationId: string) {
  const state = useOrganizationConnectionRequestPolicy(organizationId)
  const update = useUpdateOrganizationConnectionRequestPolicy()
  return {
    state,
    pending: update.isPending,
    /** Rejects with the sentence the editor shows; a revision conflict asks the admin to reopen. */
    save: async (policy: ConnectionRequestPolicy) => {
      const revision = state.data?.revision
      if (revision === undefined) return
      try {
        await update.mutateAsync({ organizationId, revision, policy })
        toast.success('Connection requests updated')
      } catch (error) {
        throw new Error(
          isApiClientError(error) && error.status === 409
            ? 'Someone else changed these settings. Close and reopen to review'
            : getErrorMessage(error, 'Failed to update connection requests')
        )
      }
    },
  }
}
