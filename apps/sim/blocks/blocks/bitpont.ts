import { BitpontIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { IntegrationType } from '@/blocks/types'

export const BitpontBlock: BlockConfig = {
  type: 'bitpont',
  name: 'Bitpont',
  description: 'Quote Solana swaps and review USDC payouts',
  longDescription:
    'Get a SOL or USDC swap estimate or compare a payment CSV with an unsigned Solana USDC plan. This block never signs or submits a transaction.',
  docsLink: 'https://docs.sim.ai/integrations/bitpont',
  category: 'tools',
  integrationType: IntegrationType.Commerce,
  bgColor: '#072E2C',
  iconColor: '#16805B',
  icon: BitpontIcon,
  canvasPresentation: {
    defaultTitle: 'Bitpont',
    sentences: {
      byOperation: {
        quote: [
          { text: 'Quote a swap of', field: 'amount', core: true },
          { text: '', field: 'asset', core: true, after: 'on Solana' },
        ],
        plan: [
          { text: 'Review USDC payments from', field: 'wallet', core: true },
          { text: 'for run', field: 'runId' },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Get Solana Swap Quote', id: 'quote' },
        { label: 'Review Solana USDC Payouts', id: 'plan' },
      ],
      value: () => 'quote',
    },
    {
      id: 'asset',
      title: 'Sell Asset',
      type: 'dropdown',
      options: [
        { label: 'SOL', id: 'SOL' },
        { label: 'USDC', id: 'USDC' },
      ],
      value: () => 'SOL',
      required: true,
      condition: { field: 'operation', value: 'quote' },
    },
    {
      id: 'amount',
      title: 'Sell Amount',
      type: 'short-input',
      placeholder: '0.1',
      description: 'Use up to nine decimal places for SOL or six for USDC.',
      required: true,
      condition: { field: 'operation', value: 'quote' },
    },
    {
      id: 'wallet',
      title: 'Sender Address',
      type: 'short-input',
      placeholder: 'Public Solana address',
      description: 'Use only a public address. Never enter private keys or recovery phrases.',
      required: true,
      condition: { field: 'operation', value: 'plan' },
    },
    {
      id: 'runId',
      title: 'Review ID',
      type: 'short-input',
      placeholder: 'Unique ID for this review',
      description: 'Use 16 to 64 lowercase letters, digits or hyphens.',
      required: true,
      condition: { field: 'operation', value: 'plan' },
    },
    {
      id: 'csv',
      title: 'Payment CSV',
      type: 'long-input',
      placeholder: 'address,amount\nPUBLIC_ADDRESS,12.50',
      description:
        'Enter up to 500 recipients. Bitpont receives the public addresses, USDC amounts and review ID. Exclude personal details.',
      required: true,
      condition: { field: 'operation', value: 'plan' },
    },
  ],
  tools: {
    access: ['bitpont_quote', 'bitpont_plan'],
    config: {
      tool: (params) => (params.operation === 'plan' ? 'bitpont_plan' : 'bitpont_quote'),
      params: (params) =>
        params.operation === 'plan'
          ? { wallet: params.wallet, runId: params.runId, csv: params.csv }
          : { asset: params.asset, amount: params.amount },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    asset: { type: 'string', description: 'SOL or USDC to sell' },
    amount: { type: 'string', description: 'Decimal quantity to sell' },
    wallet: { type: 'string', description: 'Public Solana sender address' },
    csv: { type: 'string', description: 'Payment rows with address,amount header' },
    runId: { type: 'string', description: 'Unique payment review ID' },
  },
  outputs: {
    inputAsset: { type: 'string', description: 'Asset sold for a quote' },
    inputAmount: { type: 'string', description: 'Decimal input quantity' },
    outputAsset: { type: 'string', description: 'Asset received for a quote' },
    estimated: { type: 'string', description: 'Estimated output quantity' },
    minimum: { type: 'string', description: 'Minimum output quantity' },
    outputFee: { type: 'string', description: 'Fee in the output asset' },
    feeBps: { type: 'number', description: 'Output fee in basis points' },
    slippageBps: { type: 'number', description: 'Slippage tolerance in basis points' },
    recipients: { type: 'number', description: 'Number of verified recipients' },
    totalUsdc: { type: 'string', description: 'Total decimal payment amount in USDC' },
    batches: {
      type: 'json',
      description: 'Verified batch numbers, recipient counts and USDC totals',
    },
    servedAt: { type: 'string', description: 'UTC time the preview was served' },
    submitted: { type: 'boolean', description: 'Always false for previews' },
    reviewUrl: { type: 'string', description: 'Open Bitpont for manual review' },
  },
}

export const BitpontBlockMeta = {
  tags: ['payments'],
  url: 'https://www.bitpont.com/',
  templates: [
    {
      icon: BitpontIcon,
      title: 'SOL sale estimate',
      prompt:
        'When I enter a SOL amount, get a Bitpont quote and return the estimated USDC, minimum USDC, fee and quote time in a table.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['finance', 'quotes'],
    },
    {
      icon: BitpontIcon,
      title: 'SOL purchase budget',
      prompt:
        'On a manual run, quote my USDC budget for SOL with Bitpont. Compare the minimum SOL output to a target I enter and show the difference in SOL.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['finance', 'budgeting'],
    },
    {
      icon: BitpontIcon,
      title: 'Daily swap estimate log',
      prompt:
        'Each morning, quote the same SOL amount with Bitpont and append the UTC time, input, estimated USDC, minimum USDC and fee to a Sim table. Skip unavailable quotes.',
      modules: ['scheduled', 'workflows', 'tables'],
      category: 'operations',
      tags: ['monitoring', 'quotes'],
    },
    {
      icon: BitpontIcon,
      title: 'Quote comparison by size',
      prompt:
        'When I supply two SOL amounts, get a separate Bitpont quote for each. Show the minimum USDC per SOL for each size using decimal arithmetic and include both quote times.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['comparison', 'finance'],
    },
    {
      icon: BitpontIcon,
      title: 'USDC contractor payment review',
      prompt:
        'On demand, review a two-column payment CSV with Bitpont using the public sender address and run ID I provide. Compare the total USDC and recipient count with my approved figures. Return only totals and discrepancies.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['payments', 'reconciliation'],
    },
    {
      icon: BitpontIcon,
      title: 'Payout batch checklist',
      prompt:
        'When I supply a Solana sender, run ID and payment CSV, review the plan with Bitpont. Return one checklist row per batch with its number, USDC total and recipient count. Exclude addresses.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['payments', 'review'],
    },
    {
      icon: BitpontIcon,
      title: 'Payout reserve check',
      prompt:
        'On a manual run, compare the Bitpont payment plan total from my sender, run ID and CSV to my USDC balance less a reserve I specify. Return a surplus or shortfall in USDC. Keep SOL network fees separate.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['budgeting', 'payments'],
    },
  ],
  skills: [
    {
      name: 'review-solana-quote',
      description: 'Read an estimate for SOL or USDC before manual wallet review.',
      content:
        'Ask which asset the user wants to sell and the decimal amount. Use Get Solana Swap Quote. Report the estimated and minimum output with units, the output fee and the UTC quote time. If the quote is unavailable, stop. Explain that reviewUrl opens a fresh quote and no trade has been placed.',
    },
    {
      name: 'check-usdc-payment-total',
      description: 'Compare the number and total of USDC payments with an approved run.',
      content:
        'Ask the user to configure Review Solana USDC Payouts with a public sender, run ID and an approved address,amount CSV. Omit payroll notes. Compare recipients and totalUsdc with the approved figures using exact decimal arithmetic. Show discrepancies without repeating addresses. A plan does not send funds.',
    },
    {
      name: 'summarize-payment-batches',
      description: 'Turn a verified Solana payment plan into a batch checklist.',
      content:
        'Use Review Solana USDC Payouts with the configured inputs. List each batch number, count and USDC total. Confirm the counts add up to recipients. Stop on any mismatch. Explain that the user must import the original CSV again for manual wallet review.',
    },
    {
      name: 'measure-quote-range',
      description: 'Measure the gap between estimated output and minimum output.',
      content:
        'Use Get Solana Swap Quote once for the requested amount. Subtract minimum from estimated in the same output asset using exact decimals. Report the gap separately from outputFee and show the time and slippage tolerance. Do not treat the estimate as a guaranteed fill.',
    },
    {
      name: 'estimate-usdc-funding-gap',
      description: 'Check whether a proposed SOL sale could cover a USDC payment shortfall.',
      content:
        'Use Review Solana USDC Payouts with the configured inputs. Compare totalUsdc to the available USDC supplied by the user. For a shortfall, quote only a SOL amount the user specifies. Compare the minimum USDC output with the shortfall. Report both times and remind the user to reserve SOL for fees. Do not execute a transfer.',
    },
  ],
} as const satisfies BlockMeta
