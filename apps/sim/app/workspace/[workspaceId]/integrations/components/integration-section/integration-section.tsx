import type { ReactNode } from 'react'
import { Section } from '@sim/emcn'

interface IntegrationSectionProps {
  label: string
  /** `ActivityRow`s at `comfortable` density. */
  children: ReactNode
}

/**
 * A labelled group of integrations, skills or connected accounts: the page section label, then
 * two 384px columns of provider rows in the 768px reading column, their text on its edge. Render
 * it only with rows.
 */
export function IntegrationSection({ label, children }: IntegrationSectionProps) {
  return (
    <Section label={label} layout='columns' rows bleed empty={null}>
      {children}
    </Section>
  )
}
