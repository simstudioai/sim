import { describe, expect, it } from 'vitest'
import { paypalMakeDisputeOfferTool } from '@/tools/paypal/make_dispute_offer'

const auth = { accessToken: 'token', domain: 'sandbox', disputeId: 'PP-D-1' }

function bodyOf<P>(tool: { request: { body?: (params: P) => unknown } }, params: P): unknown {
  const body = tool.request.body
  if (!body) throw new Error('tool has no body')
  return body(params)
}

describe('PayPal dispute offers', () => {
  it('refuses a refund offer without the offer_amount PayPal requires', () => {
    for (const offerType of ['REFUND', 'REFUND_WITH_RETURN', 'refund_with_replacement']) {
      expect(() =>
        bodyOf(paypalMakeDisputeOfferTool, { ...auth, note: 'Sorry', offerType })
      ).toThrow(/needs offerAmount/)
    }
    expect(
      bodyOf(paypalMakeDisputeOfferTool, {
        ...auth,
        note: 'Sorry',
        offerType: 'REPLACEMENT_WITHOUT_REFUND',
      })
    ).toEqual({ note: 'Sorry', offer_type: 'REPLACEMENT_WITHOUT_REFUND' })
  })
})
