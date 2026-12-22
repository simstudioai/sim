import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoAddHardwareTokenToUserTool = createDuoUserLinkTool({
  id: 'duo_add_hardware_token_to_user',
  name: 'Duo Add Hardware Token to User',
  description: 'Let a user sign in with a hardware token.',
  action: 'add',
  bodyKey: 'token_id',
  segment: 'tokens',
  idParam: 'tokenId',
  idDescription: 'Hardware token ID',
  idOutputDescription: 'Hardware token ID',
  doneDescription: 'Whether the token was added',
})
