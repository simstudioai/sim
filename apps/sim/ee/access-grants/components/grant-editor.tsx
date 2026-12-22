'use client'

import { useMemo, useState } from 'react'
import {
  ActivityRow,
  Avatar,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSwitch,
  ChipTextarea,
  toast,
} from '@sim/emcn'
import { ArrowLeft, Plus, Search } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { EndDateField } from '@/components/access-grants/end-date-field'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  ACCESS_GRANT_NAME_MAX_LENGTH,
  MAX_ACCESS_GRANT_ITEMS,
  MAX_ACCESS_GRANT_MEMBERS_PER_CALL,
} from '@/lib/access-grants/constants'
import { describeEnd, hasEnded } from '@/lib/access-grants/end-date'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { WorkspaceSelect } from '@/ee/access-control/components/workspace-select'
import { useAccessItemCatalog } from '@/ee/access-control/hooks/access-catalog'
import {
  type PermissionGroupWorkspaceRef,
  usePermissionGroups,
} from '@/ee/access-control/hooks/permission-groups'
import {
  AddMembersModal,
  type OrganizationMemberOption,
} from '@/ee/access-grants/components/add-members-modal'
import { GrantItemPicker } from '@/ee/access-grants/components/grant-item-picker'
import { formatPeople, plural } from '@/ee/access-grants/lib/counts'
import { describeGrantItem, planGrantItems } from '@/ee/access-grants/lib/items'
import { SettingRow } from '@/ee/components/setting-row'
import { useScimGroupMappings } from '@/ee/scim/hooks/scim'
import {
  type AccessGrantDetail,
  useAccessGrant,
  useAccessGrantMembers,
  useAddAccessGrantMembers,
  useCreateAccessGrant,
  useDeleteAccessGrant,
  useRemoveAccessGrantMember,
  useUpdateAccessGrant,
  useUpdateAccessGrantMember,
} from '@/hooks/queries/access-grants'
import { useOrganizationWorkspacesByIds } from '@/hooks/queries/permission-groups'
import { useScimConnection } from '@/hooks/queries/scim'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const logger = createLogger('AccessGrantEditor')

const WHERE_OPTIONS = [
  { value: 'everywhere', label: 'Everywhere' },
  { value: 'workspaces', label: 'Chosen workspaces' },
] as const

interface GrantDraft {
  name: string
  reason: string
  endsAt: string | null
  /** The items chosen; prerequisites are added on save. */
  items: string[]
  everywhere: boolean
  workspaces: PermissionGroupWorkspaceRef[]
  directoryGroupId: string | null
}

/** A person named on a grant that is not saved yet. */
interface StagedPerson {
  userId: string
  name: string | null
  email: string
  image?: string | null
  endsAt: string | null
}

const NO_FEATURES: readonly string[] = []

const NEW_GRANT_DRAFT: GrantDraft = {
  name: '',
  reason: '',
  endsAt: null,
  items: [],
  everywhere: true,
  workspaces: [],
  directoryGroupId: null,
}

function draftOf(grant: AccessGrantDetail, workspaces: PermissionGroupWorkspaceRef[]): GrantDraft {
  return {
    name: grant.name,
    reason: grant.reason,
    endsAt: grant.endsAt,
    items: grant.items.filter((item) => item.includedForKey === null).map((item) => item.key),
    everywhere: grant.appliesEverywhere,
    workspaces,
    directoryGroupId: grant.directoryGroup?.scimGroupId ?? null,
  }
}

function sameMembers(left: readonly string[], right: readonly string[]): boolean {
  const set = new Set(left)
  return set.size === new Set(right).size && right.every((value) => set.has(value))
}

interface GrantEditorProps {
  organizationId: string
  /** The grant to edit; null creates one. */
  grantId: string | null
  onBack: () => void
  onCreated: (grantId: string) => void
  onViewMember: (userId: string) => void
  onViewItem: (itemKey: string) => void
}

/** Loads a grant and the names of its workspaces, then opens it for editing. */
export function GrantEditor({ organizationId, grantId, ...props }: GrantEditorProps) {
  const grant = useAccessGrant(organizationId, grantId)
  const workspaceIds = grant.data?.grant.workspaceIds ?? []
  const workspaces = useOrganizationWorkspacesByIds(organizationId, workspaceIds)
  const back = { text: 'Grants', icon: ArrowLeft, onSelect: props.onBack }

  if (!grantId) return <GrantForm organizationId={organizationId} grant={null} {...props} />
  if (grant.isError || workspaces.isError) {
    const error = grant.error ?? workspaces.error
    return (
      <SettingsPanel back={back} title='Grant'>
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load grant'
          isRetrying={grant.isFetching || workspaces.isFetching}
          onRetry={() => void (grant.isError ? grant.refetch() : workspaces.refetch())}
        />
      </SettingsPanel>
    )
  }
  if (!grant.data || (workspaceIds.length > 0 && !workspaces.data)) {
    return (
      <SettingsPanel back={back} title='Grant'>
        <SettingsEmptyState variant='inline'>Loading grant...</SettingsEmptyState>
      </SettingsPanel>
    )
  }
  return (
    <GrantForm
      organizationId={organizationId}
      grant={grant.data.grant}
      initialWorkspaces={workspaces.data ?? []}
      {...props}
    />
  )
}

interface GrantFormProps extends Omit<GrantEditorProps, 'grantId'> {
  /** The saved grant, kept current by its query; null while creating. */
  grant: AccessGrantDetail | null
  initialWorkspaces?: PermissionGroupWorkspaceRef[]
}

function GrantForm({
  organizationId,
  grant,
  initialWorkspaces = [],
  onBack,
  onCreated,
  onViewMember,
  onViewItem,
}: GrantFormProps) {
  const creating = grant === null
  const access = useAccessItemCatalog()
  const groups = usePermissionGroups(organizationId)
  const scim = useScimConnection(organizationId)
  const directory = useScimGroupMappings(organizationId, Boolean(scim.data?.connection))
  const createGrant = useCreateAccessGrant()
  const updateGrant = useUpdateAccessGrant()
  const deleteGrant = useDeleteAccessGrant()
  const addMembers = useAddAccessGrantMembers()
  const updateMember = useUpdateAccessGrantMember()
  const removeMember = useRemoveAccessGrantMember()
  const [peopleSearch, setPeopleSearch] = useSettingsSearch()
  const peopleTerm = useSearchFilterValue(peopleSearch, SEARCH_DEBOUNCE_MS).trim()
  const grantMembers = useAccessGrantMembers(organizationId, grant?.id ?? '', peopleTerm)

  const [baseline, setBaseline] = useState<GrantDraft>(() =>
    grant ? draftOf(grant, initialWorkspaces) : NEW_GRANT_DRAFT
  )
  const [draft, setDraft] = useState<GrantDraft>(baseline)
  const [staged, setStaged] = useState<StagedPerson[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [addingPeople, setAddingPeople] = useState(false)
  const [addPeopleEndsAt, setAddPeopleEndsAt] = useState<string | null>(null)
  const [addPeopleError, setAddPeopleError] = useState<string | null>(null)
  const [endDateFor, setEndDateFor] = useState<{ userId: string; endsAt: string | null } | null>(
    null
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [removingPerson, setRemovingPerson] = useState<StagedPerson | null>(null)

  const update = (changes: Partial<GrantDraft>) =>
    setDraft((previous) => ({ ...previous, ...changes }))

  const planned = useMemo(
    () => planGrantItems(draft.items, access.catalog),
    [draft.items, access.catalog]
  )
  const descriptions = useMemo(
    () => new Map(planned.map(({ key }) => [key, describeGrantItem(key, access.catalog)])),
    [planned, access.catalog]
  )
  const describe = (key: string) => descriptions.get(key) ?? describeGrantItem(key, access.catalog)
  const everywhereOnly = draft.everywhere
    ? []
    : draft.items.filter((key) => describe(key).organizationOnly)

  const name = draft.name.trim()
  const reason = draft.reason.trim()
  const workspaceIds = draft.workspaces.map((workspace) => workspace.id)
  const changed = {
    name: name !== baseline.name.trim(),
    reason: reason !== baseline.reason.trim(),
    endsAt: draft.endsAt !== baseline.endsAt,
    items: !sameMembers(draft.items, baseline.items),
    where:
      draft.everywhere !== baseline.everywhere ||
      (!draft.everywhere &&
        !sameMembers(
          workspaceIds,
          baseline.workspaces.map((workspace) => workspace.id)
        )),
    directoryGroupId: draft.directoryGroupId !== baseline.directoryGroupId,
  }
  const dirty = Object.values(changed).some(Boolean) || staged.length > 0
  const endsAtPast = changed.endsAt && draft.endsAt !== null && hasEnded(draft.endsAt)
  const blockers: [boolean, string][] = [
    [!name, 'Add a name.'],
    [!reason, 'Add a reason.'],
    [draft.items.length === 0, 'Choose at least one item.'],
    [
      planned.length > MAX_ACCESS_GRANT_ITEMS,
      `A grant holds at most ${MAX_ACCESS_GRANT_ITEMS} items, prerequisites included.`,
    ],
    [!draft.everywhere && draft.workspaces.length === 0, 'Choose at least one workspace.'],
    [everywhereOnly.length > 0, 'Some items need Everywhere.'],
    [endsAtPast, 'Pick today or a later date.'],
  ]
  const blocker = blockers.find(([blocked]) => blocked)?.[1] ?? null
  const saving = createGrant.isPending || updateGrant.isPending

  const discard = () => {
    setDraft(baseline)
    setStaged([])
  }
  const guard = useSettingsUnsavedGuard({
    isDirty: dirty,
    navigationBlocked: saving || deleteGrant.isPending,
    onDiscard: discard,
  })

  const savedDirectoryGroup = grant?.directoryGroup
    ? {
        id: grant.directoryGroup.scimGroupId,
        displayName: grant.directoryGroup.displayName,
        memberCount: grant.directoryGroup.memberCount,
      }
    : null
  const loadedDirectoryGroups = directory.data ?? []
  // A saved group the directory no longer lists stays selectable, so it can still be cleared.
  const directoryGroups =
    savedDirectoryGroup &&
    !loadedDirectoryGroups.some((group) => group.id === savedDirectoryGroup.id)
      ? [...loadedDirectoryGroups, savedDirectoryGroup]
      : loadedDirectoryGroups
  const directoryGroup =
    directoryGroups.find((group) => group.id === draft.directoryGroupId) ?? null
  const namedCount = grant ? grant.memberCount : staged.length
  const reach = [
    directoryGroup
      ? `${formatPeople(namedCount)} + ${directoryGroup.displayName}`
      : formatPeople(namedCount),
    plural(planned.length, 'item'),
    draft.everywhere ? 'everywhere' : plural(draft.workspaces.length, 'workspace'),
  ].join(' × ')

  const handleSave = async () => {
    if (blocker) return
    try {
      if (!grant) {
        const result = await createGrant.mutateAsync({
          organizationId,
          body: {
            name,
            reason,
            items: draft.items,
            ...(draft.everywhere ? { appliesEverywhere: true } : { workspaceIds }),
            ...(draft.endsAt ? { endsAt: draft.endsAt } : {}),
            ...(staged.length
              ? { members: staged.map(({ userId, endsAt }) => ({ userId, endsAt })) }
              : {}),
            ...(draft.directoryGroupId ? { directoryGroupId: draft.directoryGroupId } : {}),
          },
        })
        onCreated(result.grant.id)
        return
      }
      const result = await updateGrant.mutateAsync({
        organizationId,
        grantId: grant.id,
        body: {
          ...(changed.name ? { name } : {}),
          ...(changed.reason ? { reason } : {}),
          ...(changed.endsAt ? { endsAt: draft.endsAt } : {}),
          ...(changed.items ? { items: draft.items } : {}),
          ...(changed.where
            ? draft.everywhere
              ? { appliesEverywhere: true }
              : { workspaceIds }
            : {}),
          ...(changed.directoryGroupId ? { directoryGroupId: draft.directoryGroupId } : {}),
        },
      })
      const saved = draftOf(
        result.grant,
        draft.workspaces.filter((workspace) => result.grant.workspaceIds.includes(workspace.id))
      )
      setBaseline(saved)
      setDraft(saved)
    } catch (error) {
      logger.error('Failed to save access grant', error)
      toast.error("Couldn't save grant", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleAddPeople = async (members: OrganizationMemberOption[]) => {
    if (addPeopleEndsAt && hasEnded(addPeopleEndsAt)) {
      setAddPeopleError('Pick today or a later date.')
      return
    }
    const total = grant
      ? members.length
      : new Set([...staged.map((person) => person.userId), ...members.map((m) => m.userId)]).size
    if (total > MAX_ACCESS_GRANT_MEMBERS_PER_CALL) {
      setAddPeopleError(
        `Add at most ${MAX_ACCESS_GRANT_MEMBERS_PER_CALL.toLocaleString()} people at a time.`
      )
      return
    }
    setAddPeopleError(null)
    if (!grant) {
      setStaged((previous) => [
        ...previous.filter((person) => !members.some((member) => member.userId === person.userId)),
        ...members.map(({ userId, user }) => ({ userId, ...user, endsAt: addPeopleEndsAt })),
      ])
      setAddingPeople(false)
      return
    }
    try {
      const { addedUserIds } = await addMembers.mutateAsync({
        organizationId,
        grantId: grant.id,
        members: members.map(({ userId }) => ({ userId, endsAt: addPeopleEndsAt })),
      })
      setAddingPeople(false)
      const kept = members.length - addedUserIds.length
      if (kept > 0)
        toast.info(
          kept === 1
            ? '1 person was already on this grant and kept their end date.'
            : `${kept} people were already on this grant and kept their end dates.`
        )
    } catch (error) {
      logger.error('Failed to add people to access grant', error)
      setAddPeopleError(getErrorMessage(error, 'Failed to add people'))
    }
  }

  const handleChangeEndDate = async () => {
    if (!endDateFor) return
    if (!grant) {
      setStaged((previous) =>
        previous.map((person) =>
          person.userId === endDateFor.userId ? { ...person, endsAt: endDateFor.endsAt } : person
        )
      )
      setEndDateFor(null)
      return
    }
    try {
      await updateMember.mutateAsync({ organizationId, grantId: grant.id, ...endDateFor })
      setEndDateFor(null)
    } catch (error) {
      logger.error('Failed to change access grant end date', error)
    }
  }

  /** Unsaved people leave at once; a saved grant's person is removed after a confirm. */
  const handleRemovePerson = (person: StagedPerson) => {
    if (grant) setRemovingPerson(person)
    else setStaged((previous) => previous.filter((entry) => entry.userId !== person.userId))
  }

  const confirmRemovePerson = async () => {
    if (!grant || !removingPerson || removeMember.isPending) return
    try {
      await removeMember.mutateAsync({
        organizationId,
        grantId: grant.id,
        userId: removingPerson.userId,
      })
      setRemovingPerson(null)
    } catch (error) {
      logger.error('Failed to remove person from access grant', error)
      toast.error("Couldn't remove person", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleDelete = async () => {
    if (!grant) return
    try {
      await deleteGrant.mutateAsync({ organizationId, grantId: grant.id })
      setConfirmDelete(false)
      onBack()
    } catch (error) {
      logger.error('Failed to delete access grant', error)
      toast.error("Couldn't delete grant", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const people: StagedPerson[] = grant ? (grantMembers.data?.members ?? []) : staged
  const endDateInvalid = endDateFor?.endsAt ? hasEnded(endDateFor.endsAt) : false

  return (
    <>
      <SettingsPanel
        back={{ text: 'Grants', icon: ArrowLeft, onSelect: () => guard.guardBack(onBack) }}
        title={grant?.name ?? 'New grant'}
        description={reach}
        actions={[
          ...saveDiscardActions({
            dirty,
            saving,
            creating,
            onSave: () => void handleSave(),
            onDiscard: discard,
            saveDisabled: blocker !== null,
            saveTooltip: blocker ?? undefined,
          }),
          ...(grant
            ? [
                {
                  id: 'delete',
                  text: deleteGrant.isPending ? 'Deleting...' : 'Delete',
                  onSelect: () => setConfirmDelete(true),
                  disabled: deleteGrant.isPending,
                },
              ]
            : []),
        ]}
      >
        <SettingsSection label='Details'>
          <div className='flex flex-col gap-4'>
            <SettingRow
              label='Name'
              error={draft.name !== '' && !name ? 'Name is required.' : undefined}
            >
              <ChipInput
                value={draft.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder='e.g., Finance analysts'
                maxLength={ACCESS_GRANT_NAME_MAX_LENGTH}
              />
            </SettingRow>
            <SettingRow label='Reason'>
              <ChipTextarea
                value={draft.reason}
                onChange={(event) => update({ reason: event.target.value })}
                placeholder='e.g., Quarter-end reporting needs the Snowflake block'
                maxLength={1000}
                rows={2}
              />
            </SettingRow>
            <SettingRow label='Ends' optional>
              <EndDateField value={draft.endsAt} onChange={(endsAt) => update({ endsAt })} />
            </SettingRow>
          </div>
        </SettingsSection>

        <div className='flex flex-col gap-2'>
          <SettingsList
            title={`Items (${planned.length})`}
            empty={
              access.blacklistedProviders.isPending && planned.length > 0
                ? 'Loading items...'
                : 'No items yet'
            }
            actions={
              <Chip leftIcon={Plus} onClick={() => setPickerOpen(true)}>
                Add
              </Chip>
            }
          >
            {access.blacklistedProviders.isPending
              ? null
              : planned.map((item) => {
                  const description = describe(item.key)
                  const parent = item.includedForKey && describe(item.includedForKey).label
                  return (
                    <ActivityRow
                      key={item.key}
                      readOnly
                      title={description.label}
                      detail={
                        parent
                          ? `${description.kind} · Included for ${parent}`
                          : everywhereOnly.includes(item.key)
                            ? `${description.kind} · Needs Everywhere`
                            : description.kind
                      }
                      actions={
                        grant || !parent ? (
                          <>
                            {!parent && (
                              <Chip
                                className={DESTRUCTIVE_HOVER_CLASS}
                                onClick={() =>
                                  update({ items: draft.items.filter((key) => key !== item.key) })
                                }
                              >
                                Remove
                              </Chip>
                            )}
                            {grant && (
                              <Chip onClick={() => guard.guardBack(() => onViewItem(item.key))}>
                                Who has this
                              </Chip>
                            )}
                          </>
                        ) : undefined
                      }
                    />
                  )
                })}
          </SettingsList>
          <p className='text-caption text-[var(--text-muted)]'>
            A grant only turns on items the person's permission group marks Can request. Items it
            marks Unavailable stay off.
          </p>
        </div>

        <SettingsSection
          label='Where'
          action={
            <ChipSwitch
              aria-label='Where the grant applies'
              size='compact'
              options={WHERE_OPTIONS}
              value={draft.everywhere ? 'everywhere' : 'workspaces'}
              onChange={(value) => update({ everywhere: value === 'everywhere' })}
            />
          }
        >
          {draft.everywhere ? (
            <p className='text-caption text-[var(--text-muted)]'>
              Every workspace, and outside workspaces.
            </p>
          ) : (
            <div className='flex flex-col gap-2'>
              <WorkspaceSelect
                aria-label='Workspaces'
                organizationId={organizationId}
                selected={draft.workspaces}
                onChange={(workspaces) => update({ workspaces })}
                allowAllWorkspaces={false}
              />
              {everywhereOnly.length > 0 && (
                <p role='alert' className='text-caption text-[var(--text-error)]'>
                  {everywhereOnly.map((key) => describe(key).label).join(', ')}{' '}
                  {everywhereOnly.length === 1 ? 'needs' : 'need'} Everywhere.
                </p>
              )}
            </div>
          )}
        </SettingsSection>

        <SettingsSection
          label={`People (${namedCount})`}
          action={
            grant?.personalUserId ? undefined : (
              <Chip
                leftIcon={Plus}
                onClick={() => {
                  setAddPeopleEndsAt(null)
                  setAddPeopleError(null)
                  setAddingPeople(true)
                }}
              >
                Add
              </Chip>
            )
          }
        >
          <div className='flex flex-col gap-3'>
            {!grant?.personalUserId &&
              (directory.isSuccess || savedDirectoryGroup) &&
              directoryGroups.length > 0 && (
                <div className='flex items-center justify-between gap-3'>
                  <span className='text-sm text-[var(--text-body)]'>Directory group</span>
                  <ChipDropdown
                    aria-label='Directory group'
                    value={draft.directoryGroupId ?? ''}
                    onChange={(value) => update({ directoryGroupId: value || null })}
                    options={[
                      { value: '', label: 'None' },
                      ...directoryGroups.map((group) => ({
                        value: group.id,
                        label: `${group.displayName} (${group.memberCount})`,
                      })),
                    ]}
                    matchTriggerWidth={false}
                  />
                </div>
              )}
            {grant && (grant.memberCount > 0 || peopleSearch) && (
              <ChipInput
                icon={Search}
                aria-label='Search people'
                placeholder='Search people...'
                value={peopleSearch}
                onChange={(event) => setPeopleSearch(event.target.value)}
              />
            )}
            {grantMembers.isError && !grantMembers.isFetchNextPageError ? (
              <SettingsQueryErrorState
                error={grantMembers.error}
                fallback='Could not load people'
                isRetrying={grantMembers.isFetching}
                onRetry={() => void grantMembers.refetch()}
                variant='inline'
              />
            ) : grant && grantMembers.isPending ? (
              <SettingsEmptyState variant='inline'>Loading people...</SettingsEmptyState>
            ) : people.length === 0 ? (
              <SettingsEmptyState variant='inline'>
                {peopleSearch ? `No people matching "${peopleSearch}"` : 'No people yet'}
              </SettingsEmptyState>
            ) : (
              <ul className='m-0 -mx-2 flex list-none flex-col gap-0.5 p-0'>
                {people.map((person) => (
                  <ActivityRow
                    key={person.userId}
                    readOnly
                    leading={
                      <Avatar
                        size='xs'
                        name={person.name || person.email}
                        src={person.image ?? null}
                      />
                    }
                    title={person.email}
                    textMetadata={describeEnd(person.endsAt) || undefined}
                    actions={
                      <>
                        <Chip
                          aria-label={`Remove ${person.email}`}
                          onClick={() => handleRemovePerson(person)}
                          className={DESTRUCTIVE_HOVER_CLASS}
                        >
                          Remove
                        </Chip>
                        <Chip
                          aria-label={`Change end date for ${person.email}`}
                          onClick={() => {
                            updateMember.reset()
                            setEndDateFor({ userId: person.userId, endsAt: person.endsAt })
                          }}
                        >
                          Change end date
                        </Chip>
                        {grant && (
                          <Chip
                            aria-label={`View access for ${person.email}`}
                            onClick={() => guard.guardBack(() => onViewMember(person.userId))}
                          >
                            View access
                          </Chip>
                        )}
                      </>
                    }
                  />
                ))}
              </ul>
            )}
            {grant && (
              <SettingsListPagination {...grantMembers} fallback='Could not load more people' />
            )}
          </div>
        </SettingsSection>
      </SettingsPanel>

      {pickerOpen && (
        <GrantItemPicker
          open
          onOpenChange={setPickerOpen}
          access={access}
          unavailableFeatures={groups.data?.unavailableFeatures ?? NO_FEATURES}
          selected={new Set(draft.items)}
          onChange={(selected) => update({ items: [...selected] })}
          appliesEverywhere={draft.everywhere}
        />
      )}

      <AddMembersModal
        open={addingPeople}
        onOpenChange={setAddingPeople}
        organizationId={organizationId}
        existingMemberUserIds={new Set(people.map((person) => person.userId))}
        everyoneAddedLabel='Everyone in the organization is already on this grant.'
        onAdd={(members) => void handleAddPeople(members)}
        isAdding={addMembers.isPending}
        errorMessage={addPeopleError}
      >
        <ChipModalField type='custom' title='Access ends'>
          <EndDateField value={addPeopleEndsAt} onChange={setAddPeopleEndsAt} />
        </ChipModalField>
      </AddMembersModal>

      <ChipModal
        open={endDateFor !== null}
        onOpenChange={(open) => !open && setEndDateFor(null)}
        size='sm'
        srTitle='Change end date'
      >
        <ChipModalHeader onClose={() => setEndDateFor(null)}>Change end date</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField type='custom' title='Access ends'>
            <EndDateField
              value={endDateFor?.endsAt ?? null}
              onChange={(endsAt) => setEndDateFor((current) => current && { ...current, endsAt })}
            />
          </ChipModalField>
          <ChipModalError>
            {endDateInvalid ? 'Pick today or a later date.' : updateMember.error?.message}
          </ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setEndDateFor(null)}
          primaryAction={{
            label: updateMember.isPending ? 'Saving...' : 'Save',
            onClick: () => void handleChangeEndDate(),
            disabled: updateMember.isPending || endDateInvalid,
          }}
        />
      </ChipModal>

      <ChipConfirmModal
        open={removingPerson !== null}
        onOpenChange={(open) => !open && !removeMember.isPending && setRemovingPerson(null)}
        srTitle='Remove person'
        title='Remove person'
        text={[
          'Remove ',
          { text: removingPerson?.email ?? '', bold: true },
          ' from ',
          { text: grant?.name ?? '', bold: true },
          '? They lose what this grant gives.',
        ]}
        confirm={{
          label: 'Remove',
          onClick: () => void confirmRemovePerson(),
          pending: removeMember.isPending,
          pendingLabel: 'Removing...',
        }}
      />

      <ChipConfirmModal
        open={confirmDelete}
        onOpenChange={() => setConfirmDelete(false)}
        srTitle='Delete grant'
        title='Delete grant'
        text={[
          'Delete ',
          { text: grant?.name ?? '', bold: true },
          '? ',
          { text: 'Everyone on it loses what it gives.', error: true },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: () => void handleDelete(),
          pending: deleteGrant.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
