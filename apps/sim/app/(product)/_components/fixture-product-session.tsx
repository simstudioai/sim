'use client'

import type { ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { type SessionFrameProps, SessionTree } from '@/app/(product)/_components/product-session'
import { useSessionShell } from '@/app/(product)/_components/session/shell-actions'
import type { Scenario } from '@/app/(product)/_fixtures'
import type { SettingsNavGroup, ShellData } from '@/app/(product)/_lib/data/models/shell'
import { ShellContext } from '@/app/(product)/_lib/data/shell-context'
import {
  type PreviewPlan,
  readAppearance,
  readPreviewPlan,
  readScenario,
} from '@/app/(product)/_lib/navigation'

/** Gives the shell example data, through the context a live session's providers fill. */
function FixtureShell({ data, children }: { data: ShellData; children: ReactNode }) {
  return <ShellContext.Provider value={useSessionShell(data)}>{children}</ShellContext.Provider>
}

/**
 * A fixture build's session: the scenario, plan and theme its URL selects. Only this path reads the
 * query, so a live session never re-renders on a query change.
 */
export function FixtureProductSession({
  fixtures,
  routePrefix,
  banner,
  sidebarCollapsed,
  children,
}: SessionFrameProps & {
  fixtures: Record<
    Scenario,
    ShellData & { settingsByPlan: Record<PreviewPlan, SettingsNavGroup[]> }
  >
}) {
  const search = useSearchParams()
  const scenario = readScenario(search.get('state'))
  const fixture = fixtures[scenario]
  const data = {
    ...fixture,
    settingsNavigation: fixture.settingsByPlan[readPreviewPlan(search.get('plan'))],
  }
  return (
    <SessionTree
      routePrefix={routePrefix}
      banner={banner}
      sidebarCollapsed={sidebarCollapsed}
      theme={readAppearance(search.get('theme'))}
      scenario={scenario}
      wrapShell={(shell) => <FixtureShell data={data}>{shell}</FixtureShell>}
    >
      {children}
    </SessionTree>
  )
}
