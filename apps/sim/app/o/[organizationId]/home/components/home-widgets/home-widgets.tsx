'use client'

import {
  Chip,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  toast,
} from '@sim/emcn'
import { MoreHorizontal } from '@sim/emcn/icons'
import { isOrganizationSettingsSectionAvailable } from '@/components/settings/navigation'
import {
  type AccountWidget,
  type AccountWidgetConnection,
  useAccountWidgetConnections,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import {
  ActivityWidget,
  useTasksRunSummary,
} from '@/app/o/[organizationId]/home/components/home-widgets/activity-widget'
import { CalendarWidget } from '@/app/o/[organizationId]/home/components/home-widgets/calendar-widget'
import { EmailWidget } from '@/app/o/[organizationId]/home/components/home-widgets/email-widget'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { useOrganizationHomeRefusals } from '@/hooks/queries/organization-home'
import { useHydrated } from '@/hooks/use-hydrated'
import {
  type OrganizationHomeWidget,
  useOrganizationHomeStore,
} from '@/stores/organization-home/store'

const WIDGET_LABELS: Record<OrganizationHomeWidget, string> = {
  Activity: 'Tasks run',
  Email: 'Email',
  Calendar: 'Calendar',
}

const NO_CHOICES: readonly string[] = []

interface HomeWidgetChoices {
  /** The widgets this viewer may see here, hidden ones included. */
  available: readonly OrganizationHomeWidget[]
  isHidden: (widget: OrganizationHomeWidget) => boolean
  setHidden: (widget: OrganizationHomeWidget, hidden: boolean) => void
  /** What the viewer connected, or may connect, for each account widget they can see. */
  connections: Partial<Record<AccountWidget, AccountWidgetConnection>>
}

/**
 * Which Home widgets the viewer can see and which they hid with Customize Home. Tasks run reads
 * usage tracking, so it follows that settings section's own gates. Email and Calendar read the
 * viewer's own connected accounts, so each shows only where they have one, or may connect one
 * here. A widget whose read is refused (403/404), though the viewer looked eligible, drops out.
 * Nothing is offered before hydration, when the browser's stored choices are not yet known, or
 * while `onHome` is false, so a chat view never reads usage tracking or the accounts inventory.
 */
export function useHomeWidgetChoices(onHome: boolean): HomeWidgetChoices {
  const { organization, viewer, settingsFeatures } = useOrganizationContext()
  const hydrated = useHydrated()
  const key = `${viewer.userId}:${organization.id}`
  const hidden = useOrganizationHomeStore((state) => state.hiddenWidgets[key]) ?? NO_CHOICES
  const setWidgetHidden = useOrganizationHomeStore((state) => state.setWidgetHidden)
  const canReadActivity =
    onHome &&
    hydrated &&
    viewer.isAdmin &&
    isOrganizationSettingsSectionAvailable('usage', settingsFeatures)
  const activity = useTasksRunSummary(organization.id, canReadActivity)
  const accountConnections = useAccountWidgetConnections(onHome && hydrated)
  const refused = useOrganizationHomeRefusals(organization.id)
  const connections: HomeWidgetChoices['connections'] = {}
  for (const widget of ['Email', 'Calendar'] as const) {
    const connection = accountConnections?.[widget]
    if (connection && !refused[widget] && (connection.connected || connection.targets.length > 0))
      connections[widget] = connection
  }
  const available = (['Email', 'Calendar', 'Activity'] as const).filter((widget) =>
    widget === 'Activity' ? canReadActivity && !activity.refused : connections[widget] !== undefined
  )
  return {
    available,
    connections,
    isHidden: (widget) => hidden.includes(widget),
    setHidden: (widget, hide) => setWidgetHidden(key, widget, hide),
  }
}

interface CustomizeHomeMenuProps {
  choices: HomeWidgetChoices
}

/** The "…" beside the greeting that shows or hides each widget, with Undo after hiding one. */
export function CustomizeHomeMenu({ choices }: CustomizeHomeMenuProps) {
  if (choices.available.length === 0) return null
  const setVisible = (widget: OrganizationHomeWidget, visible: boolean) => {
    choices.setHidden(widget, !visible)
    if (!visible)
      toast({
        message: `${WIDGET_LABELS[widget]} hidden`,
        action: { label: 'Undo', onClick: () => choices.setHidden(widget, false) },
      })
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip leftIcon={MoreHorizontal} iconOnly aria-label='Customize Home' />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {choices.available.map((widget) => (
          <DropdownMenuCheckboxItem
            key={widget}
            checked={!choices.isHidden(widget)}
            onCheckedChange={(checked) => setVisible(widget, checked)}
          >
            {WIDGET_LABELS[widget]}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface HomeWidgetsProps {
  choices: HomeWidgetChoices
}

/** Home's widgets in two columns that stack on a narrow page; renders nothing when none show. */
export function HomeWidgets({ choices }: HomeWidgetsProps) {
  const { organization } = useOrganizationContext()
  const shown = choices.available.filter((widget) => !choices.isHidden(widget))
  if (shown.length === 0) return null
  return (
    <div className='-mx-2 mt-8 grid grid-cols-1 items-start gap-8 md:grid-cols-2'>
      {shown.includes('Email') && choices.connections.Email && (
        <EmailWidget organizationId={organization.id} connection={choices.connections.Email} />
      )}
      {shown.includes('Calendar') && choices.connections.Calendar && (
        <CalendarWidget
          organizationId={organization.id}
          connection={choices.connections.Calendar}
        />
      )}
      {shown.includes('Activity') && <ActivityWidget organizationId={organization.id} />}
    </div>
  )
}
