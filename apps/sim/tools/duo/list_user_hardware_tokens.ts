import { DUO_HARDWARE_TOKEN_PROPERTIES, mapDuoHardwareToken } from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserHardwareTokensTool = createDuoUserListTool({
  id: 'duo_list_user_hardware_tokens',
  name: 'Duo List User Hardware Tokens',
  description: "List one user's hardware tokens.",
  segment: 'tokens',
  key: 'tokens',
  itemsDescription: 'Hardware tokens',
  properties: DUO_HARDWARE_TOKEN_PROPERTIES,
  map: mapDuoHardwareToken,
})
