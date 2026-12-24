import type { ReactNode } from 'react'
import { Section, sectionItemsClass } from '@sim/emcn'

interface IntegrationSectionProps {
  /** Absent where the page's tab already names the only group (Skills). */
  label?: string
  /** `ActivityRow`s at `comfortable` density. */
  children: ReactNode
}

/**
 * A group of integrations, skills or connected accounts: the page section label, then the provider
 * rows in two columns once the reading column is wide enough for them (one on a phone), their text
 * on its edge. Render it only with rows.
 */
export function IntegrationSection({ label, children }: IntegrationSectionProps) {
  if (!label) {
    return (
      <div className='@container/section -mx-2 flex min-w-0 flex-col'>
        <ul className={sectionItemsClass('columns')}>{children}</ul>
      </div>
    )
  }
  return (
    <Section label={label} layout='columns' rows bleed empty={null}>
      {children}
    </Section>
  )
}
