import type { ReactNode } from 'react'
import { Chip } from '@sim/emcn'
import { Clock } from '@sim/emcn/icons'
import { formatDay, formatDaysLeft } from '@/lib/core/utils/date-display'
import {
  IMPORTED_SECTIONS,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { Notice } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface ConnectViewProps {
  shutoffAt: string | null
  /** Connect, or look through Glean for someone who is already connected. */
  action: { label: string; onSelect: () => void; disabled: boolean }
  /** The way out of Glean, for someone already signed in. */
  account?: ReactNode
}

/** The first thing a person sees: what comes over, and how long they have. */
export function ConnectView({ shutoffAt, action, account }: ConnectViewProps) {
  return (
    <>
      <div className='flex flex-col items-start gap-4'>
        <p className='max-w-[60ch] text-pretty text-[var(--text-body)] text-sm'>
          Copy your Glean meeting notes and documents into Sim before Glean shuts off. You see
          everything before it's imported, and nothing in Glean changes.
        </p>
        {shutoffAt && (
          <div className='w-full'>
            <Notice tone='warning' icon={Clock}>
              Glean shuts off on {formatDay(shutoffAt)}, {formatDaysLeft(shutoffAt)}. Anything you
              haven't imported by then is gone, so start early and leave time to check it.
            </Notice>
          </div>
        )}
        <div className='flex items-center gap-1'>
          <Chip variant='primary' onClick={action.onSelect} disabled={action.disabled}>
            {action.label}
          </Chip>
          {account}
        </div>
      </div>
      <SettingsSection label='What comes over'>
        <dl className='flex flex-col gap-4'>
          {IMPORTED_SECTIONS.map((section) => (
            <div key={section} className='grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-[220px_1fr]'>
              <dt className='text-[var(--text-body)]'>{SECTION_COPY[section].label}</dt>
              <dd className='text-pretty text-[var(--text-muted)]'>
                {SECTION_COPY[section].detail}
              </dd>
            </div>
          ))}
        </dl>
      </SettingsSection>
      <p className='text-[var(--text-muted)] text-caption'>
        Everything you import is private to you.
      </p>
    </>
  )
}
