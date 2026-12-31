import { z } from 'zod'
import { API, asDecimal, rawUnits, readPreview, toUnits, USDC } from '@/tools/bitpont/types'
import type { ToolConfig } from '@/tools/types'

interface PlanParams {
  wallet: string
  csv: string
  runId: string
}

const planSchema = z.object({
  submitted: z.literal(false),
  runId: z.string(),
  asset: z.literal(USDC),
  total: rawUnits,
  recipients: z.number().int().positive(),
  batches: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        total: rawUnits,
        recipients: z.number().int().positive(),
        prepare: z.object({
          body: z.object({
            wallet: z.string(),
            mint: z.literal(USDC),
            decimals: z.literal(6),
            payments: z
              .array(z.object({ to: z.string(), amount: rawUnits }))
              .min(1)
              .max(500),
          }),
        }),
      })
    )
    .min(1)
    .max(500),
})

function checkAddress(address: string) {
  if (typeof address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))
    throw new Error('Invalid public Solana address')
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let value = 0n
  for (const char of address) value = value * 58n + BigInt(alphabet.indexOf(char))
  const bytes = (address.match(/^1*/)?.[0].length ?? 0) + Math.ceil(value.toString(16).length / 2)
  if (value === 0n || bytes !== 32)
    throw new Error('Expected a 32-byte Solana address other than the system program')
}

function requestPlan({ wallet, runId, csv }: PlanParams) {
  checkAddress(wallet)
  if (typeof runId !== 'string' || !/^[a-z0-9-]{16,64}$/.test(runId))
    throw new Error('Invalid review ID')
  if (typeof csv !== 'string' || csv.length > 50000) throw new Error('Expected a two-column CSV')
  const rows = csv.trim().split(/\r?\n/)
  if (rows.shift() !== 'address,amount' || !rows.length || rows.length > 500)
    throw new Error('Use address,amount and 1 to 500 recipients')
  const seen = new Set([wallet])
  let total = 0n
  const payments = rows.map((row) => {
    const fields = row.split(',')
    if (fields.length !== 2) throw new Error('Expected two fields per row')
    const [to, value] = fields
    checkAddress(to)
    if (seen.has(to)) throw new Error('Duplicate recipient or sender')
    seen.add(to)
    const amount = toUnits(value, 6)
    total += BigInt(amount)
    return { to, amount }
  })
  if (!rawUnits.safeParse(total.toString()).success) throw new Error('Total out of range')
  return { wallet, mint: USDC, decimals: 6, payments, runId }
}

async function transformPlan(response: Response, params?: PlanParams) {
  if (!params) throw new Error('Missing payout inputs')
  const sent = requestPlan(params)
  const { data, servedAt } = await readPreview(response, 'agent.solPaymentPlan', planSchema)
  if (data.runId !== sent.runId || data.recipients !== sent.payments.length)
    throw new Error('Mismatched payment plan')
  const remaining = new Map(sent.payments.map((p) => [p.to, p.amount]))
  let total = 0n
  const batches = data.batches.map((batch, i) => {
    const { wallet, payments } = batch.prepare.body
    if (batch.index !== i || wallet !== sent.wallet || payments.length !== batch.recipients)
      throw new Error('Mismatched batch')
    let sum = 0n
    for (const payment of payments) {
      if (remaining.get(payment.to) !== payment.amount) throw new Error('Mismatched payment')
      remaining.delete(payment.to)
      sum += BigInt(payment.amount)
    }
    if (batch.total !== sum.toString()) throw new Error('Mismatched batch total')
    total += sum
    return { batch: i + 1, recipients: batch.recipients, usdc: asDecimal(batch.total, 6) }
  })
  if (remaining.size || total.toString() !== data.total) throw new Error('Incomplete payment plan')
  return {
    success: true,
    output: {
      recipients: data.recipients,
      totalUsdc: asDecimal(data.total, 6),
      batches,
      servedAt,
      submitted: data.submitted,
      reviewUrl: 'https://www.bitpont.com/treasury/solana-bulk-payments/',
    },
  }
}

export const bitpontPlanTool: ToolConfig<PlanParams, Awaited<ReturnType<typeof transformPlan>>> = {
  id: 'bitpont_plan',
  name: 'Review Solana USDC Payouts',
  description:
    'Check a CSV against an unsigned Solana USDC payment plan. Public addresses and amounts go to Bitpont. No funds are transferred.',
  version: '1.0.0',
  effect: 'read',
  params: {
    wallet: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Public Solana address of the sender',
    },
    runId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Unique review ID with 16 to 64 lowercase letters, digits or hyphens',
    },
    csv: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description:
        'Plain CSV with address,amount header and 1 to 500 distinct recipients. Use decimal USDC amounts.',
    },
  },
  request: {
    url: `${API}/treasury/solana/plan`,
    method: 'POST',
    headers: () => ({ 'Content-Type': 'application/json' }),
    body: requestPlan,
  },
  transformResponse: transformPlan,
  outputs: {
    recipients: { type: 'number', description: 'Number of verified recipients' },
    totalUsdc: { type: 'string', description: 'Total decimal USDC amount' },
    batches: {
      type: 'array',
      description: 'Checked payment groups',
      items: {
        type: 'object',
        properties: {
          batch: { type: 'number', description: 'One-based group number' },
          recipients: { type: 'number', description: 'Recipient count for this group' },
          usdc: { type: 'string', description: 'Decimal USDC total for this group' },
        },
      },
    },
    submitted: { type: 'boolean', description: 'Always false for payment plans' },
    servedAt: { type: 'string', description: 'Time the plan was served in UTC' },
    reviewUrl: { type: 'string', description: 'Open Bitpont to review the same CSV' },
  },
}
