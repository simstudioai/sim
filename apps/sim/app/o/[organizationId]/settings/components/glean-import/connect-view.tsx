import type { ReactNode } from 'react'
import {
  type ImportedSection,
  SECTION_COPY,
} from '@/app/o/[organizationId]/settings/components/glean-import/copy'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'

interface ConnectViewProps {
  sections: ImportedSection[]
  /** The way out of Glean, for someone already signed in. */
  account?: ReactNode
}

/** The first thing a person sees: what comes over. Connecting or starting is the header's action. */
export function ConnectView({ sections, account }: ConnectViewProps) {
  return (
    <SettingsSection label='What comes over' action={account}>
      <dl className='flex flex-col gap-4'>
        {sections.map((section) => (
          <div key={section} className='grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-[220px_1fr]'>
            <dt className='text-[var(--text-primary)]'>{SECTION_COPY[section].label}</dt>
            <dd className='text-pretty text-[var(--text-muted)]'>{SECTION_COPY[section].detail}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  )
}
