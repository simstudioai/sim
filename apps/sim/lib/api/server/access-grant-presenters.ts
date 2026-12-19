import type {
  AccessGrantChanges,
  AccessGrantPersonInput,
  AccessGrantWithImpact,
} from '@/lib/access-grants/application/use-cases'
import type { AccessItemHolders, EffectiveAccess } from '@/lib/access-grants/effective-access'
import type { AccessGrantDetail, AccessGrantSummary } from '@/lib/access-grants/repository'

function iso(date: Date | null): string | null {
  return date?.toISOString() ?? null
}

function readDate(value: string | null | undefined): Date | null | undefined {
  return value === undefined || value === null ? value : new Date(value)
}

/** Reads wire people into grant members, with their end dates as dates. */
export function readAccessGrantPeople(
  people: readonly { userId: string; endsAt?: string | null }[]
): AccessGrantPersonInput[] {
  return people.map((person) => ({
    userId: person.userId,
    endsAt: readDate(person.endsAt) ?? null,
  }))
}

/** Reads a wire grant body into grant changes, with its end date as a date. */
export function readAccessGrantChanges<B extends { endsAt?: string | null }>(
  body: B
): Omit<B, 'endsAt'> & Pick<AccessGrantChanges, 'endsAt'> {
  const { endsAt, ...rest } = body
  return endsAt === undefined ? rest : { ...rest, endsAt: readDate(endsAt) ?? null }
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
      members: grant.members.map((person: AccessGrantDetail['members'][number]) => ({
        ...person,
        endsAt: iso(person.endsAt),
        createdAt: person.createdAt.toISOString(),
      })),
    },
    impact,
  }
}

export function presentEffectiveAccess(access: EffectiveAccess) {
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
