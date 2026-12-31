import {
  DUO_DESKTOP_AUTHENTICATOR_PROPERTIES,
  mapDuoDesktopAuthenticator,
} from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserDesktopAuthenticatorsTool = createDuoUserListTool({
  id: 'duo_list_user_desktop_authenticators',
  name: 'Duo List User Desktop Authenticators',
  description: 'List the computers where a user signs in with Duo Desktop.',
  segment: 'desktopauthenticators',
  key: 'authenticators',
  itemsDescription: 'Desktop authenticators',
  properties: DUO_DESKTOP_AUTHENTICATOR_PROPERTIES,
  map: mapDuoDesktopAuthenticator,
})
