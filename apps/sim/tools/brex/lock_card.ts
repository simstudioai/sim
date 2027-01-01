import { brexCardStatusTool } from '@/tools/brex/card_status'

export const brexLockCardTool = brexCardStatusTool({
  id: 'brex_lock_card',
  name: 'Brex Lock Card',
  description: 'Lock an active Brex card so it cannot be used; the card owner is notified',
  action: 'lock',
  noun: 'lock',
})
