import { z } from 'zod'

export const SOL = 'So11111111111111111111111111111111111111112'
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const API = 'https://www.bitpont.com/api/v1/agent'
const MAX_UNITS = 18446744073709551615n

export const rawUnits = z
  .string()
  .regex(/^(0|[1-9]\d{0,19})$/)
  .refine((value) => /^\d{1,20}$/.test(value) && BigInt(value) <= MAX_UNITS)

/** Keep token amounts as decimal strings at both sides of the HTTP boundary. */
export function toUnits(amount: string, decimals: number): string {
  if (typeof amount !== 'string' || !/^(?:0|[1-9]\d{0,19})(?:\.\d{1,9})?$/.test(amount)) {
    throw new Error('Use a positive decimal amount')
  }
  const [whole, fraction = ''] = amount.split('.')
  if (fraction.length > decimals) throw new Error('Too many decimal places for this asset')
  const value = BigInt(whole + fraction.padEnd(decimals, '0'))
  if (value === 0n || value > MAX_UNITS) throw new Error('Amount out of range')
  return value.toString()
}

export function asDecimal(raw: string, decimals: number): string {
  const digits = raw.padStart(decimals + 1, '0')
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`
}

export async function readPreview<T>(response: Response, resource: string, schema: z.ZodType<T>) {
  if (!response.ok) throw new Error(`Bitpont preview failed with HTTP ${response.status}`)
  const result = z
    .object({
      resource: z.literal(resource),
      state: z.literal('available'),
      servedAt: z.number().int().positive(),
      data: schema,
    })
    .safeParse(await response.json())
  if (!result.success) throw new Error('Bitpont returned an unavailable or invalid preview')
  return { servedAt: new Date(result.data.servedAt).toISOString(), data: result.data.data }
}
