import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import type {
  ExpensifyListDomainCardsParams,
  ExpensifyListDomainCardsResponse,
} from '@/tools/expensify/types'
import {
  EXPENSIFY_AUTH_PARAMS,
  EXPENSIFY_ERROR_EXTRACTOR,
  EXPENSIFY_OAUTH,
  expensifyRecords,
  expensifyRequest,
  expensifyText,
  readExpensifyReply,
} from '@/tools/expensify/utils'
import type { ToolConfig } from '@/tools/types'

/** https://integrations.expensify.com/Integration-Server/doc/#domain-cards-getter */
export const expensifyListDomainCardsTool: ToolConfig<
  ExpensifyListDomainCardsParams,
  ExpensifyListDomainCardsResponse
> = {
  id: 'expensify_list_domain_cards',
  name: 'Expensify List Domain Cards',
  description:
    'List the company cards assigned at the domain level in Expensify, with each card’s holder, bank, and last import.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: EXPENSIFY_ERROR_EXTRACTOR,
  oauth: EXPENSIFY_OAUTH,
  params: {
    ...EXPENSIFY_AUTH_PARAMS,
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Domain whose cards to list, such as example.com',
    },
  },
  request: expensifyRequest(
    (params) => ({
      job: {
        type: 'get',
        inputSettings: { type: 'domainCardList', domain: expensifyText(params.domain, 'Domain') },
      },
    }),
    { retry: true }
  ),
  transformResponse: async (response) => {
    const reply = await readExpensifyReply(response)
    return {
      success: true,
      output: {
        cards: expensifyRecords(reply.domainCardList).map((card) => ({
          cardId: toNumberOrNull(card.cardID),
          cardName: toStringOrNull(card.cardName),
          cardNumber: toStringOrNull(card.cardNumber),
          bank: toStringOrNull(card.bank),
          email: toStringOrNull(card.email),
          externalEmployeeId: toStringOrNull(card.externalEmployeeID),
          created: toStringOrNull(card.created),
          lastImport: toStringOrNull(card.lastImport),
          lastImportResult: toNumberOrNull(card.lastImportResult),
          reimbursable: toBooleanOrNull(card.reimbursable),
          scrapeMinDate: toStringOrNull(card.scrapeMinDate),
        })),
      },
    }
  },
  outputs: {
    cards: {
      type: 'array',
      description: 'Cards assigned at the domain level',
      items: {
        type: 'object',
        properties: {
          cardId: { type: 'number', description: 'Card ID', nullable: true },
          cardName: { type: 'string', description: 'Card name', nullable: true },
          cardNumber: {
            type: 'string',
            description: 'Masked card number, such as 1234XXXXXXXX1979',
            nullable: true,
          },
          bank: { type: 'string', description: 'Bank or card feed', nullable: true },
          email: { type: 'string', description: 'Email of the cardholder', nullable: true },
          externalEmployeeId: {
            type: 'string',
            description: 'External employee ID of the cardholder',
            nullable: true,
          },
          created: {
            type: 'string',
            description: 'When the card was added (yyyy-mm-dd hh:mm:ss)',
            nullable: true,
          },
          lastImport: {
            type: 'string',
            description: 'When transactions were last imported; empty if never',
            nullable: true,
          },
          lastImportResult: {
            type: 'number',
            description: 'Result code of the last import, 200 on success',
            nullable: true,
          },
          reimbursable: {
            type: 'boolean',
            description: 'Whether expenses on the card are reimbursable',
            nullable: true,
          },
          scrapeMinDate: {
            type: 'string',
            description: 'Earliest transaction date imported; empty if not set',
            nullable: true,
          },
        },
      },
    },
  },
}
