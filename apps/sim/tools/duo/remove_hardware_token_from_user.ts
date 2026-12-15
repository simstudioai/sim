import { createDuoUserLinkTool } from '@/tools/duo/user_resource'

export const duoRemoveHardwareTokenFromUserTool = createDuoUserLinkTool({
  id: 'duo_remove_hardware_token_from_user',
  name: 'Duo Remove Hardware Token from User',
  description: 'Stop a user signing in with a hardware token. The token stays in Duo.',
  action: 'remove',
  segment: 'tokens',
  idParam: 'tokenId',
  idDescription: 'Hardware token ID',
  idOutputDescription: 'Hardware token ID',
  doneDescription: 'Whether the token is no longer theirs',
})
