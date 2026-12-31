import type {
  AccessGrantChanges,
  AccessGrantPersonInput,
} from '@/lib/access-grants/application/use-cases'
import type { AccessItemHolders, MemberEffectiveAccess } from '@/lib/access-grants/effective-access'
import type { AccessGrantDetail, AccessGrantSummary } from '@/lib/access-grants/repository'

function iso(date: Date | null): string | null {
  return date?.toISOString() ?? null
}

/** Reads a wire end date as a date; null or absent is no end. */
export function readAccessGrantEndsAt(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null
}

/** Reads wire people into grant members, with their end dates as dates. */
export function readAccessGrantPeople(
  people: readonly { userId: string; endsAt?: string | null }[]
): AccessGrantPersonInput[] {
  return people.map((person) => ({
    userId: person.userId,
    endsAt: readAccessGrantEndsAt(person.endsAt),
  }))
}

/** Reads a wire grant body into grant changes, with its end date as a date. */
export function readAccessGrantChanges<B extends { endsAt?: string | null }>(
  body: B
): Omit<B, 'endsAt'> & Pick<AccessGrantChanges, 'endsAt'> {
  const { endsAt, ...rest } = body
  return endsAt === undefined ? rest : { ...rest, endsAt: readAccessGrantEndsAt(endsAt) }
}

export function presentAccessGrant(grant: AccessGrantSummary) {
  return {
    ...grant,
    endsAt: iso(grant.endsAt),
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
  }
}

export function presentAccessGrantDetail(grant: AccessGrantDetail) {
  return {
    ...presentAccessGrant(grant),
    requestedBy: grant.requestedBy,
    members: grant.members.map((person) => ({
      ...person,
      endsAt: iso(person.endsAt),
      createdAt: person.createdAt.toISOString(),
    })),
  }
}

export function presentEffectiveAccess(access: MemberEffectiveAccess) {
  return {
    ...access,
    settings: access.settings.map((setting) => ({
      ...setting,
      grants: setting.grants.map((grant) => ({ ...grant, endsAt: iso(grant.endsAt) })),
    })),
    grants: access.grants.map((grant) => ({ ...grant, endsAt: iso(grant.endsAt) })),
  }
}

export function presentAccessItemHolders(holders: AccessItemHolders) {
  return {
    ...holders,
    grants: holders.grants.map((grant) => ({
      ...grant,
      endsAt: iso(grant.endsAt),
      members: grant.members.map((person) => ({ ...person, endsAt: iso(person.endsAt) })),
    })),
  }
}

/** A group as v2 shows it: whether it is the organization default, not how it names the member. */
function presentV2Group<G extends { resolution: string }>({ resolution, ...group }: G) {
  return { ...group, isDefaultGroup: resolution === 'default' }
}

export function presentV2EffectiveAccess(access: MemberEffectiveAccess) {
  const presented = presentEffectiveAccess(access)
  return { ...presented, group: presented.group && presentV2Group(presented.group) }
}

export function presentV2AccessItemHolders(holders: AccessItemHolders) {
  const presented = presentAccessItemHolders(holders)
  return { ...presented, groups: presented.groups.map(presentV2Group) }
}
