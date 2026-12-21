import { DUO_GROUP_PROPERTIES, mapDuoGroup } from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserGroupsTool = createDuoUserListTool({
  id: 'duo_list_user_groups',
  name: 'Duo List User Groups',
  description: 'List the groups a user belongs to.',
  segment: 'groups',
  key: 'groups',
  itemsDescription: 'Groups',
  properties: DUO_GROUP_PROPERTIES,
  map: mapDuoGroup,
})
