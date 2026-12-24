'use client'

import {
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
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

export interface HomeWidgetChoices {
  /** The widgets this viewer may see here, hidden ones included. */
  available: readonly OrganizationHomeWidget[]
  isHidden: (widget: OrganizationHomeWidget) => boolean
  setHidden: (widget: OrganizationHomeWidget, hidden: boolean) => void
  /** Hides a widget with a toast that offers Undo. */
  hide: (widget: OrganizationHomeWidget) => void
  /** What the viewer connected, or may connect, for each account widget they can see. */
  connections: Partial<Record<AccountWidget, AccountWidgetConnection>>
}

/**
 * Which Home widgets the viewer can see and which they hid with Customize Home. Tasks run reads
 * usage tracking, so it follows that settings section's own gates. Email and Calendar read the
 * viewer's own connected accounts, so each shows only where they have one, or may connect one
 * here. A widget whose read is refused (403/404), though the viewer looked eligible, drops out.
 * Nothing is offered before hydration, when the browser's stored choices are not yet known, or
 * while `onHome` is false (a chat, Search results, or a mode kept mounted behind another), so a
 * view that shows no widgets never reads usage tracking or the accounts inventory.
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
  const refused = useOrganizationHomeRefusals({
    organizationId: organization.id,
    userId: viewer.userId,
  })
  const connections: HomeWidgetChoices['connections'] = {}
  for (const widget of ['Email', 'Calendar'] as const) {
    const connection = accountConnections?.[widget]
    if (connection && !refused[widget] && (connection.connected || connection.targets.length > 0))
      connections[widget] = connection
  }
  const available = (['Activity', 'Email', 'Calendar'] as const).filter((widget) =>
    widget === 'Activity' ? canReadActivity && !activity.refused : connections[widget] !== undefined
  )
  return {
    available,
    connections,
    isHidden: (widget) => hidden.includes(widget),
    setHidden: (widget, hide) => setWidgetHidden(key, widget, hide),
    hide: (widget) => {
      setWidgetHidden(key, widget, true)
      toast({
        message: `${WIDGET_LABELS[widget]} hidden`,
        action: { label: 'Undo', onClick: () => setWidgetHidden(key, widget, false) },
      })
    },
  }
}

interface CustomizeHomeMenuProps {
  choices: HomeWidgetChoices
}

/** The "…" beside the greeting that shows or hides each widget, with Undo after hiding one. */
export function CustomizeHomeMenu({ choices }: CustomizeHomeMenuProps) {
  if (choices.available.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip leftIcon={MoreHorizontal} iconOnly aria-label='Customize Home' />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' width='menu'>
        <DropdownMenuLabel>Customize Home</DropdownMenuLabel>
        {choices.available.map((widget) => (
          <DropdownMenuCheckboxItem
            key={widget}
            checked={!choices.isHidden(widget)}
            onCheckedChange={(checked) =>
              checked ? choices.setHidden(widget, false) : choices.hide(widget)
            }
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

/**
 * Home's widgets in two columns: Tasks run over Email on the left, Calendar on the right, 32px
 * apart with 24px between widgets in a column. A column with nothing shown drops out, so a lone
 * column takes the full width; on a narrow page they stack in that order. Renders nothing when no
 * widget shows.
 */
export function HomeWidgets({ choices }: HomeWidgetsProps) {
  const { organization, viewer } = useOrganizationContext()
  const shown = choices.available.filter((widget) => !choices.isHidden(widget))
  if (shown.length === 0) return null
  const email = shown.includes('Email') ? choices.connections.Email : undefined
  const calendar = shown.includes('Calendar') ? choices.connections.Calendar : undefined
  const left = shown.includes('Activity') || email !== undefined
  const both = left && calendar !== undefined
  return (
    <div
      className={cn('mt-8 grid grid-cols-1 items-start gap-x-8 gap-y-6', both && 'md:grid-cols-2')}
    >
      {left && (
        <div className='flex min-w-0 flex-col gap-6'>
          {shown.includes('Activity') && <ActivityWidget organizationId={organization.id} />}
          {email && (
            <EmailWidget
              organizationId={organization.id}
              userId={viewer.userId}
              connection={email}
              onHide={() => choices.hide('Email')}
            />
          )}
        </div>
      )}
      {calendar && (
        <div className='flex min-w-0 flex-col gap-6'>
          <CalendarWidget
            organizationId={organization.id}
            userId={viewer.userId}
            connection={calendar}
            onHide={() => choices.hide('Calendar')}
          />
        </div>
      )}
    </div>
  )
}
