import { createJumpCloudDeviceActionTool } from '@/tools/jumpcloud/device_action'

export const jumpcloudShutdownDeviceTool = createJumpCloudDeviceActionTool({
  id: 'jumpcloud_shutdown_device',
  name: 'JumpCloud Shut Down Device',
  description:
    'Shut down a Windows, Linux, or Mac device; unsaved work on it may be lost. A Mac must be enrolled in JumpCloud MDM. An offline Windows or Linux device is shut down when it comes back online.',
})
