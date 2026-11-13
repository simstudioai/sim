'use client'

import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { FieldStack, Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface SlackAppSettingsProps {
  value: string | null
  close: () => void
  save: (app: string | null) => void
}

export function SlackAppSettings({ value, close, save }: SlackAppSettingsProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  return (
    <Dialog
      open
      title='Set up Slack app'
      confirmLabel={value ? 'Verify permissions' : 'Done'}
      onOpenChange={(open) => !open && close()}
      onConfirm={value ? () => save(value) : undefined}
    >
      <FieldStack>
        <Muted>
          {value
            ? `Installed in ${value}. Verify member permissions before members connect their Slack accounts.`
            : 'Install the Sim Search app in your Slack workspace to connect member accounts.'}
        </Muted>
        <Button size='sm' href={hrefFor(surfaceHref(scope, '/settings/search-slack'))}>
          {value ? 'Manage app' : 'Set up Sim Search in Slack'}
        </Button>
      </FieldStack>
    </Dialog>
  )
}
