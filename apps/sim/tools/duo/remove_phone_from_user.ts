import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoRemovePhoneFromUserTool = createDuoUserLinkTool({
  id: 'duo_remove_phone_from_user',
  name: 'Duo Remove Phone from User',
  description: 'Stop a user signing in with a phone. The phone itself stays in Duo.',
  action: 'remove',
  segment: 'phones',
  idParam: 'phoneId',
  idDescription: 'Duo phone ID, starting with DP',
  idOutputDescription: 'Phone ID',
  doneDescription: 'Whether the phone is no longer theirs',
})
