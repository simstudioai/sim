import type { LoadMoreState } from '@sim/emcn/scroll-area/use-load-more'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import type { listOrganizationAccountPeopleContract } from '@/lib/api/contracts/organization-accounts'
import { ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT } from '@/lib/credential-groups/limits'
import type { WorkspaceGrant } from '@/app/(product)/_lib/data/credential-group-actions'
import { credentialGroupCatalog } from '@/app/(product)/_lib/integrations/metadata.generated'

export interface CredentialProvider {
  key: string
  provider: string
  name: string
  method: 'oauth' | 'mcp'
}

/** The brand icon a provider draws with: GitHub repositories are GitHub's. */
export function credentialProviderIconId({ provider }: CredentialProvider): string {
  return provider === 'github-repositories' ? 'github' : provider.replaceAll('-', '_')
}

/** The most workspaces one account pool can grant access to. */
export const MAX_WORKSPACE_GRANTS = ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT

export interface DatabricksConfiguration {
  name: string
  url: string
  clientId: string
  hasSecret: boolean
}

/** The one state an admin acts on for a person, most urgent first. */
export const CREDENTIAL_GROUP_PERSON_STATUSES = {
  revoked: { label: 'Revoked', intent: 'neutral' },
  delivery_failed: { label: 'Email failed', intent: 'danger' },
  needs_reconnect: { label: 'Needs reconnect', intent: 'warning' },
  connected: { label: 'Connected', intent: 'success' },
  not_connected: { label: 'Not connected', intent: 'neutral' },
  expired: { label: 'Expired', intent: 'warning' },
  requested: { label: 'Requested', intent: 'info' },
  invited: { label: 'Invited', intent: 'info' },
} as const

type CredentialGroupPersonStatus = keyof typeof CREDENTIAL_GROUP_PERSON_STATUSES

export interface CredentialGroupPerson {
  id: string
  email: string
  status: CredentialGroupPersonStatus
  /** The connected accounts, a reconnect-needed one marked so. */
  accounts: string[]
  requestedByWorkflow: boolean
  /** Sim has emailed the request, so a reminder follows it. */
  emailed: boolean
  /** An account the pool collects is still missing or needs reconnecting, so a reminder helps. */
  remindable: boolean
}

type PeopleEnrollment = ContractJsonResponse<
  typeof listOrganizationAccountPeopleContract
>['enrollments'][number]

/**
 * Collapses an enrollment and its connections into the one status an admin acts on. A failed email
 * matters only until the person accepts; a broken connection outranks a working one so it is never
 * hidden; once accepted it is Not connected until an account is; an unaccepted request is Expired
 * past its expiry, Invited once Sim emailed it, and Requested when only a workflow asked.
 */
function personStatus(person: PeopleEnrollment): CredentialGroupPersonStatus {
  if (person.status === 'revoked') return 'revoked'
  if (person.status === 'delivery_failed' && !person.bound) return 'delivery_failed'
  const connections = [...person.connections, ...person.mcpConnections]
  if (connections.some((connection) => connection.status === 'needs_reauth'))
    return 'needs_reconnect'
  if (connections.some((connection) => connection.status === 'active')) return 'connected'
  if (person.status === 'in_progress' || person.status === 'completed' || person.bound)
    return 'not_connected'
  if (person.expired) return 'expired'
  if (person.sentAt) return 'invited'
  return person.requestedByWorkflow ? 'requested' : 'not_connected'
}

function accountLabel(name: string, count: number, status: string): string {
  const label = count > 1 ? `${name} · ${count}` : name
  return status === 'needs_reauth' ? `${label} (needs reconnect)` : label
}

/**
 * What everyone in a pool is asked to connect: its active OAuth options and its enabled MCP
 * servers.
 */
export interface CredentialGroupExpectedAccounts {
  providers: readonly string[]
  mcpServerIds: readonly string[]
}

/**
 * One person asked to connect accounts, with the accounts they have connected. A reminder is
 * offered while they need a reconnect or lack any account in `expected`.
 */
export function toCredentialGroupPerson(
  person: PeopleEnrollment,
  expected: CredentialGroupExpectedAccounts
): CredentialGroupPerson {
  const status = personStatus(person)
  const connected = new Set<string>(
    person.connections.filter((entry) => entry.status === 'active').map((entry) => entry.provider)
  )
  const connectedServers = new Set(
    person.mcpConnections
      .filter((entry) => entry.status === 'active')
      .map((entry) => entry.mcpServerId)
  )
  const missing =
    expected.providers.some((provider) => !connected.has(provider)) ||
    expected.mcpServerIds.some((id) => !connectedServers.has(id))
  return {
    id: person.id,
    email: person.email,
    status,
    accounts: [
      ...person.connections
        .filter((entry) => entry.status !== 'revoked')
        .map((entry) =>
          accountLabel(
            credentialGroupCatalog.find(
              (item) => item.method === 'oauth' && item.provider === entry.provider
            )?.name ?? entry.provider,
            entry.count,
            entry.status
          )
        ),
      ...person.mcpConnections
        .filter((entry) => entry.status !== 'revoked')
        .map((entry) => accountLabel(entry.name, entry.count, entry.status)),
    ],
    requestedByWorkflow: person.requestedByWorkflow,
    emailed: person.sentAt !== null,
    remindable: status !== 'revoked' && (status === 'needs_reconnect' || missing),
  }
}

/** The People tab's rows as its source pages them: the example's whole roster, or the live pages. */
export interface CredentialGroupPeople {
  rows: CredentialGroupPerson[]
  /** The first page has not answered yet. */
  pending: boolean
  failure: { message: string; retry: () => void } | null
  /** Absent where every row is already here. */
  loadMore?: LoadMoreState
}

export interface CredentialGroupsData {
  slackTeams?: readonly string[]
  databricks?: DatabricksConfiguration
  /** The hex.tech host Hex is connected on, such as eu.hex.tech. */
  hexHost?: string
  setup: boolean
  canManage: boolean
  catalog: CredentialProvider[]
  configured: string[]
  workspaces: { id: string; name: string }[]
  grants: WorkspaceGrant[]
  credentialTypes: { value: string; label: string }[]
  /**
   * The stable connect link of each active OAuth integration, by catalog key, which an admin copies
   * to send to people. It carries no secret. Absent on the example, which has no connect page.
   */
  connectLinks?: Record<string, string>
  /** How many people's connections need a reconnect, by catalog key; admins only, none absent. */
  needsReconnect?: Record<string, number>
}

/** The example's data, which also holds its whole People roster. */
export interface CredentialGroupsFixture extends CredentialGroupsData {
  people: CredentialGroupPerson[]
}
