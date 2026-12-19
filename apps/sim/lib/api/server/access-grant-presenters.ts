import type {
  AccessGrantChanges,
  AccessGrantPersonInput,
  AccessGrantWithImpact,
} from '@/lib/access-grants/application/use-cases'
import type { AccessItemHolders, MemberEffectiveAccess } from '@/lib/access-grants/effective-access'
import type { AccessGrantSummary } from '@/lib/access-grants/repository'

function iso(date: Date | null): string | null {
  return date?.toISOString() ?? null
}

function readDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null
}

/** Reads wire people into grant members, with their end dates as dates. */
export function readAccessGrantPeople(
  people: readonly { userId: string; endsAt?: string | null }[]
): AccessGrantPersonInput[] {
  return people.map((person) => ({
    userId: person.userId,
    endsAt: readDate(person.endsAt),
  }))
}

/** Reads a wire grant body into grant changes, with its end date as a date. */
export function readAccessGrantChanges<B extends { endsAt?: string | null }>(
  body: B
): Omit<B, 'endsAt'> & Pick<AccessGrantChanges, 'endsAt'> {
  const { endsAt, ...rest } = body
  return endsAt === undefined ? rest : { ...rest, endsAt: readDate(endsAt) }
}

export function presentAccessGrant(grant: AccessGrantSummary) {
  return {
    ...grant,
    endsAt: iso(grant.endsAt),
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
  }
}

export function presentAccessGrantWithImpact({ grant, impact }: AccessGrantWithImpact) {
  return {
    grant: {
      ...presentAccessGrant(grant),
      members: grant.members.map((person) => ({
        ...person,
        endsAt: iso(person.endsAt),
        createdAt: person.createdAt.toISOString(),
      })),
    },
    impact,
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
