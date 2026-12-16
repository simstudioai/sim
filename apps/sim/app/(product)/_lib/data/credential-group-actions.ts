'use client'

import { useState } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import type { UpdateCredentialGroupBody } from '@/lib/api/contracts/credential-groups'
import { isOrganizationCredentialType } from '@/lib/credential-groups/credential-types'
import {
  isManagedMcpConnectorId,
  MANAGED_MCP_CONNECTORS,
} from '@/lib/credential-groups/managed-mcp-connectors'
import {
  getCredentialGroupProviderService,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'
import { toast } from '@/lib/toast/sink'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import type { CredentialGroupExpectedAccounts } from '@/app/(product)/_lib/data/models/connected-accounts'
import {
  useAddOrganizationAccountMcpProvider,
  useConfigureOrganizationHex,
  useConfigureOrganizationMcp,
  useInviteOrganizationAccountPeople,
  useOrganizationAccountWorkspaceSearch,
  useOrganizationDatabricksSetup,
  useOrganizationHexSetup,
  useRemoveOrganizationAccountMcpProvider,
  useResendOrganizationAccountInvitation,
  useRevokeOrganizationAccountEnrollment,
  useUpdateOrganizationAccountWorkspaceAccess,
} from '@/hooks/queries/organization-account-management'
import {
  useEnsureOrganizationAccounts,
  useUpdateOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'
import { useDebounce } from '@/hooks/use-debounce'
import { DEFAULT_HEX_HOST } from '@/tools/hex/utils'

interface CredentialProviderChoice {
  key: string
  provider: string
  method: 'oauth' | 'mcp'
}

export interface WorkspaceGrant {
  workspaceId: string
  types: 'all' | string[]
}

export interface DatabricksDraft {
  name: string
  url: string
  clientId: string
  /** Blank keeps the stored secret. */
  clientSecret: string
}

/** Addresses a send could not reach, kept in the form with the notice explaining them. */
interface InviteFailure {
  failed: string[]
  notice: string
}

/**
 * The Credential Groups edits, filled by the session's example on fixtures and by the organization
 * account mutations on live data. Each settles with its change, so a dialog holds on it. `setUp`,
 * `reinvite` and `resend` start from a button or menu and raise a failure as a toast; the rest
 * reject, and the dialog that started them shows the reason.
 */
export interface CredentialGroupActions {
  setUp: () => Promise<void>
  addProvider: (provider: CredentialProviderChoice) => Promise<void>
  removeProvider: (provider: CredentialProviderChoice) => Promise<void>
  updateConfigurations: () => Promise<void>
  saveDatabricks: (draft: DatabricksDraft) => Promise<void>
  /** Adds Hex on a workspace host, such as eu.hex.tech, or moves it to another one. */
  saveHex: (host: string) => Promise<void>
  /** Resolves to the failures when only some addresses were sent. */
  invite: (emails: string[]) => Promise<InviteFailure | null>
  /** Invites a revoked person again, raising a refused send as a toast. */
  reinvite: (email: string) => Promise<void>
  /** Sends a pending person's request again: a reminder once one was emailed. */
  resend: (personId: string, emailed: boolean) => Promise<void>
  revoke: (personId: string) => Promise<void>
  saveGrants: (grants: WorkspaceGrant[]) => Promise<void>
}

type ProviderOptions = NonNullable<UpdateCredentialGroupBody['options']>

/**
 * What the live edits need beyond the view: the group, its saved options and access revision, and
 * the accounts each person is expected to connect, which decide whether a reminder is offered.
 */
export interface CredentialGroupManagement {
  groupId: string | null
  options: ProviderOptions
  accessRevision: number
  databricksConfigured: boolean
  hexConfigured: boolean
  expected: CredentialGroupExpectedAccounts
}

/**
 * The Add workspace picker's search: the workspaces that do not have access yet whose name matches
 * what the admin typed.
 */
export interface WorkspaceGrantSearch {
  query: string
  setQuery: (query: string) => void
  /** The picker searches only while it is open. */
  setOpen: (open: boolean) => void
  matches: readonly { id: string; name: string }[]
  loading: boolean
  error?: string
  retry?: () => void
}

/**
 * Searches the organization's workspaces without access on the server, however many it has. A
 * match list shows only once it answers the query as typed, never a previous query's.
 */
export function useLiveWorkspaceGrantSearch(organizationId: string): WorkspaceGrantSearch {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const term = useDebounce(query.trim(), SEARCH_DEBOUNCE_MS)
  const search = useOrganizationAccountWorkspaceSearch(organizationId, term, { enabled: open })
  const waiting = query.trim() !== term || search.isPlaceholderData
  return {
    query,
    setQuery,
    setOpen,
    matches: waiting || search.isError ? [] : (search.data?.workspaces ?? []),
    loading: waiting || search.isPending,
    error: search.error?.message,
    retry: () => void search.refetch(),
  }
}

export function useDatabricksConfiguration(organizationId: string, configured: boolean) {
  const setup = useOrganizationDatabricksSetup(organizationId, configured)
  const server = setup.data?.server
  return server
    ? {
        name: server.name,
        url: server.url ?? '',
        clientId: server.oauthClientId ?? '',
        hasSecret: server.hasOauthClientSecret,
      }
    : undefined
}

/** The workspace host the Hex setup form starts from before Hex is added. */
export const HEX_SETUP_DEFAULT_HOST = DEFAULT_HEX_HOST

/** The host Hex is connected on, once it is added; undefined until that loads. */
export function useHexHost(organizationId: string, configured: boolean) {
  return useOrganizationHexSetup(organizationId, configured).data?.host
}

/**
 * Credential Groups on live data, over the same organization account mutations the legacy section
 * used. The section reads on the server, so each successful edit refreshes the route.
 */
export function useLiveCredentialGroupActions(
  organizationId: string,
  management: CredentialGroupManagement
): CredentialGroupActions {
  const router = useRouter()
  const ensure = useEnsureOrganizationAccounts()
  const update = useUpdateOrganizationAccounts()
  const addMcp = useAddOrganizationAccountMcpProvider()
  const removeMcp = useRemoveOrganizationAccountMcpProvider()
  const configureMcp = useConfigureOrganizationMcp()
  const configureHex = useConfigureOrganizationHex()
  const invite = useInviteOrganizationAccountPeople()
  const resend = useResendOrganizationAccountInvitation()
  const revoke = useRevokeOrganizationAccountEnrollment()
  const updateAccess = useUpdateOrganizationAccountWorkspaceAccess()
  const { groupId, options } = management

  async function updateOptions(next: ProviderOptions) {
    if (!groupId) throw new Error('Set up credential groups first')
    await update.mutateAsync({ organizationId, groupId, update: { options: next } })
  }

  async function sendInvites(emails: string[]): Promise<InviteFailure | null> {
    const result = await invite.mutateAsync({ organizationId, emails })
    router.refresh()
    const failures = result.results.filter((item) => !item.success)
    if (failures.length === 0) {
      toast.success(
        result.sentCount === 1
          ? 'Connection request sent'
          : `${result.sentCount} connection requests sent`
      )
      return null
    }
    return {
      failed: failures.map((item) => item.email),
      notice:
        result.sentCount > 0
          ? `${result.sentCount} sent. ${failures.length} failed: ${failures.map((item) => item.email).join(', ')}`
          : `No invitations were sent: ${failures.map((item) => `${item.email} (${item.error})`).join(', ')}`,
    }
  }

  return {
    setUp: async () => {
      try {
        await ensure.mutateAsync({ organizationId })
        router.refresh()
      } catch (error) {
        toast.error(getErrorMessage(error, 'Could not set up credential groups'))
      }
    },
    addProvider: async ({ method, provider }) => {
      if (method === 'mcp') {
        if (!isManagedMcpConnectorId(provider) || provider === 'databricks' || provider === 'hex')
          throw new Error('This provider is added through its own setup')
        await addMcp.mutateAsync({ organizationId, connectorId: provider })
        toast.success(`${MANAGED_MCP_CONNECTORS[provider].name} added`)
      } else {
        if (!isCredentialGroupProvider(provider) || provider === 'slack')
          throw new Error('This provider is added through its own setup')
        const service = getCredentialGroupProviderService(provider)
        await updateOptions([...options, { provider, label: service.name, required: false }])
        toast.success(`${service.name} added`)
      }
      router.refresh()
    },
    removeProvider: async ({ method, provider }) => {
      if (method === 'mcp') {
        if (!isManagedMcpConnectorId(provider)) throw new Error('Unknown provider')
        await removeMcp.mutateAsync({ organizationId, connectorId: provider })
      } else {
        await updateOptions(options.filter((option) => option.provider !== provider))
      }
      toast.success('Provider removed')
      router.refresh()
    },
    updateConfigurations: async () => {
      try {
        await updateOptions(options)
      } catch (error) {
        throw new Error(getErrorMessage(error, 'Could not update provider configurations'))
      }
      toast.success('Provider configurations updated')
      router.refresh()
    },
    saveDatabricks: async ({ name, url, clientId, clientSecret }) => {
      const fields = {
        organizationId,
        name,
        url,
        oauthClientId: clientId,
        ...(clientSecret.trim() ? { oauthClientSecret: clientSecret.trim() } : {}),
      }
      if (management.databricksConfigured) await configureMcp.mutateAsync(fields)
      else await addMcp.mutateAsync({ ...fields, connectorId: 'databricks' })
      toast.success(
        management.databricksConfigured ? 'Databricks configuration saved' : 'Databricks added'
      )
      router.refresh()
    },
    saveHex: async (host) => {
      if (management.hexConfigured) await configureHex.mutateAsync({ organizationId, host })
      else await addMcp.mutateAsync({ organizationId, connectorId: 'hex', host })
      toast.success(management.hexConfigured ? 'Hex configuration saved' : 'Hex added')
      router.refresh()
    },
    invite: sendInvites,
    reinvite: async (email) => {
      try {
        const failure = await sendInvites([email])
        if (failure) toast.error(failure.notice)
      } catch (error) {
        toast.error(getErrorMessage(error, 'Could not send the invitation'))
      }
    },
    resend: async (enrollmentId, emailed) => {
      try {
        await resend.mutateAsync({ organizationId, enrollmentId })
        toast.success(emailed ? 'Reminder sent' : 'Email sent')
        router.refresh()
      } catch (error) {
        toast.error(getErrorMessage(error, 'Could not resend the invitation'))
      }
    },
    revoke: async (enrollmentId) => {
      await revoke.mutateAsync({ organizationId, enrollmentId })
      toast.success('Access revoked')
      router.refresh()
    },
    saveGrants: async (grants) => {
      await updateAccess.mutateAsync({
        organizationId,
        revision: management.accessRevision,
        grants: grants.map((grant) => ({
          workspaceId: grant.workspaceId,
          access:
            grant.types === 'all'
              ? { mode: 'all' as const }
              : {
                  mode: 'selected' as const,
                  credentialTypes: grant.types.map((type) => {
                    if (!isOrganizationCredentialType(type))
                      throw new Error(`Unknown credential type ${type}`)
                    return type
                  }),
                },
        })),
      })
      toast.success('Workspace access updated')
      router.refresh()
    },
  }
}
