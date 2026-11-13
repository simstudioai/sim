'use client'

import type { ReactNode } from 'react'
import { Icon } from '@sim/emcn/icon'
import { ActionMenu } from '@sim/emcn/menu/action-menu'
import { FailureNotice } from '@sim/emcn/status'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import { RecentItems } from '@sim/emcn-platform/recent-items'
import { PlatformSurface } from '@sim/emcn-platform/surface/platform-surface'
import { usePlatformNotices } from '@/app/(product)/_components/notification-tray/notification-tray'
import type { HomeActions, HomeView } from '@/app/(product)/_lib/data/models/home'
import type { HomeMode, HomeWidget } from '@/app/(product)/_lib/data/models/shell'
import { HomeActivityChart } from '@/app/(product)/o/[organizationId]/home/_components/activity-chart/activity-chart'
import {
  AttentionList,
  EmailList,
} from '@/app/(product)/o/[organizationId]/home/_components/activity-list/activity-list'
import { CalendarDay } from '@/app/(product)/o/[organizationId]/home/_components/calendar/calendar-day'
import { ConnectedWidget } from '@/app/(product)/o/[organizationId]/home/_components/connected-widget/connected-widget'
import styles from '@/app/(product)/o/[organizationId]/home/_components/home-dashboard/home-dashboard.module.css'
import { HomeWorkspaces } from '@/app/(product)/o/[organizationId]/home/_components/home-workspaces/home-workspaces'

const WIDGETS: readonly HomeWidget[] = ['Activity', 'Workspaces', 'Email', 'Calendar']
const ACTIVITY_METRIC_TITLES: Record<HomeMode, string> = {
  Build: 'Tasks run',
  Research: 'Searches',
  Search: 'Searches',
}

interface HomeDashboardProps {
  view: HomeView
  actions: HomeActions
  /** Which activity metric the chart shows. */
  mode: HomeMode
  prompt: string
  /** The host's composer. It sits between surfaces: legacy chrome never renders inside one. */
  composer: ReactNode
  composerActions?: ReactNode
  hiddenWidgets: readonly HomeWidget[]
  onWidgetHiddenChange: (widget: HomeWidget, hidden: boolean) => void
}

/**
 * Home's arrangement, filled by its host: this app's shell, or the organization surface it is embedded
 * in. Everything that differs between the two arrives through these props.
 */
export function HomeDashboard({
  view,
  actions,
  mode,
  prompt,
  composer,
  composerActions,
  hiddenWidgets,
  onWidgetHiddenChange,
}: HomeDashboardProps) {
  const { notify, dismiss } = usePlatformNotices()
  const metricTitle = ACTIVITY_METRIC_TITLES[mode]
  const activity = view.activity[mode]
  const widgetLabel = (widget: HomeWidget) => (widget === 'Activity' ? metricTitle : widget)
  const workspaces = view.workspaces
  const noWorkspaces = workspaces?.status === 'ready' && workspaces.items.length === 0
  const customizable = WIDGETS.filter((widget) =>
    widget === 'Activity'
      ? activity.status !== 'hidden'
      : widget !== 'Workspaces' || (workspaces !== undefined && !noWorkspaces)
  )
  function setVisible(widget: HomeWidget, visible: boolean) {
    const id = `hide-${widget}`
    onWidgetHiddenChange(widget, !visible)
    if (visible) {
      dismiss(id)
    } else {
      notify({
        id,
        title: `${widgetLabel(widget)} hidden`,
        action: 'Undo',
        onAction: () => onWidgetHiddenChange(widget, false),
      })
    }
  }
  return (
    <main className={styles.scroller}>
      <PageColumn>
        <div className={styles.dashboard}>
          <PlatformSurface theme='system'>
            <div className={styles.lead}>
              <header className={styles.greeting}>
                <div className={styles.heading}>
                  <h1 className={styles.title}>
                    {view.greeting && view.firstName
                      ? `${view.greeting}, ${view.firstName}`
                      : view.greeting}
                  </h1>
                  <p className={styles.description}>{prompt}</p>
                </div>
                <ActionMenu
                  label='Customize Home'
                  heading='Customize Home'
                  icon='I108'
                  align='end'
                  actions={customizable.map((widget) => ({
                    id: widget,
                    label: widgetLabel(widget),
                    checked: !hiddenWidgets.includes(widget),
                    onSelect: () => setVisible(widget, hiddenWidgets.includes(widget)),
                  }))}
                />
              </header>
              <div className={styles.composerHeading}>
                <span className={styles.wordmark}>
                  <Icon name='I113' label='Sim' />
                  {/* Research and Search set "search" beside the logo in Sim blue (L283). */}
                  {mode !== 'Build' && (
                    <span className={styles.searchMark}>
                      <Icon name='search-wordmark' label='search' />
                    </span>
                  )}
                </span>
                {composerActions}
              </div>
            </div>
          </PlatformSurface>
          <PageOverflow>
            <section className={styles.composer} aria-label='Start a conversation'>
              {composer}
            </section>
          </PageOverflow>
          <PlatformSurface theme='system'>
            <div className={styles.sections}>
              {/* Recents always shows, as its empty line while it loads (L311–323). */}
              {view.recents.status === 'error' ? (
                <FailureNotice
                  message='Recents could not load.'
                  retrying={view.recents.retrying}
                  onRetry={actions.retryRecents}
                />
              ) : (
                <PageOverflow>
                  <RecentItems
                    label='Recents'
                    items={view.recents.status === 'ready' ? view.recents.items : []}
                    onRemove={actions.removeRecent}
                  />
                </PageOverflow>
              )}
              <PageOverflow>
                <div className={styles.columns}>
                  <div className={styles.column}>
                    <HomeActivityChart
                      title={metricTitle}
                      state={activity}
                      onRetry={actions.retryActivity}
                      hidden={hiddenWidgets.includes('Activity')}
                    />
                    {workspaces && !hiddenWidgets.includes('Workspaces') && (
                      <HomeWorkspaces
                        state={workspaces}
                        asOf={view.asOf}
                        onRetry={actions.retryWorkspaces}
                      />
                    )}
                    {!hiddenWidgets.includes('Email') && (
                      <ConnectedWidget
                        title='Email'
                        state={view.email}
                        actions={actions.email}
                        onHide={() => setVisible('Email', false)}
                      >
                        {(items) => <EmailList items={items} onOpen={actions.openEmail} />}
                      </ConnectedWidget>
                    )}
                  </div>
                  <div className={styles.column}>
                    {view.attention && (
                      <AttentionList
                        state={view.attention}
                        asOf={view.asOf}
                        onRetry={actions.retryAttention}
                      />
                    )}
                    {!hiddenWidgets.includes('Calendar') && (
                      <ConnectedWidget
                        title='Calendar'
                        state={view.calendar}
                        actions={actions.calendar}
                        onHide={() => setVisible('Calendar', false)}
                      >
                        {(calendar) => (
                          <CalendarDay
                            calendar={calendar}
                            onDayChange={actions.changeDay}
                            onReturnToToday={actions.returnToToday}
                            onRetry={actions.calendar.retry}
                          />
                        )}
                      </ConnectedWidget>
                    )}
                  </div>
                </div>
              </PageOverflow>
            </div>
          </PlatformSurface>
        </div>
      </PageColumn>
    </main>
  )
}
