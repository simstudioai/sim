'use client'

import { Fragment } from 'react'
import {
  activityListClass,
  ActivityRow,
  Badge,
  Chip,
  EmptyLine,
  Info,
  OverflowText,
  SearchField,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@sim/emcn'
import { Users } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { describeEnd } from '@/lib/access-grants/end-date'
import { isBlockingQueryError, isNotFoundRead, readableData } from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { WorkspacePicker } from '@/ee/access-control/components/workspace-select'
import { useAccessItemCatalog } from '@/ee/access-control/hooks/access-catalog'
import { useOrganizationWorkspace } from '@/ee/access-control/hooks/permission-groups'
import { GrantRow } from '@/ee/access-grants/components/grant-rows'
import { MemberPicker } from '@/ee/access-grants/components/member-picker'
import { formatPlaces } from '@/ee/access-grants/lib/counts'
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
  const data = readableData(access)
  const member = data?.member
  const query = search.trim().toLowerCase()
  const personalGrantsBlocked = isBlockingQueryError(personalGrants)
  /** Personal grants that do not apply here, which the grants above leave out. */
  const otherPersonalGrants = (readableData(personalGrants) ?? []).filter(
    (grant) => !data?.grants.some((applied) => applied.grantId === grant.id)
  )
  const rows = (data?.settings ?? [])
    .map((setting) => ({ ...setting, ...describeSetting(setting.key, setting.value) }))
    .filter((setting) => setting.label.toLowerCase().includes(query))
    .sort((a, b) => Number(b.source === 'grant') - Number(a.source === 'grant'))

  return (
    <SettingsPanel
      back={{ onSelect: onBack }}
      title={member ? `Access for ${member.name || member.email}` : 'Access'}
      meta={member?.name ? member.email : undefined}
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
      {isNotFoundRead(access) ? (
        <EmptyLine>Member not found</EmptyLine>
      ) : access.isError ? (
        <QueryLoadError query={access} fallback="Couldn't load access" />
      ) : null}
      {!data ? null : (
        <>
          <SettingsSection label='Permission group'>
            {data.group ? (
              <p className='text-sm text-[var(--text-primary)]'>
                {`${data.group.groupName} · ${RESOLUTION_LABELS[data.group.resolution]}`}
              </p>
            ) : (
              <EmptyLine>No permission group governs them here</EmptyLine>
            )}
          </SettingsSection>
          <SettingsList title='Grants' empty='No grants apply here'>
            {data.grants.map((grant) => (
              <ActivityRow
                key={grant.grantId}
                title={grant.grantName}
                detail={
                  <>
                    {grant.reason && (
                      <OverflowText
                        label={grant.reason}
                        className='block'
                        focusTarget='nearest-interactive'
                      />
                    )}
                    {grant.items.map((item) => {
                      const description = describeGrantItem(item.key, catalog)
                      const note =
                        item.outcome === 'lifted' &&
                        grant.audience === 'people' &&
                        description.automatedRunsOnly
                          ? NO_AUTOMATED_RUNS_NOTE
                          : OUTCOME_LABELS[item.outcome]
                      return (
                        <OverflowText
                          key={item.key}
                          label={`${description.label} · ${note}`}
                          className='block'
                          focusTarget='nearest-interactive'
                        />
                      )
                    })}
                  </>
                }
                textMetadata={
                  grant.personal || grant.audience === 'workspaces' || grant.endsAt ? (
                    <>
                      {grant.personal && <Badge>Personal</Badge>}
                      {grant.audience === 'workspaces' && <Badge>Workspace</Badge>}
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
          {personalGrants.isError && (
            <QueryLoadError query={personalGrants} fallback="Couldn't load personal grants" />
          )}
          {personalGrantsBlocked || personalGrants.isPending
            ? null
            : otherPersonalGrants.length > 0 && (
                <SettingsList title='Other personal grants'>
                  {otherPersonalGrants.map((grant) => (
                    <GrantRow key={grant.id} grant={grant} onOpen={onOpenGrant} />
                  ))}
                </SettingsList>
              )}
          <SettingsSection
            label='Effective settings'
            actions={
              <SearchField
                placeholder='Search settings…'
                value={search}
                onChange={setSearch}
                width='menu'
              />
            }
          >
            <div className={activityListClass}>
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
                      <TableCell className='text-[var(--text-primary)]'>{setting.label}</TableCell>
                      <TableCell className='whitespace-nowrap'>{setting.value}</TableCell>
                      <TableCell>
                        {setting.source === 'grant' ? (
                          <span className='flex flex-wrap items-center gap-1'>
                            {setting.grants.map((grant) => (
                              <span key={grant.grantId} className='flex items-center gap-1'>
                                <span className='text-[var(--text-primary)]'>
                                  {grant.grantName}
                                </span>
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
            </div>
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
  const data = readableData(holders)

  return (
    <SettingsPanel
      back={{ onSelect: onBack }}
      title={blacklistedProviders.isPending ? 'Who has this' : `Who has ${label}`}
    >
      <div className='flex flex-wrap items-center gap-2'>
        <PlacePicker
          organizationId={organizationId}
          workspaceId={workspaceId}
          onWorkspaceChange={onWorkspaceChange}
        />
      </div>
      {holders.isError && <QueryLoadError query={holders} fallback="Couldn't load who has this" />}
      {!data ? null : (
        <>
          <SettingsSection label='Permission groups'>
            {data.groups.length === 0 ? (
              <EmptyLine>No permission group decides it here</EmptyLine>
            ) : (
              <div className={activityListClass}>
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
                        <TableCell className='text-[var(--text-primary)]'>
                          {group.groupName}
                        </TableCell>
                        <TableCell>{RESOLUTION_LABELS[group.resolution]}</TableCell>
                        <TableCell className='whitespace-nowrap'>
                          {STATE_LABELS[group.state]}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {data.groups.length > 0 && (
              <p className='mt-3 text-caption text-[var(--text-muted)]'>
                Groups don't restrict organization owners and admins
              </p>
            )}
          </SettingsSection>
          {data.grants.length === 0 ? (
            <SettingsList title='Grants' empty='No grant gives it here' />
          ) : (
            data.grants.map((grant) => (
              <Fragment key={grant.grantId}>
                <SettingsList title={grant.grantName}>
                  <ActivityRow
                    title={grant.reason}
                    detail={
                      grant.includedForKey
                        ? `Included for ${describeGrantItem(grant.includedForKey, catalog).label}`
                        : undefined
                    }
                    textMetadata={
                      <span className='flex items-center gap-2'>
                        {grant.audience === 'workspaces' && <Badge>Workspace</Badge>}
                        <span className='whitespace-nowrap'>
                          {formatPlaces(grant.appliesEverywhere, grant.workspaceIds.length)}
                          {grant.endsAt ? ` · ${describeEnd(grant.endsAt)}` : ''}
                        </span>
                      </span>
                    }
                    onOpen={() => onOpenGrant(grant.grantId)}
                  />
                  {automatedRunsOnly && grant.audience === 'people' && (
                    <ActivityRow density='regular' readOnly title={NO_AUTOMATED_RUNS_NOTE} />
                  )}
                  {grant.directoryGroup && (
                    <ActivityRow
                      density='regular'
                      readOnly
                      leading={<Users aria-hidden />}
                      title={grant.directoryGroup.displayName}
                      textMetadata={`Directory group · ${countLabel(grant.directoryGroup.memberCount, 'person', 'people')}`}
                    />
                  )}
                  {grant.audience === 'workspaces' && workspace.data && (
                    <ActivityRow
                      density='regular'
                      readOnly
                      leading={<Users aria-hidden />}
                      title={workspace.data.name}
                      textMetadata='Everyone working here, and automated runs'
                    />
                  )}
                  {grant.members.slice(0, LISTED_PEOPLE).map((person) => (
                    <MemberRow
                      key={person.userId}
                      name={person.name}
                      email={person.email}
                      status={describeEnd(person.endsAt, '') || undefined}
                      onOpen={() => onViewMember(person.userId)}
                    />
                  ))}
                </SettingsList>
                {grant.members.length > LISTED_PEOPLE && (
                  <p className='text-caption text-[var(--text-muted)]'>
                    More people are on this grant
                  </p>
                )}
              </Fragment>
            ))
          )}
          {data.personalGrantsTruncated && (
            <p className='text-caption text-[var(--text-muted)]'>
              More personal grants hold this than are shown
            </p>
          )}
        </>
      )}
    </SettingsPanel>
  )
}
