import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoAddPhoneToUserTool = createDuoUserLinkTool({
  id: 'duo_add_phone_to_user',
  name: 'Duo Add Phone to User',
  description: 'Let a user sign in with a phone.',
  action: 'add',
  bodyKey: 'phone_id',
  segment: 'phones',
  idParam: 'phoneId',
  idDescription: 'Duo phone ID, starting with DP',
  idOutputDescription: 'Phone ID',
  doneDescription: 'Whether the phone was added',
})
