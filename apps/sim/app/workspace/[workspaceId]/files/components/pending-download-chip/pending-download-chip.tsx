import { Download } from '@sim/emcn/icons'
import { noop } from '@sim/utils/helpers'
import { SettingsActionChip } from '@/components/settings/settings-header'

/** The disabled Download chip an open file's control bar holds while its record loads. */
export const PENDING_DOWNLOAD_CHIP = (
  <SettingsActionChip
    action={{
      label: 'Download',
      icon: Download,
      onSelect: noop,
      disabled: true,
      disabledReason: 'Loading file',
    }}
    mobileIconOnly
  />
)
