import { brexCardStatusTool } from '@/tools/brex/card_status'

export const brexTerminateCardTool = brexCardStatusTool({
  id: 'brex_terminate_card',
  name: 'Brex Terminate Card',
  description: 'Permanently terminate a Brex card; the card owner is notified',
  action: 'terminate',
  noun: 'termination',
})
