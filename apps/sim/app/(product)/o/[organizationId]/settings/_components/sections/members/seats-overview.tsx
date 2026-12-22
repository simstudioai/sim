import { Button } from '@sim/emcn/button'
import { Meter } from '@sim/emcn/meter'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import type { useMembers } from '@/app/(product)/_lib/data/members'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { plural } from '@/app/(product)/_lib/shared/plural'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/members.module.css'

const PAST_BASELINE_NOTE = 'members past them are billed at the next seat true-up'

interface SeatsOverviewProps {
  seats: ReturnType<typeof useMembers>['seats']
}

/**
 * The organization's seats against its plan. A fixed cap reads as one meter, which turns to warning
 * past the cap; on-demand seats follow members and a contract's baseline bills members past it, so
 * both read as a count, since a used-of-total meter would say full or over when nothing is wrong.
 */
export function SeatsOverview({ seats }: SeatsOverviewProps) {
  const scope = useSurfaceScope()
  if (seats.status === 'pending') return null
  if (seats.status === 'error')
    return (
      <FailureNotice
        title='Failed to load seat information'
        message={getErrorMessage(seats.error, 'Seat information is unavailable.')}
        retrying={seats.retrying}
        onRetry={seats.retry}
      />
    )
  const { model } = seats
  if (!model) return null
  if (model.kind === 'none')
    return (
      <SettingsSection title='Seats'>
        <SettingsRow
          label='No active Team subscription'
          description='Purchase a Team plan to invite teammates to this organization'
        >
          <Button
            iconLeft='I030'
            href={surfaceHref(scope, '/settings/billing/plans')}
            variant='outline'
          >
            View plans
          </Button>
        </SettingsRow>
      </SettingsSection>
    )
  const pending = model.pending > 0 ? plural(model.pending, 'pending invite') : null
  if (model.kind === 'on-demand')
    return (
      <SettingsSection title='Seats'>
        <SettingsRow
          label={plural(model.used, 'seat')}
          description={pending ?? 'Each member who joins adds a seat to your plan'}
        />
      </SettingsSection>
    )
  if (model.kind === 'baseline') {
    const contracted = `${plural(model.total, 'contracted seat')}, ${PAST_BASELINE_NOTE}`
    return (
      <SettingsSection title='Seats'>
        <SettingsRow
          label={plural(model.used, 'member')}
          description={pending ? `${pending} · ${contracted}` : contracted}
        />
      </SettingsSection>
    )
  }
  const note = [
    pending,
    model.overLimit
      ? 'You have more teammates than seats. Contact support to adjust your seat count'
      : 'Contact support for seat changes',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <SettingsSection title='Seats'>
      <div className={styles.seats}>
        <Meter label='Used' value={model.used} max={model.total} />
        <p className={styles.note} data-type='T043'>
          {note}
        </p>
      </div>
    </SettingsSection>
  )
}
