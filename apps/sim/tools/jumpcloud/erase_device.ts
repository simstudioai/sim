import { createJumpCloudDeviceActionTool } from '@/tools/jumpcloud/device_action'

export const jumpcloudEraseDeviceTool = createJumpCloudDeviceActionTool({
  id: 'jumpcloud_erase_device',
  name: 'JumpCloud Erase Device',
  description:
    'Permanently erase a Windows, Linux, or Mac device. This cannot be undone. A Mac must be enrolled in JumpCloud MDM and needs a six-digit PIN. An offline Windows or Linux device is erased when it comes back online.',
  pinDescription:
    'Six-digit PIN for erasing a Mac; required for a Mac and not used for Windows or Linux',
})
