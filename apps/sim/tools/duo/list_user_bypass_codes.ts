import { DUO_BYPASS_CODE_PROPERTIES, mapDuoBypassCode } from '@/tools/duo/records'
import { createDuoUserListTool } from '@/tools/duo/user_resource'

export const duoListUserBypassCodesTool = createDuoUserListTool({
  id: 'duo_list_user_bypass_codes',
  name: 'Duo List User Bypass Codes',
  description:
    "List when one user's bypass codes were made and expire. Never returns the codes themselves.",
  segment: 'bypass_codes',
  key: 'bypassCodes',
  itemsDescription: 'Bypass code details, without the codes',
  properties: DUO_BYPASS_CODE_PROPERTIES,
  map: mapDuoBypassCode,
})
