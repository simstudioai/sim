'use client'

import { ChipLink } from '@sim/emcn'
import { ShieldCheck } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { getOrganizationSettingsHref } from '@/components/settings/navigation'
import { SettingsList } from '@/components/settings/settings-list'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { GrantRow } from '@/ee/access-grants/components/grant-rows'
import { GRANT_ID_PARAM } from '@/ee/access-grants/components/search-params'
import { useAccessGrants } from '@/hooks/queries/access-grants'

interface PersonalGrantsProps {
  organizationId: string
  userId: string
}

/** The grants that name this person, and a way into everything they can use. */
export function PersonalGrants({ organizationId, userId }: PersonalGrantsProps) {
  const router = useRouter()
  const grants = useAccessGrants(organizationId, userId)
  if (grants.isPending) return null
  const blocked = isBlockingQueryError(grants)
  const rows = blocked ? undefined : grants.data
  const loadError = grants.isError && (
    <QueryLoadError query={grants} fallback="Couldn't load personal grants" />
  )
  const openGrant = (grantId: string) =>
    router.push(
      getOrganizationSettingsHref(
        organizationId,
        'grants',
        new URLSearchParams({ [GRANT_ID_PARAM]: grantId })
      )
    )
  return (
    <>
      {!blocked && loadError}
      <SettingsList
        title='Personal grants'
        empty={rows ? 'No personal grants yet' : undefined}
        actions={
          <ChipLink
            href={getOrganizationSettingsHref(
              organizationId,
              'grants',
              new URLSearchParams({ 'access-user': userId })
            )}
            leftIcon={ShieldCheck}
          >
            Check access
          </ChipLink>
        }
        status={blocked ? loadError : undefined}
      >
        {rows?.map((grant) => (
          <GrantRow key={grant.id} grant={grant} onOpen={openGrant} />
        ))}
      </SettingsList>
    </>
  )
}
