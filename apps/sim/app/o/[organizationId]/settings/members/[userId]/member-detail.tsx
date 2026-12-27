'use client'

import { useState } from 'react'
import { ActivityRow, Badge, Chip, EmptyLine, OverflowText, toast } from '@sim/emcn'
import { ArrowUpRight, Credit, Eye, Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { formatDate } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import {
  getOrganizationSettingsHref,
  isOrganizationSettingsSectionAvailable,
} from '@/components/settings/navigation'
import type { SettingsAction, SettingsBackAction } from '@/components/settings/settings-header'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { SettingsSection } from '@/components/settings/settings-section'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { isApiClientError, readableData } from '@/lib/api/client/errors'
import type { RosterMemberDetail } from '@/lib/api/contracts/organization'
import { useSession } from '@/lib/auth/client'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { AddToWorkspaceModal } from '@/app/o/[organizationId]/settings/members/[userId]/add-to-workspace-modal'
import { deleteAction, openLinkAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { ManageCreditsModal } from '@/app/workspace/[workspaceId]/settings/components/manage-credits-modal'
import {
  MemberRemovalDialog,
  OrganizationRoleControl,
  SeatClassControl,
  workspaceAccessRemovalLockReason,
  WorkspaceRemovalDialog,
  type WorkspaceRemovalTarget,
  WorkspaceRoleControl,
} from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useOrganizationRosterMember } from '@/hooks/queries/organization'
import { useMemberWorkspaceLookup } from '@/hooks/queries/organization-workspaces'

/** Loaded only where the grants section is available. */
const PersonalGrants = dynamic(
  () => import('@/ee/access-grants/components/personal-grants').then((m) => m.PersonalGrants),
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
  const back: SettingsBackAction = { onSelect: () => leaveToSettingsPage(router, membersHref) }
  const detail = readableData(query)

  if (!detail) {
    return (
      <SettingsPanel back={back} title='Member'>
        {isApiClientError(query.error) && query.error.status === 404 ? (
          <EmptyLine>Member not found</EmptyLine>
        ) : query.error ? (
          <QueryLoadError query={query} fallback="Couldn't load member" />
        ) : null}
      </SettingsPanel>
    )
  }
  return (
    <>
      {query.error && <QueryLoadError query={query} fallback="Couldn't load member" />}
      <MemberDetailContent detail={detail} back={back} membersHref={membersHref} />
    </>
  )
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
  const canViewProfile = useFeatureFlag('people') && canManage && !isExternal
  const canViewAccess =
    canManage && !isExternal && isOrganizationSettingsSectionAvailable('grants', settingsFeatures)
  const addableWorkspaces = teamWorkspaces.filter(
    (workspace) => !workspaces.some((access) => access.workspaceId === workspace.id)
  )

  const [dialog, setDialog] = useState<'credits' | 'remove' | 'add-workspace' | null>(null)
  const closeDialog = () => setDialog(null)
  const [removingFrom, setRemovingFrom] = useState<WorkspaceRemovalTarget | null>(null)
  const lookUpMemberWorkspace = useMemberWorkspaceLookup(organizationId)

  const openMemberWorkspace = async () => {
    try {
      const workspaceId = await lookUpMemberWorkspace(member.userId)
      if (workspaceId) router.push(`/workspace/${workspaceId}`)
      else
        toast.error("Couldn't open workspace", {
          description: `${displayName} has no member workspace`,
        })
    } catch (error) {
      logger.error('Failed to find member workspace', { error })
      toastError("Couldn't open member workspace", error)
    }
  }

  const actions: SettingsAction[] = [
    ...(canViewProfile
      ? [
          {
            id: 'view-profile',
            label: 'View profile',
            icon: Eye,
            onSelect: () => router.push(routes.person(member.memberId)),
          },
        ]
      : []),
    ...(canManage &&
    organization.hasActiveMemberWorkspaces &&
    !isExternal &&
    !isSearchOnlySeat(member.seatClass)
      ? [
          {
            id: 'open-member-workspace',
            label: 'Open member workspace',
            icon: ArrowUpRight,
            onSelect: () => void openMemberWorkspace(),
          },
        ]
      : []),
    ...(canManage
      ? [
          {
            id: 'manage-credits',
            label: 'Manage credits',
            icon: Credit,
            onSelect: () => setDialog('credits'),
          },
        ]
      : []),
    ...(canManage && !isSelf && member.role !== 'owner'
      ? [deleteAction(() => setDialog('remove'), { label: 'Remove' })]
      : []),
  ]

  return (
    <>
      <SettingsPanel back={back} title={displayName} meta={member.email} actions={actions}>
        <SettingsSection label='Organization'>
          <SettingsRow label='Role'>
            <OrganizationRoleControl
              organizationId={organizationId}
              member={member}
              canManage={canManage}
              isSelf={isSelf}
            />
          </SettingsRow>
          {!isExternal && (
            <SettingsRow
              label='Access'
              description='Whether their seat covers the platform or only Search'
            >
              <SeatClassControl
                organizationId={organizationId}
                member={member}
                canManage={canManage}
              />
            </SettingsRow>
          )}
          <SettingsRow label={isExternal ? 'First access' : 'Joined'}>
            <span className='text-sm text-[var(--text-primary)]'>
              {formatDate(new Date(member.createdAt))}
            </span>
          </SettingsRow>
          {member.suspendedAt && (
            <SettingsRow label='Status' description='Managed by your identity provider'>
              <Badge>Deactivated</Badge>
            </SettingsRow>
          )}
        </SettingsSection>

        {canManage && (
          <SettingsList
            title='Workspaces'
            empty='No workspaces yet'
            actions={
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
            {workspaces.map((access) => {
              const removalLock = workspaceAccessRemovalLockReason(
                access,
                member.isTeamWorkspaceAdmin
              )
              return (
                <ActivityRow
                  key={access.workspaceId}
                  readOnly
                  title={
                    <Link
                      href={routes.workspacePeople(access.workspaceId)}
                      prefetch={false}
                      className='block min-w-0 hover:underline focus-visible:underline'
                    >
                      <OverflowText
                        label={access.workspaceName}
                        focusTarget='nearest-interactive'
                      />
                    </Link>
                  }
                  actions={
                    <>
                      <WorkspaceRoleControl
                        organizationId={organizationId}
                        userId={member.userId}
                        access={access}
                        canManage={canManage}
                        isSelf={isSelf}
                      />
                      <SettingsRowActions
                        subject={access.workspaceName}
                        actions={[
                          openLinkAction(`/workspace/${access.workspaceId}`, 'Open workspace'),
                          ...(canViewAccess
                            ? [
                                openLinkAction(
                                  getOrganizationSettingsHref(
                                    organizationId,
                                    'grants',
                                    new URLSearchParams({
                                      'access-user': member.userId,
                                      'access-workspace': access.workspaceId,
                                    })
                                  ),
                                  'Check access'
                                ),
                              ]
                            : []),
                          ...(isSelf
                            ? []
                            : [
                                deleteAction(
                                  () =>
                                    setRemovingFrom({
                                      userId: member.userId,
                                      name: displayName,
                                      workspaceId: access.workspaceId,
                                      workspaceName: access.workspaceName,
                                    }),
                                  {
                                    label: 'Remove',
                                    disabled: removalLock !== null,
                                    disabledReason: removalLock ?? undefined,
                                  }
                                ),
                              ]),
                        ]}
                      />
                    </>
                  }
                />
              )
            })}
          </SettingsList>
        )}

        {canViewAccess && <PersonalGrants organizationId={organizationId} userId={member.userId} />}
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
      <WorkspaceRemovalDialog
        organizationId={organizationId}
        target={removingFrom}
        onClose={() => setRemovingFrom(null)}
      />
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
