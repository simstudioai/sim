'use client'

import {
  Chip,
  ChipInput,
  ChipTag,
  Info,
  OverflowText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { ArrowLeft, Search, Users } from '@sim/emcn/icons'
import { describeEnd } from '@/lib/access-grants/end-date'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-list'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { WorkspacePicker } from '@/ee/access-control/components/workspace-select'
import { useAccessItemCatalog } from '@/ee/access-control/hooks/access-catalog'
import { useOrganizationWorkspace } from '@/ee/access-control/hooks/permission-groups'
import { GrantRows } from '@/ee/access-grants/components/grant-rows'
import { MemberPicker } from '@/ee/access-grants/components/member-picker'
import { formatPeople, formatPlaces } from '@/ee/access-grants/lib/counts'
import { describeGrantItem, NO_AUTOMATED_RUNS_NOTE } from '@/ee/access-grants/lib/items'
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

interface HolderRowProps {
  name: string
  detail: string
}

/** A directory group or workspace a grant applies to, as a row beside the people others name. */
function HolderRow({ name, detail }: HolderRowProps) {
  return (
    <div className='flex min-h-9 items-center gap-2.5 px-2'>
      <Users className='size-[14px] shrink-0 text-[var(--text-icon)]' aria-hidden />
      <OverflowText label={name} className='flex-1 text-sm text-[var(--text-body)]' />
      <span className='shrink-0 text-caption text-[var(--text-muted)]'>{detail}</span>
    </div>
  )
}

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
          <SettingsSection label={`Grants (${data.grants.length})`}>
            {data.grants.length === 0 ? (
              <SettingsEmptyState variant='inline'>No grants apply here</SettingsEmptyState>
            ) : (
              <div className='flex flex-col gap-4'>
                {data.grants.map((grant) => (
                  <div key={grant.grantId} className='flex flex-col gap-0.5'>
                    <SettingsResourceRow
                      title={grant.grantName}
                      description={grant.reason}
                      badge={
                        <span className='flex items-center gap-2'>
                          {grant.personal && <ChipTag variant='gray'>Personal</ChipTag>}
                          {grant.audience === 'workspaces' && (
                            <ChipTag variant='gray'>Workspace</ChipTag>
                          )}
                          {grant.endsAt && (
                            <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
                              {describeEnd(grant.endsAt)}
                            </span>
                          )}
                        </span>
                      }
                      onClick={() => onOpenGrant(grant.grantId)}
                      clickLabel={`Open ${grant.grantName}`}
                      navigable
                    />
                    <div className='flex flex-col gap-y-0.5 pl-4'>
                      {grant.items.map((item) => {
                        const description = describeGrantItem(item.key, catalog)
                        return (
                          <div key={item.key} className='flex min-h-7 items-center gap-2.5 px-2'>
                            <OverflowText
                              label={description.label}
                              className='flex-1 text-sm text-[var(--text-body)]'
                            />
                            <span className='shrink-0 text-caption text-[var(--text-muted)]'>
                              {item.outcome === 'lifted' &&
                              grant.audience === 'people' &&
                              description.automatedRunsOnly
                                ? NO_AUTOMATED_RUNS_NOTE
                                : OUTCOME_LABELS[item.outcome]}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SettingsSection>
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
              <SettingsSection label={`Other personal grants (${otherPersonalGrants.length})`}>
                <GrantRows grants={otherPersonalGrants} onOpen={onOpenGrant} />
              </SettingsSection>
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
  const workspace = useOrganizationWorkspace(organizationId, workspaceId)
  const { catalog, blacklistedProviders } = useAccessItemCatalog()
  const { label, automatedRunsOnly } = describeGrantItem(item, catalog)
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
            {data.groups.length > 0 && (
              <p className='mt-3 text-small text-[var(--text-muted)]'>
                Groups don't restrict organization owners and admins.
              </p>
            )}
          </SettingsSection>
          <SettingsSection label={`Grants (${data.grants.length})`}>
            <div className='flex flex-col gap-3'>
              {data.grants.length === 0 ? (
                <SettingsEmptyState variant='inline'>No grant gives it here</SettingsEmptyState>
              ) : (
                <div className='flex flex-col gap-4'>
                  {data.grants.map((grant) => (
                    <div key={grant.grantId} className='flex flex-col gap-0.5'>
                      <SettingsResourceRow
                        title={grant.grantName}
                        description={
                          grant.includedForKey
                            ? `${grant.reason} · Included for ${describeGrantItem(grant.includedForKey, catalog).label}`
                            : grant.reason
                        }
                        badge={
                          <span className='flex items-center gap-2'>
                            {grant.audience === 'workspaces' && (
                              <ChipTag variant='gray'>Workspace</ChipTag>
                            )}
                            <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
                              {formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length)}
                              {grant.endsAt ? ` · ${describeEnd(grant.endsAt)}` : ''}
                            </span>
                          </span>
                        }
                        onClick={() => onOpenGrant(grant.grantId)}
                        clickLabel={`Open ${grant.grantName}`}
                        navigable
                      />
                      <div className='flex flex-col gap-y-0.5 pl-4'>
                        {automatedRunsOnly && grant.audience === 'people' && (
                          <p className='px-2 text-caption text-[var(--text-muted)]'>
                            {NO_AUTOMATED_RUNS_NOTE}
                          </p>
                        )}
                        {grant.directoryGroup && (
                          <HolderRow
                            name={grant.directoryGroup.displayName}
                            detail={`Directory group · ${formatPeople(grant.directoryGroup.memberCount)}`}
                          />
                        )}
                        {grant.audience === 'workspaces' && workspace.data && (
                          <HolderRow
                            name={workspace.data.name}
                            detail='Everyone working here, and automated runs'
                          />
                        )}
                        {grant.members.slice(0, LISTED_PEOPLE).map((person) => (
                          <MemberRow
                            key={person.userId}
                            name={person.name || person.email}
                            email={person.email}
                            image={null}
                            status={describeEnd(person.endsAt, '')}
                            menu={
                              <RowActionsMenu
                                label='Person actions'
                                actions={[
                                  {
                                    label: 'View access',
                                    onSelect: () => onViewMember(person.userId),
                                  },
                                ]}
                              />
                            }
                          />
                        ))}
                        {grant.members.length > LISTED_PEOPLE && (
                          <span className='px-2 text-small text-[var(--text-muted)]'>
                            More people are on this grant.
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {data.personalGrantsTruncated && (
                <p className='text-small text-[var(--text-muted)]'>
                  More personal grants hold this than are shown.
                </p>
              )}
            </div>
          </SettingsSection>
        </>
      )}
    </SettingsPanel>
  )
}
