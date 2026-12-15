import { createJumpCloudDeviceActionTool } from '@/tools/jumpcloud/device_action'

export const jumpcloudRestartDeviceTool = createJumpCloudDeviceActionTool({
  id: 'jumpcloud_restart_device',
  name: 'JumpCloud Restart Device',
  description:
    'Restart a Windows, Linux, or Mac device; unsaved work on it may be lost. A Mac must be enrolled in JumpCloud MDM. An offline Windows or Linux device is restarted when it comes back online.',
})
