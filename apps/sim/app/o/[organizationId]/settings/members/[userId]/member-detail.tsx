'use client'

import { useState } from 'react'
import { Chip, ChipLink, ChipTag, toast } from '@sim/emcn'
import { ArrowLeft, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { workspaceMemberRemovalLockReason } from '@/components/permissions'
import {
  getOrganizationSettingsHref,
  isOrganizationSettingsSectionAvailable,
} from '@/components/settings/navigation'
import type { SettingsAction, SettingsBackAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError } from '@/lib/api/client/errors'
import type { RosterMemberDetail } from '@/lib/api/contracts/organization'
import { useSession } from '@/lib/auth/client'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { AddToWorkspaceModal } from '@/app/o/[organizationId]/settings/members/[userId]/add-to-workspace-modal'
import { ManageCreditsModal } from '@/app/workspace/[workspaceId]/settings/components/manage-credits-modal'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  MemberRemovalDialog,
  OrganizationRoleControl,
  SeatClassControl,
  WorkspaceRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useAccessGrants } from '@/hooks/queries/access-grants'
import { useRemoveWorkspaceMember } from '@/hooks/queries/invitations'
import { useOrganizationRosterMember } from '@/hooks/queries/organization'
import { useMemberWorkspaceLookup } from '@/hooks/queries/organization-workspaces'

/** Loaded only where the grants section is available. */
const GrantRows = dynamic(
  () => import('@/ee/access-grants/components/grant-rows').then((m) => m.GrantRows),
  { loading: () => null }
)

const logger = createLogger('OrganizationMemberDetail')

interface OrganizationMemberDetailProps {
  userId: string
}

/** One person in the organization: their role, the workspaces they can open, and their access. */
export function OrganizationMemberDetail({ userId }: OrganizationMemberDetailProps) {
  const { organization } = useOrganizationContext()
  const router = useRouter()
  const query = useOrganizationRosterMember(organization.id, userId)
  const membersHref = organizationRoutes(organization.id).settingsSection('members')
  const back: SettingsBackAction = {
    text: 'Members',
    icon: ArrowLeft,
    onSelect: () => router.push(membersHref),
  }

  if (!query.data) {
    return (
      <SettingsPanel back={back} title='Member'>
        {isApiClientError(query.error) && query.error.status === 404 ? (
          <SettingsEmptyState variant='inline'>
            This person isn't in your organization.
          </SettingsEmptyState>
        ) : query.error ? (
          <SettingsQueryErrorState
            error={query.error}
            fallback='Failed to load member'
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
            variant='inline'
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading member...</SettingsEmptyState>
        )}
      </SettingsPanel>
    )
  }
  return <MemberDetailContent detail={query.data} back={back} membersHref={membersHref} />
}

interface MemberDetailContentProps {
  detail: RosterMemberDetail
  back: SettingsBackAction
  membersHref: string
}

function MemberDetailContent({ detail, back, membersHref }: MemberDetailContentProps) {
  const { organization, viewer, settingsFeatures } = useOrganizationContext()
  const { data: session } = useSession()
  const router = useRouter()
  const organizationId = organization.id
  const routes = organizationRoutes(organizationId)
  const { member, workspaces, teamWorkspaces } = detail
  const displayName = member.name || member.email
  const isSelf = member.userId === session?.user?.id
  const isExternal = member.role === 'external'
  const canManage = viewer.isAdmin
  const canViewAccess =
    canManage && !isExternal && isOrganizationSettingsSectionAvailable('grants', settingsFeatures)
  const addableWorkspaces = teamWorkspaces.filter(
    (workspace) => !workspaces.some((access) => access.workspaceId === workspace.id)
  )

  const [dialog, setDialog] = useState<'credits' | 'remove' | 'add-workspace' | null>(null)
  const closeDialog = () => setDialog(null)
  const removeFromWorkspace = useRemoveWorkspaceMember()
  const lookUpMemberWorkspace = useMemberWorkspaceLookup(organizationId)

  const openMemberWorkspace = async () => {
    try {
      const workspaceId = await lookUpMemberWorkspace(member.userId)
      if (workspaceId) router.push(`/workspace/${workspaceId}`)
      else toast.error(`${displayName} has no member workspace`)
    } catch (error) {
      logger.error('Failed to find member workspace', { error })
      toast.error("Couldn't open member workspace", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const accessHref = (workspaceId?: string) =>
    getOrganizationSettingsHref(
      organizationId,
      'grants',
      new URLSearchParams({
        'access-user': member.userId,
        ...(workspaceId ? { 'access-workspace': workspaceId } : {}),
      })
    )

  const actions: SettingsAction[] = [
    {
      id: 'copy-email',
      text: 'Copy email',
      onSelect: () => void navigator.clipboard.writeText(member.email),
    },
    ...(canManage &&
    organization.hasActiveMemberWorkspaces &&
    !isExternal &&
    !isSearchOnlySeat(member.seatClass)
      ? [
          {
            id: 'open-member-workspace',
            text: 'Open member workspace',
            onSelect: () => void openMemberWorkspace(),
          },
        ]
      : []),
    ...(canManage
      ? [{ id: 'manage-credits', text: 'Manage credits', onSelect: () => setDialog('credits') }]
      : []),
    ...(canManage && !isSelf && member.role !== 'owner'
      ? [{ id: 'delete', text: 'Remove', onSelect: () => setDialog('remove') }]
      : []),
  ]

  return (
    <>
      <SettingsPanel back={back} title={displayName} description={member.email} actions={actions}>
        <SettingsSection label='Organization'>
          <div className='grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2'>
            <SettingsField label='Role'>
              <div className='flex'>
                <OrganizationRoleControl
                  organizationId={organizationId}
                  member={member}
                  canManage={canManage}
                  isSelf={isSelf}
                />
              </div>
            </SettingsField>
            {!isExternal && (
              <SettingsField label='Access'>
                <div className='flex'>
                  <SeatClassControl
                    organizationId={organizationId}
                    member={member}
                    canManage={canManage}
                  />
                </div>
              </SettingsField>
            )}
            <SettingsField label={isExternal ? 'First access' : 'Joined'}>
              {formatDate(new Date(member.createdAt))}
            </SettingsField>
            {member.suspendedAt && (
              <SettingsField label='Status'>
                <div className='flex'>
                  <ChipTag variant='gray'>Deactivated by your directory</ChipTag>
                </div>
              </SettingsField>
            )}
          </div>
        </SettingsSection>

        {canManage && (
          <SettingsSection
            label={`Workspaces (${workspaces.length})`}
            action={
              viewer.canInviteMembers &&
              member.role === 'member' &&
              !isSearchOnlySeat(member.seatClass) &&
              addableWorkspaces.length > 0 ? (
                <Chip leftIcon={Plus} onClick={() => setDialog('add-workspace')}>
                  Add to workspace
                </Chip>
              ) : undefined
            }
          >
            {workspaces.length === 0 ? (
              <SettingsEmptyState variant='inline'>No workspaces</SettingsEmptyState>
            ) : (
              <div className={RESOURCE_LIST_STACK}>
                {workspaces.map((access) => {
                  const removalLock = access.isOwnMemberWorkspace
                    ? 'Their own member workspace: remove them from the organization instead'
                    : workspaceMemberRemovalLockReason({
                        isOrgAdmin: member.isTeamWorkspaceAdmin === true,
                        isBilledAccount: access.isBilledAccount,
                      })
                  return (
                    <SettingsResourceRow
                      key={access.workspaceId}
                      title={access.workspaceName}
                      trailing={
                        <span className='flex items-center gap-2'>
                          <WorkspaceRoleControl
                            organizationId={organizationId}
                            userId={member.userId}
                            access={access}
                            canManage={canManage}
                            isSelf={isSelf}
                          />
                          <RowActionsMenu
                            label={`Actions for ${access.workspaceName}`}
                            actions={[
                              {
                                label: 'Open workspace',
                                onSelect: () => router.push(`/workspace/${access.workspaceId}`),
                              },
                              {
                                label: 'View people',
                                onSelect: () =>
                                  router.push(routes.workspacePeople(access.workspaceId)),
                              },
                              ...(canViewAccess
                                ? [
                                    {
                                      label: 'Check access here',
                                      onSelect: () => router.push(accessHref(access.workspaceId)),
                                    },
                                  ]
                                : []),
                              ...(isSelf
                                ? []
                                : [
                                    {
                                      label: 'Remove from workspace',
                                      destructive: true,
                                      disabled:
                                        removalLock !== null || removeFromWorkspace.isPending,
                                      tooltip: removalLock ?? undefined,
                                      onSelect: () =>
                                        removeFromWorkspace
                                          .mutateAsync({
                                            userId: member.userId,
                                            workspaceId: access.workspaceId,
                                            organizationId,
                                          })
                                          .catch((error) => {
                                            logger.error('Failed to remove workspace member', {
                                              error,
                                            })
                                            toast.error("Couldn't remove from workspace", {
                                              description: getErrorMessage(
                                                error,
                                                'Please try again in a moment.'
                                              ),
                                            })
                                          }),
                                    },
                                  ]),
                            ]}
                          />
                        </span>
                      }
                    />
                  )
                })}
              </div>
            )}
          </SettingsSection>
        )}

        {canViewAccess && (
          <PersonalGrants
            organizationId={organizationId}
            userId={member.userId}
            accessHref={accessHref()}
          />
        )}
      </SettingsPanel>

      {canManage && (
        <ManageCreditsModal
          open={dialog === 'credits'}
          onOpenChange={(open) => {
            if (!open) closeDialog()
          }}
          organizationId={organizationId}
          member={{ userId: member.userId, name: member.name, email: member.email }}
        />
      )}
      {dialog === 'add-workspace' && (
        <AddToWorkspaceModal
          onClose={closeDialog}
          organizationId={organizationId}
          member={member}
          workspaces={addableWorkspaces}
        />
      )}
      <MemberRemovalDialog
        organizationId={organizationId}
        open={dialog === 'remove'}
        target={{ userId: member.userId, name: displayName, isSelf: false, isExternal }}
        onClose={closeDialog}
        onRemoved={() => router.replace(membersHref)}
      />
    </>
  )
}

interface PersonalGrantsProps {
  organizationId: string
  userId: string
  accessHref: string
}

/** The grants that name this person, and a way into everything they can use. */
function PersonalGrants({ organizationId, userId, accessHref }: PersonalGrantsProps) {
  const router = useRouter()
  const grants = useAccessGrants(organizationId, userId)
  return (
    <SettingsSection
      label={grants.data ? `Personal grants (${grants.data.length})` : 'Personal grants'}
      action={<ChipLink href={accessHref}>Check access</ChipLink>}
    >
      {grants.isError ? (
        <SettingsQueryErrorState
          error={grants.error}
          fallback='Failed to load personal grants'
          isRetrying={grants.isFetching}
          onRetry={() => void grants.refetch()}
          variant='inline'
        />
      ) : !grants.data ? (
        <SettingsEmptyState variant='inline'>Loading personal grants...</SettingsEmptyState>
      ) : grants.data.length === 0 ? (
        <SettingsEmptyState variant='inline'>No personal grants</SettingsEmptyState>
      ) : (
        <GrantRows
          grants={grants.data}
          onOpen={(grantId) =>
            router.push(
              getOrganizationSettingsHref(
                organizationId,
                'grants',
                new URLSearchParams({ grant: grantId })
              )
            )
          }
        />
      )}
    </SettingsSection>
  )
}
