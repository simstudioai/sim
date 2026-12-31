import { describe, expect, it } from 'vitest'
import { bitpontPlanTool, bitpontQuoteTool } from '@/tools/bitpont'
import { SOL, USDC } from '@/tools/bitpont/types'

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Bitpont tool callback missing')
  return value
}
const quoteBody = required(bitpontQuoteTool.request.body)
const planBody = required(bitpontPlanTool.request.body)
const quote = required(bitpontQuoteTool.transformResponse)
const plan = required(bitpontPlanTool.transformResponse)
const invalidPreview = 'Bitpont returned an unavailable or invalid preview'
function preview(resource: string, data: Record<string, unknown>) {
  return Response.json({
    state: 'available',
    servedAt: 1704067200000,
    resource,
    data: { submitted: false, ...data },
  })
}

describe('Bitpont swap review', () => {
  it.each([
    ['SOL', '0.000000001', SOL, USDC, '1', '1.200000'],
    ['USDC', '9007199254.740993', USDC, SOL, '9007199254740993', '0.001200000'],
  ])(
    'matches the %s request and scales the output fee independently',
    async (asset, amount, inputMint, outputMint, raw, estimated) => {
      const params = { asset, amount }
      const request = { inputMint, outputMint, amount: raw, slippageBps: 50 }
      expect(quoteBody(params)).toEqual(request)
      const data = {
        ...request,
        outAmount: '1200000',
        minOut: '1194000',
        feeReady: true,
        fee: {
          mint: outputMint,
          side: 'output',
          amount: '4800',
          bps: 40,
          feeBps: 40,
          collectionAccountState: 'ready',
        },
      }
      const result = await quote(preview('agent.solQuote', data), params)
      expect(result.output).toMatchObject({
        inputAmount: amount,
        estimated,
        feeBps: 40,
        submitted: false,
        outputFee: asset === 'SOL' ? '0.004800' : '0.000004800',
      })
      for (const change of [{ inputMint: outputMint }, { minOut: '1200001' }, { amount: '0' }]) {
        await expect(
          quote(preview('agent.solQuote', { ...data, ...change }), params)
        ).rejects.toThrow('Quote does not match the requested swap')
      }
      for (const change of [
        { submitted: true },
        { feeReady: false },
        { fee: { ...data.fee, amount: '0' } },
        { fee: { ...data.fee, feeBps: 41 } },
        { fee: { ...data.fee, bps: 41 } },
        { fee: { ...data.fee, side: 'input' } },
        { fee: { ...data.fee, collectionAccountState: 'missing' } },
      ]) {
        await expect(
          quote(preview('agent.solQuote', { ...data, ...change }), params)
        ).rejects.toThrow(invalidPreview)
      }
    }
  )
  it('rejects invalid quantities, assets and HTTP errors', async () => {
    for (const [amount, message] of [
      ['0', 'Amount out of range'],
      ['-1', 'Use a positive decimal amount'],
      ['1e2', 'Use a positive decimal amount'],
      ['0.0000001', 'Too many decimal places'],
      ['18446744073709.551616', 'Amount out of range'],
    ])
      expect(() => quoteBody({ asset: 'USDC', amount })).toThrow(message)
    expect(() => quoteBody({ asset: 'BTC', amount: '1' })).toThrow('Choose SOL or USDC')
    await expect(
      quote(new Response(null, { status: 429 }), { asset: 'SOL', amount: '1' })
    ).rejects.toThrow('429')
  })
})

const address = (suffix: string) => '1'.repeat(31) + suffix
const wallet = address('2')
const a = address('3')
const b = address('4')
const runId = 'test-payout-review'
const params = {
  wallet,
  runId,
  csv: `address,amount\r\n${a},12.000001\r\n${b},12.999999\n`,
}
const payments = [
  { to: a, amount: '12000001' },
  { to: b, amount: '12999999' },
]
function paymentData() {
  return {
    runId,
    asset: USDC,
    total: '25000000',
    recipients: 2,
    batches: payments.map((payment, index) => ({
      index,
      total: payment.amount,
      recipients: 1,
      prepare: { body: { wallet, mint: USDC, decimals: 6, payments: [{ ...payment }] } },
    })),
  }
}

describe('Bitpont payout review', () => {
  it('checks individual payments and strips instructions and addresses', async () => {
    expect(planBody(params)).toEqual({ wallet, mint: USDC, decimals: 6, payments, runId })
    const result = await plan(preview('agent.solPaymentPlan', paymentData()), params)
    expect(result.output).toMatchObject({
      totalUsdc: '25.000000',
      recipients: 2,
      submitted: false,
      batches: [
        { batch: 1, usdc: '12.000001' },
        { batch: 2, usdc: '12.999999' },
      ],
    })
    for (const value of ['prepare', wallet, a, b])
      expect(JSON.stringify(result)).not.toContain(value)
  })
  it('refuses duplicates, self-payments, invalid addresses and malformed CSV', () => {
    for (const [row, message] of [
      [`${a},1\n${a},2`, 'Duplicate recipient or sender'],
      [`${wallet},1`, 'Duplicate recipient or sender'],
      [`${'z'.repeat(44)},1`, 'Expected a 32-byte Solana address'],
      [`${a},0.0000001`, 'Too many decimal places'],
      [`${a},1,note`, 'Expected two fields per row'],
    ]) {
      expect(() => planBody({ ...params, csv: `address,amount\n${row}` })).toThrow(message)
    }
    expect(() => planBody({ ...params, runId: 'short' })).toThrow('Invalid review ID')
  })
  it('accepts 500 distinct recipients and rejects the next row', () => {
    const digits = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    const rows = Array.from(
      { length: 501 },
      (_, i) => `${'1'.repeat(30)}9${digits[Math.floor(i / 58)]}${digits[i % 58]},0.000001`
    )
    const csv = (count: number) => ['address,amount', ...rows.slice(0, count)].join('\n')
    expect(planBody({ ...params, csv: csv(500) })).toHaveProperty('payments.length', 500)
    expect(() => planBody({ ...params, csv: csv(501) })).toThrow('1 to 500 recipients')
  })
  it('rejects substitutions, missing recipients, bad totals and submitted transfers', async () => {
    const wrong = paymentData()
    wrong.batches[0].prepare.body.payments[0].to = b
    for (const [change, message] of [
      [wrong, 'Mismatched payment'],
      [{ batches: paymentData().batches.slice(0, 1) }, 'Incomplete payment plan'],
      [{ total: '1' }, 'Incomplete payment plan'],
      [{ asset: SOL }, invalidPreview],
      [{ submitted: true }, invalidPreview],
      [{ runId: 'wrong' }, 'Mismatched payment plan'],
    ] as const) {
      await expect(
        plan(preview('agent.solPaymentPlan', { ...paymentData(), ...change }), params)
      ).rejects.toThrow(message)
    }
  })
})
