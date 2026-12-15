import { DUO_PHONE_PROPERTIES, mapDuoPhone } from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserPhonesTool = createDuoUserListTool({
  id: 'duo_list_user_phones',
  name: 'Duo List User Phones',
  description: "List one user's phones.",
  segment: 'phones',
  key: 'phones',
  itemsDescription: 'Phones',
  properties: DUO_PHONE_PROPERTIES,
  map: mapDuoPhone,
})
