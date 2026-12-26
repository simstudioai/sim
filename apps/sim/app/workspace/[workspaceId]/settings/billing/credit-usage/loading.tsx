'use client'

import { SettingsPanel } from '@/components/settings/settings-panel'

/**
 * Credit usage's loading chrome, shared by the workspace and account routes and used by Next.js
 * as the workspace route's loading fallback.
 */
export default function CreditUsageLoading() {
  return <SettingsPanel title='Credit usage' />
}
