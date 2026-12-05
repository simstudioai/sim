interface SponsorshipAccessRecord {
  id: string
  organizationId: string | null
  status: 'offered' | 'active' | 'revoked'
  startsAt: Date | null
  endsAt: Date | null
  tier: string
  seatCap: number
  revision: number
}

/**
 * Commercial access only. Callers must independently authorize the actor, resolve a usable
 * organization-paid replacement, and account for usage. Neither credits nor a personal plan
 * are inputs: they cannot restore an expired organization's entitlement.
 */
export function resolveSponsoredContext({
  organizationId,
  sponsorship,
  now,
}: {
  organizationId: string | null
  sponsorship: SponsorshipAccessRecord | null
  now: Date
}) {
  if (!organizationId || !sponsorship || sponsorship.organizationId !== organizationId) {
    return { kind: 'unaffected' as const }
  }
  const identity = { organizationId, sponsorshipId: sponsorship.id, revision: sponsorship.revision }
  if (sponsorship.status === 'revoked') {
    return { ...identity, kind: 'unavailable' as const, reason: 'sponsorship_revoked' as const }
  }
  if (
    sponsorship.status !== 'active' ||
    !sponsorship.startsAt ||
    !sponsorship.endsAt ||
    now < sponsorship.startsAt
  ) {
    return { ...identity, kind: 'unavailable' as const, reason: 'sponsorship_not_started' as const }
  }
  if (now >= sponsorship.endsAt) {
    return {
      ...identity,
      kind: 'unavailable' as const,
      reason: 'sponsorship_expired' as const,
      endedAt: sponsorship.endsAt,
    }
  }
  return {
    ...identity,
    kind: 'sponsored' as const,
    tier: sponsorship.tier,
    seatCap: sponsorship.seatCap,
    allowanceAnchor: sponsorship.startsAt,
    validUntil: sponsorship.endsAt,
  }
}
