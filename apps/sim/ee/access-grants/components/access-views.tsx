'use client'

import {
  ActivityRow,
  Avatar,
  Chip,
  ChipInput,
  ChipTag,
  Info,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { ArrowLeft, Search, Users } from '@sim/emcn/icons'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { WorkspacePicker } from '@/ee/access-control/components/workspace-select'
import { useAccessItemCatalog } from '@/ee/access-control/hooks/access-catalog'
import { useOrganizationWorkspace } from '@/ee/access-control/hooks/permission-groups'
import { grantRow } from '@/ee/access-grants/components/grant-rows'
import { MemberPicker } from '@/ee/access-grants/components/member-picker'
import { formatPeople, formatPlaces } from '@/ee/access-grants/lib/counts'
import { describeEnd } from '@/ee/access-grants/lib/end-date'
import { describeGrantItem } from '@/ee/access-grants/lib/items'
import { describeSetting } from '@/ee/access-grants/lib/settings'
import {
  useAccessGrants,
  useAccessItemHolders,
  useEffectiveAccess,
} from '@/hooks/queries/access-grants'

const RESOLUTION_LABELS = {
  workspace: 'Workspace group',
  default: 'Organization default',
} as const

const STATE_LABELS = {
  allowed: 'Allowed',
  requestable: 'Can request',
  unavailable: 'Unavailable',
} as const

const OUTCOME_LABELS = {
  lifted: 'Given',
  already_allowed: 'Already allowed',
  unavailable: 'Unavailable in this group',
  parent_unavailable: 'Unavailable in this group',
  unknown_item: 'No longer offered',
  deployment_restricted: 'Not offered here',
} as const

/** People shown per grant; one more is read to know whether others hold it too. */
const LISTED_PEOPLE = 20

/** A directory group a grant applies to, as a row beside the people it names. */
interface PlaceControlsProps {
  organizationId: string
  workspaceId: string | null
  onWorkspaceChange: (workspaceId: string | null) => void
}

/** Picks the workspace access is read for, or outside workspaces. */
function PlacePicker({ organizationId, workspaceId, onWorkspaceChange }: PlaceControlsProps) {
  const workspace = useOrganizationWorkspace(organizationId, workspaceId)
  return (
    <>
      <WorkspacePicker
        aria-label='Workspace'
        organizationId={organizationId}
        selected={workspace.data ?? null}
        onChange={(next) => onWorkspaceChange(next.id)}
        placeholder='Outside workspaces'
      />
      {workspaceId && <Chip onClick={() => onWorkspaceChange(null)}>Outside workspaces</Chip>}
    </>
  )
}

interface MemberAccessProps extends PlaceControlsProps {
  userId: string
  onBack: () => void
  onMemberChange: (userId: string) => void
  onOpenGrant: (grantId: string) => void
}

/** Every setting one member has at a place, with the group or grant that decided it. */
export function MemberAccess({
  organizationId,
  userId,
  workspaceId,
  onWorkspaceChange,
  onBack,
  onMemberChange,
  onOpenGrant,
}: MemberAccessProps) {
  const access = useEffectiveAccess(organizationId, userId, workspaceId)
  const { catalog } = useAccessItemCatalog()
  const personalGrants = useAccessGrants(organizationId, userId)
  const [search, setSearch] = useSettingsSearch()
  const data = access.data
  const member = data?.member
  const query = search.trim().toLowerCase()
  /** Personal grants that do not apply here, which the grants above leave out. */
  const otherPersonalGrants = (personalGrants.data ?? []).filter(
    (grant) => !data?.grants.some((applied) => applied.grantId === grant.id)
  )
  const rows = (data?.settings ?? [])
    .map((setting) => ({ ...setting, ...describeSetting(setting.key, setting.value) }))
    .filter((setting) => setting.label.toLowerCase().includes(query))
    .sort((a, b) => Number(b.source === 'grant') - Number(a.source === 'grant'))

  return (
    <SettingsPanel
      back={{ text: 'Grants', icon: ArrowLeft, onSelect: onBack }}
      title={member ? `Access for ${member.name || member.email}` : 'Access'}
      description={member?.name ? member.email : undefined}
    >
      <div className='flex flex-wrap items-center gap-2'>
        <MemberPicker
          organizationId={organizationId}
          selected={member ? { userId, label: member.name || member.email } : null}
          onChange={onMemberChange}
        />
        <PlacePicker
          organizationId={organizationId}
          workspaceId={workspaceId}
          onWorkspaceChange={onWorkspaceChange}
        />
      </div>
      {access.isError ? (
        <SettingsQueryErrorState
          error={access.error}
          fallback='Failed to load access'
          isRetrying={access.isFetching}
          onRetry={() => void access.refetch()}
          variant='inline'
        />
      ) : !data ? (
        <SettingsEmptyState variant='inline'>Loading access...</SettingsEmptyState>
      ) : (
        <>
          <SettingsSection label='Permission group'>
            <p className='text-sm text-[var(--text-body)]'>
              {data.group
                ? `${data.group.groupName} · ${RESOLUTION_LABELS[data.group.resolution]}`
                : 'No permission group governs them here'}
            </p>
          </SettingsSection>
          <SettingsList title={`Grants (${data.grants.length})`} empty='No grants apply here'>
            {data.grants.map((grant) => (
              <ActivityRow
                key={grant.grantId}
                density='comfortable'
                title={grant.grantName}
                detail={
                  <>
                    {grant.reason && <span className='block truncate'>{grant.reason}</span>}
                    {grant.items.map((item) => (
                      <span key={item.key} className='block truncate'>
                        {describeGrantItem(item.key, catalog).label} ·{' '}
                        {OUTCOME_LABELS[item.outcome]}
                      </span>
                    ))}
                  </>
                }
                textMetadata={
                  grant.personal || grant.endsAt ? (
                    <>
                      {grant.personal && <ChipTag variant='gray'>Personal</ChipTag>}
                      {grant.endsAt && (
                        <span className='whitespace-nowrap'>{describeEnd(grant.endsAt)}</span>
                      )}
                    </>
                  ) : undefined
                }
                onOpen={() => onOpenGrant(grant.grantId)}
              />
            ))}
          </SettingsList>
          {personalGrants.isError ? (
            <SettingsQueryErrorState
              error={personalGrants.error}
              fallback='Failed to load personal grants'
              isRetrying={personalGrants.isFetching}
              onRetry={() => void personalGrants.refetch()}
              variant='inline'
            />
          ) : personalGrants.isPending ? (
            <SettingsEmptyState variant='inline'>Loading personal grants...</SettingsEmptyState>
          ) : (
            otherPersonalGrants.length > 0 && (
              <SettingsList
                title={`Other personal grants (${otherPersonalGrants.length})`}
                empty='No other personal grants'
              >
                {otherPersonalGrants.map((grant) => grantRow(grant, onOpenGrant))}
              </SettingsList>
            )
          )}
          <SettingsSection
            label='Settings'
            action={
              <ChipInput
                icon={Search}
                aria-label='Search settings'
                placeholder='Search settings...'
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className='w-[220px]'
              />
            }
          >
            <Table variant='list'>
              <TableHeader>
                <TableRow>
                  <TableHead scope='col'>Setting</TableHead>
                  <TableHead scope='col'>Value</TableHead>
                  <TableHead scope='col'>Decided by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3}>No matching settings</TableCell>
                  </TableRow>
                )}
                {rows.map((setting) => (
                  <TableRow key={setting.key}>
                    <TableCell className='text-[var(--text-body)]'>{setting.label}</TableCell>
                    <TableCell className='whitespace-nowrap'>{setting.value}</TableCell>
                    <TableCell>
                      {setting.source === 'grant' ? (
                        <span className='flex flex-wrap items-center gap-1'>
                          {setting.grants.map((grant) => (
                            <span key={grant.grantId} className='flex items-center gap-1'>
                              <span className='text-[var(--text-body)]'>{grant.grantName}</span>
                              <Info label={`Why ${grant.grantName}`}>{grant.reason}</Info>
                            </span>
                          ))}
                        </span>
                      ) : setting.source === 'group' ? (
                        (data.group?.groupName ?? 'Group')
                      ) : (
                        'Platform default'
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SettingsSection>
        </>
      )}
    </SettingsPanel>
  )
}

interface ItemHoldersProps extends PlaceControlsProps {
  item: string
  onBack: () => void
  onOpenGrant: (grantId: string) => void
  onViewMember: (userId: string) => void
}

/** Who has one item at a place: the groups that decide it, and the grants that give it. */
export function ItemHolders({
  organizationId,
  item,
  workspaceId,
  onWorkspaceChange,
  onBack,
  onOpenGrant,
  onViewMember,
}: ItemHoldersProps) {
  const holders = useAccessItemHolders(organizationId, item, workspaceId, LISTED_PEOPLE + 1)
  const { catalog, blacklistedProviders } = useAccessItemCatalog()
  const label = describeGrantItem(item, catalog).label
  const data = holders.data

  return (
    <SettingsPanel
      back={{ text: 'Grants', icon: ArrowLeft, onSelect: onBack }}
      title={blacklistedProviders.isPending ? 'Who has this' : `Who has ${label}`}
    >
      <div className='flex flex-wrap items-center gap-2'>
        <PlacePicker
          organizationId={organizationId}
          workspaceId={workspaceId}
          onWorkspaceChange={onWorkspaceChange}
        />
      </div>
      {holders.isError ? (
        <SettingsQueryErrorState
          error={holders.error}
          fallback='Failed to load who has this'
          isRetrying={holders.isFetching}
          onRetry={() => void holders.refetch()}
          variant='inline'
        />
      ) : !data ? (
        <SettingsEmptyState variant='inline'>Loading...</SettingsEmptyState>
      ) : (
        <>
          <SettingsSection label={`Permission groups (${data.groups.length})`}>
            {data.groups.length === 0 ? (
              <SettingsEmptyState variant='inline'>
                No permission group decides it here
              </SettingsEmptyState>
            ) : (
              <Table variant='list'>
                <TableHeader>
                  <TableRow>
                    <TableHead scope='col'>Group</TableHead>
                    <TableHead scope='col'>Applies to</TableHead>
                    <TableHead scope='col'>Access</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.groups.map((group) => (
                    <TableRow key={group.permissionGroupId}>
                      <TableCell className='text-[var(--text-body)]'>{group.groupName}</TableCell>
                      <TableCell>{RESOLUTION_LABELS[group.resolution]}</TableCell>
                      <TableCell className='whitespace-nowrap'>
                        {STATE_LABELS[group.state]}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </SettingsSection>
          <SettingsSection label={`Grants (${data.grants.length})`}>
            {data.grants.length === 0 ? (
              <SettingsEmptyState variant='inline'>No grant gives it here</SettingsEmptyState>
            ) : (
              <div className='flex flex-col gap-4'>
                {data.grants.map((grant) => (
                  <div key={grant.grantId} className='flex flex-col gap-0.5'>
                    <SettingsList title={grant.grantName} empty='No people on this grant'>
                      <ActivityRow
                        density='comfortable'
                        title={grant.reason}
                        detail={
                          grant.includedForKey
                            ? `Included for ${describeGrantItem(grant.includedForKey, catalog).label}`
                            : undefined
                        }
                        textMetadata={
                          <span className='whitespace-nowrap'>
                            {formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length)}
                            {grant.endsAt ? ` · ${describeEnd(grant.endsAt)}` : ''}
                          </span>
                        }
                        onOpen={() => onOpenGrant(grant.grantId)}
                      />
                      {grant.directoryGroup && (
                        <ActivityRow
                          readOnly
                          leading={<Users aria-hidden />}
                          title={grant.directoryGroup.displayName}
                          textMetadata={`Directory group · ${formatPeople(grant.directoryGroup.memberCount)}`}
                        />
                      )}
                      {grant.members.slice(0, LISTED_PEOPLE).map((person) => (
                        <ActivityRow
                          key={person.userId}
                          readOnly
                          leading={
                            <Avatar size='xs' name={person.name || person.email} src={null} />
                          }
                          title={person.email}
                          textMetadata={describeEnd(person.endsAt, '') || undefined}
                          actions={
                            <Chip
                              aria-label={`View access for ${person.email}`}
                              onClick={() => onViewMember(person.userId)}
                            >
                              View access
                            </Chip>
                          }
                        />
                      ))}
                    </SettingsList>
                    {grant.members.length > LISTED_PEOPLE && (
                      <p className='px-2 text-caption text-[var(--text-muted)]'>
                        More people are on this grant.
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SettingsSection>
          {data.personalGrantsTruncated && (
            <p className='text-caption text-[var(--text-muted)]'>
              More personal grants hold this than are shown.
            </p>
          )}
        </>
      )}
    </SettingsPanel>
  )
}
