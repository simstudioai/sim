import { DUO_USER_WEBAUTHN_PROPERTIES, mapDuoUserWebauthnCredential } from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserWebauthnCredentialsTool = createDuoUserListTool({
  id: 'duo_list_user_webauthn_credentials',
  name: 'Duo List User Security Keys',
  description: "List one user's security keys, passkeys, and platform authenticators.",
  segment: 'webauthncredentials',
  key: 'credentials',
  itemsDescription: 'Security keys and passkeys',
  properties: DUO_USER_WEBAUTHN_PROPERTIES,
  map: mapDuoUserWebauthnCredential,
  paged: false,
})
