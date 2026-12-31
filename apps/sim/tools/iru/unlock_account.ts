import { createIruDeviceActionTool } from '@/tools/iru/device_action'
import type { IruUnlockAccountParams } from '@/tools/iru/types'

export const iruUnlockAccountTool = createIruDeviceActionTool<IruUnlockAccountParams>({
  id: 'iru_unlock_account',
  name: 'Iru Unlock User Account',
  description:
    'Unlock a local user account that a Mac locked after too many failed password attempts.',
  action: 'unlockaccount',
  params: {
    userName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Short name of the local account to unlock',
    },
  },
  body: (params) => {
    const userName = params.userName?.trim()
    if (!userName) throw new Error('Enter the local account name to unlock')
    return { UserName: userName }
  },
})
