import { z } from 'zod'
import { API, asDecimal, rawUnits, readPreview, SOL, toUnits, USDC } from '@/tools/bitpont/types'
import type { ToolConfig } from '@/tools/types'

interface QuoteParams {
  asset: string
  amount: string
}

const quoteSchema = z.object({
  inputMint: z.string(),
  outputMint: z.string(),
  amount: rawUnits,
  outAmount: rawUnits,
  minOut: rawUnits,
  slippageBps: z.literal(50),
  submitted: z.literal(false),
  feeReady: z.literal(true),
  fee: z.object({
    side: z.literal('output'),
    mint: z.string(),
    amount: rawUnits.refine((amount) => amount !== '0'),
    bps: z.literal(40),
    feeBps: z.literal(40),
    collectionAccountState: z.literal('ready'),
  }),
})

function requestQuote({ asset, amount }: QuoteParams) {
  if (asset !== 'SOL' && asset !== 'USDC') throw new Error('Choose SOL or USDC')
  const sellSol = asset === 'SOL'
  return {
    inputMint: sellSol ? SOL : USDC,
    outputMint: sellSol ? USDC : SOL,
    amount: toUnits(amount, sellSol ? 9 : 6),
    slippageBps: 50,
  }
}

async function transformQuote(response: Response, params?: QuoteParams) {
  if (!params) throw new Error('Missing quote inputs')
  const sent = requestQuote(params)
  const { data, servedAt } = await readPreview(response, 'agent.solQuote', quoteSchema)
  if (
    data.inputMint !== sent.inputMint ||
    data.outputMint !== sent.outputMint ||
    data.amount !== sent.amount ||
    data.fee.mint !== sent.outputMint ||
    data.minOut === '0' ||
    BigInt(data.minOut) > BigInt(data.outAmount)
  ) {
    throw new Error('Quote does not match the requested swap')
  }
  const sellSol = params.asset === 'SOL'
  const decimals = sellSol ? 6 : 9
  return {
    success: true,
    output: {
      inputAsset: params.asset,
      inputAmount: asDecimal(sent.amount, sellSol ? 9 : 6),
      outputAsset: sellSol ? 'USDC' : 'SOL',
      estimated: asDecimal(data.outAmount, decimals),
      minimum: asDecimal(data.minOut, decimals),
      outputFee: asDecimal(data.fee.amount, decimals),
      feeBps: data.fee.feeBps,
      slippageBps: data.slippageBps,
      servedAt,
      submitted: data.submitted,
      reviewUrl: sellSol
        ? 'https://www.bitpont.com/swap/sol/usdc/'
        : 'https://www.bitpont.com/swap/usdc/sol/',
    },
  }
}

export const bitpontQuoteTool: ToolConfig<
  QuoteParams,
  Awaited<ReturnType<typeof transformQuote>>
> = {
  id: 'bitpont_quote',
  name: 'Get Solana Swap Quote',
  description:
    'Estimate a SOL to USDC or USDC to SOL swap with 50 basis points of slippage tolerance. No trade is submitted.',
  version: '1.0.0',
  effect: 'read',
  params: {
    asset: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset to sell on Solana, SOL or USDC',
    },
    amount: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Positive decimal amount to sell in the input asset',
    },
  },
  request: {
    url: `${API}/swap/solana/quote`,
    method: 'POST',
    headers: () => ({ 'Content-Type': 'application/json' }),
    body: requestQuote,
  },
  transformResponse: transformQuote,
  outputs: {
    inputAsset: { type: 'string', description: 'Asset sold' },
    inputAmount: { type: 'string', description: 'Decimal input quantity' },
    outputAsset: { type: 'string', description: 'Asset received' },
    estimated: { type: 'string', description: 'Estimated output quantity' },
    minimum: { type: 'string', description: 'Minimum output quantity' },
    outputFee: { type: 'string', description: 'Fee in the output asset' },
    feeBps: { type: 'number', description: 'Output fee in basis points' },
    slippageBps: { type: 'number', description: 'Slippage tolerance in basis points' },
    servedAt: { type: 'string', description: 'Time the quote was served in UTC' },
    submitted: { type: 'boolean', description: 'Always false for quotes' },
    reviewUrl: { type: 'string', description: 'Open the pair on Bitpont to request a fresh quote' },
  },
}
