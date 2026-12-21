#!/usr/bin/env bun

/**
 * Moves the people named on permission groups onto access grants, so groups govern workspaces only
 * (SIM-1720). Run once access grants are live, and again as a dry run reporting nothing to migrate
 * right before the release that stops reading group members: that release applies each group to
 * everyone in its workspaces. Both releases read the result alike.
 *
 * It can run again: people added to a group since join the grant an earlier run made. A group keeps
 * its member list unless it now governs everyone in its workspaces, since only there do both
 * releases read that list differently.
 *
 *   bun run scripts/migrate-permission-group-members.ts [--organization-id=<id>] \
 *     [--decide=<groupId>:workspaces|release]... [--accept-grant=<groupId>]... [--apply]
 *
 * Dry run by default: it prints who moves where and why an organization is blocked. `--apply`
 * writes each unblocked organization in one transaction, planned under the locks group writes take.
 * Groups are never deleted. Each grant it creates sends the organization's `access_grant.created`
 * webhook, with no person as its author, as any grant does.
 */
import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantItem,
  accessGrantMember,
  member,
  permissionGroup,
  permissionGroupMember,
  permissionGroupWorkspace,
  permissions,
  scimGroupMapping,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { getErrorMessage } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { canonicalJson } from '@sim/utils/object'
import { and, asc, eq, exists, inArray, isNull, ne, or, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { MAX_ACCESS_GRANTS_PER_ORGANIZATION } from '@/lib/access-grants/constants'
import { expandAccessGrantItems, type ExpandedAccessGrantItem } from '@/lib/access-grants/items'
import { insertAccessGrantMembers, insertAccessGrantRecord } from '@/lib/access-grants/repository'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  parsePermissionGroupConfig,
  PERMISSION_GROUP_FIELDS,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { loadAccessRequestCatalog } from '@/ee/access-requests/lib/catalog'
import type { AccessRequestCatalog } from '@/ee/access-requests/lib/targets'

const logger = createLogger('MigratePermissionGroupMembers')

const SEARCH_API_ITEM = 'api:search'
const API_KEYS_ITEM = 'feature:hideApiKeysTab'
/** People per grant-member insert, well under PostgreSQL's bind-parameter limit. */
const MEMBER_BATCH_SIZE = 1000

type Decision = 'workspaces' | 'release'

export interface Options {
  organizationId: string | null
  /** For a group naming people and listing workspaces: govern everyone there, or let go of them. */
  decisions: Map<string, Decision>
  /** Groups whose carried-over grant may open API keys in workspaces that hide them. */
  acceptedGrants: Set<string>
  apply: boolean
}

interface GroupRow {
  id: string
  name: string
  isDefault: boolean
  membershipMode: string
  config: PermissionGroupConfig
  members: Set<string>
  workspaceIds: string[]
}

interface SharedGrant {
  id: string
  /** Applies in every workspace and outside them, with no end date. */
  permanentEverywhere: boolean
  itemKeys: Set<string>
  /** Person → when their place on the grant ends, or `null`. */
  members: Map<string, Date | null>
}

interface OrganizationState {
  organizationId: string
  /** Oldest first, the order the old resolver broke ties in. */
  groups: GroupRow[]
  defaultGroup: GroupRow | null
  orgMemberIds: Set<string>
  workspacePeople: Map<string, string[]>
  personWorkspaces: Map<string, string[]>
  /** The organization's grants, personal ones aside, by name. */
  sharedGrants: Map<string, SharedGrant>
  directoryMappings: { id: string; permissionGroupId: string }[]
}

interface GrantPlan {
  group: GroupRow
  /** The grant an earlier run made for this group, which `people` join; `null` makes one. */
  existingGrantId: string | null
  name: string
  items: ExpandedAccessGrantItem[]
  people: string[]
  /** Named people who have left the organization, and so are not carried over. */
  formerMembers: number
  /** Workspaces where the grant opens the API keys page to people it names. */
  widened: { workspaceId: string; people: number }[]
}

interface Move {
  workspaceId: string
  people: number
  from: string
  to: string
  settings: string[]
}

export interface OrganizationPlan {
  state: OrganizationState
  grants: GrantPlan[]
  decisions: { group: GroupRow; decision: Decision | null; moves: Record<Decision, Move[]> }[]
  blockers: string[]
}

function parseOptions(argv: readonly string[]): Options {
  const options: Options = {
    organizationId: null,
    decisions: new Map(),
    acceptedGrants: new Set(),
    apply: false,
  }
  for (const arg of argv) {
    const [flag, value = ''] = arg.split(/=(.*)/s)
    if (flag === '--apply' && !value) options.apply = true
    else if (flag === '--organization-id' && value) options.organizationId = value
    else if (flag === '--accept-grant' && value) options.acceptedGrants.add(value)
    else if (flag === '--decide') {
      const [groupId, decision] = value.split(':')
      if (!groupId || (decision !== 'workspaces' && decision !== 'release'))
        throw new Error(`Bad ${arg}: use --decide=<groupId>:workspaces or :release`)
      options.decisions.set(groupId, decision)
    } else throw new Error(`Unknown argument ${arg}`)
  }
  return options
}

/**
 * Organizations that may have something to move: a group naming people, a non-default group in
 * `explicit` mode, a directory mapping to a group, or a workspace two groups list. Planning one
 * decides ({@link needsMigration}).
 */
async function candidateOrganizations(only: string | null): Promise<string[]> {
  const listed = alias(permissionGroupWorkspace, 'listed')
  const otherListing = alias(permissionGroupWorkspace, 'other_listing')
  const otherGroup = alias(permissionGroup, 'other_group')
  const rows = await db
    .selectDistinct({ organizationId: permissionGroup.organizationId })
    .from(permissionGroup)
    .where(
      and(
        or(
          exists(
            db
              .select({ id: permissionGroupMember.id })
              .from(permissionGroupMember)
              .where(eq(permissionGroupMember.permissionGroupId, permissionGroup.id))
          ),
          exists(
            db
              .select({ id: scimGroupMapping.id })
              .from(scimGroupMapping)
              .where(eq(scimGroupMapping.permissionGroupId, permissionGroup.id))
          ),
          and(eq(permissionGroup.isDefault, false), ne(permissionGroup.membershipMode, 'inherit')),
          and(
            eq(permissionGroup.isDefault, false),
            exists(
              db
                .select({ id: listed.id })
                .from(listed)
                .innerJoin(
                  otherListing,
                  and(
                    eq(otherListing.workspaceId, listed.workspaceId),
                    ne(otherListing.permissionGroupId, listed.permissionGroupId)
                  )
                )
                .innerJoin(
                  otherGroup,
                  and(
                    eq(otherGroup.id, otherListing.permissionGroupId),
                    eq(otherGroup.isDefault, false)
                  )
                )
                .where(eq(listed.permissionGroupId, permissionGroup.id))
            )
          )
        ),
        only ? eq(permissionGroup.organizationId, only) : undefined
      )
    )
  return rows.map((row) => row.organizationId).sort()
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string, value: (row: T) => string) {
  const grouped = new Map<string, string[]>()
  for (const row of rows) {
    const list = grouped.get(key(row))
    if (list) list.push(value(row))
    else grouped.set(key(row), [value(row)])
  }
  return grouped
}

/** The organization's groups, oldest first, with their members and workspaces. */
async function loadGroups(executor: DbOrTx, organizationId: string): Promise<GroupRow[]> {
  const rows = await executor
    .select({
      id: permissionGroup.id,
      name: permissionGroup.name,
      isDefault: permissionGroup.isDefault,
      membershipMode: permissionGroup.membershipMode,
      config: permissionGroup.config,
    })
    .from(permissionGroup)
    .where(eq(permissionGroup.organizationId, organizationId))
    .orderBy(asc(permissionGroup.createdAt), asc(permissionGroup.id))
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const [memberRows, workspaceRows] = await Promise.all([
    executor
      .select({
        groupId: permissionGroupMember.permissionGroupId,
        userId: permissionGroupMember.userId,
      })
      .from(permissionGroupMember)
      .where(inArray(permissionGroupMember.permissionGroupId, ids)),
    executor
      .select({
        groupId: permissionGroupWorkspace.permissionGroupId,
        workspaceId: permissionGroupWorkspace.workspaceId,
      })
      .from(permissionGroupWorkspace)
      .where(inArray(permissionGroupWorkspace.permissionGroupId, ids)),
  ])
  const members = groupBy(
    memberRows,
    (row) => row.groupId,
    (row) => row.userId
  )
  const workspaces = groupBy(
    workspaceRows,
    (row) => row.groupId,
    (row) => row.workspaceId
  )
  return rows.map((row) => ({
    ...row,
    config: parsePermissionGroupConfig(row.config),
    members: new Set(members.get(row.id)),
    workspaceIds: workspaces.get(row.id) ?? [],
  }))
}

async function loadOrganizationState(
  executor: DbOrTx,
  organizationId: string
): Promise<OrganizationState> {
  const [groups, orgMembers, directAccess, teamWorkspaces, grants] = await Promise.all([
    loadGroups(executor, organizationId),
    executor
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(eq(member.organizationId, organizationId)),
    executor
      .select({ workspaceId: permissions.entityId, userId: permissions.userId })
      .from(permissions)
      .innerJoin(workspace, eq(workspace.id, permissions.entityId))
      .where(
        and(eq(permissions.entityType, 'workspace'), eq(workspace.organizationId, organizationId))
      ),
    executor
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.organizationId, organizationId),
          isNull(workspace.archivedAt),
          isNull(workspace.memberUserId),
          isNull(workspace.retiredAt)
        )
      ),
    executor
      .select({
        id: accessGrant.id,
        name: accessGrant.name,
        appliesEverywhere: accessGrant.appliesEverywhere,
        endsAt: accessGrant.endsAt,
      })
      .from(accessGrant)
      .where(
        and(eq(accessGrant.organizationId, organizationId), isNull(accessGrant.personalUserId))
      ),
  ])
  /** Owners and admins reach every team workspace by role, with or without a permissions row. */
  const adminAccess = orgMembers
    .filter((row) => isOrgAdminRole(row.role))
    .flatMap((row) => teamWorkspaces.map((ws) => ({ workspaceId: ws.id, userId: row.userId })))
  const access = [
    ...new Map(
      [...directAccess, ...adminAccess].map((row) => [`${row.workspaceId}:${row.userId}`, row])
    ).values(),
  ]
  const mappings = groups.length
    ? await executor
        .select({ id: scimGroupMapping.id, permissionGroupId: scimGroupMapping.permissionGroupId })
        .from(scimGroupMapping)
        .where(
          inArray(
            scimGroupMapping.permissionGroupId,
            groups.map((group) => group.id)
          )
        )
    : []
  const sharedGrants = new Map<string, SharedGrant>()
  if (grants.length) {
    const grantIds = grants.map((grant) => grant.id)
    const [itemRows, memberRows] = await Promise.all([
      executor
        .select({ grantId: accessGrantItem.grantId, key: accessGrantItem.targetKey })
        .from(accessGrantItem)
        .where(inArray(accessGrantItem.grantId, grantIds)),
      executor
        .select({
          grantId: accessGrantMember.grantId,
          userId: accessGrantMember.userId,
          endsAt: accessGrantMember.endsAt,
        })
        .from(accessGrantMember)
        .where(inArray(accessGrantMember.grantId, grantIds)),
    ])
    const byId = new Map<string, SharedGrant>()
    for (const { id, name, appliesEverywhere, endsAt } of grants) {
      const grant = {
        id,
        permanentEverywhere: appliesEverywhere && endsAt === null,
        itemKeys: new Set<string>(),
        members: new Map<string, Date | null>(),
      }
      byId.set(id, grant)
      sharedGrants.set(name, grant)
    }
    for (const { grantId, key } of itemRows) byId.get(grantId)?.itemKeys.add(key)
    for (const { grantId, userId, endsAt } of memberRows)
      byId.get(grantId)?.members.set(userId, endsAt)
  }
  return {
    organizationId,
    groups,
    defaultGroup: groups.find((group) => group.isDefault) ?? null,
    orgMemberIds: new Set(orgMembers.map((row) => row.userId)),
    workspacePeople: groupBy(
      access,
      (row) => row.workspaceId,
      (row) => row.userId
    ),
    personWorkspaces: groupBy(
      access,
      (row) => row.userId,
      (row) => row.workspaceId
    ),
    sharedGrants,
    directoryMappings: mappings.flatMap((row) =>
      row.permissionGroupId ? [{ id: row.id, permissionGroupId: row.permissionGroupId }] : []
    ),
  }
}

/** Workspace id → the non-default groups listing it, oldest first. */
function listingGroups(groups: readonly GroupRow[]) {
  const listing = new Map<string, GroupRow[]>()
  for (const group of groups) {
    if (group.isDefault) continue
    for (const workspaceId of group.workspaceIds) {
      const list = listing.get(workspaceId)
      if (list) list.push(group)
      else listing.set(workspaceId, [group])
    }
  }
  return listing
}

/**
 * The group governing a person in a workspace today, given the groups listing it: the oldest that
 * names them, else the oldest naming nobody in `inherit` mode, else the default group.
 */
function governorToday(listing: readonly GroupRow[], userId: string, fallback: GroupRow | null) {
  return (
    listing.find((group) => group.members.has(userId)) ??
    listing.find((group) => group.members.size === 0 && group.membershipMode === 'inherit') ??
    fallback
  )
}

/** Workspace id → the groups listing it once `decisions` apply; more than one blocks the plan. */
function listingAfter(state: OrganizationState, decisions: ReadonlyMap<string, Decision>) {
  const claimed = new Set(
    state.groups.flatMap((group) =>
      decisions.get(group.id) === 'workspaces' ? group.workspaceIds : []
    )
  )
  return listingGroups(
    state.groups.map((group) => {
      const decision = decisions.get(group.id)
      if (decision === 'release' && group.members.size > 0) return { ...group, workspaceIds: [] }
      if (decision === 'workspaces') return group
      return { ...group, workspaceIds: group.workspaceIds.filter((id) => !claimed.has(id)) }
    })
  )
}

/** Compares settings as sets where order carries no meaning. */
function settingKey(value: unknown): string {
  return Array.isArray(value)
    ? canonicalJson(value.map(canonicalJson).sort())
    : canonicalJson(value)
}

/** The settings two configs set differently, by label. */
function differingSettings(a: PermissionGroupConfig, b: PermissionGroupConfig): string[] {
  return Object.entries(PERMISSION_GROUP_FIELDS)
    .filter(
      ([key]) =>
        settingKey(a[key as keyof PermissionGroupConfig]) !==
        settingKey(b[key as keyof PermissionGroupConfig])
    )
    .map(([key, field]) => ('feature' in field ? field.feature.label : key))
}

/**
 * The account-level items a group named its people for under the old rule: Search API when it
 * turns it on, and personal API keys when it allows creating and using them, each only when the
 * default group withholds it.
 */
function accountItems(group: GroupRow, defaultConfig: PermissionGroupConfig | null): string[] {
  const items: string[] = []
  if (group.config.allowSearchApi && !defaultConfig?.allowSearchApi) items.push(SEARCH_API_ITEM)
  if (
    defaultConfig &&
    capabilityDeniedBy('api_keys.manage', defaultConfig) &&
    !capabilityDeniedBy('api_keys.manage', group.config) &&
    !capabilityDeniedBy('personal_api_key.use', group.config)
  )
    items.push(API_KEYS_ITEM)
  return items
}

function countBy(entries: readonly string[]) {
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1)
  return counts
}

/** Whether `grant` gives every one of `items` everywhere, for good. */
function givesForGood(grant: SharedGrant, items: readonly ExpandedAccessGrantItem[]) {
  return grant.permanentEverywhere && items.every((item) => grant.itemKeys.has(item.key))
}

async function planOrganization(
  state: OrganizationState,
  options: Options,
  catalog: AccessRequestCatalog
): Promise<OrganizationPlan> {
  const blockers: string[] = []
  const block = (group: GroupRow, why: string) =>
    blockers.push(`Group ${group.id} ("${group.name}"): ${why}`)
  const defaultConfig = state.defaultGroup?.config ?? null
  const named = state.groups.filter((group) => !group.isDefault && group.members.size > 0)
  const today = listingGroups(state.groups)
  const after = listingAfter(state, options.decisions)
  const configAfter = (workspaceId: string) =>
    (after.get(workspaceId)?.[0] ?? state.defaultGroup)?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG

  for (const group of state.groups) {
    if (
      !group.isDefault &&
      group.membershipMode !== 'inherit' &&
      group.members.size === 0 &&
      group.workspaceIds.length > 0
    )
      block(
        group,
        'a directory group the directory emptied. It governs no one today and would govern everyone in its workspaces: remove its workspaces first.'
      )
  }
  for (const mapping of state.directoryMappings) {
    const group = state.groups.find((candidate) => candidate.id === mapping.permissionGroupId)
    if (group && !group.isDefault)
      block(
        group,
        `fed by directory mapping ${mapping.id}. Map that directory group to a grant, then delete the mapping.`
      )
  }

  const sharedGrants = [...state.sharedGrants.values()]
  const grants: GrantPlan[] = []
  for (const group of named) {
    const keys = accountItems(group, defaultConfig)
    if (keys.length === 0) continue
    let items: ExpandedAccessGrantItem[]
    try {
      items = expandAccessGrantItems(keys, catalog, { limitedToWorkspaces: false })
    } catch (error) {
      block(group, `its grant cannot hold ${keys.join(', ')}: ${getErrorMessage(error)}`)
      continue
    }
    if (!defaultConfig && keys.includes(SEARCH_API_ITEM))
      block(
        group,
        'the organization has no default group, and the live release gives Search through a grant only on top of one: add a default group first.'
      )
    for (const key of keys)
      if (defaultConfig?.deniedAccessRequests.includes(key))
        block(group, `the default group withholds ${key} from requests, so no grant can give it.`)
    /** Named apart from the group, so Check access and the audit log never show two "X"s. */
    const name = `${group.name} (people)`
    const current = [...group.members].filter((userId) => state.orgMemberIds.has(userId))
    const people = current.filter(
      (userId) =>
        !sharedGrants.some(
          (grant) => givesForGood(grant, items) && grant.members.get(userId) === null
        )
    )
    if (people.length === 0) continue
    const existing = state.sharedGrants.get(name) ?? null
    /** An exact match: people who join get everything the grant holds, not only `items`. */
    if (existing && !(givesForGood(existing, items) && existing.itemKeys.size === items.length)) {
      block(
        group,
        `the grant "${name}" no longer gives exactly this access everywhere: rename it first.`
      )
      continue
    }
    if (existing && people.some((userId) => existing.members.has(userId))) {
      block(group, `the grant "${name}" ends for someone the group names: settle that date first.`)
      continue
    }
    const widened = keys.includes(API_KEYS_ITEM)
      ? countBy(
          people.flatMap((userId) =>
            (state.personWorkspaces.get(userId) ?? []).filter((workspaceId) => {
              const config = configAfter(workspaceId)
              return (
                capabilityDeniedBy('api_keys.manage', config) &&
                !config.deniedAccessRequests.includes(API_KEYS_ITEM)
              )
            })
          )
        )
      : new Map<string, number>()
    if (widened.size > 0 && !options.acceptedGrants.has(group.id))
      block(
        group,
        `its grant opens API keys in ${widened.size} workspaces that hide them; review the list, then pass --accept-grant=${group.id}.`
      )
    grants.push({
      group,
      existingGrantId: existing?.id ?? null,
      name,
      items,
      people,
      formerMembers: group.members.size - current.length,
      widened: [...widened].map(([workspaceId, count]) => ({ workspaceId, people: count })),
    })
  }
  if (
    state.sharedGrants.size + grants.filter((grant) => !grant.existingGrantId).length >
    MAX_ACCESS_GRANTS_PER_ORGANIZATION
  )
    blockers.push(
      `The organization would hold more than ${MAX_ACCESS_GRANTS_PER_ORGANIZATION} grants.`
    )

  const decisions = named
    .filter((group) => group.workspaceIds.length > 0)
    .map((group) => {
      const decision = options.decisions.get(group.id) ?? null
      if (!decision)
        block(
          group,
          `names people and lists workspaces: pass --decide=${group.id}:workspaces or :release.`
        )
      const movesFor = (option: Decision): Move[] => {
        const optionAfter = listingAfter(state, new Map([...options.decisions, [group.id, option]]))
        return group.workspaceIds.flatMap((workspaceId) => {
          const listing = today.get(workspaceId) ?? []
          const to = optionAfter.get(workspaceId)?.[0] ?? state.defaultGroup
          const from = countBy(
            (state.workspacePeople.get(workspaceId) ?? []).flatMap((userId) => {
              const governor = governorToday(listing, userId, state.defaultGroup)
              return governor?.id === to?.id ? [] : [governor?.id ?? '']
            })
          )
          return [...from].map(([fromId, people]) => {
            const fromGroup = state.groups.find((candidate) => candidate.id === fromId)
            return {
              workspaceId,
              people,
              from: fromGroup?.name ?? 'no group',
              to: to?.name ?? 'no group',
              settings: differingSettings(
                fromGroup?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG,
                to?.config ?? DEFAULT_PERMISSION_GROUP_CONFIG
              ),
            }
          })
        })
      }
      return {
        group,
        decision,
        moves: { workspaces: movesFor('workspaces'), release: movesFor('release') },
      }
    })

  for (const [workspaceId, groups] of after)
    if (groups.length > 1)
      blockers.push(
        `Workspace ${workspaceId} would be listed by ${groups.map((group) => `"${group.name}"`).join(' and ')}: remove it from all but one.`
      )

  return { state, grants, decisions, blockers }
}

/** Whether anything is left to move or decide; false for an organization already migrated. */
export function needsMigration(plan: OrganizationPlan): boolean {
  return plan.grants.length > 0 || plan.decisions.length > 0 || plan.blockers.length > 0
}

function printPlan(plan: OrganizationPlan) {
  const { state } = plan
  console.log(`\nOrganization ${state.organizationId}`)
  for (const grant of plan.grants) {
    const dropped = grant.formerMembers ? ` (${grant.formerMembers} former members dropped)` : ''
    console.log(
      `  ${grant.existingGrantId ? 'Existing grant' : 'Grant'} "${grant.name}" to ${grant.people.length} ${grant.existingGrantId ? 'more people' : 'people'}, everywhere: ${grant.items.map((item) => item.key).join(', ')}${dropped}`
    )
    for (const { workspaceId, people } of grant.widened)
      console.log(`    Opens API keys for ${people} of them in workspace ${workspaceId}`)
  }
  for (const { group, decision, moves } of plan.decisions) {
    console.log(
      `  Group "${group.name}" (${group.id}) names ${group.members.size} people in ${group.workspaceIds.length} workspaces. Decision: ${decision ?? 'NONE'}`
    )
    for (const option of ['workspaces', 'release'] as const) {
      console.log(`    If ${option}:`)
      if (moves[option].length === 0) console.log('      nobody changes group')
      for (const move of moves[option])
        console.log(
          `      ${move.workspaceId}: ${move.people} people move from "${move.from}" to "${move.to}"; settings that differ: ${move.settings.join(', ') || 'none'}`
        )
    }
  }
  for (const blocker of plan.blockers) console.log(`  BLOCKED: ${blocker}`)
}

async function applyOrganization(tx: DbTransaction, plan: OrganizationPlan) {
  const { organizationId } = plan.state
  /** Each run records its own entries: a later run over the same group is a change of its own. */
  const runId = generateId()
  const audit = (
    id: string,
    entry: Omit<Parameters<typeof recordAuditOnce>[1], 'actorId' | 'actorName'>
  ) =>
    recordAuditOnce(
      `migrate-permission-group-members:${runId}:${id}`,
      {
        actorId: null,
        actorName: 'Permission group migration',
        ...entry,
        metadata: { organizationId, ...entry.metadata },
      },
      tx
    )
  for (const grant of plan.grants) {
    const grantId =
      grant.existingGrantId ??
      (await insertAccessGrantRecord(tx, organizationId, null, {
        name: grant.name,
        reason: `Carried over from the people named on the permission group "${grant.group.name}"`,
        endsAt: null,
        items: grant.items,
        workspaceIds: [],
        directoryGroupId: null,
      }))
    for (const batch of chunkArray(grant.people, MEMBER_BATCH_SIZE))
      await insertAccessGrantMembers(
        tx,
        organizationId,
        grantId,
        null,
        batch.map((userId) => ({ userId, endsAt: null }))
      )
    await audit(`grant:${grant.group.id}`, {
      action: grant.existingGrantId
        ? AuditAction.ACCESS_GRANT_MEMBER_ADDED
        : AuditAction.ACCESS_GRANT_CREATED,
      resourceType: AuditResourceType.ACCESS_GRANT,
      resourceId: grantId,
      resourceName: grant.name,
      description: grant.existingGrantId
        ? `Added ${grant.people.length} people named on permission group "${grant.group.name}" to access grant "${grant.name}"`
        : `Created access grant "${grant.name}" for the people named on permission group "${grant.group.name}"`,
      metadata: {
        permissionGroupId: grant.group.id,
        items: grant.items.map((item) => item.key),
        memberUserIds: grant.people,
      },
    })
  }
  const nonDefaultIds = plan.state.groups.filter((group) => !group.isDefault).map((g) => g.id)
  for (const { group, decision } of plan.decisions) {
    const dropped: SQL | undefined =
      decision === 'workspaces'
        ? and(
            inArray(permissionGroupWorkspace.workspaceId, group.workspaceIds),
            inArray(permissionGroupWorkspace.permissionGroupId, nonDefaultIds),
            ne(permissionGroupWorkspace.permissionGroupId, group.id)
          )
        : eq(permissionGroupWorkspace.permissionGroupId, group.id)
    await tx.delete(permissionGroupWorkspace).where(dropped)
    await audit(`decision:${group.id}`, {
      action: AuditAction.PERMISSION_GROUP_UPDATED,
      resourceType: AuditResourceType.PERMISSION_GROUP,
      resourceId: group.id,
      resourceName: group.name,
      description:
        decision === 'workspaces'
          ? `Permission group "${group.name}" now governs everyone in its workspaces`
          : `Permission group "${group.name}" let go of its workspaces; its people get what everyone else there gets`,
      metadata: { workspaceIds: group.workspaceIds, memberUserIds: [...group.members] },
    })
  }
  const claims = plan.decisions.filter(({ decision }) => decision === 'workspaces')
  const claimedIds = claims.map(({ group }) => group.id)
  /** A group that loses a workspace to another gets its own entry, so its history shows why. */
  for (const group of plan.state.groups) {
    if (group.isDefault || plan.decisions.some((decision) => decision.group.id === group.id))
      continue
    const lost = claims.flatMap(({ group: claimer }) =>
      claimer.workspaceIds
        .filter((workspaceId) => group.workspaceIds.includes(workspaceId))
        .map((workspaceId) => ({ workspaceId, claimer: claimer.name }))
    )
    if (lost.length === 0) continue
    const claimers = [...new Set(lost.map(({ claimer }) => `"${claimer}"`))].join(' and ')
    await audit(`workspaces:${group.id}`, {
      action: AuditAction.PERMISSION_GROUP_UPDATED,
      resourceType: AuditResourceType.PERMISSION_GROUP,
      resourceId: group.id,
      resourceName: group.name,
      description: `Permission group "${group.name}" stopped listing ${lost.length} workspace${lost.length === 1 ? '' : 's'} now listed by ${claimers}`,
      metadata: { droppedWorkspaceIds: lost.map(({ workspaceId }) => workspaceId) },
    })
  }
  if (claimedIds.length === 0) return
  await tx
    .delete(permissionGroupMember)
    .where(inArray(permissionGroupMember.permissionGroupId, claimedIds))
  await tx
    .update(permissionGroup)
    .set({ membershipMode: 'inherit' })
    .where(inArray(permissionGroup.id, claimedIds))
}

/** What both releases need to read the result alike, checked before commit. */
async function assertMigrated(tx: DbTransaction, organizationId: string) {
  const groups = await loadGroups(tx, organizationId)
  const governing = groups.filter((group) => !group.isDefault && group.workspaceIds.length > 0)
  const problems = governing.flatMap((group) => [
    ...(group.members.size ? [`group ${group.id} still names people`] : []),
    ...(group.membershipMode !== 'inherit' ? [`group ${group.id} is not in inherit mode`] : []),
  ])
  for (const [workspaceId, listing] of listingGroups(groups))
    if (listing.length > 1) problems.push(`workspace ${workspaceId} is listed by two groups`)
  if (problems.length) throw new Error(problems.join('; '))
}

/**
 * Plans one organization and, with `options.apply` and nothing blocking it, applies the plan in
 * the same transaction, under the locks group writes take. Returns the plan.
 */
export async function migrateOrganization(
  organizationId: string,
  options: Options
): Promise<OrganizationPlan & { applied: boolean }> {
  // Read outside the transaction: the catalog reads through the pool, never a transaction.
  const catalog = await loadAccessRequestCatalog({ organizationId, workspaceId: null })
  if (!options.apply)
    return {
      ...(await planOrganization(
        await loadOrganizationState(db, organizationId),
        options,
        catalog
      )),
      applied: false,
    }
  return db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    await acquirePermissionGroupOrgLock(tx, organizationId, { lockTimeoutAlreadyBounded: true })
    const plan = await planOrganization(
      await loadOrganizationState(tx, organizationId),
      options,
      catalog
    )
    if (plan.blockers.length || !needsMigration(plan)) return { ...plan, applied: false }
    await applyOrganization(tx, plan)
    await assertMigrated(tx, organizationId)
    return { ...plan, applied: true }
  })
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const organizationIds = await candidateOrganizations(options.organizationId)
  console.log(options.apply ? 'APPLY' : 'DRY RUN')
  let toMigrate = 0
  let applied = 0
  let blocked = 0
  const seenGroupIds = new Set<string>()
  for (const organizationId of organizationIds) {
    try {
      const plan = await migrateOrganization(organizationId, options)
      for (const group of plan.state.groups) seenGroupIds.add(group.id)
      if (!needsMigration(plan)) continue
      toMigrate++
      printPlan(plan)
      if (plan.blockers.length) blocked++
      if (plan.applied) {
        applied++
        console.log('  Applied.')
      }
    } catch (error) {
      toMigrate++
      blocked++
      logger.error('Organization not migrated', { organizationId, error: getErrorMessage(error) })
    }
  }
  for (const groupId of [...options.decisions.keys(), ...options.acceptedGrants])
    if (!seenGroupIds.has(groupId))
      console.log(`WARNING: ${groupId} names no group in the organizations migrated.`)
  console.log(
    `\n${toMigrate} organizations to migrate. ${options.apply ? `Applied ${applied}` : 'Nothing written'}; ${blocked} organizations blocked.`
  )
  process.exitCode = blocked ? 1 : 0
}

if (import.meta.main) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error) => {
      logger.error('Migration failed', { error: getErrorMessage(error) })
      process.exit(1)
    }
  )
}
