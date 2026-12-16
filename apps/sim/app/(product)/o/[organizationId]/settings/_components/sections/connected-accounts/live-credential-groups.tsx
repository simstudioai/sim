'use client'

import { useQueryState } from 'nuqs'
import {
  type CredentialGroupManagement,
  useDatabricksConfiguration,
  useHexHost,
  useLiveCredentialGroupActions,
  useLiveWorkspaceGrantSearch,
} from '@/app/(product)/_lib/data/credential-group-actions'
import {
  credentialGroupTabParser,
  useLiveCredentialGroupPeople,
} from '@/app/(product)/_lib/data/credential-group-people'
import type { CredentialGroupsData } from '@/app/(product)/_lib/data/models/connected-accounts'
import { ConnectionRequests } from '@/app/(product)/o/[organizationId]/settings/_components/sections/connected-accounts/connection-requests'
import { CredentialGroups } from '@/app/(product)/o/[organizationId]/settings/_components/sections/connected-accounts/credential-groups'
import { SlackMemberSetup } from '@/app/(product)/o/[organizationId]/settings/_components/sections/connected-accounts/slack-member-setup'

interface LiveCredentialGroupsProps {
  organizationId: string
  data: CredentialGroupsData
  management: CredentialGroupManagement
}

/** Credential Groups on live data: read on the server, edited through the account mutations. */
export function LiveCredentialGroups({
  organizationId,
  data,
  management,
}: LiveCredentialGroupsProps) {
  const actions = useLiveCredentialGroupActions(organizationId, management)
  const databricks = useDatabricksConfiguration(organizationId, management.databricksConfigured)
  const hexHost = useHexHost(organizationId, management.hexConfigured)
  const workspaceSearch = useLiveWorkspaceGrantSearch(organizationId)
  const { groupId } = management
  const [tab] = useQueryState('tab', credentialGroupTabParser)
  const people = useLiveCredentialGroupPeople(
    organizationId,
    management.expected,
    Boolean(groupId) && data.canManage && tab === 'people'
  )
  return (
    <CredentialGroups
      data={{ ...data, databricks, hexHost }}
      people={people}
      actions={actions}
      workspaceSearch={workspaceSearch}
      shallow={false}
      connectionRequests={<ConnectionRequests organizationId={organizationId} />}
      renderSlackSetup={(_provider, onClose) =>
        groupId && (
          <SlackMemberSetup
            organizationId={organizationId}
            credentialGroupId={groupId}
            onClose={onClose}
          />
        )
      }
    />
  )
}
