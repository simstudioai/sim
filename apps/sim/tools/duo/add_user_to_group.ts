import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoAddUserToGroupTool = createDuoUserLinkTool({
  id: 'duo_add_user_to_group',
  name: 'Duo Add User to Group',
  description: 'Add a user to a group.',
  action: 'add',
  bodyKey: 'group_id',
  segment: 'groups',
  idParam: 'groupId',
  idDescription: 'Duo group ID, starting with DG',
  idOutputDescription: 'Group ID',
  doneDescription: 'Whether the user was added',
})
