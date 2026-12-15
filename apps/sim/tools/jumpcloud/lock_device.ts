import { createJumpCloudDeviceActionTool } from '@/tools/jumpcloud/device_action'

export const jumpcloudLockDeviceTool = createJumpCloudDeviceActionTool({
  id: 'jumpcloud_lock_device',
  name: 'JumpCloud Lock Device',
  description:
    'Lock a Windows, Linux, or Mac device. A Mac must be enrolled in JumpCloud MDM and needs a six-digit PIN, which unlocks it afterwards. An offline Windows or Linux device is locked when it comes back online.',
  pinDescription:
    'Six-digit Find My PIN that unlocks the Mac afterwards; required for a Mac and not used for Windows or Linux. Keep it',
})
