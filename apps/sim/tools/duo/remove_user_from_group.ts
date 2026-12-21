import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoRemoveUserFromGroupTool = createDuoUserLinkTool({
  id: 'duo_remove_user_from_group',
  name: 'Duo Remove User from Group',
  description: 'Remove a user from a group.',
  action: 'remove',
  segment: 'groups',
  idParam: 'groupId',
  idDescription: 'Duo group ID, starting with DG',
  idOutputDescription: 'Group ID',
  doneDescription: 'Whether the user is no longer in the group',
})
