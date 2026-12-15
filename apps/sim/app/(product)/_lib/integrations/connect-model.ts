import type { ComponentType } from 'react'

export type ConnectTab = 'apps' | 'skills' | 'mcps' | 'credentials'
type IntegrationScope = 'shared' | 'personal'

export interface IntegrationPerson {
  id: string
  name: string
  src?: string
  email?: string
}

export interface AppSummary {
  id: string
  providerId?: string
  icon?: ComponentType<{ className?: string }>
  name: string
  description: string
  category: string
  href: string
  connected: boolean
  credentialCount?: number
  searchable?: string
  scope?: IntegrationScope
  /**
   * Set for an app the viewer's permission group withholds but lets them ask for: the row reads
   * Restricted and opens the access request instead of the app.
   */
  requestAccess?: () => void
}
