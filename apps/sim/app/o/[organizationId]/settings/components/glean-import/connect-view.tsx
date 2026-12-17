import type { ReactNode } from 'react'
import { Chip } from '@sim/emcn'
import {
  describePrivacy,
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface ConnectViewProps {
  sections: ImportedSection[]
  /** Connect, or look through Glean for someone who is already connected. */
  action: { label: string; onSelect: () => void; disabled: boolean }
  /** The way out of Glean, for someone already signed in. */
  account?: ReactNode
}

/** The first thing a person sees: what comes over, and the way to start. */
export function ConnectView({ sections, action, account }: ConnectViewProps) {
  return (
    <>
      <div className='flex flex-col items-start gap-4'>
        <p className='max-w-[60ch] text-pretty text-[var(--text-body)] text-sm'>
          Copy what you have in Glean into Sim, and keep it up to date. You see everything before
          it's imported, and nothing in Glean changes.
        </p>
        <div className='flex flex-wrap items-center gap-1'>
          <Chip variant='primary' onClick={action.onSelect} disabled={action.disabled}>
            {action.label}
          </Chip>
          {account}
        </div>
      </div>
      <SettingsSection label='What comes over'>
        <dl className='flex flex-col gap-4'>
          {sections.map((section) => (
            <div key={section} className='grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-[220px_1fr]'>
              <dt className='text-[var(--text-body)]'>{SECTION_COPY[section].label}</dt>
              <dd className='text-pretty text-[var(--text-muted)]'>
                {SECTION_COPY[section].detail}
              </dd>
            </div>
          ))}
        </dl>
      </SettingsSection>
      <p className='text-[var(--text-muted)] text-caption'>{describePrivacy(sections)}</p>
    </>
  )
}
