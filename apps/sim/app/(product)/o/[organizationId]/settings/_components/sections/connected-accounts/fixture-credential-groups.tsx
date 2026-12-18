'use client'

import { useState } from 'react'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { useRouter } from 'next/navigation'
import { toast } from '@/lib/toast/sink'
import { FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRow } from '@/app/(product)/_components/settings-parts/settings-section'
import type {
  CredentialGroupActions,
  WorkspaceGrant,
  WorkspaceGrantSearch,
} from '@/app/(product)/_lib/data/credential-group-actions'
import { useCredentialGroupPeopleSearch } from '@/app/(product)/_lib/data/credential-group-people'
import type {
  CredentialGroupPeople,
  CredentialGroupPerson,
  CredentialGroupsFixture,
} from '@/app/(product)/_lib/data/models/connected-accounts'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { useSettingsFixtureDraft } from '@/app/(product)/_lib/data/settings-providers'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { CredentialGroups } from '@/app/(product)/o/[organizationId]/settings/_components/sections/connected-accounts/credential-groups'

/** The example's search: its workspaces without access, filtered in place. */
function useFixtureWorkspaceGrantSearch(
  workspaces: readonly { id: string; name: string }[],
  grants: readonly WorkspaceGrant[]
): WorkspaceGrantSearch {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  return {
    query,
    setQuery,
    setOpen: () => {},
    matches: workspaces.filter(
      (workspace) =>
        !grants.some((grant) => grant.workspaceId === workspace.id) &&
        workspace.name.toLowerCase().includes(term)
    ),
    loading: false,
  }
}

/** The example's whole roster, filtered by the URL's search. */
function useFixtureCredentialGroupPeople(
  people: readonly CredentialGroupPerson[]
): CredentialGroupPeople {
  const [search] = useCredentialGroupPeopleSearch()
  const query = search.trim().toLowerCase()
  return {
    rows: people.filter((person) => person.email.toLowerCase().includes(query)),
    pending: false,
    failure: null,
  }
}

interface FixtureSlackSetupProps {
  slackTeams: readonly string[]
  configured: boolean
  onAdd: () => Promise<void>
  onClose: () => void
}

/** The example's Slack setup: choosing the installed workspace adds the provider to the draft. */
function FixtureSlackSetup({ slackTeams, configured, onAdd, onClose }: FixtureSlackSetupProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const [team, setTeam] = useState<string | null>(null)
  const selectedTeam = team ?? (slackTeams.length === 1 ? slackTeams[0] : null)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title='Set up Slack app'
      footerStartAction={{
        label: selectedTeam ? 'Manage Sim Search app' : 'Install Sim Search',
        onClick: () => router.push(hrefFor(surfaceHref(scope, '/settings/search-slack'))),
      }}
      confirmLabel={!slackTeams.length || configured ? 'Done' : 'Verify and add'}
      confirmDisabled={slackTeams.length > 1 && !selectedTeam}
      onConfirm={() => {
        if (selectedTeam && !configured) return onAdd()
      }}
    >
      <FieldStack>
        {slackTeams.length > 1 ? (
          <Combobox
            label='Sim Search app'
            searchLabel='Search Slack workspaces'
            placeholder='Select the Slack workspace'
            options={slackTeams}
            value={selectedTeam}
            onValueChange={setTeam}
          />
        ) : (
          <SettingsRow
            label='Sim Search app'
            description={
              selectedTeam
                ? `Installed in ${selectedTeam}`
                : 'Install Sim Search in your Slack workspace to connect member accounts.'
            }
          />
        )}
        {selectedTeam && (
          <SettingsRow
            label='Member accounts'
            description='Verify member permissions. Members will need to reconnect if their app or permissions change'
          />
        )}
      </FieldStack>
    </Dialog>
  )
}

/** Credential Groups on the session's example: every edit stays in the fixture draft. */
export function FixtureCredentialGroups({ data }: { data: CredentialGroupsFixture }) {
  const { data: groups, update } = useSettingsFixtureDraft('connected-accounts', data)
  const people = useFixtureCredentialGroupPeople(groups.people)
  const workspaceSearch = useFixtureWorkspaceGrantSearch(groups.workspaces, groups.grants)
  const actions: CredentialGroupActions = {
    setUp: async () => update((current) => ({ ...current, setup: true })),
    addProvider: async (item) =>
      update((current) => ({ ...current, configured: [...current.configured, item.key] })),
    removeProvider: async (item) =>
      update((current) => ({
        ...current,
        configured: current.configured.filter((key) => key !== item.key),
        databricks: item.provider === 'databricks' ? undefined : current.databricks,
        hexHost: item.provider === 'hex' ? undefined : current.hexHost,
      })),
    updateConfigurations: async () => {
      toast.success('Configurations updated')
    },
    saveDatabricks: async ({ name, url, clientId, clientSecret }) =>
      update((current) => {
        const key = current.catalog.find((item) => item.provider === 'databricks')?.key
        return {
          ...current,
          databricks: {
            name,
            url,
            clientId,
            hasSecret: Boolean(clientSecret.trim() || current.databricks?.hasSecret),
          },
          configured:
            key && !current.configured.includes(key)
              ? [...current.configured, key]
              : current.configured,
        }
      }),
    saveHex: async (host) =>
      update((current) => {
        const key = current.catalog.find((item) => item.provider === 'hex')?.key
        return {
          ...current,
          hexHost: host,
          configured:
            key && !current.configured.includes(key)
              ? [...current.configured, key]
              : current.configured,
        }
      }),
    invite: async (emails) => {
      update((current) => ({
        ...current,
        people: [
          ...current.people.filter((person) => !emails.includes(person.email.toLowerCase())),
          ...emails.map((email) => ({
            id: email,
            email,
            status: 'invited' as const,
            accounts:
              current.people.find((person) => person.email.toLowerCase() === email)?.accounts ?? [],
            requestedByWorkflow: false,
            emailed: true,
            remindable: true,
          })),
        ],
      }))
      return null
    },
    reinvite: async (email) => {
      await actions.invite([email])
    },
    resend: async (_personId, emailed) => {
      toast.success(emailed ? 'Reminder sent' : 'Email sent')
    },
    revoke: async (personId) =>
      update((current) => ({
        ...current,
        people: current.people.map((person) =>
          person.id === personId
            ? { ...person, status: 'revoked' as const, accounts: [], remindable: false }
            : person
        ),
      })),
    saveGrants: async (grants) => update((current) => ({ ...current, grants })),
  }
  return (
    <CredentialGroups
      data={groups}
      people={people}
      actions={actions}
      workspaceSearch={workspaceSearch}
      shallow
      renderSlackSetup={(provider, onClose) => (
        <FixtureSlackSetup
          slackTeams={groups.slackTeams ?? []}
          configured={groups.configured.includes(provider.key)}
          onAdd={() => actions.addProvider(provider)}
          onClose={onClose}
        />
      )}
    />
  )
}
