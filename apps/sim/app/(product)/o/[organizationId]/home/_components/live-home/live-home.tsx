'use client'

import { LinkEditor } from '@/app/(product)/_components/links-page/link-editor'
import { SavedAccountModal } from '@/app/(product)/_components/service-account-modal/saved-account-modal'
import { useHiddenHomeWidgets, useLiveHome } from '@/app/(product)/_lib/data/home'
import type { HomeWidget } from '@/app/(product)/_lib/data/models/shell'
import { ZoneHomeDashboard } from '@/app/(product)/o/[organizationId]/home/_components/home-dashboard/zone-home-dashboard'

/** Until the viewer's Customize Home choices are known, every widget they could hide stays unread. */
const UNKNOWN_CHOICES: readonly HomeWidget[] = ['Activity', 'Email', 'Calendar']

function keepChoices() {}

interface LiveHomeProps {
  /** The greeting the server rendered in the viewer's last known zone, shown until hydration. */
  serverGreeting: string
}

/**
 * The live implementation of Home's view. Fixture sessions never mount it or its reads. The heading,
 * composer and Recents render at once, the greeting with them in the zone the browser last named, and
 * the viewer's name joins it once the session loads. The widgets a viewer can hide wait for their
 * Customize Home choices, so a widget they hid never reads.
 */
export function LiveHome({ serverGreeting }: LiveHomeProps) {
  const widgets = useHiddenHomeWidgets()
  const hiddenWidgets = widgets?.hiddenWidgets ?? UNKNOWN_CHOICES
  const { view, actions, savedConnection, newLink } = useLiveHome(hiddenWidgets, serverGreeting)
  return (
    <>
      <ZoneHomeDashboard
        view={view}
        actions={actions}
        hiddenWidgets={hiddenWidgets}
        onWidgetHiddenChange={widgets?.setWidgetHidden ?? keepChoices}
      />
      {savedConnection && (
        <SavedAccountModal
          organizationId={savedConnection.organizationId}
          connection={savedConnection.connection}
          onClose={savedConnection.close}
        />
      )}
      {newLink && <LinkEditor organizationId={newLink.organizationId} onClose={newLink.close} />}
    </>
  )
}
