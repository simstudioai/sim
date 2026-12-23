'use client'

import { Switch, toast } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  getBrowserTelemetryPreference,
  setBrowserTelemetryPreference,
} from '@/lib/telemetry/browser-preference'
import { CookiePreferences } from '@/app/workspace/[workspaceId]/settings/components/general/components/cookie-preferences'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useGeneralSettings, useUpdateGeneralSetting } from '@/hooks/queries/general-settings'

/**
 * General's privacy sections — the one place a signed-in user changes what Sim
 * may collect. Telemetry shows everywhere, locked off when the organization
 * turned it off; cookies only on the hosted service, which is the only
 * deployment that sets them.
 */
export function PrivacySettings() {
  const { data: settings } = useGeneralSettings()
  const updateSetting = useUpdateGeneralSetting()
  const { hosted } = useDeploymentShape()
  const managedByOrganization = settings?.telemetryManagedByOrganization === true

  const handleTelemetryToggle = async (checked: boolean) => {
    if (checked === settings?.telemetryEnabled || updateSetting.isPending) return

    const previous = getBrowserTelemetryPreference()
    setBrowserTelemetryPreference(false)
    try {
      await updateSetting.mutateAsync({ key: 'telemetryEnabled', value: checked })
      setBrowserTelemetryPreference(checked)
    } catch (error) {
      setBrowserTelemetryPreference(previous)
      toast.error("Couldn't save your telemetry preference", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }

  return (
    <>
      <SettingsSection label='Telemetry'>
        <SettingsRow
          label='Browser diagnostics'
          htmlFor='telemetry'
          description={
            managedByOrganization
              ? 'Turned off by your organization'
              : 'Share diagnostics from this browser with Sim'
          }
        >
          <Switch
            id='telemetry'
            checked={settings?.telemetryEnabled ?? true}
            disabled={!settings || managedByOrganization || updateSetting.isPending}
            onCheckedChange={handleTelemetryToggle}
          />
        </SettingsRow>
      </SettingsSection>

      {hosted && <CookiePreferences />}
    </>
  )
}
